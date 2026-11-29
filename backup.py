"""Copy a consistent local catalog and its immutable sources into a new backup directory."""
import argparse
import shutil
import sqlite3
from pathlib import Path

import database as db
from ingest import file_hash


def backup(target):
    target = Path(target).resolve()
    if db.PG:
        raise ValueError("This command requires a local SQLite database.")
    if not (db.HOME / "catalog.sqlite").is_file():
        raise ValueError("Source database not found.")
    if target.exists():
        raise ValueError("Choose a new backup directory to avoid overwriting existing data.")
    target.mkdir(parents=True)
    marker = target / "incomplete"
    marker.touch()
    dest = sqlite3.connect(target / "catalog.sqlite")
    src = sqlite3.connect(db.HOME / "catalog.sqlite")
    try:
        src.backup(dest)
        archive = target / "archive"
        archive.mkdir()
        for digest, ext in dest.execute("SELECT DISTINCT hash,ext FROM drafts"):
            name = digest + ext
            shutil.copyfile(db.ARCHIVE / name, archive / name)
            if file_hash(archive / name) != digest:
                raise ValueError("Source file checksum mismatch for " + name)
        if dest.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise ValueError("The database failed its integrity check.")
        shutil.copyfile(db.HOME / "snapshot.key", target / "snapshot.key")
        marker.unlink()
    finally:
        dest.close()
        src.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("destination", type=Path)
    backup(parser.parse_args().destination)
