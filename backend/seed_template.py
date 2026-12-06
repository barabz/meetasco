"""
Creates a "Website Redesign" template board directly in the DB.
Run with the backend venv: .\.venv\Scripts\python seed_template.py
"""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))

from datetime import datetime, timedelta
from database import SessionLocal
import models

db = SessionLocal()

try:
    def d(offset_days: int):
        return datetime.utcnow() + timedelta(days=offset_days)

    # -- Remove any partially-created board 3 from previous run --
    old = db.query(models.Board).filter(models.Board.title == "Website Redesign").first()
    if old:
        db.delete(old)
        db.commit()
        print("Removed previous 'Website Redesign' board")

    # -- Fetch existing users --
    admin = db.query(models.User).filter(models.User.username == "admin").first()
    john  = db.query(models.User).filter(models.User.username == "john").first()
    jane  = db.query(models.User).filter(models.User.username == "jane").first()
    if not (admin and john and jane):
        print("ERROR: Run seed.py first to create users.")
        sys.exit(1)

    # -- Board --
    board = models.Board(
        title="Website Redesign",
        description="Full redesign of the company website — UX, dev, and launch.",
        color="#5A90A8",
        owner_id=admin.id,
    )
    db.add(board)
    db.flush()

    # -- Memberships --
    for user, role in [(admin, "owner"), (john, "admin"), (jane, "member")]:
        db.add(models.BoardMember(board_id=board.id, user_id=user.id, role=role))

    # -- Default permissions --
    db.add(models.BoardPermission(board_id=board.id, role="member",
        can_add_list=True, can_add_card=True, can_edit_card=True,
        can_delete_card=False, can_delete_list=False,
        can_manage_labels=False, can_assign_members=True, can_manage_members=False))
    db.add(models.BoardPermission(board_id=board.id, role="admin",
        can_add_list=True, can_add_card=True, can_edit_card=True,
        can_delete_card=True, can_delete_list=True,
        can_manage_labels=True, can_assign_members=True, can_manage_members=True))

    # -- Labels --
    def label(name, color):
        l = models.Label(name=name, color=color, board_id=board.id)
        db.add(l); db.flush(); return l

    lbl_design  = label("Design",   "#C46644")
    lbl_dev     = label("Dev",      "#5A90A8")
    lbl_content = label("Content",  "#7B8C60")
    lbl_bug     = label("Bug",      "#B85040")
    lbl_urgent  = label("Urgent",   "#D97757")

    # -- Lists --
    def lst(title, pos):
        l = models.List(title=title, position=pos, board_id=board.id)
        db.add(l); db.flush(); return l

    backlog  = lst("Backlog",      0)
    todo     = lst("To Do",        1)
    in_prog  = lst("In Progress",  2)
    review   = lst("In Review",    3)
    done_lst = lst("Done",         4)

    # -- Cards helper --
    pos_counter = {}
    def card(lst_obj, title, desc="", deadline=None, labels=(), members=()):
        p = pos_counter.get(lst_obj.id, 0)
        pos_counter[lst_obj.id] = p + 1
        c = models.Card(
            title=title, description=desc,
            deadline=deadline, position=p,
            list_id=lst_obj.id,
        )
        db.add(c); db.flush()
        for lbl in labels:
            db.execute(models.card_labels.insert().values(card_id=c.id, label_id=lbl.id))
        for usr in members:
            db.execute(models.card_members.insert().values(card_id=c.id, user_id=usr.id))
        return c

    # -- Backlog --
    card(backlog, "Audit existing site",
         "Review current pages, analytics, and pain points.",
         d(2), [lbl_design], [jane])
    card(backlog, "Competitor analysis",
         "Benchmark 5 competitor sites for UX and content patterns.",
         d(5), [lbl_content], [john])
    card(backlog, "Define new sitemap",
         "Map out all pages, navigation structure, and URL hierarchy.",
         d(7), [lbl_design, lbl_content], [jane, admin])
    card(backlog, "Set up staging environment",
         "Provision staging server and configure CI pipeline.",
         d(10), [lbl_dev], [john])

    # -- To Do --
    card(todo, "Create wireframes for homepage",
         "Low-fidelity wireframes covering hero, features, CTA, and footer.",
         d(-1), [lbl_design, lbl_urgent], [jane])
    card(todo, "Write homepage copy",
         "Draft headline, subheadline, feature blurbs, and CTA text.",
         d(3), [lbl_content], [john])
    card(todo, "Design component library",
         "Define tokens (color, type, spacing) and build base components in Figma.",
         d(6), [lbl_design], [jane])
    card(todo, "Set up Next.js project",
         "Bootstrap repo, configure TypeScript, Tailwind, and linting.",
         d(4), [lbl_dev], [john, admin])

    # -- In Progress --
    card(in_prog, "Homepage hero section",
         "Implement responsive hero with animated headline and CTA button.",
         d(-2), [lbl_dev, lbl_design], [john])
    card(in_prog, "Navigation redesign",
         "Build sticky nav with mobile hamburger menu and smooth scroll links.",
         d(1), [lbl_dev], [admin])
    card(in_prog, "Brand illustration set",
         "Create 6 custom SVG illustrations for the feature section.",
         d(0), [lbl_design, lbl_urgent], [jane])

    # -- In Review --
    card(review, "Color palette & typography",
         "Finalized brand colors and type scale — awaiting stakeholder sign-off.",
         d(-3), [lbl_design], [jane, admin])
    card(review, "SEO audit & redirects plan",
         "301 redirect map and meta tag strategy for new URL structure.",
         d(-1), [lbl_content, lbl_dev], [john])
    card(review, "Fix mobile nav overflow bug",
         "Hamburger menu clips on iPhone SE viewport (320px wide).",
         d(-4), [lbl_bug, lbl_urgent], [admin])

    # -- Done --
    card(done_lst, "Kick-off meeting & brief",
         "Aligned on goals, timeline, and responsibilities.",
         d(-14), [lbl_content], [admin, john, jane])
    card(done_lst, "Domain & hosting setup",
         "New domain registered, DNS configured, SSL certificate issued.",
         d(-10), [lbl_dev], [john])
    card(done_lst, "Analytics baseline report",
         "Captured current traffic, bounce rate, and conversion benchmarks.",
         d(-8), [lbl_content], [jane])

    # -- Invite link --
    import secrets
    db.add(models.BoardInvite(board_id=board.id, token=secrets.token_urlsafe(16),
                              created_by=admin.id, is_active=True))

    db.commit()
    print(f"✓ Template board seeded: 'Website Redesign' (id={board.id})")
    print(f"  → http://localhost:5173/boards/{board.id}")

except Exception as e:
    db.rollback()
    raise
finally:
    db.close()
