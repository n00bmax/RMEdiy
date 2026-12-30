package main

import (
	"reflect"
	"strings"
	"testing"
)

func TestReadSheetsKeepsBlankRowsAndDropsTheEnd(t *testing.T) {
	const doc = `<d xmlns:t="t"><t:table t:name="A">
<t:table-row><t:table-cell t:number-columns-repeated="2"><p>x</p></t:table-cell><t:table-cell><p>a<s c="2"/>b</p><p>c</p></t:table-cell><t:table-cell t:number-columns-repeated="16000"/></t:table-row>
<t:table-row t:number-rows-repeated="2"><t:table-cell/></t:table-row>
<t:table-row><t:covered-table-cell/><t:table-cell><p>y</p></t:table-cell></t:table-row>
<t:table-row t:number-rows-repeated="1000000"><t:table-cell/></t:table-row></t:table></d>`
	names, sheets, err := readSheets(strings.NewReader(doc))
	if err != nil || len(sheets) != 1 || names[0] != "A" {
		t.Fatal(names, len(sheets), err)
	}
	want := [][]string{{"x", "x", "a  b\nc"}, nil, nil, {"", "y"}}
	if len(sheets[0]) != len(want) {
		t.Fatalf("got %d rows, want %d", len(sheets[0]), len(want))
	}
	for i, row := range want {
		if len(row)+len(sheets[0][i]) > 0 && !reflect.DeepEqual(sheets[0][i], row) {
			t.Errorf("row %d is %q, want %q", i, sheets[0][i], row)
		}
	}
}
