"""v3 migration: system admin tooling (system logs, settings, limit requests, user columns).
Safe to re-run."""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))
from sqlalchemy import text
from database import engine
import models

models.Base.metadata.create_all(bind=engine)
alters = [
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_support BOOLEAN NOT NULL DEFAULT FALSE",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS collaborator_limit INTEGER",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ",
]
with engine.begin() as conn:
    for s in alters:
        conn.execute(text(s))
print("v3 migration done")
