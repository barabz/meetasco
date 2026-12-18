"""v13: admin permissions become editable, so existing admin rows must keep full access. Safe to re-run."""
from sqlalchemy import text
from database import engine

with engine.begin() as conn:
    n = conn.execute(text("UPDATE board_permissions SET can_edit_board = TRUE WHERE role = 'admin' AND can_edit_board = FALSE")).rowcount
print(f"migrate_v13: admin rows given 'edit the board': {n}")
