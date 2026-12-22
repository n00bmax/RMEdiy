#!/usr/bin/env python3
"""Extract ODS sheets to CSV files under static/ods_sheets/.

Usage: python tools/parse_ods.py

This script reads static/MIDITable_ADI-2_230930.ods and writes one CSV per sheet.
"""
import zipfile
import xml.etree.ElementTree as ET
import os
import csv

ODS_PATH = "static/MIDITable_ADI-2_230930.ods"
OUT_DIR = "static/ods_sheets"

ns = {
    'table': 'urn:oasis:names:tc:opendocument:xmlns:table:1.0',
    'text': 'urn:oasis:names:tc:opendocument:xmlns:text:1.0'
}


def get_cell_text(cell):
    # Cell may contain one or more text:p children
    parts = []
    for p in cell.findall('text:p', ns):
        parts.append(''.join(p.itertext()).strip())
    return '\n'.join(parts)


def extract():
    if not os.path.exists(ODS_PATH):
        print(f"ODS not found at {ODS_PATH}")
        return 1
    os.makedirs(OUT_DIR, exist_ok=True)
    with zipfile.ZipFile(ODS_PATH, 'r') as z:
        data = z.read('content.xml')
    root = ET.fromstring(data)
    # Find all tables
    for table in root.findall('.//table:table', ns):
        name = table.get('{urn:oasis:names:tc:opendocument:xmlns:table:1.0}name')
        rows_out = []
        for row in table.findall('table:table-row', ns):
            cells = []
            for cell in row.findall('table:table-cell', ns):
                # handle repeated cells
                repeat = int(cell.get('{urn:oasis:names:tc:opendocument:xmlns:table:1.0}number-columns-repeated') or '1')
                text = get_cell_text(cell)
                for _ in range(repeat):
                    cells.append(text)
            rows_out.append(cells)
        # write csv
        safe_name = name.replace(' ', '_') if name else 'sheet'
        out_path = os.path.join(OUT_DIR, f"{safe_name}.csv")
        with open(out_path, 'w', newline='', encoding='utf-8') as f:
            w = csv.writer(f)
            for r in rows_out:
                w.writerow(r)
        print(f"Wrote {out_path} ({len(rows_out)} rows)")
    return 0


if __name__ == '__main__':
    raise SystemExit(extract())
