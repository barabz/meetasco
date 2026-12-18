"""v12: "edit board" permission and per-person permission overrides. Safe to re-run."""
from sqlalchemy import text
from database import engine

with engine.begin() as conn:
    # rename the board, change its description, colour and cover
    conn.execute(text("ALTER TABLE board_permissions ADD COLUMN IF NOT EXISTS can_edit_board BOOLEAN NOT NULL DEFAULT FALSE"))
    conn.execute(text("ALTER TABLE board_roles ADD COLUMN IF NOT EXISTS can_edit_board BOOLEAN NOT NULL DEFAULT FALSE"))
    # per-person exceptions to their role, JSON like {"can_add_list": true}
    conn.execute(text("ALTER TABLE board_members ADD COLUMN IF NOT EXISTS perm_overrides TEXT"))
print("migrate_v12: done")
