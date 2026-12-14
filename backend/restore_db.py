"""
Put the database back exactly as it was in a backup file. This REPLACES the current data.

    backend/.venv/Scripts/python.exe backend/restore_db.py backups/meetasco-20261214-101500.json.gz --yes

Without --yes it only shows what is in the file. Everything happens in one transaction:
if anything goes wrong, nothing is changed.
"""
import sys

from database import engine
import backup

if len(sys.argv) < 2:
    raise SystemExit(__doc__)
with open(sys.argv[1], "rb") as f:
    data = f.read()
info = backup.summary(data)
print(f"Backup from {info['created_at']}: {info['row_count']} rows in {len(info['tables'])} tables")
if "--yes" not in sys.argv:
    raise SystemExit("Nothing changed. Add --yes to replace the current data with this backup.")
done = backup.restore_backup(engine, data)
print("Restored:", ", ".join(f"{k} {v}" for k, v in done.items()))
