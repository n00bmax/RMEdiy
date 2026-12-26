package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strings"
	"testing"
)

// TestMIDIListenersHaveRoomForADump guards the crash a 512-byte
// SysExBufferSize caused: gomidi writes SysEx into that buffer without a
// bounds check, so one long dump panics in the MIDI callback thread and
// kills the server. Every listener must size its buffer with sysExBuffer -
// a literal, or leaving the size out and getting gomidi's 1024 default, is
// how a listener quietly ends up too small.
func TestMIDIListenersHaveRoomForADump(t *testing.T) {
	if sysExBuffer < 4096 {
		t.Fatalf("sysExBuffer is %d; a Premium Line parameter dump needs several KiB", sysExBuffer)
	}
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	isBuffer := func(e ast.Expr) bool {
		id, ok := e.(*ast.Ident)
		return ok && id.Name == "sysExBuffer"
	}
	fset := token.NewFileSet()
	listeners := 0
	for _, name := range files {
		// A test sizes its own reader on purpose - the overflow test needs
		// a small one - and is not a listener the server opens.
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		ast.Inspect(f, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.CompositeLit:
				// drivers.ListenConfig{SysEx: true, ...}
				sel, ok := n.Type.(*ast.SelectorExpr)
				if !ok || sel.Sel.Name != "ListenConfig" {
					return true
				}
				sysex, sized := false, false
				for _, el := range n.Elts {
					kv, ok := el.(*ast.KeyValueExpr)
					if !ok {
						continue
					}
					key, _ := kv.Key.(*ast.Ident)
					if key == nil {
						continue
					}
					if key.Name == "SysEx" {
						sysex = true
					}
					if key.Name == "SysExBufferSize" {
						sized = isBuffer(kv.Value)
					}
				}
				if sysex {
					listeners++
					if !sized {
						t.Errorf("%s: a SysEx listener not sized with sysExBuffer", fset.Position(n.Pos()))
					}
				}
			case *ast.CallExpr:
				// midi.ListenTo(in, handler, midi.UseSysEx(), midi.SysExBufferSize(sysExBuffer))
				sel, ok := n.Fun.(*ast.SelectorExpr)
				if !ok || sel.Sel.Name != "ListenTo" {
					return true
				}
				sysex, sized := false, false
				for _, arg := range n.Args {
					call, ok := arg.(*ast.CallExpr)
					if !ok {
						continue
					}
					opt, ok := call.Fun.(*ast.SelectorExpr)
					if !ok {
						continue
					}
					if opt.Sel.Name == "UseSysEx" {
						sysex = true
					}
					if opt.Sel.Name == "SysExBufferSize" && len(call.Args) == 1 && isBuffer(call.Args[0]) {
						sized = true
					}
				}
				if sysex {
					listeners++
					if !sized {
						t.Errorf("%s: a SysEx listener not sized with sysExBuffer", fset.Position(n.Pos()))
					}
				}
			}
			return true
		})
	}
	if listeners < 5 {
		t.Fatalf("found %d SysEx listeners, want at least 5; the test is no longer looking at them all", listeners)
	}
}
