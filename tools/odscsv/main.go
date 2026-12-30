// odscsv writes every sheet of an .ods file as a CSV file, for reading RME's
// MIDI and OSC tables as text.
//
//	go run ./tools/odscsv static/MIDITable_ADI-2_261030.ods .tmp/sheets
package main

import (
	"archive/zip"
	"encoding/csv"
	"encoding/xml"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// A sheet can end in a cell or row repeated to the edge of the sheet.
const maxRepeat = 1024

func main() {
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "usage: odscsv <file.ods> <folder>")
		os.Exit(2)
	}
	if err := run(os.Args[1], os.Args[2]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(path, dir string) error {
	archive, err := zip.OpenReader(path)
	if err != nil {
		return err
	}
	defer archive.Close()
	content, err := archive.Open("content.xml")
	if err != nil {
		return err
	}
	defer content.Close()
	names, sheets, err := readSheets(content)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	for i, rows := range sheets {
		out := filepath.Join(dir, fileName(names[i])+".csv")
		if err := writeCSV(out, rows); err != nil {
			return err
		}
		fmt.Printf("%s: %d rows\n", out, len(rows))
	}
	return nil
}

func fileName(sheet string) string {
	return strings.Map(func(r rune) rune {
		if strings.ContainsRune(` /\:*?"<>|`, r) {
			return '_'
		}
		return r
	}, sheet)
}

func writeCSV(path string, rows [][]string) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	w := csv.NewWriter(f)
	if err := w.WriteAll(rows); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

func attr(e xml.StartElement, name string) string {
	for _, a := range e.Attr {
		if a.Name.Local == name {
			return a.Value
		}
	}
	return ""
}

func repeated(e xml.StartElement, name string) int {
	n, err := strconv.Atoi(attr(e, name))
	if err != nil || n < 1 {
		return 1
	}
	return n
}

// readSheets walks the document once. Paragraphs in a cell are joined by a new
// line, and empty cells and rows at the end are dropped.
func readSheets(r io.Reader) (names []string, sheets [][][]string, err error) {
	var row, paragraphs []string
	var text strings.Builder
	var cells, rows int
	inText := 0
	d := xml.NewDecoder(r)
	for {
		token, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, nil, err
		}
		switch e := token.(type) {
		case xml.StartElement:
			switch e.Name.Local {
			case "table":
				names, sheets = append(names, attr(e, "name")), append(sheets, nil)
			case "table-row":
				row, rows = nil, repeated(e, "number-rows-repeated")
			case "table-cell", "covered-table-cell":
				paragraphs, cells = nil, repeated(e, "number-columns-repeated")
			case "p":
				if inText == 0 {
					text.Reset()
				}
				inText++
			case "s":
				if inText > 0 {
					text.WriteString(strings.Repeat(" ", min(repeated(e, "c"), maxRepeat)))
				}
			}
		case xml.CharData:
			if inText > 0 {
				text.Write(e)
			}
		case xml.EndElement:
			switch e.Name.Local {
			case "p":
				if inText--; inText == 0 {
					paragraphs = append(paragraphs, strings.TrimSpace(text.String()))
				}
			case "table-cell", "covered-table-cell":
				cell := strings.Join(paragraphs, "\n")
				for range min(cells, maxRepeat) {
					row = append(row, cell)
				}
			case "table-row":
				for len(row) > 0 && row[len(row)-1] == "" {
					row = row[:len(row)-1]
				}
				if len(sheets) == 0 {
					continue
				}
				last := len(sheets) - 1
				for range min(rows, maxRepeat) {
					sheets[last] = append(sheets[last], row)
				}
			case "table":
				last := len(sheets) - 1
				for n := len(sheets[last]); n > 0 && len(sheets[last][n-1]) == 0; n-- {
					sheets[last] = sheets[last][:n-1]
				}
			}
		}
	}
	return names, sheets, nil
}
