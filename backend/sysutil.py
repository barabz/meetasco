"""System settings store + system log helper."""
import json
from typing import Any
from sqlalchemy.orm import Session
import models

DEFAULT_COLLABORATOR_LIMIT = 20

DEFAULTS: dict[str, Any] = {
    "registration_open": True,
    "default_collaborator_limit": DEFAULT_COLLABORATOR_LIMIT,
    "min_password_length": 6,
    "max_upload_mb": 10,
    "pro_price_php": 199,          # Pro plan price per 30 days
    "announcement": "",
    "announcement_level": "info",   # info | warning
    "default_priorities": [
        {"name": "Low", "color": "#22c55e"},
        {"name": "Medium", "color": "#eab308"},
        {"name": "High", "color": "#f97316"},
        {"name": "Urgent", "color": "#ef4444"},
    ],
}


def get_settings(db: Session) -> dict[str, Any]:
    out = dict(DEFAULTS)
    for row in db.query(models.SystemSetting).all():
        if row.key in DEFAULTS:
            try:
                out[row.key] = json.loads(row.value)
            except ValueError:
                pass
    return out


def set_settings(db: Session, values: dict[str, Any]):
    for key, val in values.items():
        if key not in DEFAULTS:
            continue
        row = db.get(models.SystemSetting, key)
        if row:
            row.value = json.dumps(val)
        else:
            db.add(models.SystemSetting(key=key, value=json.dumps(val)))


def syslog(db: Session, actor, action: str, target_type: str = "", target_id=None,
           target_label: str = "", details: str = ""):
    """Append a system-log row. Caller commits."""
    db.add(models.SystemLog(
        actor_id=actor.id if actor else None,
        actor_name=(actor.username if actor else ""),
        action=action, target_type=target_type, target_id=target_id,
        target_label=(target_label or "")[:200], details=details or "",
    ))
