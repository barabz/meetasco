# meetasco.

A calm, Trello-style project board for teams: boards, lists and cards with deadlines, checklists, roles, QA revisions, duplicate detection and a team workload view.

**Live:** https://meetasco.vercel.app

---

## Features

**Boards and cards**
- Kanban and table views, drag-and-drop cards and lists, zoom slider, filters, "My cards" and sorting
- Cards with due and start dates, priorities, labels, assignees, cover colours, comments with @mentions and file attachments
- Checklists inside card descriptions (type `[]`), QA "revision" notes with Word / PDF export
- Archive and restore for boards, lists and cards
- New boards start with **To do · In progress · Revision · Done** and a welcome card

**Teamwork**
- Invite links, board roles (owner / admin / member) and **custom roles** with their own permissions
- **List rules** (⋯ → Manage list): mark cards done on arrival, card limits, which roles may move cards in and out, auto-assign and notify
- **Duplicate detection**: similar cards are flagged; the owner (or roles allowed to merge) can compare them and merge
- **Team workload**: who is overloaded and who has room
- Live updates between teammates (instant locally; every few seconds when hosted on Vercel)

**Accounts**
- Sign up with a strong password (12+ characters, upper, lower, number, symbol) or **Sign in with Google**
- Settings (profile, password, theme), Activity and Tasks history pages
- **Feedback** page for bug reports and suggestions, with a rich editor (bullets, pasted or dropped images)
- Pro plan (unlimited collaborators) through PayMongo, test mode

**Demo board**
- *meetasco. Feature Tour* is a demo board. Every user gets their **own private copy** of it, so they can try everything without affecting anyone else.

**System admin console**
- Overview and analytics, users (roles, Pro plan, limits, suspend), boards (incl. "demo for everyone"), limit requests, feedback inbox, audit log, storage and settings

---

## Tech stack

| Part | Tools |
|---|---|
| Frontend | React 19, TypeScript, Vite 8, React Router 7, axios, date-fns, lucide-react; one stylesheet (`frontend/src/index.css`) |
| Backend | Python, FastAPI, SQLAlchemy 2, psycopg 3, JWT auth (python-jose), bcrypt |
| Database | PostgreSQL on Supabase |
| File storage | Supabase Storage (private `uploads` bucket); local `backend/uploads/` when not configured |
| Hosting | Vercel (Services: Vite frontend + FastAPI backend), region `hnd1` (Tokyo, same as the Supabase database) |

---

## Project layout

```
backend/
  main.py              API routes (FastAPI app)
  models.py            database tables (SQLAlchemy)
  schemas.py           request / response shapes (Pydantic)
  auth.py              passwords, tokens, password rules
  database.py          database connection (pooled locally, no pool on Vercel)
  storage.py           uploads: Supabase Storage or local folder
  similarity.py        duplicate-card scoring
  demo_copy.py         private per-user copies of demo boards
  billing.py           PayMongo checkout
  sysutil.py           system settings + system log
  migrate_*.py         one-off, re-runnable database migrations
  seed_*.py            demo data scripts
frontend/
  src/pages/           pages (board, home, calendar, admin, settings, …)
  src/components/      UI pieces (cards, columns, modals, panels, …)
  src/api/client.ts    API address + realtime mode
  src/index.css        all styles
vercel.json            deployment (two services + routing)
```

---

## Run it locally

You need **Python 3.12+**, **Node 20+** and a PostgreSQL database (Supabase works).

### 1. Backend

```powershell
cd backend
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
copy .env.example .env      # then fill in the values (see below)
uvicorn main:app --reload --port 8000
```

API docs: http://localhost:8000/docs

### 2. Frontend

```powershell
cd frontend
npm install
npm run dev
```

App: http://localhost:5173

> `start.ps1` starts both, but it also runs `seed.py`, which was written for an empty local database. **Don't run `seed.py` against a database that already has data** (for example the shared Supabase database).

### 3. Database setup (new database only)

Create the tables and columns by running the migrations in order, once:

```powershell
cd backend
.venv\Scripts\python.exe migrate_admin.py
.venv\Scripts\python.exe migrate_v2.py
# … migrate_v3.py through migrate_v10.py, in order
```

Every migration is safe to run again. Optional demo data: `seed_template.py`, `seed_demo.py` (needs the API running), `seed_duplicates.py`.

---

## Environment variables

Put these in `backend/.env` locally, and in **Vercel → Settings → Environment Variables** for the live site. Never commit `.env`.

| Name | Needed | What it is |
|---|---|---|
| `DATABASE_URL` | yes | Postgres URL, starting with `postgresql+psycopg://`. On Vercel use Supabase's **transaction pooler** address (port **6543**). |
| `SECRET_KEY` | yes | Long random string used to sign sign-in tokens. Use a different one in production. Generate one with `python -c "import secrets;print(secrets.token_urlsafe(48))"`. The API won't start on Vercel without it. |
| `ALLOWED_ORIGINS` | no | Comma-separated sites allowed to call the API from a browser. Defaults to `APP_URL`, then `http://localhost:5173`. |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | no | How long sign-ins last (default 1440 = 1 day). |
| `SUPABASE_URL` | on Vercel | `https://<project>.supabase.co`, for file uploads. |
| `SUPABASE_SERVICE_KEY` | on Vercel | Supabase **secret** key (server only, never in frontend code). |
| `SUPABASE_BUCKET` | no | Storage bucket name (default `uploads`). |
| `APP_UTC_OFFSET_HOURS` | no | Team time zone for due-date alerts and overdue counts (default `8`, the Philippines). Due dates are stored as the clock time people pick. |
| `GOOGLE_CLIENT_ID` | for Google sign-in | OAuth Web client ID from Google Cloud. The button only appears when it is set. |
| `PAYMONGO_SECRET_KEY` | for payments | PayMongo secret key (test mode). |
| `APP_URL` | for payments | Where PayMongo sends people back, e.g. `https://meetasco.vercel.app`. |

Frontend overrides (rarely needed): `VITE_API_URL` (API address) and `VITE_REALTIME` (`ws` or `poll`).

---

## Claude connector (MCP)

meetasco has a built-in [MCP](https://modelcontextprotocol.io) server at `/api/mcp` (`backend/mcp_server.py`),
so Claude can work on boards: 37 tools covering boards, lists, cards, checklists, comments, labels, members,
the activity log and reports (`member_report`, `board_summary`, `team_workload`).

- Sign-in is OAuth 2.1 ("Sign in with meetasco", `backend/mcp_oauth.py`): claude.ai, Claude Desktop and Claude Code discover it, register themselves and send the user to the consent page (`/connect/authorize`). Personal access tokens (`mtk_…`) also work for scripts. Claude acts as that user, with their board permissions; everything is stored hashed and can be disconnected in **Settings → Connect Claude**.
- The Claude Code plugin is in `claude-plugin/meetasco` and listed in `.claude-plugin/marketplace.json`, so users can run `/plugin marketplace add barabz/meetasco` then `/plugin install meetasco@meetasco`. See `claude-plugin/meetasco/README.md`.
- Database: run `python migrate_v14.py` and `python migrate_v15.py` once (tokens and OAuth tables).

## Deploying

The repo deploys to Vercel as two **services** (see `vercel.json`):

- `frontend/` (Vite) serves the app and its files
- `backend/` (FastAPI, `main:app`) handles `/api/*`, `/uploads/*` and page addresses such as `/boards/9` (it returns the app's `index.html`)

Pushing to `main` deploys automatically. After changing environment variables, redeploy (Deployments → ⋯ → Redeploy). Database migrations are **not** run by a deploy; run new `migrate_vN.py` scripts once against the database.

Hosted limits to know: no WebSockets on Vercel (boards check for changes every 3 seconds instead), and uploads are capped at 4 MB.

---

## Scripts

| Where | Command | Does |
|---|---|---|
| frontend | `npm run dev` | dev server on :5173 |
| frontend | `npm run build` | type-check and production build |
| frontend | `npm run lint` | oxlint |
| backend | `uvicorn main:app --reload --port 8000` | API dev server |
| backend | `python upload_existing_files.py` | copy `backend/uploads/` into Supabase Storage |

---

## Contributing

See **AGENTS.md** for code conventions, the team workflow (tickets, branches, pull requests) and things to be careful with.
