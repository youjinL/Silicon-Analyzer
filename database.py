"""Shared catalog, import queue, and immutable runs."""
import json
import os
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

from ingest import scan

ROOT = Path(__file__).resolve().parent
HOME = Path(os.getenv("SILICON_DATA_DIR", ROOT / "instance")).resolve()
ARCHIVE = Path(os.getenv("SILICON_ARCHIVE", HOME / "archive")).resolve()
PG = os.getenv("SILICON_DATABASE_URL", "")


class Session:
    def __init__(self, conn):
        self.conn = conn

    def execute(self, sql, args=()):
        return self.conn.execute(sql.replace("?", "%s") if PG else sql, args)


@contextmanager
def session(write=False):
    if PG:
        import psycopg
        from psycopg.rows import dict_row
        conn = psycopg.connect(PG, row_factory=dict_row)
    else:
        conn = sqlite3.connect(HOME / "catalog.sqlite", timeout=90)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=on")
    try:
        if write and not PG:
            conn.execute("BEGIN IMMEDIATE")
        yield Session(conn)
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()


def init():
    if (HOME / "incomplete").exists():
        raise ValueError("This directory contains an incomplete backup. Select a verified backup.")
    HOME.mkdir(parents=True, exist_ok=True)
    ARCHIVE.mkdir(parents=True, exist_ok=True)
    with session() as db:
        if not PG:
            db.execute("PRAGMA journal_mode=WAL")
        for sql in (
            """CREATE TABLE IF NOT EXISTS drafts (
               id TEXT PRIMARY KEY, file TEXT NOT NULL, hash TEXT NOT NULL, ext TEXT NOT NULL,
               options TEXT NOT NULL, preview TEXT NOT NULL)""",
            """CREATE TABLE IF NOT EXISTS jobs (
               id TEXT PRIMARY KEY REFERENCES drafts(id), args TEXT NOT NULL, state TEXT NOT NULL,
               error TEXT NOT NULL DEFAULT '', submitted DOUBLE PRECISION NOT NULL)""",
            """CREATE TABLE IF NOT EXISTS runs (
               id TEXT PRIMARY KEY REFERENCES drafts(id), project TEXT NOT NULL, test_type TEXT NOT NULL,
               lot TEXT NOT NULL, wafer TEXT NOT NULL, postfix TEXT NOT NULL, published DOUBLE PRECISION NOT NULL,
               UNIQUE(project,test_type,lot,wafer,postfix))""",
            """CREATE TABLE IF NOT EXISTS parameters (
               run TEXT NOT NULL, rownum INTEGER NOT NULL, name TEXT NOT NULL, unit TEXT NOT NULL,
               attrs TEXT NOT NULL, readings TEXT NOT NULL, PRIMARY KEY(run,rownum))""",
            """CREATE TABLE IF NOT EXISTS revisions (
               id TEXT PRIMARY KEY REFERENCES drafts(id), run TEXT NOT NULL REFERENCES runs(id),
               version INTEGER NOT NULL, UNIQUE(run,version))""",
            """CREATE TABLE IF NOT EXISTS saved_views (
               id TEXT PRIMARY KEY, owner TEXT NOT NULL, settings TEXT NOT NULL, created DOUBLE PRECISION NOT NULL)""",
            """CREATE TABLE IF NOT EXISTS custom_metrics (
               id TEXT PRIMARY KEY, revision TEXT NOT NULL REFERENCES revisions(id) ON DELETE CASCADE,
               name TEXT NOT NULL, unit TEXT NOT NULL, members TEXT NOT NULL, UNIQUE(revision,name))""",
        ):
            db.execute(sql)
        db.execute("""INSERT INTO revisions SELECT id,id,1 FROM runs WHERE 1=1
                      ON CONFLICT(id) DO NOTHING""")
        # Update persisted status codes from the Chinese interface.
        legacy_states = (
            ("\u6392\u961f", "queued"),
            ("\u89e3\u6790\u4e2d", "processing"),
            ("\u5b8c\u6210", "completed"),
            ("\u5931\u8d25", "failed"),
            ("\u5df2\u53d6\u6d88", "canceled"),
        )
        for legacy, state in legacy_states:
            db.execute("UPDATE jobs SET state=? WHERE state=?", (state, legacy))


def new_id():
    return uuid.uuid4().hex


def job_info(job):
    with session() as db:
        row = db.execute("SELECT id,state,error FROM jobs WHERE id=?", (job,)).fetchone()
        if not row:
            raise ValueError("Import job not found.")
        return dict(row)


def submit(token, args):
    encoded = json.dumps(args, ensure_ascii=False, sort_keys=True)
    with session(write=True) as db:
        draft = db.execute("SELECT preview FROM drafts WHERE id=?", (token,)).fetchone()
        if not draft:
            raise ValueError("The preview has expired. Upload the file again.")
        db.execute("""INSERT INTO jobs(id,args,state,submitted) VALUES(?,?,'queued',?)
                      ON CONFLICT(id) DO NOTHING""", (token, encoded, time.time()))
        previous = db.execute("SELECT state,args FROM jobs WHERE id=?", (token,)).fetchone()
        if previous["state"] in ("failed","canceled"):
            db.execute("UPDATE jobs SET args=?,state='queued',error='' WHERE id=?", (encoded, token))
        elif previous["args"] != encoded:
            raise ValueError("This preview has already been submitted. Preview the file again to add a new run.")
    return job_info(token)


@contextmanager
def writer_slot():
    if PG:
        with session() as db:
            yield db.execute("SELECT pg_try_advisory_xact_lock(6128719) AS held").fetchone()["held"]
    else:
        # A separate local lock file lets other sessions enqueue and cancel while an import runs.
        lock = sqlite3.connect(HOME / "queue-lock.sqlite", timeout=0)
        try:
            try:
                lock.execute("BEGIN IMMEDIATE")
            except sqlite3.OperationalError:
                yield False
                return
            yield True
        finally:
            lock.close()


def cancel(token):
    with session(write=True) as db:
        db.execute("UPDATE jobs SET state='canceled' WHERE id=? AND state IN ('queued','processing')", (token,))
    return job_info(token)


def work_one():
    with writer_slot() as held:
        if not held:
            return False
        with session(write=True) as db:
            row = db.execute("""SELECT j.id,j.args,d.hash,d.ext,d.options FROM jobs j JOIN drafts d ON d.id=j.id
                                WHERE j.state IN ('queued','processing') ORDER BY j.submitted,j.id LIMIT 1""").fetchone()
            if not row:
                return False
            token = row["id"]
            db.execute("DELETE FROM parameters WHERE run=?", (token,))
            db.execute("UPDATE jobs SET state='processing' WHERE id=?", (token,))
        args = json.loads(row["args"])
        batch = []

        def flush():
            with session(write=True) as db:
                if db.execute("SELECT state FROM jobs WHERE id=?"+(" FOR UPDATE" if PG else ""), (token,)).fetchone()["state"] == "canceled":
                    raise ValueError("The import was canceled.")
                for item in batch:
                    db.execute("INSERT INTO parameters VALUES(?,?,?,?,?,?)", item)
                batch.clear()

        def stage(n, name, unit, attrs, values):
            batch.append((token,n,name,unit,attrs,values))
            if len(batch) >= 128:
                flush()

        try:
            info = scan(ARCHIVE / (row["hash"] + row["ext"]), json.loads(row["options"]) | args, stage)
            flush()
            if not info["lot"] or not info["wafer"]:
                raise ValueError("Enter LOT_ID and WAFER_ID.")
            identity = (args["project"], args["test_type"], info["lot"], info["wafer"])
            suffix = args["postfix"]
            with session(write=True) as db:
                if db.execute("SELECT state FROM jobs WHERE id=?", (token,)).fetchone()["state"] == "canceled":
                    raise ValueError("The import was canceled.")
                existing = {r["postfix"]:r["id"] for r in db.execute(
                    "SELECT id,postfix FROM runs WHERE project=? AND test_type=? AND lot=? AND wafer=?", identity)}
                if args.get("revise"):
                    run = existing.get(suffix)
                    if not run:
                        raise ValueError("Select an existing run to revise.")
                    v = db.execute("SELECT MAX(version) AS n FROM revisions WHERE run=?", (run,)).fetchone()["n"]+1
                else:
                    if suffix in existing:
                        raise ValueError("This run already exists. Enter a unique suffix for the new run.")
                    if not existing and suffix:
                        raise ValueError("Leave the run suffix blank for the first run.")
                    run, v = token, 1
                    db.execute("INSERT INTO runs VALUES(?,?,?,?,?,?,?)", (run,*identity,suffix,time.time()))
                db.execute("INSERT INTO revisions VALUES(?,?,?)", (token,run,v))
                db.execute("UPDATE jobs SET state='completed' WHERE id=?", (token,))
        except Exception as exc:
            with session(write=True) as db:
                db.execute("DELETE FROM parameters WHERE run=?", (token,))
                db.execute("UPDATE jobs SET state='failed',error=? WHERE id=? AND state!='canceled'", (str(exc),token))
        return True
