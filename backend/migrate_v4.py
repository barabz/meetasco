"""v4: Pro plan (payments) + per-board "invite people" permission. Safe to run more than once."""
from sqlalchemy import text
from database import engine
import models

models.Base.metadata.create_all(bind=engine)   # creates the payments table
with engine.begin() as conn:
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS pro_until TIMESTAMPTZ NULL"))
    conn.execute(text("ALTER TABLE board_permissions ADD COLUMN IF NOT EXISTS can_invite BOOLEAN NOT NULL DEFAULT TRUE"))
print("migrate_v4: done")
