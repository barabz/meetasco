"""
Database backup and restore (no extra tools needed).

A backup is one gzip-compressed JSON file with every table in the `public` schema:
    {"meta": {...}, "tables": {"users": {"columns": [...], "rows": [[...], ...]}, ...}}

Used by the sysadmin Backups page and by the command-line scripts backup_db.py / restore_db.py.
Backups contain everything, including password hashes and personal data: keep them private.
"""
import base64
import datetime as dt
import decimal
import gzip
import json
import uuid

from sqlalchemy import MetaData, text
from sqlalchemy.engine import Engine

FORMAT_VERSION = 1


def _plain(v):
    """Turn database values into JSON-safe values (and remember how to turn them back)."""
    if isinstance(v, (dt.datetime, dt.date, dt.time)):
        return {"$t": type(v).__name__, "v": v.isoformat()}
    if isinstance(v, decimal.Decimal):
        return {"$t": "decimal", "v": str(v)}
    if isinstance(v, uuid.UUID):
        return str(v)
    if isinstance(v, (bytes, bytearray, memoryview)):
        return {"$t": "bytes", "v": base64.b64encode(bytes(v)).decode()}
    return v


def _back(v):
    if isinstance(v, dict) and "$t" in v:
        t, raw = v["$t"], v["v"]
        if t == "datetime":
            return dt.datetime.fromisoformat(raw)
        if t == "date":
            return dt.date.fromisoformat(raw)
        if t == "time":
            return dt.time.fromisoformat(raw)
        if t == "decimal":
            return decimal.Decimal(raw)
        if t == "bytes":
            return base64.b64decode(raw)
    return v


def _tables(engine: Engine):
    md = MetaData()
    md.reflect(bind=engine)
    return md, md.sorted_tables          # parents before children


def make_backup(engine: Engine) -> bytes:
    """Read every table and return the compressed backup file."""
    md, tables = _tables(engine)
    out = {"meta": {"format": FORMAT_VERSION, "app": "meetasco",
                    "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
                    "order": [t.name for t in tables]},
           "tables": {}}
    with engine.connect() as conn:
        for t in tables:
            cols = [c.name for c in t.columns]
            pk = [c for c in t.primary_key.columns] or list(t.columns)[:1]
            rows = conn.execute(t.select().order_by(*pk)).all()
            out["tables"][t.name] = {"columns": cols, "rows": [[_plain(v) for v in r] for r in rows]}
    total = sum(len(v["rows"]) for v in out["tables"].values())
    out["meta"]["row_count"] = total
    return gzip.compress(json.dumps(out, separators=(",", ":")).encode(), compresslevel=6)


def read_backup(data: bytes) -> dict:
    doc = json.loads(gzip.decompress(data).decode())
    if doc.get("meta", {}).get("app") != "meetasco":
        raise ValueError("This file isn't a meetasco backup.")
    return doc


def summary(data: bytes) -> dict:
    doc = read_backup(data)
    return {"created_at": doc["meta"]["created_at"], "row_count": doc["meta"].get("row_count"),
            "tables": {k: len(v["rows"]) for k, v in doc["tables"].items()}}


def restore_backup(engine: Engine, data: bytes) -> dict:
    """
    Replace the contents of every table with the backup, in one transaction
    (if anything fails, nothing changes). Tables that exist now but not in the backup are left alone.
    """
    doc = read_backup(data)
    md, tables = _tables(engine)
    in_backup = [t for t in tables if t.name in doc["tables"]]
    restored = {}
    with engine.begin() as conn:
        for t in reversed(in_backup):                       # children first
            conn.execute(t.delete())
        for t in in_backup:                                  # parents first
            block = doc["tables"][t.name]
            cols = [c for c in block["columns"] if c in t.c]
            idx = [block["columns"].index(c) for c in cols]
            rows = [{c: _back(r[i]) for c, i in zip(cols, idx)} for r in block["rows"]]
            for start in range(0, len(rows), 500):
                if rows[start:start + 500]:
                    conn.execute(t.insert(), rows[start:start + 500])
            restored[t.name] = len(rows)
        # move id counters past the restored rows so new rows don't collide
        if engine.dialect.name == "postgresql":
            for t in in_backup:
                for c in t.primary_key.columns:
                    seq = conn.execute(text("select pg_get_serial_sequence(:t, :c)"), {"t": t.name, "c": c.name}).scalar()
                    if seq:
                        conn.execute(text(f'select setval(:s, coalesce((select max("{c.name}") from "{t.name}"), 0) + 1, false)'), {"s": seq})
    return restored
