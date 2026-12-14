"""
v11: lock the database down for Supabase's public API.

The app talks to Postgres directly as the table owner, which row-level security does not limit.
Supabase's REST API, however, uses the `anon` / `authenticated` roles. With RLS off they could read
and write every table (emails, password hashes, settings). This turns RLS on for every table in
`public`, removes those roles' table rights, and makes sure future tables start locked too.
Safe to re-run.
"""
from sqlalchemy import text
from database import engine

with engine.begin() as conn:
    tables = [r[0] for r in conn.execute(text(
        "select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace "
        "where n.nspname = 'public' and c.relkind = 'r'")).all()]
    for t in tables:
        conn.execute(text(f'alter table public."{t}" enable row level security'))
    for role in ("anon", "authenticated"):
        conn.execute(text(f"revoke all on all tables in schema public from {role}"))
        conn.execute(text(f"revoke all on all sequences in schema public from {role}"))
        conn.execute(text(f"alter default privileges in schema public revoke all on tables from {role}"))
        conn.execute(text(f"alter default privileges in schema public revoke all on sequences from {role}"))
print(f"migrate_v11: row-level security on for {len(tables)} tables; public API roles have no table access")
