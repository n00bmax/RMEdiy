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

// parsedPackage returns every Go file of the server that is not a test, by its path. The
// packages under internal/ are included, so that code does not leave these checks by moving.
func parsedPackage(t *testing.T) (*token.FileSet, map[string]*ast.File) {
	t.Helper()
	fset := token.NewFileSet()
	files := map[string]*ast.File{}
	read := func(name string) {
		if filepath.Ext(name) != ".go" || strings.HasSuffix(name, "_test.go") {
			return
		}
		parsed, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		files[filepath.ToSlash(name)] = parsed
	}
	here, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range here {
		read(name)
	}
	if err := filepath.WalkDir("internal", func(name string, entry os.DirEntry, err error) error {
		if err == nil && !entry.IsDir() {
			read(name)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if len(files) < 60 {
		t.Fatalf("only parsed %d files; the test is not looking at the whole server", len(files))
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
					"(statusSnapshot, statusAddress, statusValue, "+
					"statusLoaded, statusTimes, markStatusUpdate)",
					fset.Position(pos), subject, owner)
			}
		}
	}
}

// Saving from the console replaces the whole configuration while handler
// goroutines and the RGB sampler are reading it.
func TestEveryConfigAccessOutsideStartupUsesTheAccessor(t *testing.T) {
	// Both run before the HTTP server accepts a connection, so there is no second
	// goroutine to race with. The package itself holds the accessors.
	exempt := map[string]bool{"main.go": true, "startup.go": true}

	fset, files := parsedPackage(t)
	for name, file := range files {
		if exempt[name] {
			continue
		}
		ast.Inspect(file, func(n ast.Node) bool {
			sel, ok := n.(*ast.SelectorExpr)
			if !ok || sel.Sel.Name != "Running" {
				return true
			}
			if from, ok := sel.X.(*ast.Ident); ok && from.Name == "config" {
				t.Errorf("%s reads config.Running directly; use config.Current(), or a setter "+
					"in internal/config for a write", fset.Position(sel.Pos()))
			}
			return true
		})
	}
}
