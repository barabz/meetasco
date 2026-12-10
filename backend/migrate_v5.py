"""v5: owner-defined board roles. Safe to run more than once."""
from sqlalchemy import text
from database import engine
import models

models.Base.metadata.create_all(bind=engine)   # creates board_roles
with engine.begin() as conn:
    conn.execute(text("ALTER TABLE board_members ADD COLUMN IF NOT EXISTS custom_role_id BIGINT NULL REFERENCES board_roles(id) ON DELETE SET NULL"))
print("migrate_v5: done")
