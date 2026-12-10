"""v8: Google sign-in link on users + the feedback table. Safe to re-run."""
from sqlalchemy import text
from database import engine
import models

models.Base.metadata.create_all(bind=engine)   # creates feedback
with engine.begin() as conn:
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub VARCHAR(64)"))
    conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_users_google_sub ON users (google_sub)"))
    conn.execute(text("ALTER TABLE feedback ENABLE ROW LEVEL SECURITY"))   # API-only table: keep it closed to Supabase's public REST API
print("migrate_v8: done")
