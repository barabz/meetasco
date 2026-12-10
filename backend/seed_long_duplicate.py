"""
A duplicate pair with LONG descriptions on "meetasco. Feature Tour", for testing how the
merge window handles a lot of text (expand reader, highlights, colour-coded merged card).

  backend/.venv/Scripts/python.exe seed_long_duplicate.py

- admin owns the existing card (Card A) in "To do"
- jane creates the look-alike (Card B) in "Backlog", so the real detection flags the pair
Safe to run twice: it skips if the cards already exist.
"""
import json
from urllib import request, error

API = "http://localhost:8000"
BOARD_TITLE = "meetasco. Feature Tour"

TITLE_A = "Redesign the onboarding email sequence for new users"
DESC_A = """## Goal
New users sign up, get one welcome email, and then hear nothing from us for two weeks. Most of them never create their first board. We want an onboarding email sequence that walks a new user from sign-up to their first finished task.

## Current problems
- The welcome email is a wall of text with three different buttons, so nobody knows what to click first.
- There is no follow-up email when a user signs up but never creates a board.
- The emails do not look like the app: old logo, old colours, no dark-mode support.
- Open rate for the welcome email is 31% and the click rate is under 4%.
- Users who invite a teammate in the first week stay much longer, but no email asks them to invite anyone.

## Proposed sequence
- [ ] **Day 0 – Welcome:** one clear button, "Create your first board", plus a short GIF of the board.
- [ ] **Day 1 – First board nudge:** only sent if the user has not created a board yet.
- [ ] **Day 3 – Invite your team:** explain roles and permissions, link straight to the invite screen.
- [ ] **Day 7 – Tips:** checklists in descriptions, the calendar, and keyboard shortcuts.
- [ ] **Day 14 – Check-in:** ask what is missing, link to the feedback form.

## Design notes
Use the new meetasco. logo and the orange brand colour. Every email should work in dark mode and on a phone screen. Keep each email short: one idea, one button.

## Done when
- [ ] All five emails are designed and approved
- [ ] Emails are sent automatically based on what the user has (or has not) done
- [ ] We can see open and click rates per email
- [ ] Unsubscribe link works and is respected

> Owner: Admin. Copy review by John before anything goes out."""

TITLE_B = "Revamp the onboarding emails new users get after sign-up"
DESC_B = """New users only get a single welcome email after sign-up and then nothing. A lot of them leave before they create a board or invite their team. I think the onboarding emails need a full revamp.

## What I noticed
- The welcome email has too many buttons and too much text, so it is hard to know what to do first.
- People who never create a board get no reminder at all.
- The email design still uses the old logo and colours and looks broken in dark mode.
- Nothing in the emails tells users they can invite a teammate, even though teams are the main reason people stay.

## Ideas for the new onboarding emails
- [ ] Welcome email with one big "Create your first board" button
- [ ] Reminder email after a day if no board has been created
- [ ] Email about inviting your team, with a short explanation of roles
- [ ] Email with quick tips: description checklists, calendar view, shortcuts
- [ ] Short survey email after two weeks asking what we could improve

## Extra ideas (not in the current plan)
- [ ] Send a "Your first task is done!" celebration email when a user completes their first card
- [ ] Let users choose how often they get emails (all, weekly digest, or none) from their profile
- [ ] Translate the onboarding emails into Filipino
- [ ] A/B test two subject lines for the welcome email

## Notes
Emails should be short, match the app's look and work on mobile and in dark mode. We also need to make sure the unsubscribe link actually works.

> Raised by Jane after reading the support inbox: 6 people this month asked "how do I start?"."""


def call(method, path, token=None, body=None):
    req = request.Request(API + path, data=json.dumps(body).encode() if body is not None else None, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with request.urlopen(req) as r:
            t = r.read().decode()
            return json.loads(t) if t else None
    except error.HTTPError as e:
        raise SystemExit(f"{method} {path} -> {e.code}: {e.read().decode()[:200]}")


def login(u, p):
    return call("POST", "/api/auth/login", body={"username": u, "password": p})["access_token"]


A, N = login("admin", "admin123"), login("jane", "jane123")
board = next(b for b in call("GET", "/api/boards", A) if b["title"] == BOARD_TITLE)
bid = board["id"]
full = call("GET", f"/api/boards/{bid}", A)
lists = {l["title"]: l["id"] for l in full["lists"]}
labels = {l["name"]: l["id"] for l in full["labels"]}
uid = {u["username"]: u["id"] for u in call("GET", "/api/users", A)}
existing = {c["title"] for l in full["lists"] for c in l.get("cards", [])}
if TITLE_A in existing or TITLE_B in existing:
    raise SystemExit("Long duplicate pair already exists; nothing to do.")


def label(cid, name, token=A):
    if name in labels:
        call("POST", f"/api/cards/{cid}/labels/{labels[name]}", token)


# Card A: existing, owned by admin
a = call("POST", f"/api/lists/{lists.get('To do', full['lists'][0]['id'])}/cards", A, {"title": TITLE_A, "description": DESC_A})
for n in ("Design", "Docs"):
    label(a["id"], n)
call("POST", f"/api/cards/{a['id']}/members/{uid['admin']}", A)
call("POST", f"/api/cards/{a['id']}/members/{uid['john']}", A)
cl = call("POST", f"/api/cards/{a['id']}/checklists", A, {"title": "Email copy"})["checklists"][-1]["id"]
for t in ("Write Day 0 welcome copy", "Write Day 3 invite copy", "John reviews all copy"):
    call("POST", f"/api/checklists/{cl}/items", A, {"text": t})
call("POST", f"/api/cards/{a['id']}/comments", A, {"content": "Let's keep each email under 120 words."})
call("POST", f"/api/cards/{a['id']}/comments", A, {"content": "Mockups for Day 0 and Day 1 are in Figma."})

# Card B: Jane's look-alike, created later so detection compares it with Card A
b = call("POST", f"/api/lists/{lists.get('Backlog', full['lists'][0]['id'])}/cards", N, {"title": TITLE_B, "description": DESC_B})
for n in ("Design", "Frontend"):
    label(b["id"], n)
call("POST", f"/api/cards/{b['id']}/members/{uid['jane']}", A)
cl = call("POST", f"/api/cards/{b['id']}/checklists", N, {"title": "Research"})["checklists"][-1]["id"]
for t in ("Read last month's support tickets", "Compare onboarding emails of 3 other apps"):
    call("POST", f"/api/checklists/{cl}/items", N, {"text": t})
call("POST", f"/api/cards/{b['id']}/comments", N, {"content": "Six support tickets this month were about not knowing where to start."})

sim = call("GET", f"/api/cards/{b['id']}/similar", A)
print(f"Card A #{a['id']}  Card B #{b['id']}")
print("similar:", [(s["card"]["id"], s["score"]) for s in sim] if isinstance(sim, list) else sim)
