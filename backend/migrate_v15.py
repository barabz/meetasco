"""v15: OAuth tables so claude.ai and Claude Desktop can connect with "Sign in with meetasco". Safe to re-run."""
from sqlalchemy import text
from database import engine
import models

T = [models.OAuthClient.__table__, models.OAuthCode.__table__, models.OAuthGrant.__table__]
models.Base.metadata.create_all(bind=engine, tables=T)
with engine.begin() as conn:
    if engine.dialect.name == "postgresql":
        for t in T:   # same lockdown as v11
            conn.execute(text(f'alter table public."{t.name}" enable row level security'))
            for role in ("anon", "authenticated"):
                conn.execute(text(f'revoke all on table public."{t.name}" from {role}'))
print("migrate_v15: oauth_clients, oauth_codes, oauth_grants ready")
