import csv
import io
import json
import logging
import os
import shutil
import threading
import time
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import BadZipFile

from flask import Flask, jsonify, render_template, request, send_file
from itsdangerous import URLSafeSerializer, BadSignature
from openpyxl import Workbook, load_workbook
from openpyxl.cell import WriteOnlyCell
from plotly.offline import get_plotlyjs

import database as catalog
import grouping_agent
from analysis_service import analyze, die_summary, RULE_VERSION
from engineering_units import conversion, UNITS, ALIASES
from ingest import SAMPLE_PATTERN, file_hash, scan

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 256 * 1024 * 1024
app.json.ensure_ascii = False
signer = None
plot_bundle = None
wake = threading.Event()


def register(path, filename, opts):
    info = scan(path, opts)
    digest = file_hash(path)
    ext = path.suffix.lower()
    archive = catalog.ARCHIVE / (digest + ext)
    if not archive.exists():
        with NamedTemporaryFile(dir=catalog.ARCHIVE, delete=False) as dest:
            tmp = Path(dest.name)
        try:
            shutil.copyfile(path, tmp)
            os.replace(tmp, archive)
        finally:
            tmp.unlink(missing_ok=True)
    if ext == ".xlsx":
        wb = load_workbook(archive, read_only=True)
        try:
            info["sheets"] = wb.sheetnames
        finally:
            wb.close()
    token = catalog.new_id()
    with catalog.session(write=True) as db:
        db.execute("INSERT INTO drafts VALUES(?,?,?,?,?,?)",
                   (token, filename, digest, ext, json.dumps(opts), json.dumps(info, ensure_ascii=False)))
    return {"token":token, **{k:v for k,v in info.items() if k != "devices"}}


def setup(seed=False):
    global signer
    catalog.init()
    key = catalog.HOME / "snapshot.key"
    first_launch = not key.exists()
    if first_launch:
        try:
            with key.open("xb") as f:
                f.write(os.urandom(32))
        except FileExistsError:
            pass
    signer = URLSafeSerializer(key.read_bytes(), salt="analysis-v1")
    if seed and first_launch:
        with catalog.session() as db:
            empty = not db.execute("SELECT 1 FROM runs LIMIT 1").fetchone()
        if empty:
            path = catalog.ROOT / "example_data.csv"
            preview = register(path, path.name, {"template": SAMPLE_PATTERN})
            catalog.submit(preview["token"], dict(project="Example Project",test_type="Example Measurements",postfix=""))
            while catalog.work_one():
                pass


def worker():
    while True:
        try:
            if catalog.work_one():
                continue
        except Exception:
            logging.exception("Import worker")
        wake.wait(2)
        wake.clear()


@app.before_request
def local_origin():
    if request.method in ("POST","DELETE") and request.headers.get("Sec-Fetch-Site") == "cross-site":
        return jsonify(error="Start this action from the workbench."), 403


@app.errorhandler(ValueError)
@app.errorhandler(KeyError)
@app.errorhandler(BadSignature)
@app.errorhandler(BadZipFile)
@app.errorhandler(csv.Error)
def invalid(error):
    return jsonify(error=str(error)), 400


@app.errorhandler(413)
def too_large(error):
    return jsonify(error="The upload exceeds the 256 MB request limit."), 413


@app.get("/")
def index():
    return render_template("index.html", grouping_model=grouping_agent.configured_model(),
                           unit_registry=dict(units=UNITS, aliases=ALIASES))


@app.get("/assets/plotly.js")
def plotly_js():
    global plot_bundle
    if plot_bundle is None:
        plot_bundle = get_plotlyjs()
    return app.response_class(plot_bundle, mimetype="application/javascript",
                              headers={"Cache-Control":"public, max-age=86400"})


@app.get("/api/catalog")
def runs():
    with catalog.session() as db:
        rows = db.execute("""SELECT v.id,r.project,r.test_type,r.lot,r.wafer,r.postfix,r.published,
                             v.version,v.run,d.file,d.options,d.preview,
                             (SELECT MAX(w.version) FROM revisions w WHERE w.run=r.id) AS latest
                             FROM runs r JOIN revisions v ON v.run=r.id JOIN drafts d ON v.id=d.id
                             ORDER BY r.project,r.lot,r.wafer,r.test_type,r.published,v.version""")
        out = []
        for row in rows:
            r = dict(row)
            info = json.loads(r.pop("preview"))
            r.update(n=info["n"], dies=info["dies"], options=json.loads(r["options"]))
            out.append(r)
    return jsonify(out)


@app.post("/api/runs/<run>/rename")
def rename_run(run):
    name = request.get_json().get("name")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("Enter a run name.")
    name = name.strip()
    with catalog.session(write=True) as db:
        row = db.execute("SELECT project,test_type,lot,wafer FROM runs WHERE id=?", (run,)).fetchone()
        if row is None:
            return jsonify(error="This run is no longer available."), 404
        identity = tuple(row[key] for key in ("project", "test_type", "lot", "wafer"))
        if db.execute("""SELECT 1 FROM runs WHERE project=? AND test_type=? AND lot=? AND wafer=?
                         AND id<>? AND COALESCE(NULLIF(postfix,''),'First run')=?""",
                      (*identity, run, name)).fetchone():
            raise ValueError("This wafer already has a run with that name.")
        db.execute("UPDATE runs SET postfix=? WHERE id=?", (name, run))
    return jsonify(postfix=name)


@app.get("/api/parameters/<run>")
def parameters(run):
    with catalog.session() as db:
        rows = db.execute("""SELECT rownum,name,unit,attrs FROM parameters p JOIN revisions v ON p.run=v.id
                             WHERE v.id=? ORDER BY rownum""", (run,))
        return jsonify([{**dict(row),"attrs":json.loads(row["attrs"])} for row in rows])


@app.route("/api/custom-metrics/<revision>", methods=["GET","POST"])
def custom_metrics(revision):
    with catalog.session(write=request.method=="POST") as db:
        if request.method=="GET":
            rows=db.execute("SELECT id,name,unit,members FROM custom_metrics WHERE revision=? ORDER BY name",(revision,))
            return jsonify([dict(id=r["id"],name=r["name"],unit=r["unit"],rows=json.loads(r["members"])) for r in rows])
        return jsonify(id=save_custom_metric(db, revision, request.get_json()))


def save_custom_metric(db, revision, spec, *, reuse=False):
    if not isinstance(spec, dict):
        raise ValueError("Expected a custom metric definition.")
    name = spec.get("name")
    members = spec.get("rows")
    unit = spec.get("unit", "")
    if (not isinstance(name, str) or not name.strip() or len(name.strip()) > 100
            or not isinstance(unit, str) or not isinstance(members, list) or not members
            or any(type(n) is not int for n in members)):
        raise ValueError("Enter a curve name and select valid source metrics.")
    name = name.strip()
    if db.execute("SELECT 1 FROM parameters WHERE run=? AND name=? LIMIT 1", (revision, name)).fetchone():
        raise ValueError(f"A source metric already uses the name {name}.")
    members = list(dict.fromkeys(members))
    found = 0
    for start in range(0, len(members), 500):
        batch = members[start:start+500]
        slots = ",".join("?" for _ in batch)
        for row in db.execute(f"SELECT unit FROM parameters WHERE run=? AND rownum IN ({slots})", (revision, *batch)):
            conversion(row["unit"], unit)
            found += 1
    if found != len(members) or not db.execute("SELECT 1 FROM revisions WHERE id=?", (revision,)).fetchone():
        raise ValueError("A metric or the wafer data revision is no longer available.")
    key = catalog.new_id()
    result = db.execute("""INSERT INTO custom_metrics VALUES(?,?,?,?,?) ON CONFLICT(revision,name) DO NOTHING""",
                        (key, revision, name, unit, json.dumps(members)))
    if result.rowcount:
        return key
    if reuse:
        existing = db.execute("SELECT id,unit,members FROM custom_metrics WHERE revision=? AND name=?",
                              (revision, name)).fetchone()
        if existing and existing["unit"] == unit and set(json.loads(existing["members"])) == set(members):
            return existing["id"]
    raise ValueError(f"A custom metric named {name} already exists. Choose another name.")


@app.post("/api/custom-metrics/<revision>/batch")
def batch_custom_metrics(revision):
    specs = request.get_json()
    if not isinstance(specs, list) or not specs:
        raise ValueError("Select at least one custom metric to save.")
    with catalog.session(write=True) as db:
        ids = [save_custom_metric(db, revision, spec, reuse=True) for spec in specs]
    return jsonify(ids=ids)


@app.post("/api/custom-metrics/<revision>/propose")
def propose_custom_metrics(revision):
    spec = request.get_json()
    if not isinstance(spec, dict):
        raise ValueError("Enter a grouping rule and select source metrics.")
    rule, rows, unit = spec.get("rule"), spec.get("rows"), spec.get("unit")
    if not isinstance(rule, str) or not 1 <= len(rule.strip()) <= 4000:
        raise ValueError("Enter a grouping rule of up to 4000 characters.")
    if (not isinstance(unit, str) or not isinstance(rows, list) or not rows
            or any(type(r) is not int or not 1 <= r <= 2**63-1 for r in rows)
            or len(set(rows)) != len(rows)):
        raise ValueError("Select valid source rows from the current revision.")
    candidates = []
    with catalog.session() as db:
        for start in range(0, len(rows), 500):
            batch = rows[start:start+500]
            slots = ",".join("?" for _ in batch)
            records = db.execute(f"""SELECT rownum,name,attrs,unit FROM parameters
                                     WHERE run=? AND rownum IN ({slots}) ORDER BY rownum""", (revision, *batch))
            for item in records:
                conversion(item["unit"], unit)
                candidates.append(dict(row=item["rownum"], name=item["name"], unit=item["unit"],
                                       attrs=json.loads(item["attrs"])))
    if len(candidates) != len(rows):
        raise ValueError("Source metrics have changed. Reopen P-chart Groups to refresh the selection.")
    try:
        return jsonify(grouping_agent.propose_groups(rule.strip(), candidates))
    except grouping_agent.ModelServiceError as error:
        return jsonify(error=str(error)), 502


@app.post("/api/custom-metrics/<revision>/<key>/delete")
def delete_custom_metric(revision,key):
    with catalog.session(write=True) as db:
        db.execute("DELETE FROM custom_metrics WHERE revision=? AND id=?",(revision,key))
    return jsonify(deleted=True)


def wafer_scope(db, revision, mode):
    if mode not in ("run", "test"):
        raise ValueError("Choose a run or test type.")
    base=db.execute("""SELECT r.project,r.lot,r.wafer,r.test_type,r.postfix,r.id FROM runs r JOIN revisions v ON v.run=r.id
                       WHERE v.id=?""",(revision,)).fetchone()
    if not base:
        raise ValueError("This wafer has been deleted. Refresh the data catalog.")
    identity={key:base[key] for key in ("project","lot","wafer","test_type")}
    where="r.project=? AND r.lot=? AND r.wafer=? AND r.test_type=?"
    args=list(identity.values())
    if mode=="run":
        where+=" AND r.id=?"
        args.append(base["id"])
    rows=list(db.execute("SELECT v.id,v.run FROM revisions v JOIN runs r ON v.run=r.id WHERE "+where+" ORDER BY v.id",args))
    return dict(**identity,mode=mode,postfix=base["postfix"] if mode=="run" else None,
                revisions=[r["id"] for r in rows],runs=sorted({r["run"] for r in rows}))


@app.get("/api/wafer/<revision>/deletion")
def preview_wafer_delete(revision):
    with catalog.session() as db:
        scope=wafer_scope(db,revision,request.args.get("scope","run"))
    return jsonify(**scope,confirmation=signer.dumps(scope,salt="scoped-delete"))


@app.post("/api/wafer/<revision>/delete")
def delete_wafer(revision):
    expected=signer.loads(request.get_json()["confirmation"],salt="scoped-delete")
    with catalog.writer_slot() as held:
        if not held:
            raise ValueError("An import is being published. Confirm the deletion again after the import finishes.")
        with catalog.session(write=True) as db:
            scope=wafer_scope(db,revision,expected["mode"])
            if scope!=expected:
                raise ValueError("The wafer's runs or revisions have changed. Preview the deletion again before confirming.")
            for j in db.execute("""SELECT args,preview FROM jobs JOIN drafts ON jobs.id=drafts.id
                                   WHERE state IN ('queued','processing')"""):
                args,preview=json.loads(j["args"]),json.loads(j["preview"])
                target=(args["project"],preview["lot"] or args.get("lot"),preview["wafer"] or args.get("wafer"),args["test_type"])
                if target==(scope["project"],scope["lot"],scope["wafer"],scope["test_type"]):
                    if scope["mode"]=="test" or args["postfix"]==scope["postfix"]:
                        raise ValueError("This selection has a pending import. Let it finish or cancel it before deleting.")
            deleted=set(scope["revisions"])
            for v in list(db.execute("SELECT id,settings FROM saved_views")):
                settings=json.loads(v["settings"])
                kept=[g for g in settings["groups"] if g["run"] not in deleted]
                if len(kept)==len(settings["groups"]):
                    continue
                if not kept:
                    db.execute("DELETE FROM saved_views WHERE id=?",(v["id"],))
                    continue
                if kept[0] != settings["groups"][0] or sum(bool(g.get("matched")) for g in kept) < 2:
                    for g in kept:
                        for flag in ("matched", "linked", "verification"):
                            g.pop(flag, None)
                settings["groups"]=kept
                for field in ("subset","ids","hidden"):
                    if settings.get(field) is not None:
                        settings[field]=[rid for rid in settings[field] if rid.split(":",1)[0] not in deleted]
                db.execute("UPDATE saved_views SET settings=? WHERE id=?",(json.dumps(settings),v["id"]))
            for rev in deleted:
                db.execute("DELETE FROM parameters WHERE run=?",(rev,))
                db.execute("DELETE FROM revisions WHERE id=?",(rev,))
                db.execute("DELETE FROM jobs WHERE id=?",(rev,))
            for run in scope["runs"]:
                db.execute("DELETE FROM runs WHERE id=?",(run,))
            for rev in deleted:
                db.execute("DELETE FROM drafts WHERE id=?",(rev,))
    return jsonify(deleted=True)


@app.post("/api/preview")
def preview():
    opts = json.loads(request.form.get("options", "{}"))
    upload = request.files.get("file")
    if not upload or not upload.filename:
        raise ValueError("Choose a CSV or XLSX file.")
    filename = upload.filename.replace("\\","/").split("/")[-1]
    ext = Path(filename).suffix.lower()
    if ext not in (".csv", ".xlsx"):
        raise ValueError("Choose a file with a .csv or .xlsx extension.")
    with NamedTemporaryFile(suffix=ext, dir=catalog.HOME, delete=False) as dest:
        tmp = Path(dest.name)
    try:
        upload.save(tmp)
        return jsonify(register(tmp, filename, opts))
    finally:
        tmp.unlink(missing_ok=True)


@app.post("/api/submit")
def submit():
    form = request.get_json()
    args = {k:str(form.get(k,"")).strip() for k in ("project","test_type","lot","wafer","postfix")}
    args["revise"] = form.get("revise") is True
    if not args["project"] or not args["test_type"]:
        raise ValueError("Enter a project and select a test type.")
    result = catalog.submit(form["token"], args)
    wake.set()
    return jsonify(result)


@app.get("/api/jobs/<token>")
def get_job(token):
    return jsonify(catalog.job_info(token))


@app.post("/api/jobs/<token>/cancel")
def cancel_job(token):
    return jsonify(catalog.cancel(token))


@app.post("/api/analyze")
def analysis():
    settings = request.get_json()
    groups = analyze(settings)
    return jsonify(groups=groups, dies=die_summary(groups), snapshot=signer.dumps(settings))


@app.route("/api/views", methods=["GET","POST"])
def views():
    owner = request.cookies.get("silicon_view_owner")
    if not owner or len(owner) != 32:
        owner = catalog.new_id()
    if request.method == "POST":
        view = request.get_json()
        if not str(view["name"]).strip() or len(view["name"]) > 100:
            raise ValueError("Enter a view name of 1 to 100 characters.")
        analyze(view)
        with catalog.session(write=True) as db:
            db.execute("INSERT INTO saved_views VALUES(?,?,?,?)",
                       (catalog.new_id(),owner,json.dumps(view,ensure_ascii=False),time.time()))
        response = jsonify(saved=True)
    else:
        with catalog.session() as db:
            rows = db.execute("SELECT id,created,settings FROM saved_views WHERE owner=? ORDER BY created DESC", (owner,))
            if request.args.get("entries") == "1":
                response = jsonify([dict(id=r["id"], created=r["created"], settings=json.loads(r["settings"])) for r in rows])
            else:
                response = jsonify([json.loads(r["settings"]) for r in rows])
    response.set_cookie("silicon_view_owner",owner,httponly=True,samesite="Strict",max_age=365*86400)
    return response


@app.delete("/api/views/<view_id>")
def delete_view(view_id):
    with catalog.session(write=True) as db:
        db.execute("DELETE FROM saved_views WHERE owner=? AND id=?",
                   (request.cookies.get("silicon_view_owner"),view_id))
    return "", 204


@app.post("/api/export")
def export():
    form = request.get_json()
    settings = signer.loads(form["snapshot"])
    groups = analyze(settings)
    selection = set(form["ids"]) if form.get("ids") is not None else None
    group_selection = {k:set(v) for k,v in form.get("group_ids",{}).items()}
    rows = []
    extra = set()
    scope = form.get("scope", "selected" if selection is not None or "group_ids" in form else "all")
    if scope not in ("all", "selected", "displayed", "filtered", "failed", "hidden", "details", "die"):
        raise ValueError("Invalid export scope.")
    if scope in ("selected", "hidden", "displayed", "filtered", "details", "die") and not (
            selection is not None or "group_ids" in form):
        raise ValueError("Explicit record IDs are required for this export scope.")
    for g in groups:
        selected = group_selection.get(str(g["group"]), set()) if "group_ids" in form else selection
        die_index = {(d["x"], d["y"]): d for d in g["dies"]}
        for member in g["members"].values():
            extra.update(member["attrs"])
        for p in g["points"]:
            if scope == "failed" and p["status"] != "Fail":
                continue
            if scope == "displayed" and "rank" not in p:
                continue
            if selected is not None and p["record_id"] not in selected:
                continue
            member = g["members"][p["rownum"]]
            attrs = member["attrs"]
            common = g["common"]
            die = die_index.get((p["die_x"], p["die_y"]), {})
            rows.append({**attrs, **common, **p, "raw_parameter":member["name"],
                         "group_die_status":die.get("status", "Unmapped"),
                         "group_die_reason":die.get("reason", "Missing coordinates"),
                         "group_id":g["group"]+1, "curve":common.get("curve", ""),
                         "group_name":common.get("curve",common["raw_parameter"]),
                         "original_unit":member["original_unit"], "source_unit":member["unit"],
                         "export_scope":scope, "rule_version":RULE_VERSION,
                         "comparison":settings["groups"][g["group"]].get("verification",""),
                         "rank_basis":"failed" if settings.get("rerank") else "valid",
                         "subset_active":settings.get("subset") is not None,
                         "metric":attrs.get("metric",member["name"]), "result_kind":attrs.get("kind","")})
    fields = ("group_id group_name curve project test_type lot_id wafer_id run_postfix run_id revision_id "
              "raw_parameter metric result_kind unit low_limit high_limit source_file source_sheet source_cell "
              "rownum record_id pid die_x die_y site sbin hbin value raw original_unit source_unit quality "
              "status reason group_die_status group_die_reason margin rank probability comparison rank_basis subset_active export_scope rule_version").split()
    fields += sorted(extra - set(fields) - {"_original_unit"})
    buf = io.BytesIO()
    fmt = form.get("format", "csv")
    if fmt == "xlsx":
        wb = Workbook(write_only=True)
        ws = wb.create_sheet("Measurements")
        ws.append(fields)
        for row in rows:
            cells = []
            for key in fields:
                value = row.get(key)
                if key in ("value","low_limit","high_limit","margin") and value not in (None,""):
                    value = float(value)
                cell = WriteOnlyCell(ws, value=value)
                if isinstance(value,str):
                    cell.data_type = "s"
                cells.append(cell)
            ws.append(cells)
        meta = wb.create_sheet("Analysis")
        meta.append(["group","revision_id","parameter","unit","low_limit","high_limit","scope","rule_version","rank_basis"])
        for g in groups:
            c = g["common"]
            values = [g["group"]+1,c["revision_id"],c.get("curve",c["raw_parameter"]),c["unit"],c["low_limit"],c["high_limit"],
                      scope,RULE_VERSION,"failed" if settings.get("rerank") else "valid"]
            cells = [WriteOnlyCell(meta,value=v) for v in values]
            for cell in cells:
                if isinstance(cell.value,str):
                    cell.data_type = "s"
            meta.append(cells)
        wb.save(buf)
    elif fmt == "csv":
        wrapper = io.TextIOWrapper(buf, encoding="utf-8-sig", newline="")
        writer = csv.DictWriter(wrapper, fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
        wrapper.flush()
        wrapper.detach()
    else:
        raise ValueError("Choose CSV or XLSX for export.")
    buf.seek(0)
    return send_file(buf, as_attachment=True, download_name="silicon-measurements."+fmt)


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Silicon Analyzer")
    parser.add_argument("--host", default="0.0.0.0", help="Address to listen on (default: all IPv4 interfaces)")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--empty", action="store_true", help="Start without importing the example into a new catalog")
    cli = parser.parse_args()
    setup(seed=not cli.empty)
    threading.Thread(target=worker, daemon=True).start()
    app.run(host=cli.host, port=cli.port, threaded=True, use_reloader=False)
