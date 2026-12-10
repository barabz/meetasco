"""PayMongo Checkout Sessions client (test or live depends only on the key you put in .env).

.env:
    PAYMONGO_SECRET_KEY=sk_test_...      # required for checkout
    APP_URL=http://localhost:5173        # where PayMongo sends people back (optional)

Docs: https://docs.paymongo.com/reference/create-a-checkout
"""
import base64
import json
import os
from datetime import datetime, timezone
from typing import Optional
from urllib import request, error

API_BASE = "https://api.paymongo.com/v1"
PLAN_ID = "pro_monthly"
PLAN_DAYS = 30
PAYMENT_METHODS = ["card", "gcash", "paymaya", "grab_pay", "qrph"]


class PayMongoError(Exception):
    pass


def secret_key() -> Optional[str]:
    key = (os.getenv("PAYMONGO_SECRET_KEY") or "").strip()
    return key or None


def is_configured() -> bool:
    return secret_key() is not None


def is_test_mode() -> bool:
    return (secret_key() or "").startswith("sk_test_")


def app_url() -> str:
    return (os.getenv("APP_URL") or "http://localhost:5173").rstrip("/")


def _call(method: str, path: str, body: Optional[dict] = None) -> dict:
    key = secret_key()
    if not key:
        raise PayMongoError("Payments are not set up yet (PAYMONGO_SECRET_KEY is missing).")
    data = json.dumps(body).encode() if body is not None else None
    req = request.Request(API_BASE + path, data=data, method=method)
    req.add_header("Authorization", "Basic " + base64.b64encode(f"{key}:".encode()).decode())
    req.add_header("Accept", "application/json")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with request.urlopen(req, timeout=20) as r:
            return json.loads(r.read().decode() or "{}")
    except error.HTTPError as e:
        try:
            detail = json.loads(e.read().decode()).get("errors", [{}])[0].get("detail", "")
        except Exception:
            detail = ""
        raise PayMongoError(f"PayMongo rejected the request ({e.code}){': ' + detail if detail else ''}")
    except error.URLError as e:
        raise PayMongoError(f"Could not reach PayMongo: {e.reason}")


def create_checkout(*, amount_centavos: int, reference: str) -> dict:
    """Returns {'id': 'cs_…', 'checkout_url': 'https://checkout.paymongo.com/…'}."""
    res = _call("POST", "/checkout_sessions", {
        "data": {"attributes": {
            "line_items": [{
                "name": "meetasco. Pro — 30 days",
                "description": "Unlimited collaborators on every board you own",
                "amount": amount_centavos,
                "currency": "PHP",
                "quantity": 1,
            }],
            "payment_method_types": PAYMENT_METHODS,
            "description": "meetasco. Pro (monthly)",
            "reference_number": reference,
            "success_url": f"{app_url()}/billing?checkout=success&ref={reference}",
            "cancel_url": f"{app_url()}/billing?checkout=cancelled&ref={reference}",
            "send_email_receipt": True,
            "show_line_items": True,
            "metadata": {"reference": reference, "plan": PLAN_ID},
        }}
    })
    d = res.get("data", {})
    return {"id": d.get("id"), "checkout_url": d.get("attributes", {}).get("checkout_url")}


def get_payment_status(checkout_id: str) -> dict:
    """Ask PayMongo whether the session was paid. Returns {'paid': bool, 'paid_at': datetime|None, 'method': str|None, 'expired': bool}."""
    res = _call("GET", f"/checkout_sessions/{checkout_id}")
    attrs = res.get("data", {}).get("attributes", {})
    for p in attrs.get("payments") or []:
        pa = p.get("attributes", {})
        if pa.get("status") == "paid":
            ts = pa.get("paid_at")
            paid_at = datetime.fromtimestamp(ts, tz=timezone.utc) if ts else datetime.now(timezone.utc)
            return {"paid": True, "paid_at": paid_at, "method": (pa.get("source") or {}).get("type"), "expired": False}
    pi = (attrs.get("payment_intent") or {}).get("attributes", {})
    if pi.get("status") == "succeeded":
        return {"paid": True, "paid_at": datetime.now(timezone.utc), "method": None, "expired": False}
    return {"paid": False, "paid_at": None, "method": None, "expired": attrs.get("status") == "expired"}
