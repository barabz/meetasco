"""v7: list rules for "Manage list" (auto-done, card limit, who can add, auto-assign, notify). Safe to re-run."""
from sqlalchemy import text
from database import engine

COLUMNS = [
    "color VARCHAR(20)",
    "description TEXT",
    "auto_complete BOOLEAN NOT NULL DEFAULT FALSE",
    "reopen_on_leave BOOLEAN NOT NULL DEFAULT FALSE",
    "wip_limit INTEGER",
    "allowed_roles TEXT",
    "restrict_leave BOOLEAN NOT NULL DEFAULT FALSE",
    "auto_assign_ids TEXT",
    "notify_ids TEXT",
]
with engine.begin() as conn:
    for col in COLUMNS:
        conn.execute(text(f"ALTER TABLE lists ADD COLUMN IF NOT EXISTS {col}"))
print("migrate_v7: done")
