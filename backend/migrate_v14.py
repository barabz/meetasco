"""v14: personal access tokens (api_tokens) for the Claude MCP connector. Safe to re-run."""
from sqlalchemy import text
from database import engine
import models

models.Base.metadata.create_all(bind=engine, tables=[models.ApiToken.__table__])
with engine.begin() as conn:
    if engine.dialect.name == "postgresql":
        # same lockdown as v11: Supabase's public API roles get no access to this table
        conn.execute(text('alter table public."api_tokens" enable row level security'))
        for role in ("anon", "authenticated"):
            conn.execute(text(f'revoke all on table public."api_tokens" from {role}'))
print("migrate_v14: api_tokens ready")
