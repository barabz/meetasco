# AGENTS.md

Guidance for AI coding agents (and humans) working on **meetasco.**. Read this before changing code. The README covers what the app does and how to run it.

---

## Golden rules

1. **The developer stays in control of git.** Do not commit, push, merge, or open pull requests unless the developer asks for that specific action. Never force-push.
2. **Never commit secrets.** `backend/.env` holds the real database password and keys. Only `backend/.env.example` (placeholders) belongs in git. Don't paste keys into code, logs, docs or chat.
3. **No new dependencies** (npm or pip) without approval. The app is built to need very few; prefer the standard library and existing packages.
4. **No new external services**, paid services, hooks, proxies, background workers or system changes without approval.
5. **The local app and the live site may share one database.** `backend/.env` can point at the production Supabase database. Treat every write you make while testing as a write to real data:
   - test with throwaway accounts and boards you create, and delete them afterwards;
   - never run `seed.py` against an existing database (it was written for an empty one);
   - check access rules in code rather than by firing destructive requests at real records.

---

## Team workflow (FSudo-Lab)

- One ticket = one branch = one focused pull request, with a real ticket ID and acceptance criteria.
- Branch from the integration branch (`development`), not from `main`. `main` is release-only and deploys to production.
- Branch names carry the ticket ID, e.g. `task/GA-13-minimalist-ui-rework`.
- PRs state their base and head explicitly and describe what was tested.

---

## Layout

```
backend/   FastAPI app — main.py (routes), models.py, schemas.py, auth.py, storage.py, similarity.py, demo_copy.py
frontend/  React + Vite — src/pages, src/components, src/api/client.ts, src/index.css
vercel.json  two Vercel services (frontend, backend) + routing
```

---

## Commands

```powershell
# frontend (from frontend/)
npm run dev          # http://localhost:5173
npx tsc -b           # type-check
npm run lint         # oxlint
npm run build        # must pass before anything ships (Vercel runs it)

# backend (from backend/, venv active)
uvicorn main:app --reload --port 8000
python -c "import main"   # quick import check after edits
```

Run `npm run build`, not just the dev server: unused variables and type errors fail the production build.

---

## Frontend conventions

- **TypeScript with Vite 8 `verbatimModuleSyntax`:** use `import type { … }` for type-only imports, or the build fails.
- **Styles live in one file:** `frontend/src/index.css`. Add new rules as a clearly titled block at the end (`/* ═══ Feature name ═══ */`). Use the existing tokens (`--brand`, `--brand-soft`, `--text`, `--text-2`, `--text-3`, `--surface`, `--surface-2`, `--border`, `--shadow-sm`, `--red` …) and give every colour a `[data-theme="dark"]` variant when needed.
- **No emoji in the UI.** Use `lucide-react` icons.
- **Loading states:** use `<Loader />` (animated logo), never plain "Loading…" text.
- **API calls** go through `src/api/client.ts` (`api`), which adds the sign-in token. Show the server's `detail` message on errors.
- **Prevent double submits** on any create/send action (a `useRef` lock plus a disabled button).
- **Realtime:** `useWebSocket` uses a WebSocket locally and polls `/api/boards/{id}/version` when deployed. Changes should trigger a server broadcast or bump something that version stamp includes.
- Accessibility: real buttons and labels, `aria-*` on icon-only buttons, visible focus, keyboard support (Escape closes menus and modals).

## Backend conventions

- **Every board/card/list endpoint checks access.** Reads: `_assert_board_member(board_id, user_id, db)`. Writes: `_check_perm(board_id, user, "can_…", db)`. A route without one of these is a bug. Demo boards allow reads for anyone but block writes from non-members.
- **Errors are plain sentences** in `HTTPException(status, "…")`; the frontend shows them as-is.
- **Log meaningful changes** with `_log(...)` (board activity) or `sysutil.syslog(...)` (system log), and notify people with `_notify(...)` where it helps.
- **Passwords:** always validate new passwords with `auth.check_password(...)` (12+ chars, upper, lower, number, symbol). The same rules exist in `frontend/src/utils/password.ts`; keep them in sync.
- **Files:** use `storage.save / read / delete`, never the filesystem directly (Vercel's filesystem is read-only).
- **Priorities:** higher `position` means more urgent.
- Code must run both as a normal server and on Vercel (`VERCEL` env var set): no work at import time that writes files, no long-running background tasks.

## Database changes

- Add columns/tables in `models.py` **and** a new idempotent `backend/migrate_vN.py` (`ADD COLUMN IF NOT EXISTS`, `CREATE … IF NOT EXISTS`). Never edit an old migration.
- Migrations are not run by deploys; run the new script once against the database and say so in the PR.
- New tables that are only used through the API should have row-level security enabled (see `migrate_v8.py`).

---

## Testing a change

1. `npx tsc -b`, `npm run lint`, `npm run build` (frontend) and `python -c "import main"` (backend).
2. Exercise the change in the browser at http://localhost:5173 (light and dark mode, and a narrow mobile width when layout changes).
3. For permission-related work, check both an allowed and a blocked user.
4. Clean up any test data you created.

---

## Deployment notes

- Production is Vercel; `main` auto-deploys. Environment variables are listed in the README.
- Page addresses (`/login`, `/boards/9`) are served by the backend's `spa_fallback` route, because the static frontend service doesn't fall back to `index.html` on its own.
- Hosted uploads are limited to 4 MB per request.
