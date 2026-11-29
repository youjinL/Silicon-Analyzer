import json
from collections import Counter, defaultdict
from decimal import Decimal, localcontext
from statistics import NormalDist, median

from openpyxl.utils import get_column_letter

from database import session
from ingest import decimal_value

FREQ = {"hz": 1, "khz": 1000, "mhz": 1000000, "ghz": 1000000000}
NORMAL = NormalDist()


def scale_unit(source, target):
    if source.casefold() == target.casefold():
        return Decimal(1)
    if source.casefold() in FREQ and target.casefold() in FREQ:
        return Decimal(FREQ[source.casefold()]) / FREQ[target.casefold()]
    raise ValueError("These units cannot be converted.")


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
            members[n] = dict(name=param["name"], attrs=attrs, unit=param["unit"])
            if unit is None:
                unit = param["unit"]
            factor = scale_unit(param["unit"], unit)
            for dev, raw in zip(info["devices"], json.loads(param["readings"]), strict=True):
                rid = f"{revision}:{n}:{dev['col']}"
                if subset is not None and rid not in subset:
                    continue
                value = decimal_value(raw)
                status = "Unknown"
                if value is not None:
                    with localcontext() as ctx:
                        ctx.prec = max(32, len(value.as_tuple().digits) + 12)
                        value *= factor
                    if low is not None or high is not None:
                        fail = (low is not None and value < low) or (high is not None and value > high)
                        status = "Fail" if fail else "Pass"
                points.append(dict(record_id=rid, rownum=n, pid=dev["pid"], die_x=dev["die_x"], die_y=dev["die_y"],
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
    return dict(group=num, common=common, attrs=attrs, members=members, points=points,
                counts=Counter(p["status"] for p in points),
                stats=dict(min=min(vals),max=max(vals),median=median(vals)) if vals else {})


def die_summary(groups):
    """Summarize selected parameters within each run without merging equal coordinates across wafers."""
    by_run = defaultdict(list)
    for group in groups:
        by_run[group["common"]["revision_id"]].append(group)
    summary = []
    for run, subset in by_run.items():
        dies = defaultdict(lambda: defaultdict(list))
        for g in subset:
            for p in g["points"]:
                if p["die_x"] is not None and p["die_y"] is not None:
                    dies[p["die_x"],p["die_y"]][g["group"]].append(p)
        for (x,y), by_group in dies.items():
            hits = [p for items in by_group.values() for p in items]
            status = "Fail" if any(p["status"] == "Fail" for p in hits) else "Unknown"
            if len(by_group) == len(subset) and all(p["status"] == "Pass" for p in hits):
                status = "Pass"
            summary.append(dict(run=run,x=x,y=y,status=status,ids=[p["record_id"] for p in hits]))
    return summary
