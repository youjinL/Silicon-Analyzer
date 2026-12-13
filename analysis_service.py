import json
from collections import Counter, defaultdict
from decimal import Decimal
from statistics import NormalDist, median

from openpyxl.utils import get_column_letter

from database import session
from engineering_units import canonical, conversion, convert_value, UNITS
from ingest import decimal_value

NORMAL = NormalDist()
RULE_VERSION = "2"


def scale_unit(source, target):
    """Compatibility helper for existing callers expecting a multiplicative scale."""
    factor, offset = conversion(source, target)
    if offset:
        raise ValueError("Temperature conversion requires an offset. Use convert_value.")
    return factor


def limit(raw):
    if raw is None or raw == "":
        return None
    d = decimal_value(raw)
    if d is None:
        raise ValueError("Enter a finite number for the limit.")
    return d


def analyze(settings):
    groups = settings.get("groups", [])
    if not 1 <= len(groups) <= 20:
        raise ValueError("Select 1 to 20 metrics.")
    output = []
    subset = set(settings["subset"]) if settings.get("subset") is not None else None
    with session() as db:
        for num, group in enumerate(groups):
            output.append(analyze_group(db, num, group, subset, settings.get("rerank")))
    linked = []
    for group, result in zip(groups, output):
        if group.get("linked") or group.get("matched"):
            if group.get("verification") != "Engineer verified" or not group.get("matched"):
                raise ValueError("Verify comparison conditions before sharing limits or axes.")
            unit = result["common"]["unit"]
            if canonical(unit) not in UNITS:
                raise ValueError("Map the source unit before linking comparison groups.")
            transform = conversion(unit, output[0]["common"]["unit"])
            if group.get("linked"):
                linked.append(tuple(convert_value(v, transform) if v is not None else None
                                    for v in (limit(group.get("low")), limit(group.get("high")))))
    if len(set(linked)) > 1:
        raise ValueError("Synchronized limits must be equivalent in the same unit.")
    return output


def analyze_group(db, num, group, subset, fail_only):
    revision = group["run"]
    row = db.execute("""SELECT r.*,d.preview,d.file FROM revisions v JOIN runs r ON v.run=r.id
                        JOIN drafts d ON d.id=v.id WHERE v.id=?""", (revision,)).fetchone()
    if not row:
        raise ValueError("The selected run no longer exists.")
    rows = group["rows"] if "rows" in group else [int(group["row"])]
    if not isinstance(rows, list) or not rows or any(type(n) is not int for n in rows):
        raise ValueError("Select at least one valid metric for each curve.")
    rows = list(dict.fromkeys(rows))
    info = json.loads(row["preview"])
    low, high = limit(group.get("low")), limit(group.get("high"))
    if low is not None and high is not None and low > high:
        raise ValueError("The lower limit must be at or below the upper limit.")
    points, members = [], {}
    unit = group.get("unit")
    for start in range(0, len(rows), 500):
        batch = rows[start:start+500]
        placeholders = ",".join("?" for _ in batch)
        params = db.execute(f"""SELECT rownum,name,unit,attrs,readings FROM parameters
                                WHERE run=? AND rownum IN ({placeholders}) ORDER BY rownum""", (revision,*batch))
        for param in params:
            n = param["rownum"]
            attrs = json.loads(param["attrs"])
            members[n] = dict(name=param["name"], attrs=attrs, unit=param["unit"],
                              original_unit=attrs.get("_original_unit", param["unit"]))
            if unit is None:
                unit = param["unit"]
            transform = conversion(param["unit"], unit)
            for dev, raw in zip(info["devices"], json.loads(param["readings"]), strict=True):
                rid = f"{revision}:{n}:{dev['col']}"
                if subset is not None and rid not in subset:
                    continue
                value = decimal_value(raw)
                status = "Unknown"
                quality = "Valid" if value is not None else "Missing" if not raw else "Invalid"
                reason = "Blank reading" if not raw else "Invalid numeric reading"
                margin = None
                if value is not None:
                    value = convert_value(value, transform)
                    if value and abs(value.adjusted()) > 307:
                        raise ValueError("Value outside the display range. Choose another unit.")
                    reason = "No limits set"
                    if low is not None or high is not None:
                        reason = ""
                        margin = str(min(x for x in (value-low if low is not None else None,
                                                    high-value if high is not None else None) if x is not None))
                        fail = (low is not None and value < low) or (high is not None and value > high)
                        status = "Fail" if fail else "Pass"
                points.append(dict(record_id=rid, rownum=n, pid=dev["pid"], die_x=dev["die_x"], die_y=dev["die_y"],
                                   quality=quality, reason=reason, margin=margin,
                                   site=dev.get("site",""), sbin=dev.get("sbin",""), hbin=dev.get("hbin",""),
                                   raw=raw, value=str(value) if value is not None else None, status=status,
                                   source_cell=f"{get_column_letter(dev['col'])}{n}"))
    if len(members) != len(rows):
        raise ValueError("The curve includes metrics outside the current run.")
    ranked = sorted((p for p in points if p["value"] is not None and (not fail_only or p["status"]=="Fail")),
                    key=lambda p: (Decimal(p["value"]), p["record_id"]))
    for rank, p in enumerate(ranked, 1):
        probability = (rank - .5) / len(ranked)
        p.update(rank=rank, probability=probability, z=NORMAL.inv_cdf(probability))
    vals = [float(p["value"]) for p in points if p["value"] is not None]
    first = members[rows[0]]
    attrs = first["attrs"]
    common = dict(project=row["project"],test_type=row["test_type"],lot_id=row["lot"],wafer_id=row["wafer"],
                  run_postfix=row["postfix"],run_id=row["id"],revision_id=revision,raw_parameter=first["name"],
                  metric=attrs.get("metric",first["name"]),result_kind=attrs.get("kind",""),
                  unit=unit,low_limit=group.get("low",""),high_limit=group.get("high",""),
                  source_file=row["file"],source_sheet=info["sheet"])
    if "rows" in group:
        common["curve"] = str(group.get("curve") or first["name"])
    result = dict(group=num, common=common, attrs=attrs, members=members, points=points,
                  counts=Counter(p["status"] for p in points),
                  stats=dict(min=min(vals),max=max(vals),median=median(vals)) if vals else {})
    result["dies"] = die_summary([result])
    return result


def die_summary(groups):
    """Require every (group, member row) even for a selected subset; fail dominates."""
    by_run = defaultdict(list)
    for group in groups:
        by_run[group["common"]["revision_id"]].append(group)
    summary = []
    for run, subset in by_run.items():
        expected = sum(len(g["members"]) for g in subset)
        dies = defaultdict(list)
        for g in subset:
            for p in g["points"]:
                if p["die_x"] is not None and p["die_y"] is not None:
                    dies[p["die_x"], p["die_y"]].append((g["group"], p))
        for (x, y), hits in dies.items():
            present = len({(index, p["rownum"]) for index, p in hits})
            reasons = sorted({p["reason"] for _, p in hits if p["reason"]})
            if present < expected:
                reasons.append(f"Missing {expected-present} of {expected} required members")
            failed = sum(p["status"] == "Fail" for _, p in hits)
            status = "Fail" if failed else "Unknown" if reasons else "Pass"
            summary.append(dict(run=run, x=x, y=y, status=status, reason=" · ".join(reasons),
                                present=present, expected=expected, failed=failed,
                                ids=list(dict.fromkeys(p["record_id"] for _, p in hits))))
    return summary
