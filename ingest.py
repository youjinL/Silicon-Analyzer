"""Read instrument wide tables while retaining source cell coordinates."""
import csv
import hashlib
import json
import re
from collections import Counter
from contextlib import contextmanager
from decimal import Decimal, InvalidOperation
from pathlib import Path

from openpyxl import load_workbook

from engineering_units import UNITS

META = {"SBIN", "HBIN", "DIE_X", "DIE_Y", "SITE", "TIME", "TOTAL_TESTS", "LOT_ID", "WAFER_ID"}
STANDARD = {"parameter", "tests#", "unit", "highl", "lowl"}
SAMPLE_PATTERN = "{function}_{vt}_{drive}_{height}_{voltage}_{kind}"
ATTRS = {"metric", "design", "cell", "function", "vt", "drive", "height", "voltage",
         "kind", "actual_speed", "temperature", "pin", "bias", "pattern", "mode"}
ALIASES = {"cell name": "cell", "cell_name": "cell", "vt type": "vt", "cell driving": "drive",
           "cell height": "height", "result_kind": "kind", "ate_speed": "actual_speed"}


def decimal_value(value):
    try:
        d = Decimal(str(value).strip())
        if d.is_finite() and (not d or -300 <= d.adjusted() <= 300):
            return d
    except (ValueError, InvalidOperation):
        pass
    return None


def file_hash(path):
    with path.open("rb") as src:
        return hashlib.file_digest(src, "sha256").hexdigest()


def string(value):
    return "" if value is None else str(value).strip()


def pattern_for(template):
    if not template:
        return None
    parts = re.split(r"(\{\w+\})", template)
    seen = set()
    tokens = []
    for part in parts:
        if part.startswith("{"):
            field = part[1:-1]
            if field not in ATTRS or field in seen:
                raise ValueError("The naming template has an unknown or repeated field at " + part)
            seen.add(field)
            tokens.append("(?P<" + field + ">[^_]+)")
        else:
            tokens.append(re.escape(part))
    if not seen:
        raise ValueError("Include at least one {field} in the naming template.")
    return re.compile("".join(tokens))


@contextmanager
def records(path, options):
    skip = int(options.get("header", 1))
    if skip < 1:
        raise ValueError("Enter a header row number of 1 or greater.")
    if path.suffix.lower() == ".xlsx":
        wb = load_workbook(path, read_only=True, data_only=True)
        try:
            sheet = options.get("sheet") or wb.sheetnames[0]
            if sheet not in wb.sheetnames:
                raise ValueError("Worksheet not found.")
            yield wb[sheet].iter_rows(min_row=skip, values_only=True), sheet
        finally:
            wb.close()
    else:
        sep = options.get("delimiter", ",")
        if sep not in (",", "\t", ";"):
            raise ValueError("Invalid delimiter.")
        encoding = options.get("encoding", "utf-8-sig")
        if encoding not in ("utf-8-sig", "gb18030", "utf-16"):
            raise ValueError("Invalid file encoding.")
        with path.open(encoding=encoding, newline="") as src:
            reader = csv.reader(src, delimiter=sep, strict=True)
            for _ in range(skip - 1):
                next(reader, None)
            yield reader, ""


def scan(path: Path, options, consume=None):
    """One pass. Sink a parameter row only into a staging transaction."""
    with records(path, options) as (reader, sheet):
        headers = [string(v) for v in next(reader, [])]
        keys = [v.casefold() for v in headers]
        name_key = options.get("name_column", "Parameter").strip().casefold()
        if keys.count(name_key) != 1:
            raise ValueError("Select a unique metric name column. Headers found are " + ", ".join(headers[:8]))
        name_col = keys.index(name_key)
        pids = [i for i, h in enumerate(headers) if re.fullmatch(r"PID[-_ ]?\d+", h, re.I)]
        if not pids or len({keys[i] for i in pids}) != len(pids):
            raise ValueError("The file must contain uniquely named PID columns, such as PID-1 and PID-2.")
        unit_col = keys.index("unit") if "unit" in keys else None
        pattern = pattern_for(options.get("template", "").strip())
        mapping = options.get("columns", {})
        overrides = options.get("overrides", {})
        if not isinstance(mapping,dict) or any(k not in headers or v not in ATTRS for k,v in mapping.items()):
            raise ValueError("Map existing column headers to valid attribute fields.")
        if not isinstance(overrides,dict) or any(not isinstance(v,dict) or
            any(k not in ATTRS or not isinstance(val,str) for k,val in v.items()) for v in overrides.values()):
            raise ValueError("Map each metric name or #row number to a JSON object of attributes.")
        unit_map = options.get("unit_map", {})
        if not isinstance(unit_map, dict) or any(not isinstance(v, str) or v not in UNITS for v in unit_map.values()):
            raise ValueError("Map source units to supported symbols such as V or mV.")
        names, units = Counter(), Counter()
        unused = set(overrides)
        attr_cols = {i: mapping.get(headers[i], ALIASES.get(k, k)) for i, k in enumerate(keys)
                     if k and i != name_col and i not in pids and k not in STANDARD}
        reserved = {i: k for i, k in enumerate(keys) if k in {"tests#", "highl", "lowl"}}
        meta, samples, examples = {}, [], []
        quality = Counter(valid=0, missing=0, invalid=0)
        total = matched = conflicts = 0
        for row_no, row in enumerate(reader, int(options.get("header", 1)) + 1):
            if not any(v is not None and v != "" for v in row):
                continue
            if len(row) > len(headers) or (path.suffix != ".xlsx" and len(row) != len(headers)):
                raise ValueError(f"Row {row_no} has {len(row)} columns. The header has {len(headers)}.")
            values = [string(v) for v in row] + [""] * (len(headers) - len(row))
            name = values[name_col]
            if not name:
                raise ValueError(f"Row {row_no} is missing a metric name.")
            data = [values[i] for i in pids]
            if name.upper() in META:
                if name.upper() in meta:
                    raise ValueError(f"Row {row_no} duplicates the metadata field {name}.")
                meta[name.upper()] = data
                continue
            total += 1
            attrs = {}
            match = pattern.fullmatch(name) if pattern else None
            if match:
                attrs.update(match.groupdict())
                matched += 1
            for i, field in attr_cols.items():
                if values[i]:
                    if field in attrs and attrs[field] != values[i]:
                        conflicts += 1
                    attrs[field] = values[i]
            for key in (name, f"#{row_no}"):
                if key in overrides:
                    unused.discard(key)
                    attrs.update(overrides[key])
            attrs.update({k: values[i] for i, k in reserved.items() if values[i]})
            for j, value in enumerate(data):
                status = "missing" if not value else "invalid" if decimal_value(value) is None else "valid"
                quality[status] += 1
                if status == "invalid" and len(examples) < 10:
                    examples.append(f"{row_no} / {headers[pids[j]]} = {value[:40]}")
            unit = values[unit_col] if unit_col is not None else ""
            names[name] += 1
            units[unit] += 1
            # Reserve provenance for the importer even if a source column has this name.
            attrs.pop("_original_unit", None)
            if unit in unit_map:
                attrs["_original_unit"] = unit
                unit = unit_map[unit]
            if len(samples) < 4:
                samples.append(dict(name=name, row=row_no, unit=unit, attrs=attrs))
            if consume:
                consume(row_no, name, unit, json.dumps(attrs, ensure_ascii=False), json.dumps(data))
        if not total:
            raise ValueError("The file contains no measurement data.")
        if unused:
            raise ValueError("No metric or source row matches the overrides for " + ", ".join(sorted(unused)[:5]))
        ids = {}
        for field, opt in (("LOT_ID", "lot"), ("WAFER_ID", "wafer")):
            unique = {v for v in meta.get(field, []) if v}
            if len(unique) > 1:
                raise ValueError(field + " has multiple IDs. Split the file by wafer.")
            given = string(options.get(opt))
            if given and unique and given not in unique:
                raise ValueError(field + " does not match the ID entered for this import.")
            ids[opt] = next(iter(unique), given)
        devices = []
        for j, i in enumerate(pids):
            dev = {field.lower(): data[j] for field, data in meta.items()}
            for field in ("die_x", "die_y"):
                v = dev.get(field)
                if v:
                    d = decimal_value(v)
                    if d is None or d != d.to_integral_value():
                        raise ValueError(f"{headers[i]} has an invalid {field} coordinate ({v}).")
                    dev[field] = int(d)
                else:
                    dev[field] = None
            devices.append(dict(dev, pid=headers[i], col=i + 1))
        return dict(**ids, sheet=sheet, n=total, dies=len(devices), devices=devices,
                    quality=quality, duplicate_names=sum(c > 1 for c in names.values()),
                    units=units, samples=samples, issues=examples, matched=matched,
                    conflicts=conflicts, fields=list(attr_cols.values()))
