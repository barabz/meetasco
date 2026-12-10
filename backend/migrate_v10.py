"""v10: private per-user copies of demo boards. Safe to re-run."""
from sqlalchemy import text
from database import engine

with engine.begin() as conn:
    conn.execute(text("ALTER TABLE boards ADD COLUMN IF NOT EXISTS demo_source_id BIGINT REFERENCES boards(id) ON DELETE SET NULL"))
    conn.execute(text("CREATE INDEX IF NOT EXISTS ix_boards_demo_source_id ON boards (demo_source_id)"))
    # one copy per person per demo, even if two requests race
    conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS uq_board_demo_copy ON boards (owner_id, demo_source_id) WHERE demo_source_id IS NOT NULL"))
print("migrate_v10: done")
