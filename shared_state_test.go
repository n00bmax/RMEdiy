package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Both tests below exist because a lock is only as good as the number of
// places that take it, and `go test -race` cannot tell you about a path no
// test drives concurrently. The status-map race survived a clean -race run
// for exactly that reason: no test ran SysExListener's writers against the
// HTTP readers, so the detector never saw the two together.
//
// A parse of the package is not subject to that. It proves the indirection
// holds everywhere, including in code no test touches.

// parsedPackage returns every non-test Go file in the package, keyed by name.
func parsedPackage(t *testing.T) (*token.FileSet, map[string]*ast.File) {
	t.Helper()
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	fset := token.NewFileSet()
	files := map[string]*ast.File{}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || filepath.Ext(name) != ".go" || strings.HasSuffix(name, "_test.go") {
			continue
		}
		parsed, err := parser.ParseFile(fset, name, nil, parser.SkipObjectResolution)
		if err != nil {
			// A file excluded by a build tag still parses; a real syntax
			// error is the compiler's problem, not this test's.
			continue
		}
		files[name] = parsed
	}
	if len(files) < 10 {
		t.Fatalf("only parsed %d files; the test is not looking at the package", len(files))
	}
	return fset, files
}

// identReferences counts bare references to name - an identifier used on its
// own or as the left of a selector, but never the field being selected, so
// another type's `x.config` field does not count as the global.
func identReferences(file *ast.File, name string) []token.Pos {
	var found []token.Pos
	// Names that are not references to a package-level variable at all: the
	// field being selected (x.config), a struct field's own declaration, and a
	// composite literal's key. oidc.go has an oauth2.Config field called
	// config, and all three shapes turn up there.
	selected := map[*ast.Ident]bool{}
	ast.Inspect(file, func(n ast.Node) bool {
		switch node := n.(type) {
		case *ast.SelectorExpr:
			selected[node.Sel] = true
		case *ast.StructType:
			for _, field := range node.Fields.List {
				for _, fieldName := range field.Names {
					selected[fieldName] = true
				}
			}
		case *ast.KeyValueExpr:
			if key, ok := node.Key.(*ast.Ident); ok {
				selected[key] = true
			}
		}
		return true
	})
	ast.Inspect(file, func(n ast.Node) bool {
		ident, ok := n.(*ast.Ident)
		if !ok || ident.Name != name || selected[ident] {
			return true
		}
		found = append(found, ident.Pos())
		return true
	})
	return found
}

// The ADI-2 status shadow is written from one goroutine per inbound SysEx
// message and read from the API, the hub, the RGB sampler and the terminal UI.
// Everything outside rme.go must go through the accessors, which take the lock.
func TestEveryStatusMapAccessGoesThroughTheAccessors(t *testing.T) {
	// rme.go owns the state and the accessors, so it is the one file allowed
	// to touch it directly.
	const owner = "rme.go"
	guarded := []string{"CurrentDeviceStatusMap", "lastUpdate", "lastChange"}

	fset, files := parsedPackage(t)
	for name, file := range files {
		if name == owner {
			continue
		}
		for _, subject := range guarded {
			for _, pos := range identReferences(file, subject) {
				t.Errorf("%s touches %s directly; use the accessors in %s "+
					"(statusSnapshot, statusAddress, statusValue, setStatusValue, "+
					"statusLoaded, statusTimes, markStatusUpdate)",
					fset.Position(pos), subject, owner)
			}
		}
	}
}

// Saving from the console replaces the whole config struct while handler
// goroutines and the RGB sampler are reading it.
func TestEveryConfigAccessOutsideStartupUsesTheAccessor(t *testing.T) {
	// config.go declares it and holds the setters. main.go runs before the
	// HTTP server accepts a connection, so it has no second goroutine to race
	// with - the only window where touching the global directly is safe.
	exempt := map[string]string{
		"config.go": "declares config and holds the setters",
		"main.go":   "startup, before the server accepts a connection",
	}

	fset, files := parsedPackage(t)
	for name, file := range files {
		if _, ok := exempt[name]; ok {
			continue
		}
		for _, pos := range identReferences(file, "config") {
			t.Errorf("%s reads the config global directly; use currentConfig() "+
				"(or a setter in config.go for a write)", fset.Position(pos))
		}
	}
}
