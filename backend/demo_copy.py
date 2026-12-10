"""
Private copies of demo boards.

A demo board (Board.is_demo) is a template. Everyone who isn't one of its real members gets their
own copy the first time they open their boards: they own it, can do anything on it, and nobody
else can see it. The original is never changed by them.

What is copied: priorities, labels, custom roles, the member-permission row, lists (with their
rules), cards (text, dates, priority, labels, cover, done state, position), checklists, comments
and pending duplicate alerts. Card assignees become the copy's owner (the original assignees are
not members of the copy). Attachments and old activity are not copied: files are shared storage,
and the copy starts with a fresh history.
"""
import json
from typing import Optional

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

import models


def _ids(text) -> list:
    try:
        v = json.loads(text) if text else []
        return v if isinstance(v, list) else []
    except ValueError:
        return []


def find_copy(db: Session, demo_id: int, user_id: int) -> Optional[models.Board]:
    return (db.query(models.Board)
            .filter(models.Board.demo_source_id == demo_id, models.Board.owner_id == user_id)
            .first())


def make_copy(db: Session, demo: models.Board, user: models.User) -> models.Board:
    """Clone `demo` for `user` (idempotent: returns the existing copy if there is one)."""
    existing = find_copy(db, demo.id, user.id)
    if existing:
        return existing

    board = models.Board(title=demo.title, description=demo.description or "", color=demo.color,
                         cover_image_url=None, owner_id=user.id, demo_source_id=demo.id)
    db.add(board)
    try:
        db.flush()
    except IntegrityError:            # another request made the copy at the same moment
        db.rollback()
        return find_copy(db, demo.id, user.id)
    db.add(models.BoardMember(board_id=board.id, user_id=user.id, role="owner"))

    prio = {}
    for p in demo.priorities:
        np = models.Priority(board_id=board.id, name=p.name, color=p.color, position=p.position)
        db.add(np); db.flush(); prio[p.id] = np.id
    lab = {}
    for l in db.query(models.Label).filter(models.Label.board_id == demo.id).all():
        nl = models.Label(board_id=board.id, name=l.name, color=l.color)
        db.add(nl); db.flush(); lab[l.id] = nl
    role = {}
    for r in db.query(models.BoardRole).filter(models.BoardRole.board_id == demo.id).all():
        cols = {c.name: getattr(r, c.name) for c in models.BoardRole.__table__.columns if c.name not in ("id", "board_id")}
        nr = models.BoardRole(board_id=board.id, **cols)
        db.add(nr); db.flush(); role[r.id] = nr.id
    for bp in db.query(models.BoardPermission).filter(models.BoardPermission.board_id == demo.id).all():
        cols = {c.name: getattr(bp, c.name) for c in models.BoardPermission.__table__.columns if c.name not in ("id", "board_id")}
        db.add(models.BoardPermission(board_id=board.id, **cols))

    card_map = {}
    for lst in sorted(demo.lists, key=lambda x: x.position or 0):
        if lst.is_archived:
            continue
        allowed = []
        for t in _ids(lst.allowed_roles):
            if isinstance(t, str) and t.startswith("role:"):
                old = int(t.split(":", 1)[1]) if t.split(":", 1)[1].isdigit() else None
                if old in role:
                    allowed.append(f"role:{role[old]}")
            elif t in ("admin", "member"):
                allowed.append(t)
        people = [user.id] if _ids(lst.auto_assign_ids) else []
        watchers = [user.id] if _ids(lst.notify_ids) else []
        nl = models.List(
            board_id=board.id, title=lst.title, position=lst.position, color=lst.color, description=lst.description,
            auto_complete=lst.auto_complete, reopen_on_leave=lst.reopen_on_leave, wip_limit=lst.wip_limit,
            allowed_roles=json.dumps(sorted(set(allowed))) if allowed else None, restrict_leave=lst.restrict_leave,
            auto_assign_ids=json.dumps(people) if people else None, notify_ids=json.dumps(watchers) if watchers else None,
        )
        db.add(nl); db.flush()
        for c in sorted(lst.cards, key=lambda x: x.position or 0):
            if c.is_archived:
                continue
            nc = models.Card(
                list_id=nl.id, title=c.title, description=c.description or "", deadline=c.deadline, start_date=c.start_date,
                is_completed=c.is_completed, position=c.position, priority_id=prio.get(c.priority_id),
                cover_color=c.cover_color, created_at=c.created_at,
            )
            db.add(nc); db.flush()
            card_map[c.id] = nc
            for l in c.labels:
                if l.id in lab:
                    nc.labels.append(lab[l.id])
            if c.members:
                nc.members.append(user)
            for cl in c.checklists:
                ncl = models.Checklist(card_id=nc.id, title=cl.title, position=cl.position)
                db.add(ncl); db.flush()
                for it in cl.items:
                    db.add(models.ChecklistItem(checklist_id=ncl.id, text=it.text, is_done=it.is_done, position=it.position))
            for cm in c.comments:
                db.add(models.Comment(card_id=nc.id, content=cm.content, author_id=cm.author_id, created_at=cm.created_at))

    for f in db.query(models.DuplicateFlag).filter(models.DuplicateFlag.board_id == demo.id,
                                                    models.DuplicateFlag.status == "pending").all():
        a, b = card_map.get(f.card_id), card_map.get(f.similar_id)
        if a and b:
            db.add(models.DuplicateFlag(board_id=board.id, card_id=a.id, similar_id=b.id, score=f.score,
                                        reasons=f.reasons, status="pending", created_by=user.id))

    db.add(models.Activity(board_id=board.id, user_id=user.id, action="board.created", entity_type="board",
                           entity_id=board.id, entity_title=board.title, details="your own copy of the demo"))
    db.commit()
    db.refresh(board)
    return board


def ensure_copies(db: Session, user: models.User) -> None:
    """Give `user` a copy of every live demo board they aren't a real member of."""
    demos = db.query(models.Board).filter(models.Board.is_demo.is_(True), models.Board.is_archived.is_(False)).all()
    for d in demos:
        if d.owner_id == user.id:
            continue
        member = db.query(models.BoardMember).filter(models.BoardMember.board_id == d.id,
                                                     models.BoardMember.user_id == user.id).first()
        if member:
            continue
        if not find_copy(db, d.id, user.id):
            make_copy(db, d, user)
