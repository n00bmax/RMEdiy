// movepkg moves files of the main package into a package of their own under internal/.
//
//	go run ./tools/movepkg -split internal/osc osc.go
//	go run ./tools/movepkg [-n] [-as old=New,...] internal/osc osc.go osc_test.go
//
// It works on what the names mean and not on their text. What others use of the moved
// files gets a capital letter, everywhere, and the others get the import. It changes
// nothing when a moved file still needs something that stays, and says what.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"go/ast"
	"go/format"
	"go/importer"
	"go/parser"
	"go/token"
	"go/types"
	"io"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
)

type edit struct {
	at, end int
	text    string
}

func main() {
	dry := flag.Bool("n", false, "only say what would happen")
	names := flag.String("as", "", "other names for what is exported: old=New,...")
	tags := flag.String("tags", "", "build tags")
	split := flag.Bool("split", false, "first step: put the tests that use nothing but these files into <name>_test.go")
	flag.Parse()
	if flag.NArg() < 2 {
		fail("usage: movepkg [-n] [-as old=New,...] internal/name file.go...")
	}
	if err := run(flag.Arg(0), flag.Args()[1:], *names, *tags, *dry, *split); err != nil {
		fail(err.Error())
	}
}

// isPackage says whether a name is an import of this package already.
func isPackage(o types.Object, at string) bool {
	p, ok := o.(*types.PkgName)
	return ok && p.Imported().Path() == at
}

func fail(text string) {
	fmt.Fprintln(os.Stderr, text)
	os.Exit(1)
}

func run(dest string, moved []string, as, tags string, dry, split bool) error {
	module, exports, files, err := list(tags)
	if err != nil {
		return err
	}
	fset := token.NewFileSet()
	var parsed []*ast.File
	source := map[string][]byte{}
	for _, name := range files {
		text, err := os.ReadFile(name)
		if err != nil {
			return err
		}
		f, err := parser.ParseFile(fset, name, text, parser.ParseComments)
		if err != nil {
			return err
		}
		source[name] = text
		parsed = append(parsed, f)
	}
	for _, name := range moved {
		if source[name] == nil {
			return fmt.Errorf("%s is not in the main package with these build tags", name)
		}
	}
	info := &types.Info{Defs: map[*ast.Ident]types.Object{}, Uses: map[*ast.Ident]types.Object{}, Selections: map[*ast.SelectorExpr]*types.Selection{}, Implicits: map[ast.Node]types.Object{}}
	conf := types.Config{Importer: importer.ForCompiler(fset, "gc", func(p string) (io.ReadCloser, error) {
		if exports[p] == "" {
			return nil, fmt.Errorf("no export data for %s", p)
		}
		return os.Open(exports[p])
	})}
	pkg, err := conf.Check(module, fset, parsed, info)
	if err != nil {
		return err
	}
	if split {
		return splitTests(fset, parsed, info, pkg, source, moved, path.Base(dest), dry)
	}

	fileOf := func(pos token.Pos) string { return fset.Position(pos).Filename }
	moves := func(pos token.Pos) bool { return slices.Contains(moved, fileOf(pos)) }
	own := func(o types.Object) bool { return o != nil && o.Pkg() == pkg }
	top := func(o types.Object) bool { return o.Parent() == pkg.Scope() }
	member := func(o types.Object) bool {
		switch o := o.(type) {
		case *types.Var:
			return o.IsField()
		case *types.Func:
			return o.Signature().Recv() != nil
		}
		return false
	}

	// What a moved file needs of the rest, and the other way round.
	var problems []string
	outside := map[types.Object]bool{}
	for id, o := range info.Uses {
		if !own(o) || !(top(o) || member(o)) {
			continue
		}
		switch from, to := moves(id.Pos()), moves(o.Pos()); {
		case from && !to:
			problems = append(problems, fmt.Sprintf("%s needs %s, which stays in %s", fset.Position(id.Pos()), o.Name(), fileOf(o.Pos())))
		case !from && to:
			outside[o] = true
		}
	}
	// A method needs its type beside it.
	for _, f := range parsed {
		for _, d := range f.Decls {
			if fn, ok := d.(*ast.FuncDecl); ok && fn.Recv != nil {
				if recv := info.Defs[fn.Name].(*types.Func).Signature().Recv().Type(); recv != nil {
					if p, ok := recv.(*types.Pointer); ok {
						recv = p.Elem()
					}
					if n, ok := recv.(*types.Named); ok && moves(n.Obj().Pos()) != moves(fn.Pos()) {
						problems = append(problems, fmt.Sprintf("%s: the method %s is apart from its type", fset.Position(fn.Pos()), fn.Name.Name))
					}
				}
			}
		}
	}

	better := map[string]string{}
	for _, pair := range strings.Split(as, ",") {
		if old, now, ok := strings.Cut(pair, "="); ok {
			better[old] = now
		}
	}
	renamed := map[types.Object]string{}
	var said []string
	for o := range outside {
		now := better[o.Name()]
		if now == "" || !top(o) {
			now = string(unicode.ToUpper(rune(o.Name()[0]))) + o.Name()[1:]
		}
		if now == o.Name() {
			continue
		}
		renamed[o] = now
		kind := "name"
		if v, ok := o.(*types.Var); ok && v.IsField() {
			kind = "FIELD" // it is in the JSON from now on
		}
		said = append(said, fmt.Sprintf("  %-5s %s -> %s", kind, o.Name(), now))
		if clash := pkg.Scope().Lookup(now); top(o) && clash != nil && moves(clash.Pos()) {
			problems = append(problems, fmt.Sprintf("%s is taken already, for %s", now, o.Name()))
		}
	}

	for id, field := range info.Defs {
		if now := renamed[info.Uses[id]]; now != "" && info.Uses[id] != nil && field != nil {
			renamed[field] = now
		}
	}

	name := path.Base(dest)
	edits := map[string][]edit{}
	imports := map[string]bool{}
	put := func(from, to token.Pos, text string) {
		p := fset.Position(from)
		edits[p.Filename] = append(edits[p.Filename], edit{p.Offset, fset.Position(to).Offset, text})
	}
	visit := func(id *ast.Ident, o types.Object) {
		if o == nil {
			return
		}
		text := id.Name
		if now := renamed[o]; now != "" {
			text = now
		}
		if own(o) && top(o) && moves(o.Pos()) && !moves(id.Pos()) {
			if inner := pkg.Scope().Innermost(id.Pos()); inner != nil {
				if _, hit := inner.LookupParent(name, id.Pos()); hit != nil && !isPackage(hit, module+"/"+dest) && !(own(hit) && top(hit) && moves(hit.Pos())) {
					problems = append(problems, fmt.Sprintf("%s: %q means something else here", fset.Position(id.Pos()), name))
				}
			}
			text = name + "." + text
			imports[fileOf(id.Pos())] = true
		}
		if text != id.Name {
			put(id.Pos(), id.End(), text)
		}
	}
	for id, o := range info.Defs {
		if info.Uses[id] == nil { // else it is an embedded field, and named after its type
			visit(id, o)
		}
	}
	for id, o := range info.Uses {
		visit(id, o)
	}

	slices.Sort(problems)
	if problems = slices.Compact(problems); len(problems) > 0 {
		return errors.New(strings.Join(problems, "\n"))
	}
	slices.Sort(said)
	fmt.Printf("%s: %d files, %d names exported, %d files use it\n%s\n", dest, len(moved), len(renamed), len(imports), strings.Join(said, "\n"))
	if dry {
		return nil
	}

	out := map[string][]byte{}
	for _, f := range parsed {
		file := fileOf(f.Pos())
		if slices.Contains(moved, file) {
			put(f.Name.Pos(), f.Name.End(), name)
		} else if line := fmt.Sprintf("%q", module+"/"+dest); imports[file] &&
			!slices.ContainsFunc(f.Imports, func(i *ast.ImportSpec) bool { return i.Path.Value == line }) {
			var block *ast.GenDecl
			for _, d := range f.Decls {
				if g, ok := d.(*ast.GenDecl); ok && g.Tok == token.IMPORT && block == nil {
					block = g
				}
			}
			switch {
			case block == nil:
				put(f.Name.End(), f.Name.End(), "\n\nimport "+line)
			case block.Lparen.IsValid():
				gap := "\n\t"
				if last := block.Specs[len(block.Specs)-1].(*ast.ImportSpec); !strings.Contains(last.Path.Value, ".") {
					gap = "\n\n\t"
				}
				end := block.Specs[len(block.Specs)-1].End()
				put(end, end, gap+line)
			default:
				put(block.Pos(), block.End(), "import (\n\t"+string(source[file][fset.Position(block.Specs[0].Pos()).Offset:fset.Position(block.End()).Offset])+"\n\n\t"+line+"\n)")
			}
		}
		if len(edits[file]) == 0 {
			continue
		}
		slices.SortFunc(edits[file], func(a, b edit) int { return a.at - b.at })
		var b bytes.Buffer
		last := 0
		for _, e := range edits[file] {
			b.Write(source[file][last:e.at])
			b.WriteString(e.text)
			last = e.end
		}
		b.Write(source[file][last:])
		text, err := format.Source(b.Bytes())
		if err != nil {
			return fmt.Errorf("%s: %w", file, err)
		}
		out[file] = text
	}
	if err := os.MkdirAll(dest, 0o755); err != nil {
		return err
	}
	for file, text := range out {
		if err := os.WriteFile(file, text, 0o644); err != nil {
			return err
		}
	}
	for _, file := range moved {
		if err := exec.Command("git", "mv", file, filepath.Join(dest, file)).Run(); err != nil {
			return fmt.Errorf("git mv %s: %w", file, err)
		}
	}
	return nil
}

// splitTests takes the tests that use nothing but the moved files, with the helpers that
// only they use, out of the test files that stay. Files that git does not know are left
// alone: somebody is still writing them.
func splitTests(fset *token.FileSet, parsed []*ast.File, info *types.Info, pkg *types.Package, source map[string][]byte, moved []string, name string, dry bool) error {
	type part struct {
		file  *ast.File
		decl  ast.Decl
		names []types.Object
		needs map[types.Object]bool // of the main package
		stays bool
	}
	var parts []*part
	by := map[types.Object]*part{}
	fileOf := func(pos token.Pos) string { return fset.Position(pos).Filename }
	for _, f := range parsed {
		file := fileOf(f.Pos())
		if !strings.HasSuffix(file, "_test.go") || slices.Contains(moved, file) {
			continue
		}
		known := exec.Command("git", "ls-files", "--error-unmatch", file).Run() == nil
		for _, d := range f.Decls {
			if g, ok := d.(*ast.GenDecl); ok && g.Tok == token.IMPORT {
				continue
			}
			p := &part{file: f, decl: d, needs: map[types.Object]bool{}, stays: !known}
			ast.Inspect(d, func(n ast.Node) bool {
				id, ok := n.(*ast.Ident)
				if !ok {
					return true
				}
				if o := info.Defs[id]; o != nil && o.Parent() == pkg.Scope() {
					p.names = append(p.names, o)
				}
				if o := info.Uses[id]; o != nil && o.Pkg() == pkg {
					field := false
					if v, ok := o.(*types.Var); ok {
						field = v.IsField()
					}
					if fn, ok := o.(*types.Func); ok {
						field = fn.Signature().Recv() != nil
					}
					if o.Parent() == pkg.Scope() || field {
						p.needs[o] = true
					}
				}
				return true
			})
			if fn, ok := d.(*ast.FuncDecl); ok && fn.Recv != nil {
				p.names = append(p.names, info.Defs[fn.Name])
			}
			for _, o := range p.names {
				by[o] = p
			}
			parts = append(parts, p)
		}
	}
	// It goes with the files when all it needs does, and nothing that stays needs it.
	for again := true; again; {
		again = false
		for _, p := range parts {
			for o := range p.needs {
				q := by[o]
				if q == p {
					continue
				}
				if q != nil && p.stays && !q.stays {
					q.stays, again = true, true
				}
				gone := q == nil && slices.Contains(moved, fileOf(o.Pos())) || q != nil && !q.stays
				inside := q == nil && strings.HasSuffix(fileOf(o.Pos()), "_test.go") && fileOf(o.Pos()) == fileOf(p.decl.Pos())
				if !p.stays && !gone && !inside {
					p.stays, again = true, true
				}
			}
		}
	}
	touches := func(p *part) bool {
		seen, next := map[*part]bool{}, []*part{p}
		for len(next) > 0 {
			q := next[0]
			next = next[1:]
			if seen[q] {
				continue
			}
			seen[q] = true
			for o := range q.needs {
				if by[o] != nil {
					next = append(next, by[o])
				} else if slices.Contains(moved, fileOf(o.Pos())) {
					return true
				}
			}
		}
		return false
	}
	used := map[*part]bool{}
	var need func(p *part)
	need = func(p *part) {
		if used[p] {
			return
		}
		used[p] = true
		for o := range p.needs {
			if by[o] != nil {
				need(by[o])
			}
		}
	}
	for _, p := range parts {
		if fn, ok := p.decl.(*ast.FuncDecl); ok && !p.stays && strings.HasPrefix(fn.Name.Name, "Test") && touches(p) {
			need(p)
		}
	}
	var body bytes.Buffer
	imports := map[string]bool{}
	cuts := map[string][]edit{}
	tests := 0
	for _, p := range parts {
		if !used[p] {
			continue
		}
		file := fileOf(p.decl.Pos())
		from := p.decl.Pos()
		switch d := p.decl.(type) {
		case *ast.FuncDecl:
			if d.Doc != nil {
				from = d.Doc.Pos()
			}
			if strings.HasPrefix(d.Name.Name, "Test") {
				tests++
			}
		case *ast.GenDecl:
			if d.Doc != nil {
				from = d.Doc.Pos()
			}
		}
		a, b := fset.Position(from).Offset, fset.Position(p.decl.End()).Offset
		body.WriteString("\n")
		body.Write(source[file][a:b])
		body.WriteString("\n")
		cuts[file] = append(cuts[file], edit{a, b, ""})
		ast.Inspect(p.decl, func(n ast.Node) bool {
			if id, ok := n.(*ast.Ident); ok {
				if from, ok := info.Uses[id].(*types.PkgName); ok {
					line := fmt.Sprintf("%q", from.Imported().Path())
					if from.Name() != from.Imported().Name() {
						line = from.Name() + " " + line
					}
					imports[line] = true
				}
			}
			return true
		})
	}
	fmt.Printf("%d tests go into %s_test.go\n", tests, name)
	if tests == 0 || dry {
		return nil
	}
	var ours, theirs []string
	for line := range imports {
		if strings.Contains(line, ".") {
			theirs = append(theirs, "\t"+line)
		} else {
			ours = append(ours, "\t"+line)
		}
	}
	slices.Sort(ours)
	slices.Sort(theirs)
	head := "package main\n\nimport (\n" + strings.Join(ours, "\n") + "\n\n" + strings.Join(theirs, "\n") + "\n)\n"
	text, err := format.Source(append([]byte(head), body.Bytes()...))
	if err != nil {
		return err
	}
	target := name + "_test.go"
	if _, err := os.Stat(target); err == nil {
		return fmt.Errorf("%s is there already", target)
	}
	if err := os.WriteFile(target, text, 0o644); err != nil {
		return err
	}
	for _, f := range parsed {
		file := fileOf(f.Pos())
		if len(cuts[file]) == 0 {
			continue
		}
		src, last := source[file], 0
		var b bytes.Buffer
		slices.SortFunc(cuts[file], func(a, b edit) int { return a.at - b.at })
		for _, c := range cuts[file] {
			b.Write(src[last:c.at])
			last = c.end
		}
		b.Write(src[last:])
		left, err := dropImports(b.Bytes())
		if err != nil {
			return fmt.Errorf("%s: %w", file, err)
		}
		if left == nil {
			err = exec.Command("git", "rm", "-q", "--cached", file).Run()
			if err == nil {
				err = os.Remove(file)
			}
		} else {
			err = os.WriteFile(file, left, 0o644)
		}
		if err != nil {
			return err
		}
	}
	return exec.Command("git", "add", target).Run()
}

// dropImports takes out the imports that nothing uses any more. Nil means that the file
// has nothing left in it.
func dropImports(src []byte) ([]byte, error) {
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, "", src, parser.ParseComments)
	if err != nil {
		return nil, err
	}
	used, rest := map[string]bool{}, false
	for _, d := range f.Decls {
		if g, ok := d.(*ast.GenDecl); ok && g.Tok == token.IMPORT {
			continue
		}
		rest = true
	}
	if !rest {
		return nil, nil
	}
	for _, id := range f.Unresolved {
		used[id.Name] = true
	}
	out := src
	for i := len(f.Imports) - 1; i >= 0; i-- {
		spec := f.Imports[i]
		name := path.Base(strings.Trim(spec.Path.Value, `"`))
		if spec.Name != nil {
			name = spec.Name.Name
		}
		if name != "_" && !used[name] && !used[strings.TrimPrefix(name, "go-")] && !strings.HasPrefix(name, "v") {
			a, b := fset.Position(spec.Pos()).Offset, fset.Position(spec.End()).Offset
			out = append(slices.Clone(out[:a]), out[b:]...)
		}
	}
	return format.Source(out)
}

// list asks the go command for the files, and for the compiled form of what they import.
func list(tags string) (module string, exports map[string]string, files []string, err error) {
	cmd := exec.Command("go", "list", "-e", "-export", "-deps", "-test", "-tags", tags, "-json=ImportPath,Export,GoFiles,TestGoFiles,Dir,Module,ForTest", ".")
	cmd.Stderr = os.Stderr
	text, err := cmd.Output()
	if err != nil {
		return "", nil, nil, err
	}
	here, _ := os.Getwd()
	exports = map[string]string{}
	for d := json.NewDecoder(bytes.NewReader(text)); ; {
		var p struct {
			ImportPath, Export, Dir, ForTest string
			GoFiles, TestGoFiles             []string
			Module                           *struct{ Path string }
		}
		if err := d.Decode(&p); err == io.EOF {
			break
		} else if err != nil {
			return "", nil, nil, err
		}
		if p.ForTest == "" {
			exports[p.ImportPath] = p.Export
		}
		if p.ForTest == "" && p.Module != nil && strings.EqualFold(filepath.Clean(p.Dir), here) && p.ImportPath == p.Module.Path {
			module, files = p.Module.Path, append(p.GoFiles, p.TestGoFiles...)
		}
	}
	if module == "" {
		return "", nil, nil, errors.New("no package here")
	}
	return module, exports, files, nil
}
