"""
Make a full backup of the database into backend/backups/ (kept out of git).

    backend/.venv/Scripts/python.exe backend/backup_db.py
"""
import datetime as dt
import os

from database import engine
import backup

folder = os.path.join(os.path.dirname(__file__), "backups")
os.makedirs(folder, exist_ok=True)
data = backup.make_backup(engine)
name = f"meetasco-{dt.datetime.now().strftime('%Y%m%d-%H%M%S')}.json.gz"
path = os.path.join(folder, name)
with open(path, "wb") as f:
    f.write(data)
info = backup.summary(data)
print(f"Saved {path}")
print(f"{info['row_count']} rows in {len(info['tables'])} tables, {len(data) / 1024:.0f} KB")
