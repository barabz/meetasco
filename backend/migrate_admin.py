"""Adds system-admin columns to users and creates the sysadmin account. Safe to re-run."""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))

from sqlalchemy import text
from database import engine, SessionLocal
import models
from auth import hash_password

with engine.begin() as conn:
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE"))
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS unlimited_invites BOOLEAN NOT NULL DEFAULT FALSE"))
    conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE"))
print("users table: admin columns ready")

db = SessionLocal()
try:
    sysadmin = db.query(models.User).filter(models.User.username == "sysadmin").first()
    if sysadmin:
        sysadmin.is_admin = True
        sysadmin.unlimited_invites = True
        sysadmin.is_active = True
        print("sysadmin already exists - flags refreshed")
    else:
        db.add(models.User(
            username="sysadmin",
            email="sysadmin@taskboard.dev",
            full_name="System Admin",
            hashed_password=hash_password("sysadmin123"),
            avatar_color="#141413",
            is_admin=True,
            unlimited_invites=True,
        ))
        print("Created sysadmin account")
    db.commit()
finally:
    db.close()
