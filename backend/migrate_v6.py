"""v6: duplicate-card detection (flags) + "merge duplicates" role permission. Safe to re-run."""
from sqlalchemy import text
from database import engine
import models

models.Base.metadata.create_all(bind=engine)   # creates duplicate_flags
with engine.begin() as conn:
    conn.execute(text("ALTER TABLE board_roles ADD COLUMN IF NOT EXISTS can_merge_cards BOOLEAN NOT NULL DEFAULT FALSE"))
    conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS uq_duplicate_pair ON duplicate_flags (card_id, similar_id)"))
print("migrate_v6: done")
