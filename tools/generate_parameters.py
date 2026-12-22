"""OBSOLETE.

This generated home_assistant_rmediy/parameters.json, which the integration no
longer ships. The authoritative parameter model now lives in adi_params.go and
is served at /api/adi/model, so Home Assistant and the web console read the same
table and cannot disagree about scaling. Kept only as a reference for parsing
the ODS.
"""

#!/usr/bin/env python3
"""Generate Home Assistant parameter metadata from parsed RME ODS CSV sheets."""

import csv
import json
import os
import re
from collections import defaultdict

BASE = os.path.dirname(os.path.dirname(__file__))
SHEETS = os.path.join(BASE, "static", "ods_sheets")
OUT = os.path.join(BASE, "home_assistant_rmediy", "parameters.json")

CHANNEL_SECTIONS = [
    {
        "marker": "Input channel",
        "addresses": {0: "Input"},
        "kind": "channel",
    },
    {
        "marker": "Output channel",
        "addresses": {3: "Line Out", 6: "Phones 1/2", 9: "Phones 3/4"},
        "kind": "channel",
    },
    {
        "marker": "EQ Parameters",
        "addresses": {
            1: "Input EQ Left",
            2: "Input EQ Right",
            4: "Line Out EQ Left",
            5: "Line Out EQ Right",
            7: "Phones 1/2 EQ Left",
            8: "Phones 1/2 EQ Right",
            10: "Phones 3/4 EQ Left",
            11: "Phones 3/4 EQ Right",
            13: "Preset EQ Left",
            14: "Preset EQ Right",
        },
        "kind": "eq",
    },
]


def parse_csv(path):
    with open(path, newline="", encoding="utf-8") as f:
        return list(csv.reader(f))


def clean(value):
    return value.strip() if value else ""


def first_cell(row):
    for cell in row:
        if clean(cell):
            return clean(cell)
    return ""


def split_options(value):
    if not value:
        return []
    return [part.strip().strip('"') for part in value.split(",") if part.strip()]


def normalized_number(value):
    value = clean(value).replace(",", ".")
    if not value or value.lower() in {"x", "see table", "see tables"}:
        return None
    try:
        number = float(value)
    except ValueError:
        return None
    if number.is_integer():
        return int(number)
    return number


def safe_slug(value):
    slug = re.sub(r"[^a-z0-9]+", "_", value.lower()).strip("_")
    return slug or "parameter"


def row_to_param(row, section, address, address_name):
    if len(row) < 2:
        return None
    index = normalized_number(row[0])
    name = clean(row[1])
    if index is None or not name:
        return None

    min_value = normalized_number(row[2] if len(row) > 2 else "")
    max_value = normalized_number(row[3] if len(row) > 3 else "")
    default = normalized_number(row[4] if len(row) > 4 else "")
    increment = normalized_number(row[5] if len(row) > 5 else "")
    hint = clean(row[6] if len(row) > 6 else "")
    options = split_options(row[7] if len(row) > 7 else "")
    variant = hint or "default"

    return {
        "address": address,
        "address_name": address_name,
        "index": int(index),
        "name": name,
        "key": f"{address}_{int(index)}_{safe_slug(variant)}",
        "section": section["kind"],
        "min": min_value,
        "max": max_value,
        "default": default,
        "increment": increment,
        "hint": hint,
        "options": options,
        "read_only": "display only" in hint.lower(),
        "enabled_default": address not in {13, 14},
    }


def find_section_bounds(rows, section_index):
    section = CHANNEL_SECTIONS[section_index]
    start = None
    for row_index, row in enumerate(rows):
        if section["marker"].lower() in first_cell(row).lower():
            start = row_index
            break
    if start is None:
        return None, None

    header = None
    for row_index in range(start + 1, len(rows)):
        if clean(rows[row_index][0] if rows[row_index] else "") == "Index":
            header = row_index
            break
    if header is None:
        return None, None

    end = len(rows)
    for later in CHANNEL_SECTIONS[section_index + 1 :]:
        for row_index in range(header + 1, len(rows)):
            if later["marker"].lower() in first_cell(rows[row_index]).lower():
                end = min(end, row_index)
                break
    return header + 1, end


def extract_channel_params(rows):
    params = []
    for section_index, section in enumerate(CHANNEL_SECTIONS):
        start, end = find_section_bounds(rows, section_index)
        if start is None:
            continue
        for row in rows[start:end]:
            if not row or clean(row[0]) == "Index":
                continue
            for address, address_name in section["addresses"].items():
                param = row_to_param(row, section, address, address_name)
                if param:
                    params.append(param)
    return params


def extract_device_params(rows):
    params = []
    header = None
    for row_index, row in enumerate(rows):
        if row and clean(row[0]) == "Index":
            header = row_index
            break
    if header is None:
        return params
    section = {"kind": "device"}
    for row in rows[header + 1 :]:
        param = row_to_param(row, section, 12, "Device")
        if param:
            params.append(param)
    return params


def main():
    channels_csv = os.path.join(SHEETS, "Channels.csv")
    device_csv = os.path.join(SHEETS, "Device.csv")
    if not os.path.exists(channels_csv) or not os.path.exists(device_csv):
        print("CSV sheets not found, run tools/parse_ods.py first")
        return 1

    params = extract_channel_params(parse_csv(channels_csv))
    params.extend(extract_device_params(parse_csv(device_csv)))
    grouped = defaultdict(int)
    for param in params:
        grouped[str(param["address"])] += 1

    out = {
        "parameters": params,
        "addresses": dict(sorted(grouped.items(), key=lambda item: int(item[0]))),
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, indent=2, ensure_ascii=False)
    print(f"Wrote {OUT} with {len(params)} parameters across {len(grouped)} addresses")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
