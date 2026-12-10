"""
Demo data for duplicate detection + merging on the "meetasco. Feature Tour" board.

  backend/.venv/Scripts/python.exe seed_duplicates.py

- adds a "Project manager" role that may review & merge duplicates, and gives it to John
- Jane (a plain member) creates four cards that resemble existing ones, so the real
  detection runs, flags them and notifies the owner (admin) and the project manager (john)
"""
import json
from urllib import request, error

API = "http://localhost:8000"
BOARD_TITLE = "meetasco. Feature Tour"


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


A, J, N = login("admin", "admin123"), login("john", "john123"), login("jane", "jane123")
board = next(b for b in call("GET", "/api/boards", A) if b["title"] == BOARD_TITLE)
bid = board["id"]
full = call("GET", f"/api/boards/{bid}", A)
lists = {l["title"]: l["id"] for l in full["lists"]}
uid = {u["username"]: u["id"] for u in call("GET", "/api/users", A)}
labels = {l["name"]: l["id"] for l in full["labels"]}

# 1) a role that is allowed to merge duplicates
roles = {r["name"]: r for r in call("GET", f"/api/boards/{bid}/roles", A)}
pm = roles.get("Project manager") or call("POST", f"/api/boards/{bid}/roles", A, {
    "name": "Project manager", "color": "#2F6FE4", "description": "Plans the work and cleans up duplicates",
    "can_add_list": True, "can_delete_list": False, "can_add_card": True, "can_delete_card": True, "can_edit_card": True,
    "can_assign_members": True, "can_manage_labels": True, "can_manage_members": False, "can_invite": True, "can_merge_cards": True,
})
call("PUT", f"/api/boards/{bid}/members/{uid['john']}/custom-role", A, {"role_id": pm["id"]})
print(f"Role 'Project manager' (#{pm['id']}) → john")

# make sure jane is a plain member (no custom role) so she can create cards
call("PUT", f"/api/boards/{bid}/members/{uid['jane']}/custom-role", A, {"role_id": None})


def make(list_name, title, desc="", label=None, assign=None, checklist=None, comment=None):
    c = call("POST", f"/api/lists/{lists[list_name]}/cards", N, {"title": title, "description": desc})
    if label and label in labels:
        call("POST", f"/api/cards/{c['id']}/labels/{labels[label]}", A)
    if assign:
        call("POST", f"/api/cards/{c['id']}/members/{uid[assign]}", A)
    if checklist:
        cl = call("POST", f"/api/cards/{c['id']}/checklists", N, {"title": checklist[0]})["checklists"][-1]["id"]
        for item in checklist[1:]:
            call("POST", f"/api/checklists/{cl}/items", N, {"text": item})
    if comment:
        call("POST", f"/api/cards/{c['id']}/comments", N, {"content": comment})
    sim = call("GET", f"/api/cards/{c['id']}/similar", A)
    best = f"{sim[0]['score']}% like #{sim[0]['card']['id']} {sim[0]['card']['title']!r}" if sim else "no match"
    print(f"  #{c['id']} {title!r} → {best}")


print("Jane creates cards that resemble existing ones:")
make("Backlog", "Renew the SSL cert before it expires",
     "The certificate on staging expires next week. Renew it and confirm the padlock shows on the login page.",
     label="Backend", assign="jane", comment="Found this while testing staging — not sure if someone already has it.")
make("To do", "Fix accessibility issues on the login screen",
     "Screen readers skip the error messages.\n\n- [ ] Announce errors with aria-live\n- [ ] Visible focus on the Show password button",
     label="Bug", assign="jane", checklist=["Screen reader checks", "NVDA", "VoiceOver"])
make("Backlog", "Make drag and drop smoother on the board",
     "Cards jump around when you drag them over other cards.", label="Frontend",
     comment="Happens most on Safari.")
make("To do", "Write and publish the release notes",
     "Summarise this sprint for the team channel.", label="Docs", assign="jane")
print("Done. Open the board and click the merge icon in the board tools, or the bell as admin/john.")
