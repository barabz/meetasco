"""v9: demo boards (shown to every account, view-only for non-members). Marks "meetasco. Feature Tour" as the demo. Safe to re-run."""
from sqlalchemy import text
from database import engine

with engine.begin() as conn:
    conn.execute(text("ALTER TABLE boards ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE"))
    n = conn.execute(text("UPDATE boards SET is_demo = TRUE WHERE title = 'meetasco. Feature Tour' AND is_archived = FALSE")).rowcount
print(f"migrate_v9: done ({n} demo board marked)")
