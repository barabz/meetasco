"""
meetasco MCP server: lets Claude (Claude Code, Claude Desktop, claude.ai) read and work on meetasco boards.

- Speaks the Model Context Protocol over "streamable HTTP" at POST /api/mcp (stateless JSON-RPC,
  no extra packages, so it runs on Vercel like the rest of the API).
- People sign in with a personal access token ("mtk_…") made on their profile page:
  Authorization: Bearer mtk_…  Claude then acts as that person, with exactly their board permissions.
- Every tool calls the same route functions the web app uses, so permission checks, board locks,
  list rules, the activity log and live updates all behave the same.

Also here: the token API the profile page uses (GET/POST/DELETE /api/tokens).
"""
import hashlib
import json
import os
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Optional

from fastapi import Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

import auth
import models
import schemas
from database import get_db

PROTOCOLS = ("2025-06-18", "2025-03-26", "2024-11-05")
SERVER_INFO = {"name": "meetasco", "title": "meetasco", "version": "1.0.0"}
INSTRUCTIONS = (
    "meetasco is a Kanban project board (boards → lists → cards). Use list_boards first to find board ids, "
    "then get_board for its lists, cards, members and labels. Due dates are the team's local clock time "
    "(write them as 'YYYY-MM-DD' or 'YYYY-MM-DD HH:MM'). A card counts as done when it's ticked done or sits in a list "
    "named Done, Completed, Complete, Closed, Shipped, Finished or Released. Descriptions are Markdown; '- [ ] item' lines "
    "are checkboxes. For 'who did what' questions use member_report or get_board_activity; for status "
    "overviews use board_summary. Archive instead of delete: archived cards can be restored."
)
MAX_TOKENS_PER_USER = 10

M = None   # the main module, set by register()


# ── tokens ───────────────────────────────────────────────────────────────────
def _hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def user_from_token(raw: str, db: Session) -> Optional[models.User]:
    if raw and raw.startswith("mto_"):                      # signed in through "Sign in with meetasco" (OAuth)
        import mcp_oauth
        return mcp_oauth.user_from_oauth(raw, db)
    if not raw or not raw.startswith("mtk_") or len(raw) > 120:
        return None
    row = db.query(models.ApiToken).filter(models.ApiToken.token_hash == _hash(raw)).first()
    if not row or not row.user or not row.user.is_active:
        return None
    now = datetime.now(timezone.utc)
    last = row.last_used_at
    if last is None or (now - (last if last.tzinfo else last.replace(tzinfo=timezone.utc))) > timedelta(minutes=5):
        row.last_used_at = now
        db.commit()
    return row.user


class TokenIn(BaseModel):
    name: str = "Claude"


def _token_out(t: models.ApiToken) -> dict:
    return {"id": t.id, "name": t.name, "prefix": t.prefix, "created_at": t.created_at, "last_used_at": t.last_used_at}


# ── small helpers ────────────────────────────────────────────────────────────
class ToolError(Exception):
    pass


def _wall(d) -> Optional[str]:
    """Due/start dates are wall-clock times: show them as typed, without a time zone."""
    if not d:
        return None
    s = d.replace(tzinfo=None).strftime("%Y-%m-%d %H:%M")
    return s[:-6] if s.endswith(" 00:00") else s


def _ts(d) -> Optional[str]:
    """A real moment (created, completed…), shown in the team's time zone."""
    if not d:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return (d.astimezone(timezone.utc) + timedelta(hours=M.APP_UTC_OFFSET_HOURS)).strftime("%Y-%m-%d %H:%M")


def _parse_date(v, field: str) -> Optional[datetime]:
    if v is None or v == "":
        return None
    s = str(v).strip().replace("T", " ")
    s = re.sub(r"(Z|[+-]\d{2}:?\d{2})$", "", s)          # a time zone suffix is ignored: dates are clock times
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return datetime.strptime(s.split(".")[0], fmt)
        except ValueError:
            continue
    raise ToolError(f"{field}: use 'YYYY-MM-DD' or 'YYYY-MM-DD HH:MM' (got {v!r}).")


def _range(since, until):
    """since/until (dates or 'last 7 days' style numbers) → naive wall-clock datetimes."""
    now = M._wall_now().replace(tzinfo=None)
    start = _parse_date(since, "since") if since else now - timedelta(days=30)
    end = _parse_date(until, "until") if until else now
    if until and len(str(until).strip()) <= 10:
        end = end + timedelta(days=1)            # a plain date means "through the end of that day"
    return start, end


def _app_url(path: str = "") -> str:
    base = (os.getenv("APP_URL") or "").split(",")[0].strip().rstrip("/") or "https://meetasco.vercel.app"
    return base + path


# Many teams finish work by moving the card into a "Completed" / "Done" list instead of ticking it.
# Cards there count as done everywhere in these tools (same names the workload panel uses).
DONE_LISTS = {"done", "completed", "complete", "closed", "shipped", "finished", "released"}


def _done_list(title: Optional[str]) -> bool:
    return (title or "").strip().lower() in DONE_LISTS


def _done(c: models.Card) -> bool:
    return bool(c.is_completed) or (c.list is not None and _done_list(c.list.title))


def _is_overdue(c: models.Card) -> bool:
    return bool(c.deadline) and not _done(c) and c.deadline.replace(tzinfo=None) < M._wall_now().replace(tzinfo=None)


def _person(u) -> Optional[dict]:
    return {"id": u.id, "username": u.username, "name": u.full_name} if u else None


def _card_brief(c: models.Card) -> dict:
    out = {"id": c.id, "title": c.title, "list": c.list.title if c.list else None, "list_id": c.list_id}
    if _done(c): out["done"] = True
    if c.deadline: out["due"] = _wall(c.deadline)
    if _is_overdue(c): out["overdue"] = True
    if c.start_date: out["start"] = _wall(c.start_date)
    if c.priority: out["priority"] = c.priority.name
    if c.labels: out["labels"] = [l.name or l.color for l in c.labels]
    if c.members: out["members"] = [m.username for m in c.members]
    items = [i for cl in (c.checklists or []) for i in cl.items]
    if items: out["checklist"] = f"{sum(1 for i in items if i.is_done)}/{len(items)}"
    if c.comments: out["comments"] = len(c.comments)
    if c.is_archived: out["archived"] = True
    return out


def _card_full(c: models.Card) -> dict:
    out = _card_brief(c)
    out.update({
        "board_id": c.list.board_id, "board": c.list.board.title,
        "description": c.description or "",
        "created": _ts(c.created_at), "updated": _ts(c.updated_at),
        "members": [_person(m) for m in c.members],
        "labels": [{"id": l.id, "name": l.name, "color": l.color} for l in c.labels],
        "priority": {"id": c.priority.id, "name": c.priority.name} if c.priority else None,
        "checklists": [{"id": cl.id, "title": cl.title,
                        "items": [{"id": i.id, "text": i.text, "done": bool(i.is_done)} for i in cl.items]}
                       for cl in (c.checklists or [])],
        "comments": [{"id": cm.id, "author": cm.author.username if cm.author else None, "at": _ts(cm.created_at), "text": cm.content}
                     for cm in (c.comments or [])[-30:]],
        "attachments": [{"id": a.id, "name": a.filename, "size_bytes": a.file_size, "type": a.content_type}
                        for a in (c.attachments or [])],
        "url": _app_url(f"/boards/{c.list.board_id}"),
    })
    return out


def _board_or_error(board_id, db, user) -> models.Board:
    board = M._get_board_or_404(int(board_id), db)
    M._assert_board_member(board.id, user.id, db)
    return board


def _my_board_ids(db, user, include_archived=False) -> list:
    q = (db.query(models.Board.id).join(models.BoardMember, models.BoardMember.board_id == models.Board.id)
         .filter(models.BoardMember.user_id == user.id))
    if not include_archived:
        q = q.filter(models.Board.is_archived.is_(False))
    return [r[0] for r in q.all()]


def _find_user(board_id: int, who, db) -> models.User:
    """A board member by id, username, or (part of) their name."""
    members = db.query(models.BoardMember).filter(models.BoardMember.board_id == board_id).all()
    users = [m.user for m in members if m.user]
    s = str(who).strip().lstrip("@")
    if s.isdigit():
        hit = [u for u in users if u.id == int(s)]
    else:
        hit = [u for u in users if u.username.lower() == s.lower()] or \
              [u for u in users if s.lower() in (u.full_name or "").lower() or s.lower() in u.username.lower()]
    if not hit:
        raise ToolError(f"No board member matches {who!r}. Members: " + ", ".join(f"{u.username} ({u.full_name})" for u in users))
    if len(hit) > 1:
        raise ToolError(f"{who!r} matches more than one member: " + ", ".join(u.username for u in hit) + ". Use the username.")
    return hit[0]


def _find_label(board_id: int, label, db, create_color: Optional[str] = None) -> models.Label:
    labels = db.query(models.Label).filter(models.Label.board_id == board_id).all()
    s = str(label).strip()
    hit = [l for l in labels if (s.isdigit() and l.id == int(s)) or (l.name or "").lower() == s.lower()]
    if hit:
        return hit[0]
    if create_color:
        return None
    raise ToolError(f"No label {label!r} on this board. Labels: " + ", ".join(f"{l.name or '(no name)'} [{l.id}]" for l in labels))


def _find_priority(board_id: int, p, db) -> Optional[int]:
    if p in (None, "", "none"):
        return None
    pris = db.query(models.Priority).filter(models.Priority.board_id == board_id).all()
    s = str(p).strip()
    hit = [x for x in pris if (s.isdigit() and x.id == int(s)) or x.name.lower() == s.lower()]
    if not hit:
        raise ToolError(f"No priority {p!r}. This board's priorities: " + ", ".join(x.name for x in pris))
    return hit[0].id


def _find_list(board_id: int, lst, db) -> models.List:
    lists = db.query(models.List).filter(models.List.board_id == board_id, models.List.is_archived.is_(False)).all()
    s = str(lst).strip()
    hit = [l for l in lists if (s.isdigit() and l.id == int(s)) or l.title.lower() == s.lower()]
    if not hit:
        raise ToolError(f"No list {lst!r} on this board. Lists: " + ", ".join(f"{l.title} [{l.id}]" for l in lists))
    return hit[0]


# ── tools ────────────────────────────────────────────────────────────────────
TOOLS: dict = {}


def tool(name: str, description: str, props: Optional[dict] = None, required: Optional[list] = None, read_only: bool = False,
         destructive: bool = False):
    def deco(fn: Callable):
        TOOLS[name] = {
            "fn": fn,
            "def": {
                "name": name, "description": description,
                "inputSchema": {"type": "object", "properties": props or {}, "required": required or [], "additionalProperties": False},
                "annotations": {"readOnlyHint": read_only, "destructiveHint": destructive, "openWorldHint": False},
            },
        }
        return fn
    return deco


S = lambda d: {"type": "string", "description": d}                    # noqa: E731
I = lambda d: {"type": "integer", "description": d}                   # noqa: E731
B = lambda d: {"type": "boolean", "description": d}                   # noqa: E731
DATE = "Date, 'YYYY-MM-DD' or 'YYYY-MM-DD HH:MM' (team's local time)"


# Reading ────────────────────────────────────────────────────────────────────
@tool("whoami", "Who Claude is signed in as on meetasco.", read_only=True)
def t_whoami(db, user):
    return {"id": user.id, "username": user.username, "name": user.full_name, "email": user.email,
            "boards": len(_my_board_ids(db, user)), "app": _app_url()}


@tool("list_boards", "List the boards you're a member of (id, title, owner, your role).",
      {"archived": B("List archived boards instead (default false).")}, read_only=True)
def t_list_boards(db, user, archived=False):
    boards = M.list_boards(archived=bool(archived), db=db, current_user=user)
    out = []
    for b in boards:
        role = db.query(models.BoardMember.role).filter(models.BoardMember.board_id == b.id, models.BoardMember.user_id == user.id).scalar()
        out.append({"id": b.id, "title": b.title, "description": (b.description or "")[:200], "owner": b.owner.username if b.owner else None,
                    "your_role": role, "url": _app_url(f"/boards/{b.id}")})
    return out


@tool("get_board", "A board with its lists and cards (brief), members, labels and priorities. Use this to find list and card ids.",
      {"board_id": I("Board id."), "include_done": B("Include completed cards (default true).")}, ["board_id"], read_only=True)
def t_get_board(db, user, board_id, include_done=True):
    _board_or_error(board_id, db, user)
    b = M._load_board_full(int(board_id), db)
    lists = []
    for l in sorted((x for x in b.lists if not x.is_archived), key=lambda x: x.position):
        cards = sorted((c for c in l.cards if not c.is_archived and (include_done or not _done(c))), key=lambda c: (c.position, c.id))
        lists.append({"id": l.id, "title": l.title, "card_count": len(cards), "cards": [_card_brief(c) for c in cards]})
    members = db.query(models.BoardMember).filter(models.BoardMember.board_id == b.id).all()
    return {
        "id": b.id, "title": b.title, "description": b.description or "", "url": _app_url(f"/boards/{b.id}"),
        "lists": lists,
        "members": [{**_person(m.user), "role": m.role} for m in members if m.user],
        "labels": [{"id": x.id, "name": x.name, "color": x.color} for x in b.labels],
        "priorities": [x.name for x in sorted(b.priorities, key=lambda p: p.position)],
    }


@tool("get_lists", "The lists on a board, in order.", {"board_id": I("Board id.")}, ["board_id"], read_only=True)
def t_get_lists(db, user, board_id):
    _board_or_error(board_id, db, user)
    lists = db.query(models.List).filter(models.List.board_id == int(board_id), models.List.is_archived.is_(False)).order_by(models.List.position).all()
    return [{"id": l.id, "title": l.title, "cards": sum(1 for c in l.cards if not c.is_archived)} for l in lists]


@tool("get_cards_by_list", "The cards in one list.",
      {"list_id": I("List id."), "include_done": B("Include completed cards (default true).")}, ["list_id"], read_only=True)
def t_cards_by_list(db, user, list_id, include_done=True):
    lst = db.query(models.List).filter(models.List.id == int(list_id)).first()
    if not lst:
        raise ToolError("List not found.")
    M._assert_board_member(lst.board_id, user.id, db)
    cards = sorted((c for c in lst.cards if not c.is_archived and (include_done or not _done(c))), key=lambda c: (c.position, c.id))
    return {"list": lst.title, "board_id": lst.board_id, "cards": [_card_brief(c) for c in cards]}


@tool("get_card", "Everything on a card: description, dates, members, labels, checklists, comments and attachments.",
      {"card_id": I("Card id.")}, ["card_id"], read_only=True)
def t_get_card(db, user, card_id):
    return _card_full(M.get_card(card_id=int(card_id), db=db, current_user=user))


@tool("get_my_cards", "Cards assigned to you across all your boards.",
      {"include_done": B("Include completed cards (default false).")}, read_only=True)
def t_my_cards(db, user, include_done=False):
    rows = M.my_tasks(db=db, current_user=user)
    out = []
    for r in rows:
        if r["is_archived"] or (r["is_completed"] and not include_done):
            continue
        item = {"id": r["id"], "title": r["title"], "board": r["board_title"], "board_id": r["board_id"], "list": r["list"]}
        if r["deadline"]: item["due"] = _wall(r["deadline"])
        if r["priority"]: item["priority"] = r["priority"]["name"]
        if r["is_completed"]: item["done"] = True
        out.append(item)
    return out


@tool("search_cards",
      "Find cards by text and filters, on one board or all your boards. All filters are optional and combine.",
      {"query": S("Words to look for in the title or description."), "board_id": I("Only this board."),
       "member": S("Assigned to this member (username or name)."), "label": S("Has this label (name)."),
       "list": S("In a list with this name."), "done": B("true = only completed, false = only open."),
       "overdue": B("Only overdue cards."), "due_before": S(DATE), "due_after": S(DATE),
       "unassigned": B("Only cards with no members."), "limit": I("Most results (default 50, max 200).")}, read_only=True)
def t_search(db, user, query=None, board_id=None, member=None, label=None, list=None, done=None, overdue=None,
             due_before=None, due_after=None, unassigned=None, limit=50):
    ids = [int(board_id)] if board_id else _my_board_ids(db, user)
    if board_id:
        _board_or_error(board_id, db, user)
    cards = (db.query(models.Card).join(models.List, models.List.id == models.Card.list_id)
             .filter(models.List.board_id.in_(ids), models.Card.is_archived.is_(False), models.List.is_archived.is_(False)).all())
    words = [w.lower() for w in (query or "").split() if w]
    before = _parse_date(due_before, "due_before") if due_before else None
    after = _parse_date(due_after, "due_after") if due_after else None
    out = []
    for c in cards:
        text = f"{c.title} {c.description or ''}".lower()
        if words and not all(w in text for w in words): continue
        if member:
            m = str(member).lstrip("@").lower()
            if not any(m == u.username.lower() or m in (u.full_name or "").lower() for u in c.members): continue
        if label and not any((l.name or "").lower() == str(label).lower() for l in c.labels): continue
        if list and c.list.title.lower() != str(list).lower(): continue
        if done is not None and _done(c) != bool(done): continue
        if overdue and not _is_overdue(c): continue
        if unassigned and c.members: continue
        if before and not (c.deadline and c.deadline.replace(tzinfo=None) <= before): continue
        if after and not (c.deadline and c.deadline.replace(tzinfo=None) >= after): continue
        out.append({**_card_brief(c), "board": c.list.board.title, "board_id": c.list.board_id})
    out.sort(key=lambda x: (x.get("due") or "9999", x["id"]))
    lim = max(1, min(int(limit or 50), 200))
    return {"total": len(out), "cards": out[:lim]}


@tool("get_board_members", "People on a board, with their roles.", {"board_id": I("Board id.")}, ["board_id"], read_only=True)
def t_members(db, user, board_id):
    _board_or_error(board_id, db, user)
    return [{**_person(m.user), "role": m.role} for m in db.query(models.BoardMember).filter(models.BoardMember.board_id == int(board_id)).all() if m.user]


@tool("get_board_labels", "A board's labels.", {"board_id": I("Board id.")}, ["board_id"], read_only=True)
def t_labels(db, user, board_id):
    _board_or_error(board_id, db, user)
    return [{"id": l.id, "name": l.name, "color": l.color} for l in db.query(models.Label).filter(models.Label.board_id == int(board_id)).all()]


@tool("get_card_comments", "All comments on a card, oldest first.", {"card_id": I("Card id.")}, ["card_id"], read_only=True)
def t_comments(db, user, card_id):
    rows = M.list_comments(card_id=int(card_id), db=db, current_user=user)
    return [{"id": c.id, "author": c.author.username if c.author else None, "at": _ts(c.created_at), "text": c.content} for c in rows]


def _activity_rows(rows):
    return [{"at": _ts(a.created_at), "who": a.user.username if a.user else None, "action": a.action,
             "what": a.entity_title, "details": a.details or None, "card_id": a.card_id} for a in rows]


@tool("get_board_activity",
      "The board's activity log (who did what, when): card created/moved/completed, comments, due dates and more.",
      {"board_id": I("Board id."), "since": S(DATE + ". Default: 30 days ago."), "until": S(DATE + ". Default: now."),
       "member": S("Only this person's actions (username or name)."), "action": S("Only actions starting with this, e.g. 'card.completed', 'comment', 'card.moved'."),
       "limit": I("Most entries (default 200, max 1000).")}, ["board_id"], read_only=True)
def t_board_activity(db, user, board_id, since=None, until=None, member=None, action=None, limit=200):
    _board_or_error(board_id, db, user)
    start, end = _range(since, until)
    off = timedelta(hours=M.APP_UTC_OFFSET_HOURS)
    q = db.query(models.Activity).filter(models.Activity.board_id == int(board_id),
                                         models.Activity.created_at >= (start - off).replace(tzinfo=timezone.utc),
                                         models.Activity.created_at < (end - off).replace(tzinfo=timezone.utc))
    if member:
        q = q.filter(models.Activity.user_id == _find_user(int(board_id), member, db).id)
    if action:
        q = q.filter(models.Activity.action.like(f"{action}%"))
    rows = q.order_by(models.Activity.id.desc()).limit(max(1, min(int(limit or 200), 1000))).all()
    return {"from": start.strftime("%Y-%m-%d %H:%M"), "to": end.strftime("%Y-%m-%d %H:%M"), "entries": _activity_rows(rows)}


@tool("get_card_activity", "The history of one card.", {"card_id": I("Card id.")}, ["card_id"], read_only=True)
def t_card_activity(db, user, card_id):
    return _activity_rows(M.card_activity(card_id=int(card_id), db=db, current_user=user))


@tool("get_attachments", "Files attached to a card (download them in the app).", {"card_id": I("Card id.")}, ["card_id"], read_only=True)
def t_attachments(db, user, card_id):
    rows = M.list_attachments(card_id=int(card_id), db=db, current_user=user)
    return [{"id": a.id, "name": a.filename, "size_bytes": a.file_size, "type": a.content_type,
             "uploaded_by": a.uploader.username if a.uploader else None, "at": _ts(a.created_at)} for a in rows]


# Reports (meetasco extras) ──────────────────────────────────────────────────
@tool("member_report",
      "Who has done what: per member, cards completed, created, moved and comments in a period, plus what's assigned to "
      "them now (open, done, overdue). Use for standups, weekly reports and performance overviews.",
      {"board_id": I("One board. Leave out for all your boards."), "since": S(DATE + ". Default: 30 days ago."),
       "until": S(DATE + ". Default: now."), "member": S("Only this person (username or name).")}, read_only=True)
def t_member_report(db, user, board_id=None, since=None, until=None, member=None):
    ids = [int(board_id)] if board_id else _my_board_ids(db, user)
    if board_id:
        _board_or_error(board_id, db, user)
    start, end = _range(since, until)
    off = timedelta(hours=M.APP_UTC_OFFSET_HOURS)
    acts = (db.query(models.Activity).filter(models.Activity.board_id.in_(ids),
                                             models.Activity.created_at >= (start - off).replace(tzinfo=timezone.utc),
                                             models.Activity.created_at < (end - off).replace(tzinfo=timezone.utc)).all())
    cards = (db.query(models.Card).join(models.List, models.List.id == models.Card.list_id)
             .filter(models.List.board_id.in_(ids), models.Card.is_archived.is_(False)).all())
    people: dict = {}

    def P(u):
        return people.setdefault(u.id, {"username": u.username, "name": u.full_name, "completed": [], "created": 0, "moved": 0,
                                        "comments": 0, "other_actions": 0, "assigned_open": 0, "assigned_done": 0,
                                        "assigned_overdue": [], "open_cards": []})
    for m in db.query(models.BoardMember).filter(models.BoardMember.board_id.in_(ids)).all():
        if m.user: P(m.user)
    for a in acts:
        if not a.user: continue
        p = P(a.user)
        moved_to_done = False
        if a.action == "card.moved" and "→" in (a.details or ""):
            src, dst = [x.strip() for x in a.details.rsplit("→", 1)]
            moved_to_done = _done_list(dst) and not _done_list(src)
        if a.action == "card.completed" or moved_to_done:
            if not any(x["card_id"] == a.card_id for x in p["completed"]):       # ticked and moved = one completion
                p["completed"].append({"card": a.entity_title, "card_id": a.card_id, "at": _ts(a.created_at),
                                       "how": "moved to " + a.details.rsplit("→", 1)[1].strip() if moved_to_done else "marked done"})
            if moved_to_done: p["moved"] += 1
        if a.action == "card.completed" or moved_to_done: pass
        elif a.action == "card.created": p["created"] += 1
        elif a.action == "card.moved": p["moved"] += 1
        elif a.action.startswith("comment."): p["comments"] += 1
        else: p["other_actions"] += 1
    for c in cards:
        for u in c.members:
            p = P(u)
            if _done(c): p["assigned_done"] += 1
            else:
                p["assigned_open"] += 1
                p["open_cards"].append({"id": c.id, "title": c.title, "list": c.list.title, **({"due": _wall(c.deadline)} if c.deadline else {})})
                if _is_overdue(c): p["assigned_overdue"].append({"id": c.id, "title": c.title, "due": _wall(c.deadline)})
    rows = list(people.values())
    if member:
        s = str(member).lstrip("@").lower()
        rows = [r for r in rows if r["username"].lower() == s or s in (r["name"] or "").lower()]
    for r in rows:
        r["completed_count"] = len(r["completed"])
        r["open_cards"] = r["open_cards"][:25]
    rows.sort(key=lambda r: (-r["completed_count"], r["username"]))
    return {"from": start.strftime("%Y-%m-%d %H:%M"), "to": end.strftime("%Y-%m-%d %H:%M"), "boards": len(ids), "members": rows,
            "unassigned_open_cards": sum(1 for c in cards if not c.members and not _done(c))}


@tool("board_summary",
      "Status of a board: cards per list, done %, overdue, due in the next 7 days, by priority, by label and unassigned work.",
      {"board_id": I("Board id.")}, ["board_id"], read_only=True)
def t_board_summary(db, user, board_id):
    _board_or_error(board_id, db, user)
    b = M._load_board_full(int(board_id), db)
    now = M._wall_now().replace(tzinfo=None)
    cards = [c for l in b.lists if not l.is_archived for c in l.cards if not c.is_archived]
    open_ = [c for c in cards if not _done(c)]
    week = [c for c in open_ if c.deadline and now <= c.deadline.replace(tzinfo=None) < now + timedelta(days=7)]
    by = lambda key: {k: v for k, v in sorted(  # noqa: E731
        ((k, sum(1 for c in open_ if key(c) == k)) for k in {key(c) for c in open_}), key=lambda kv: -kv[1])}
    labels: dict = {}
    for c in open_:
        for l in c.labels or []:
            labels[l.name or l.color] = labels.get(l.name or l.color, 0) + 1
    return {
        "board": b.title, "total_cards": len(cards), "done": len(cards) - len(open_),
        "done_percent": round(100 * (len(cards) - len(open_)) / len(cards)) if cards else 0,
        "lists": [{"list": l.title, "open": sum(1 for c in l.cards if not c.is_archived and not _done(c)),
                   "done": sum(1 for c in l.cards if not c.is_archived and _done(c))}
                  for l in sorted((x for x in b.lists if not x.is_archived), key=lambda x: x.position)],
        "overdue": [_card_brief(c) for c in open_ if _is_overdue(c)],
        "due_next_7_days": [_card_brief(c) for c in sorted(week, key=lambda c: c.deadline)],
        "open_by_priority": by(lambda c: c.priority.name if c.priority else "none"),
        "open_by_label": labels,
        "unassigned_open": [{"id": c.id, "title": c.title, "list": c.list.title} for c in open_ if not c.members][:50],
    }


@tool("team_workload", "How busy each member is on a board (open cards, overdue, due soon).",
      {"board_id": I("Board id.")}, ["board_id"], read_only=True)
def t_workload(db, user, board_id):
    return M.board_workload(board_id=int(board_id), db=db, current_user=user)


# Writing ────────────────────────────────────────────────────────────────────
@tool("create_board", "Make a new board (you become its owner).",
      {"title": S("Board name."), "description": S("What it's for."), "lists": {"type": "array", "items": {"type": "string"}, "description": "List names to add, in order (e.g. To do, Doing, Done)."}},
      ["title"])
def t_create_board(db, user, title, description="", lists=None):
    b = M.create_board(board_in=schemas.BoardCreate(title=title, description=description or ""), db=db, current_user=user)
    made = [M.create_list(board_id=b.id, list_in=schemas.ListCreate(title=n), db=db, current_user=user).id for n in (lists or [])]
    return {"id": b.id, "title": b.title, "list_ids": made, "url": _app_url(f"/boards/{b.id}")}


@tool("update_board", "Rename a board or change its description.",
      {"board_id": I("Board id."), "title": S("New name."), "description": S("New description.")}, ["board_id"])
def t_update_board(db, user, board_id, title=None, description=None):
    b = M.update_board(board_id=int(board_id), board_in=schemas.BoardUpdate(title=title, description=description), db=db, current_user=user)
    return {"id": b.id, "title": b.title, "description": b.description}


@tool("add_list", "Add a list to a board (at the end).", {"board_id": I("Board id."), "title": S("List name.")}, ["board_id", "title"])
def t_add_list(db, user, board_id, title):
    l = M.create_list(board_id=int(board_id), list_in=schemas.ListCreate(title=title), db=db, current_user=user)
    return {"id": l.id, "title": l.title}


@tool("rename_list", "Rename a list.", {"list_id": I("List id."), "title": S("New name.")}, ["list_id", "title"])
def t_rename_list(db, user, list_id, title):
    l = M.update_list(list_id=int(list_id), list_in=schemas.ListUpdate(title=title), db=db, current_user=user)
    return {"id": l.id, "title": l.title}


@tool("archive_list", "Archive a list and its cards (can be restored in the app).", {"list_id": I("List id.")}, ["list_id"], destructive=True)
def t_archive_list(db, user, list_id):
    M.archive_list(list_id=int(list_id), db=db, current_user=user)
    return {"archived_list": int(list_id)}


def _apply_card_extras(db, user, card, members=None, labels=None, checklist=None, checklist_title="Checklist"):
    board_id = card.list.board_id
    for who in members or []:
        M.add_card_member(card_id=card.id, user_id=_find_user(board_id, who, db).id, db=db, current_user=user)
    for lab in labels or []:
        found = _find_label(board_id, lab, db, create_color="#6b7280")
        if found is None:
            found = M.create_label(board_id=board_id, label_in=schemas.LabelCreate(name=str(lab), color="#6b7280"), db=db, current_user=user)
        M.add_card_label(card_id=card.id, label_id=found.id, db=db, current_user=user)
    if checklist:
        cl_card = M.create_checklist(card_id=card.id, body=schemas.ChecklistCreate(title=checklist_title or "Checklist"), db=db, current_user=user)
        cl = sorted(cl_card.checklists, key=lambda x: x.id)[-1]
        for text in checklist:
            M.add_checklist_item(checklist_id=cl.id, body=schemas.ChecklistItemCreate(text=str(text)), db=db, current_user=user)


@tool("add_card",
      "Create a card in a list. Optionally set description (Markdown), due/start dates, priority, members, labels "
      "(missing labels are created) and a checklist.",
      {"list_id": I("List id."), "title": S("Card title."), "description": S("Markdown. '- [ ] item' lines become checkboxes."),
       "due": S(DATE), "start": S(DATE), "priority": S("Priority name (see get_board)."),
       "members": {"type": "array", "items": {"type": "string"}, "description": "Usernames or names to assign."},
       "labels": {"type": "array", "items": {"type": "string"}, "description": "Label names."},
       "checklist": {"type": "array", "items": {"type": "string"}, "description": "Checklist items."},
       "checklist_title": S("Checklist name (default 'Checklist').")},
      ["list_id", "title"])
def t_add_card(db, user, list_id, title, description="", due=None, start=None, priority=None, members=None, labels=None,
               checklist=None, checklist_title="Checklist"):
    card = M.create_card(list_id=int(list_id), card_in=schemas.CardCreate(title=title, description=description or "",
                                                                          deadline=_parse_date(due, "due")), db=db, current_user=user)
    extra = {}
    if start: extra["start_date"] = _parse_date(start, "start")
    if priority: extra["priority_id"] = _find_priority(card.list.board_id, priority, db)
    if extra:
        card = M.update_card(card_id=card.id, card_in=schemas.CardUpdate(**extra), db=db, current_user=user)
    _apply_card_extras(db, user, card, members, labels, checklist, checklist_title)
    db.refresh(card)
    return _card_full(card)


@tool("update_card",
      "Change a card. Only the fields you pass change. Use clear_due / clear_start to remove dates.",
      {"card_id": I("Card id."), "title": S("New title."), "description": S("Replace the description (Markdown)."),
       "append_description": S("Add this Markdown to the end of the description."),
       "due": S(DATE), "clear_due": B("Remove the due date."), "start": S(DATE), "clear_start": B("Remove the start date."),
       "priority": S("Priority name, or 'none'."), "done": B("Mark done (true) or not done (false).")},
      ["card_id"])
def t_update_card(db, user, card_id, title=None, description=None, append_description=None, due=None, clear_due=False,
                  start=None, clear_start=False, priority=None, done=None):
    card = M.get_card(card_id=int(card_id), db=db, current_user=user)
    ch: dict = {}
    if title is not None: ch["title"] = title
    if description is not None: ch["description"] = description
    if append_description:
        base = ch.get("description", card.description or "")
        ch["description"] = (base.rstrip() + "\n\n" if base.strip() else "") + append_description
    if due: ch["deadline"] = _parse_date(due, "due")
    if clear_due: ch["deadline"] = None
    if start: ch["start_date"] = _parse_date(start, "start")
    if clear_start: ch["start_date"] = None
    if priority is not None: ch["priority_id"] = _find_priority(card.list.board_id, priority, db)
    if done is not None: ch["is_completed"] = bool(done)
    if not ch:
        raise ToolError("Nothing to change: pass at least one field.")
    return _card_full(M.update_card(card_id=card.id, card_in=schemas.CardUpdate(**ch), db=db, current_user=user))


@tool("move_card", "Move a card to another list (same board), optionally to a position (0 = top).",
      {"card_id": I("Card id."), "list": S("Target list id or name."), "position": I("0-based position in the target list (default: bottom).")},
      ["card_id", "list"])
def t_move_card(db, user, card_id, list, position=None):
    card = M.get_card(card_id=int(card_id), db=db, current_user=user)
    target = _find_list(card.list.board_id, list, db)
    if target.id != card.list_id:
        card = M.update_card(card_id=card.id, card_in=schemas.CardUpdate(list_id=target.id), db=db, current_user=user)
    if position is not None:
        ids = [c.id for c in sorted((c for c in target.cards if not c.is_archived and c.id != card.id), key=lambda c: (c.position, c.id))]
        ids.insert(max(0, min(int(position), len(ids))), card.id)
        M.reorder_cards(list_id=target.id, body=schemas.ReorderCards(card_ids=ids), db=db, current_user=user)
    db.refresh(card)
    return _card_brief(card)


@tool("archive_card", "Archive a card (it can be restored with restore_card).", {"card_id": I("Card id.")}, ["card_id"], destructive=True)
def t_archive_card(db, user, card_id):
    c = M.archive_card(card_id=int(card_id), db=db, current_user=user)
    return {"archived": c.id, "title": c.title}


@tool("restore_card", "Bring back an archived card.", {"card_id": I("Card id.")}, ["card_id"])
def t_restore_card(db, user, card_id):
    return _card_brief(M.restore_card(card_id=int(card_id), db=db, current_user=user))


@tool("add_comment", "Comment on a card. @username mentions notify that member.",
      {"card_id": I("Card id."), "text": S("The comment.")}, ["card_id", "text"])
def t_add_comment(db, user, card_id, text):
    c = M.create_comment(card_id=int(card_id), body=schemas.CommentCreate(content=text), db=db, current_user=user)
    return {"id": c.id, "card_id": int(card_id), "text": c.content}


@tool("update_comment", "Edit one of your comments.", {"comment_id": I("Comment id."), "text": S("New text.")}, ["comment_id", "text"])
def t_update_comment(db, user, comment_id, text):
    c = M.update_comment(comment_id=int(comment_id), body=schemas.CommentUpdate(content=text), db=db, current_user=user)
    return {"id": c.id, "text": c.content}


@tool("add_checklist", "Add a checklist with items to a card.",
      {"card_id": I("Card id."), "title": S("Checklist name."), "items": {"type": "array", "items": {"type": "string"}, "description": "Items."}},
      ["card_id", "items"])
def t_add_checklist(db, user, card_id, items, title="Checklist"):
    card = M.get_card(card_id=int(card_id), db=db, current_user=user)
    _apply_card_extras(db, user, card, checklist=items or [], checklist_title=title)
    db.refresh(card)
    return _card_full(card)["checklists"]


@tool("add_checklist_item", "Add an item to an existing checklist.", {"checklist_id": I("Checklist id (see get_card)."), "text": S("Item text.")},
      ["checklist_id", "text"])
def t_add_item(db, user, checklist_id, text):
    card = M.add_checklist_item(checklist_id=int(checklist_id), body=schemas.ChecklistItemCreate(text=text), db=db, current_user=user)
    return _card_full(card)["checklists"]


@tool("update_checklist_item", "Tick / untick a checklist item or change its text.",
      {"item_id": I("Checklist item id (see get_card)."), "done": B("Ticked or not."), "text": S("New text.")}, ["item_id"])
def t_update_item(db, user, item_id, done=None, text=None):
    card = M.update_checklist_item(item_id=int(item_id), body=schemas.ChecklistItemUpdate(is_done=done, text=text), db=db, current_user=user)
    return _card_full(card)["checklists"]


@tool("delete_checklist_item", "Remove a checklist item.", {"item_id": I("Checklist item id.")}, ["item_id"], destructive=True)
def t_delete_item(db, user, item_id):
    card = M.delete_checklist_item(item_id=int(item_id), db=db, current_user=user)
    return _card_full(card)["checklists"]


@tool("add_label_to_card", "Put a label on a card. A label name that doesn't exist yet is created (pass color to choose it).",
      {"card_id": I("Card id."), "label": S("Label name or id."), "color": S("Hex colour for a new label, e.g. #22c55e.")}, ["card_id", "label"])
def t_add_label(db, user, card_id, label, color=None):
    card = M.get_card(card_id=int(card_id), db=db, current_user=user)
    found = _find_label(card.list.board_id, label, db, create_color=color or "#6b7280")
    if found is None:
        found = M.create_label(board_id=card.list.board_id, label_in=schemas.LabelCreate(name=str(label), color=color or "#6b7280"), db=db, current_user=user)
    M.add_card_label(card_id=card.id, label_id=found.id, db=db, current_user=user)
    db.refresh(card)
    return _card_brief(card)


@tool("remove_label_from_card", "Take a label off a card.", {"card_id": I("Card id."), "label": S("Label name or id.")}, ["card_id", "label"])
def t_remove_label(db, user, card_id, label):
    card = M.get_card(card_id=int(card_id), db=db, current_user=user)
    M.remove_card_label(card_id=card.id, label_id=_find_label(card.list.board_id, label, db).id, db=db, current_user=user)
    db.refresh(card)
    return _card_brief(card)


@tool("assign_member", "Assign a board member to a card.", {"card_id": I("Card id."), "member": S("Username or name.")}, ["card_id", "member"])
def t_assign(db, user, card_id, member):
    card = M.get_card(card_id=int(card_id), db=db, current_user=user)
    M.add_card_member(card_id=card.id, user_id=_find_user(card.list.board_id, member, db).id, db=db, current_user=user)
    db.refresh(card)
    return _card_brief(card)


@tool("unassign_member", "Remove a member from a card.", {"card_id": I("Card id."), "member": S("Username or name.")}, ["card_id", "member"])
def t_unassign(db, user, card_id, member):
    card = M.get_card(card_id=int(card_id), db=db, current_user=user)
    M.remove_card_member(card_id=card.id, user_id=_find_user(card.list.board_id, member, db).id, db=db, current_user=user)
    db.refresh(card)
    return _card_brief(card)


# ── JSON-RPC plumbing ────────────────────────────────────────────────────────
def _rpc_error(id_, code, message):
    return {"jsonrpc": "2.0", "id": id_, "error": {"code": code, "message": message}}


def _call_tool(name: str, args: dict, db: Session, user: models.User) -> dict:
    entry = TOOLS.get(name)
    if not entry:
        return {"content": [{"type": "text", "text": f"Unknown tool {name!r}."}], "isError": True}
    allowed = entry["def"]["inputSchema"]["properties"].keys()
    extra = [k for k in args if k not in allowed]
    if extra:
        return {"content": [{"type": "text", "text": f"Unknown argument(s): {', '.join(extra)}."}], "isError": True}
    try:
        result = entry["fn"](db, user, **{k: v for k, v in args.items() if v is not None})
    except ToolError as e:
        db.rollback()
        return {"content": [{"type": "text", "text": str(e)}], "isError": True}
    except HTTPException as e:
        db.rollback()
        msg = e.detail if isinstance(e.detail, str) else json.dumps(e.detail)
        if e.status_code == 403 and not msg:
            msg = "You don't have permission to do that on this board."
        return {"content": [{"type": "text", "text": f"{msg or 'Not allowed'} (HTTP {e.status_code})"}], "isError": True}
    except TypeError as e:
        db.rollback()
        return {"content": [{"type": "text", "text": f"Bad arguments: {e}"}], "isError": True}
    except (ValueError, KeyError) as e:
        db.rollback()
        return {"content": [{"type": "text", "text": f"Couldn't do that: {e}"}], "isError": True}
    text = json.dumps(result, default=str, ensure_ascii=False, separators=(",", ":"))
    return {"content": [{"type": "text", "text": text}]}


def _handle(msg: Any, db: Session, user: models.User) -> Optional[dict]:
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or "method" not in msg:
        return _rpc_error(msg.get("id") if isinstance(msg, dict) else None, -32600, "Invalid request")
    id_, method, params = msg.get("id"), msg["method"], msg.get("params") or {}
    if id_ is None:                    # a notification (e.g. notifications/initialized): nothing to answer
        return None
    if method == "initialize":
        asked = params.get("protocolVersion")
        return {"jsonrpc": "2.0", "id": id_, "result": {
            "protocolVersion": asked if asked in PROTOCOLS else PROTOCOLS[0],
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": SERVER_INFO, "instructions": INSTRUCTIONS}}
    if method == "ping":
        return {"jsonrpc": "2.0", "id": id_, "result": {}}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": id_, "result": {"tools": [t["def"] for t in TOOLS.values()]}}
    if method == "tools/call":
        name = params.get("name")
        args = params.get("arguments") or {}
        if not isinstance(args, dict):
            return _rpc_error(id_, -32602, "arguments must be an object")
        return {"jsonrpc": "2.0", "id": id_, "result": _call_tool(name, args, db, user)}
    if method in ("resources/list", "prompts/list"):
        return {"jsonrpc": "2.0", "id": id_, "result": {method.split("/")[0]: []}}
    return _rpc_error(id_, -32601, f"Method not found: {method}")


def register(app, main_module):
    global M
    M = main_module

    @app.post("/api/mcp")
    async def mcp_endpoint(request: Request, db: Session = Depends(get_db)):
        raw = (request.headers.get("authorization") or "")
        token = raw[7:].strip() if raw.lower().startswith("bearer ") else ""
        user = user_from_token(token, db)
        if not user:
            import mcp_oauth
            # tells Claude where to sign in (OAuth discovery), or to use a personal access token
            meta = mcp_oauth.resource_metadata_url(request)
            www = f'Bearer realm="meetasco", resource_metadata="{meta}"' + (', error="invalid_token"' if token else "")
            return JSONResponse({"error": "invalid_token", "error_description":
                                 "Sign in with meetasco, or send a personal access token (Settings → Connect Claude) as 'Authorization: Bearer mtk_…'."},
                                status_code=401, headers={"WWW-Authenticate": www})
        try:
            body = await request.json()
        except Exception:
            return JSONResponse(_rpc_error(None, -32700, "Parse error"), status_code=400)
        from starlette.concurrency import run_in_threadpool
        if isinstance(body, list):
            out = [r for r in [await run_in_threadpool(_handle, m, db, user) for m in body] if r is not None]
            return JSONResponse(out) if out else Response(status_code=202)
        res = await run_in_threadpool(_handle, body, db, user)
        return JSONResponse(res) if res is not None else Response(status_code=202)

    @app.get("/api/mcp")
    def mcp_get():
        # no server-to-client stream: this server only answers requests
        return Response(status_code=405, headers={"Allow": "POST"})

    @app.delete("/api/mcp")
    def mcp_delete():
        return Response(status_code=405, headers={"Allow": "POST"})

    # ── personal access tokens (profile page) ──
    @app.get("/api/tokens")
    def list_tokens(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
        rows = db.query(models.ApiToken).filter(models.ApiToken.user_id == current_user.id).order_by(models.ApiToken.id.desc()).all()
        return [_token_out(t) for t in rows]

    @app.post("/api/tokens", status_code=201)
    def create_token(body: TokenIn, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
        name = re.sub(r"\s+", " ", (body.name or "").strip())[:60] or "Claude"
        if db.query(models.ApiToken).filter(models.ApiToken.user_id == current_user.id).count() >= MAX_TOKENS_PER_USER:
            raise HTTPException(400, f"You can have up to {MAX_TOKENS_PER_USER} tokens. Revoke one you no longer use.")
        raw = "mtk_" + secrets.token_urlsafe(32)
        t = models.ApiToken(user_id=current_user.id, name=name, token_hash=_hash(raw), prefix=raw[:10])
        db.add(t)
        M._log(db, None, current_user, "token.created", "user", current_user.id, current_user.username, f"Access token '{name}'")
        db.commit()
        db.refresh(t)
        return {**_token_out(t), "token": raw}       # the only time the full token is ever shown

    @app.delete("/api/tokens/{token_id}", status_code=204)
    def revoke_token(token_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
        t = db.query(models.ApiToken).filter(models.ApiToken.id == token_id, models.ApiToken.user_id == current_user.id).first()
        if not t:
            raise HTTPException(404)
        M._log(db, None, current_user, "token.revoked", "user", current_user.id, current_user.username, f"Access token '{t.name}'")
        db.delete(t)
        db.commit()
