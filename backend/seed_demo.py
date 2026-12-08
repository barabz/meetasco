"""
Creates a "meetasco. Feature Tour" board that shows off every feature, by calling the
running API (so activity history, notifications etc. are produced the normal way).

    backend/.venv/Scripts/python.exe seed_demo.py            # API on http://localhost:8000
    backend/.venv/Scripts/python.exe seed_demo.py --replace  # archive an older tour board first

Signs in with the demo accounts that the login page already lists (admin / john / jane).
"""
import io
import json
import struct
import sys
import uuid
import zlib
from datetime import datetime, timedelta
from urllib import request, error

API = "http://localhost:8000"
TITLE = "meetasco. Feature Tour"


# ── tiny HTTP helpers ─────────────────────────────────────────────────────────
def call(method, path, token=None, body=None, raw=None, ctype="application/json"):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = request.Request(API + path, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", ctype)
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with request.urlopen(req) as r:
            txt = r.read().decode()
            return json.loads(txt) if txt else None
    except error.HTTPError as e:
        raise SystemExit(f"{method} {path} -> {e.code}: {e.read().decode()[:300]}")


def login(username, password):
    return call("POST", "/api/auth/login", body={"username": username, "password": password})


def upload(token, card_id, filename, content, mime):
    boundary = uuid.uuid4().hex
    body = io.BytesIO()
    body.write(f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\n"
               f"Content-Type: {mime}\r\n\r\n".encode())
    body.write(content)
    body.write(f"\r\n--{boundary}--\r\n".encode())
    return call("POST", f"/api/cards/{card_id}/attachments", token, raw=body.getvalue(),
                ctype=f"multipart/form-data; boundary={boundary}")


def png(w, h, top, bottom, accent):
    """Small gradient PNG with an accent bar, made without any image library."""
    rows = []
    for y in range(h):
        t = y / (h - 1)
        base = [int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)]
        row = bytearray([0])
        for x in range(w):
            in_bar = h * 0.62 < y < h * 0.70 and w * 0.12 < x < w * (0.12 + 0.5)
            in_box = h * 0.25 < y < h * 0.50 and w * 0.12 < x < w * 0.88
            c = accent if in_bar else ([255, 255, 255] if in_box else base)
            row += bytes(c)
        rows.append(bytes(row))
    raw = zlib.compress(b"".join(rows), 9)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", raw) + chunk(b"IEND", b""))


def day(offset, hour=17):
    d = (datetime.now() + timedelta(days=offset)).replace(hour=hour, minute=0, second=0, microsecond=0)
    return d.strftime("%Y-%m-%dT%H:%M:%S")


# ── build ─────────────────────────────────────────────────────────────────────
def main():
    admin = login("admin", "admin123")
    john = login("john", "john123")
    jane = login("jane", "jane123")
    A, J, N = admin["access_token"], john["access_token"], jane["access_token"]
    uid = {u["username"]: u["id"] for u in call("GET", "/api/users", A)}

    for b in call("GET", "/api/boards", A):
        if b["title"] == TITLE:
            if "--replace" in sys.argv:
                call("POST", f"/api/boards/{b['id']}/archive", A)
                print(f"Archived previous tour board #{b['id']}")
            else:
                raise SystemExit(f"'{TITLE}' already exists (board #{b['id']}). Re-run with --replace to make a fresh one.")

    board = call("POST", "/api/boards", A, {
        "title": TITLE,
        "description": "A guided demo of every feature — open the cards from left to right.",
        "color": "#ff7a1a",
    })
    bid = board["id"]
    print(f"Created board #{bid}")

    # People + roles
    call("POST", f"/api/boards/{bid}/members", A, {"user_id": uid["john"], "role": "admin"})
    call("POST", f"/api/boards/{bid}/members", A, {"user_id": uid["jane"], "role": "member"})
    call("POST", f"/api/boards/{bid}/invites", A, {"max_uses": 5})

    # Priorities: board starts with the system defaults; add one custom
    prios = {p["name"].lower(): p["id"] for p in call("GET", f"/api/boards/{bid}", A)["priorities"]}
    blocker = call("POST", f"/api/boards/{bid}/priorities", A, {"name": "Blocker", "color": "#b91c1c"})
    prios["blocker"] = blocker["id"]

    def prio(*names):
        for n in names:
            for k, v in prios.items():
                if n in k:
                    return v
        return None

    # Labels
    labels = {}
    for name, color in [("Design", "#ec4899"), ("Frontend", "#3b82f6"), ("Backend", "#22c55e"),
                        ("QA", "#a855f7"), ("Bug", "#ef4444"), ("Docs", "#14b8a6")]:
        labels[name] = call("POST", f"/api/boards/{bid}/labels", A, {"name": name, "color": color})["id"]

    # Lists
    lists = {}
    for t in ["Backlog", "To do", "In progress", "For QA", "Done"]:
        lists[t] = call("POST", f"/api/boards/{bid}/lists", A, {"title": t})["id"]
    old_list = call("POST", f"/api/boards/{bid}/lists", A, {"title": "Old ideas (archived)"})["id"]

    def card(lst, title, desc="", deadline=None, **patch):
        c = call("POST", f"/api/lists/{lists[lst]}/cards", A, {"title": title, "description": desc, "deadline": deadline})
        if patch:
            call("PUT", f"/api/cards/{c['id']}", A, patch)
        return c["id"]

    def tag(cid, *names):
        for n in names:
            call("POST", f"/api/cards/{cid}/labels/{labels[n]}", A)

    def assign(cid, *users):
        for u in users:
            call("POST", f"/api/cards/{cid}/members/{uid[u]}", A)

    def checklist(cid, title, items, done=()):
        c = call("POST", f"/api/cards/{cid}/checklists", A, {"title": title})
        cl_id = c["checklists"][-1]["id"]
        for i, text in enumerate(items):
            c = call("POST", f"/api/checklists/{cl_id}/items", A, {"text": text})
            if i in done:
                item_id = [x for x in c["checklists"] if x["id"] == cl_id][0]["items"][-1]["id"]
                call("PUT", f"/api/checklist-items/{item_id}", A, {"is_done": True})

    def comment(cid, token, text):
        call("POST", f"/api/cards/{cid}/comments", token, {"content": text})

    # ── Backlog ──
    c = card("Backlog", "Dark mode for email notifications",
             "Nice-to-have once the in-app theme is stable.\n\n- Match the app palette\n- Respect the user's theme choice")
    tag(c, "Design")
    c = card("Backlog", "Start-date example: Q1 roadmap review",
             "Shows a **start date** without a deadline (calendar icon on the card).", start_date=day(9, 9))
    tag(c, "Docs")

    # ── To do ──
    c = card("To do", "Onboarding checklist for new members",
             "## Goal\nNew people should know where things live on day one.\n\n"
             "**Steps**\n- [ ] Welcome message with links\n- [ ] Short tour of the board\n- [ ] Assign a first easy card",
             deadline=day(5), priority_id=prio("medium"), cover_color="#14b8a6")
    tag(c, "Docs", "Design"); assign(c, "jane")
    c = card("To do", "Due today: publish release notes",
             "Use `CHANGELOG.md` as the source.\n\n1. Collect merged changes\n2. Group by feature\n3. Post in the team channel",
             deadline=day(0, 18), priority_id=prio("high"))
    tag(c, "Docs"); assign(c, "admin")
    c = card("To do", "Overdue: renew SSL certificate",
             "> Expired certificates break the login page.\n\nRenew and confirm the padlock shows in the browser.",
             deadline=day(-2), priority_id=prio("blocker"))
    tag(c, "Backend", "Bug"); assign(c, "john")
    comment(c, N, "@john this is blocking the staging login — can you take it today?")

    # ── In progress ──
    c = card("In progress", "Kanban drag & drop polish",
             "Cards should glide while dragging, and the drop spot must not flicker.\n\n"
             "**Acceptance**\n- [x] Tilt + lift on the dragged card\n- [x] Neighbours slide out of the way\n- [ ] Auto-scroll near the edges",
             deadline=day(3), priority_id=prio("high"))
    tag(c, "Frontend"); assign(c, "john", "jane")
    checklist(c, "Browser checks", ["Chrome", "Edge", "Firefox", "Safari", "Phone (touch)"], done=(0, 1, 2))
    comment(c, J, "Pushed the smoother version — try dragging between columns.")
    comment(c, A, "Looks great! Only the touch version left.")

    c = card("In progress", "Media panel: design mockups",
             "All uploaded files show in **Media** (board toolbar) grouped by card.",
             deadline=day(6), priority_id=prio("medium"), cover_color="#ec4899")
    tag(c, "Design"); assign(c, "jane")
    upload(A, c, "home-dashboard-mockup.png", png(320, 200, (255, 241, 230), (255, 200, 160), [255, 122, 26]), "image/png")
    upload(A, c, "board-page-mockup.png", png(320, 200, (230, 240, 255), (180, 205, 250), [47, 111, 228]), "image/png")
    upload(N, c, "card-modal-mockup.png", png(320, 200, (232, 247, 238), (180, 230, 200), [21, 131, 74]), "image/png")
    upload(A, c, "design-notes.md",
           b"# Design notes\n\n- Orange brand, ink dot\n- Sticky header is compact\n- Columns stay neutral\n", "text/markdown")

    # ── For QA (the description-checklist + revision showcase) ──
    qa_desc = (
        "**Context:**\n"
        "Users see slow load times when opening boards. Optimise the data pipeline end to end.\n\n"
        "**Requirements:**\n"
        "- Only select the columns we need (no `SELECT *`)\n"
        "- Cache frequently used data on the client\n"
        "- Keep everything typed\n\n"
        "**Acceptance Criteria** _(QA: tick each one, or click it to request a revision)_\n"
        "- [x] Database queries are optimised (checked with EXPLAIN)\n"
        "- [ ] Redundant network requests are eliminated\n"
        f"  > Revision · Jane Smith · {datetime.now().strftime('%b %d, %Y')}: Board page still calls /api/boards twice on load\n"
        "  - [x] Remove the duplicate call in the header\n"
        "  - [ ] Reuse the cached board list in the sidebar\n"
        "- [x] Navigation between loaded pages is noticeably faster\n"
        "  > Revision · Jane Smith · {d}: Back button reloaded everything\n"
        "  - [x] Keep previous page data while revalidating\n"
        "- [ ] No `any` types in the data layer\n"
    ).replace("{d}", (datetime.now() - timedelta(days=1)).strftime('%b %d, %Y'))
    c = card("For QA", "feature/T-022 - Improve Data Retrieval", qa_desc, deadline=day(2), priority_id=prio("high"))
    tag(c, "Backend", "QA"); assign(c, "john", "jane", "admin")
    comment(c, N, "Left two revisions on the acceptance criteria — see the red badges.")
    comment(c, J, "Fixed the header call, working on the sidebar cache now.")

    c = card("For QA", "Login page accessibility pass",
             "**Acceptance Criteria**\n- [x] All inputs have labels\n- [x] Focus ring visible on every control\n- [x] Contrast ≥ 4.5:1\n- [ ] Screen reader announces errors",
             deadline=day(1), priority_id=prio("medium"))
    tag(c, "QA", "Frontend"); assign(c, "jane")

    # ── Done ──
    c = card("Done", "New meetasco. logo", "Wordmark in orange with an ink dot that flips in dark mode.",
             deadline=day(-4), cover_color="#ff7a1a", is_completed=True)
    tag(c, "Design"); assign(c, "admin")
    checklist(c, "Deliverables", ["Wordmark", "Favicon", "Dark-mode check"], done=(0, 1, 2))
    c = card("Done", "Set up the project board", "Lists, labels and priorities created.",
             deadline=day(-7), is_completed=True)
    assign(c, "admin")

    # ── Archive panel examples ──
    old = call("POST", f"/api/lists/{lists['Backlog']}/cards", A, {"title": "Archived card: old landing page idea"})
    call("POST", f"/api/cards/{old['id']}/archive", A)
    call("POST", f"/api/lists/{old_list}/cards", A, {"title": "Gamified leaderboard"})
    call("POST", f"/api/lists/{old_list}/archive", A)

    print(f"Done → http://localhost:5173/boards/{bid}")


if __name__ == "__main__":
    main()
