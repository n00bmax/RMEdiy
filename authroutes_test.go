package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strings"
	"testing"
)

/* Every mutating route must be gated, and the list must not be hand-kept.
 *
 * TestMutatingHandlersRefuseAnonymousRequests walks a literal slice of 13
 * handlers, while the router registers 19 mutating routes. A new endpoint
 * therefore could - and did - go in ungated without any test noticing, which
 * is the opposite of what that test was documented to guarantee.
 *
 * This derives the route table from the source instead, so adding a route is
 * enough to bring it under the check. An endpoint that is deliberately open
 * has to be named in openByDesign, with the reason, which turns "we forgot"
 * into a decision someone wrote down.
 */
func TestEveryMutatingRouteIsGated(t *testing.T) {
	// Reasons, not just names: an exemption nobody can justify is a bug.
	openByDesign := map[string]string{
		// A page failing to boot may have no API key yet, and these only
		// write to a bounded in-memory ring used for diagnostics.
		"APIConsoleStatsReport": "diagnostics intake; bounded ring, no device access",
		"APIConsoleErrorReport": "diagnostics intake; bounded ring, no device access",
		// Ending your own session cannot require proving you have one.
		"AuthLogout": "clears the caller's own session",
	}

	fset := token.NewFileSet()
	files, err := parsePackage(fset)
	if err != nil {
		t.Fatalf("parsing the package: %v", err)
	}

	// Collect every top-level function body, and every route registration.
	bodies := map[string]*ast.FuncDecl{}
	type route struct{ method, path, handler string }
	var routes []route

	for name, file := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if ok && fn.Recv == nil {
				bodies[fn.Name.Name] = fn
			}
		}
		ast.Inspect(file, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok || len(call.Args) != 2 {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			recv, ok := sel.X.(*ast.Ident)
			if !ok || recv.Name != "router" {
				return true
			}
			switch sel.Sel.Name {
			case "POST", "PUT", "DELETE", "PATCH":
			default:
				return true
			}
			lit, ok := call.Args[0].(*ast.BasicLit)
			if !ok {
				return true
			}
			ident, ok := call.Args[1].(*ast.Ident)
			if !ok {
				return true
			}
			routes = append(routes, route{sel.Sel.Name, strings.Trim(lit.Value, `"`), ident.Name})
			return true
		})
	}

	if len(routes) < 10 {
		t.Fatalf("only found %d mutating routes; the walker is not seeing the router", len(routes))
	}

	gates := []string{"requireWrite", "requireAPIKey", "requireRole", "requireAdmin"}
	// Declared first: it recurses, to follow a handler that delegates.
	var gated func(string, int) bool
	gated = func(name string, depth int) bool {
		fn := bodies[name]
		if fn == nil || depth > 2 {
			return false
		}
		found := false
		ast.Inspect(fn.Body, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			id, ok := call.Fun.(*ast.Ident)
			if !ok {
				return true
			}
			for _, g := range gates {
				if id.Name == g {
					found = true
					return false
				}
			}
			// A handler that delegates to another handler inherits its gate.
			if strings.HasPrefix(id.Name, "API") && gated(id.Name, depth+1) {
				found = true
				return false
			}
			return true
		})
		return found
	}

	for _, r := range routes {
		if reason, ok := openByDesign[r.handler]; ok {
			if reason == "" {
				t.Errorf("%s %s (%s) is exempt with no reason given", r.method, r.path, r.handler)
			}
			continue
		}
		if !gated(r.handler, 0) {
			t.Errorf("%s %s is handled by %s, which never calls any of %v. "+
				"Gate it, or add it to openByDesign with a reason.",
				r.method, r.path, r.handler, gates)
		}
	}
	t.Logf("checked %d mutating routes, %d exempt by design", len(routes), len(openByDesign))
}

/* Every read route must be gated too, for the same reason and by the same
 * method.
 *
 * require_auth_for_reads shipped as a documented setting with a helper
 * (requireRead) that had *zero call sites*. It appeared in config.yaml, it
 * was reported back by /api/auth/me and /api/config, and it changed nothing:
 * every channel name, meter, fader and device parameter stayed readable by
 * anyone who could reach the port, including over the unauthenticated
 * websocket. An inert security setting is worse than an absent one, because
 * it answers the question "is this closed?" with yes.
 *
 * Gating happens at registration (readGate / readGatePage) rather than inside
 * each handler, which is what lets this parse the router and prove coverage
 * instead of trusting a list.
 */
func TestEveryReadRouteIsGated(t *testing.T) {
	// Reachable unauthenticated, or there is no way to become authenticated.
	openByDesign := map[string]string{
		"/auth/login":    "starts the login flow; gating it makes logging in impossible",
		"/auth/callback": "completes the login flow; the caller has no session yet by definition",
		"/api/auth/me":   "reports only the caller's own identity, and is how the console knows to offer a login",
	}

	fileSet := token.NewFileSet()
	files, err := parsePackage(fileSet)
	if err != nil {
		t.Fatalf("parse package: %v", err)
	}

	var ungated []string
	checked, exempt := 0, 0

	for _, f := range files {
		ast.Inspect(f, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok || len(call.Args) != 2 {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok || sel.Sel.Name != "GET" {
				return true
			}
			if ident, ok := sel.X.(*ast.Ident); !ok || ident.Name != "router" {
				return true
			}
			lit, ok := call.Args[0].(*ast.BasicLit)
			if !ok || lit.Kind != token.STRING {
				return true
			}
			path := strings.Trim(lit.Value, `"`)

			if reason, ok := openByDesign[path]; ok {
				if reason == "" {
					t.Errorf("%s is exempt with no reason given", path)
				}
				exempt++
				return true
			}
			checked++

			// The handler argument must itself be a readGate/readGatePage call.
			wrapped := false
			if wrap, ok := call.Args[1].(*ast.CallExpr); ok {
				if ident, ok := wrap.Fun.(*ast.Ident); ok {
					wrapped = ident.Name == "readGate" || ident.Name == "readGatePage"
				}
			}
			if !wrapped {
				ungated = append(ungated, path)
			}
			return true
		})
	}

	if checked == 0 {
		t.Fatal("found no GET routes - the scan is broken, not the routes")
	}
	for _, path := range ungated {
		t.Errorf("GET %s is not wrapped in readGate/readGatePage: with "+
			"require_auth_for_reads on it would still answer anonymously",
			path)
	}
	t.Logf("checked %d read routes, %d exempt by design", checked, exempt)
}

// parsePackage reads every file of this package, by name.
func parsePackage(fset *token.FileSet) (map[string]*ast.File, error) {
	names, err := filepath.Glob("*.go")
	if err != nil {
		return nil, err
	}
	files := map[string]*ast.File{}
	for _, name := range names {
		if files[name], err = parser.ParseFile(fset, name, nil, 0); err != nil {
			return nil, err
		}
	}
	return files, nil
}
