"""v2 migration: priorities, checklists, audit trail, notifications, archive flags, card cover/start date.
Safe to re-run (IF NOT EXISTS / dedupe checks)."""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))

from sqlalchemy import text
from database import engine, SessionLocal
import models

DEFAULT_PRIORITIES = [("Low", "#22c55e"), ("Medium", "#eab308"), ("High", "#f97316"), ("Urgent", "#ef4444")]

# 1. New tables (only creates the ones that don't exist yet)
models.Base.metadata.create_all(bind=engine)
print("tables: created missing")

# 2. New columns on existing tables
alters = [
    "ALTER TABLE boards ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE",
    "ALTER TABLE boards ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ",
    "ALTER TABLE lists  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE",
    "ALTER TABLE lists  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ",
    "ALTER TABLE cards  ADD COLUMN IF NOT EXISTS start_date TIMESTAMPTZ",
    "ALTER TABLE cards  ADD COLUMN IF NOT EXISTS priority_id BIGINT REFERENCES priorities(id) ON DELETE SET NULL",
    "ALTER TABLE cards  ADD COLUMN IF NOT EXISTS cover_color VARCHAR(20)",
    "ALTER TABLE cards  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE",
    "ALTER TABLE cards  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ",
]
with engine.begin() as conn:
    for stmt in alters:
        conn.execute(text(stmt))
print("columns: ready")

# 3. Default priorities for every board + backfill audit trail for existing data
db = SessionLocal()
try:
    for board in db.query(models.Board).all():
        if not db.query(models.Priority).filter(models.Priority.board_id == board.id).count():
            for i, (name, color) in enumerate(DEFAULT_PRIORITIES):
                db.add(models.Priority(board_id=board.id, name=name, color=color, position=i))

        if db.query(models.Activity).filter(models.Activity.board_id == board.id).count():
            continue  # already backfilled
        db.add(models.Activity(board_id=board.id, user_id=board.owner_id, action="board.created",
                               entity_type="board", entity_id=board.id, entity_title=board.title,
                               created_at=board.created_at))
        for lst in board.lists:
            db.add(models.Activity(board_id=board.id, user_id=board.owner_id, action="list.created",
                                   entity_type="list", entity_id=lst.id, entity_title=lst.title,
                                   created_at=lst.created_at))
            for card in lst.cards:
                db.add(models.Activity(board_id=board.id, user_id=board.owner_id, action="card.created",
                                       entity_type="card", entity_id=card.id, entity_title=card.title,
                                       card_id=card.id, details=f"in {lst.title}", created_at=card.created_at))
    db.commit()
    print("priorities + audit backfill: done")
finally:
    db.close()
