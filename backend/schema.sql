-- =============================================================================
-- TaskBoard — Supabase PostgreSQL Schema (3NF)
-- Run this in your Supabase project's SQL Editor
-- =============================================================================

-- Enable UUID / random bytes extension
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- =============================================================================
-- TABLES (all in Third Normal Form)
-- 1NF: atomic values, no repeating groups
-- 2NF: every non-key attribute depends on the WHOLE primary key
-- 3NF: no non-key attribute depends on another non-key attribute
-- =============================================================================

-- Users -----------------------------------------------------------------------
-- Determinants: id (PK), username (CK), email (CK)
-- id → username, email, full_name, hashed_password, avatar_color, created_at
CREATE TABLE IF NOT EXISTS users (
    id            BIGSERIAL    PRIMARY KEY,
    username      VARCHAR(50)  UNIQUE NOT NULL,
    email         VARCHAR(100) UNIQUE NOT NULL,
    full_name     VARCHAR(100) NOT NULL,
    hashed_password TEXT       NOT NULL,
    avatar_color  VARCHAR(20)  NOT NULL DEFAULT '#7c3aed',
    is_admin          BOOLEAN  NOT NULL DEFAULT FALSE,
    unlimited_invites BOOLEAN  NOT NULL DEFAULT FALSE,
    is_active         BOOLEAN  NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Boards ----------------------------------------------------------------------
-- id → title, description, color, owner_id, created_at
CREATE TABLE IF NOT EXISTS boards (
    id          BIGSERIAL    PRIMARY KEY,
    title       VARCHAR(100) NOT NULL,
    description TEXT         NOT NULL DEFAULT '',
    color       VARCHAR(20)  NOT NULL DEFAULT '#7c3aed',
    owner_id    BIGINT       NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Board Members ---------------------------------------------------------------
-- (board_id, user_id) → role, joined_at  [composite PK, no partial/transitive deps]
CREATE TABLE IF NOT EXISTS board_members (
    board_id  BIGINT      NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    user_id   BIGINT      NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
    role      VARCHAR(20) NOT NULL DEFAULT 'member'
                          CHECK (role IN ('owner', 'admin', 'member')),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (board_id, user_id)
);

-- Board Invite Links ----------------------------------------------------------
-- id → board_id, created_by, token, max_uses, uses_count, expires_at, is_active, created_at
-- token is a candidate key but introduces no transitive deps
CREATE TABLE IF NOT EXISTS board_invites (
    id          BIGSERIAL   PRIMARY KEY,
    board_id    BIGINT      NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    created_by  BIGINT      NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
    token       TEXT        NOT NULL UNIQUE DEFAULT encode(gen_random_bytes(16), 'hex'),
    max_uses    INTEGER,                   -- NULL = unlimited
    uses_count  INTEGER     NOT NULL DEFAULT 0,
    expires_at  TIMESTAMPTZ,               -- NULL = never expires
    is_active   BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Lists -----------------------------------------------------------------------
-- id → title, position, board_id, created_at
CREATE TABLE IF NOT EXISTS lists (
    id         BIGSERIAL    PRIMARY KEY,
    title      VARCHAR(100) NOT NULL,
    position   INTEGER      NOT NULL DEFAULT 0,
    board_id   BIGINT       NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Cards -----------------------------------------------------------------------
-- id → title, description, deadline, is_completed, position, list_id, created_at, updated_at
CREATE TABLE IF NOT EXISTS cards (
    id           BIGSERIAL    PRIMARY KEY,
    title        VARCHAR(200) NOT NULL,
    description  TEXT         NOT NULL DEFAULT '',
    deadline     TIMESTAMPTZ,
    is_completed BOOLEAN      NOT NULL DEFAULT FALSE,
    position     INTEGER      NOT NULL DEFAULT 0,
    list_id      BIGINT       NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Labels (board-scoped) -------------------------------------------------------
-- id → name, color, board_id
CREATE TABLE IF NOT EXISTS labels (
    id       BIGSERIAL   PRIMARY KEY,
    name     VARCHAR(50) NOT NULL DEFAULT '',
    color    VARCHAR(20) NOT NULL,
    board_id BIGINT      NOT NULL REFERENCES boards(id) ON DELETE CASCADE
);

-- Card-Label junction ---------------------------------------------------------
-- Pure junction: (card_id, label_id) → ∅  [3NF vacuously]
CREATE TABLE IF NOT EXISTS card_labels (
    card_id  BIGINT NOT NULL REFERENCES cards(id)  ON DELETE CASCADE,
    label_id BIGINT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
    PRIMARY KEY (card_id, label_id)
);

-- Card-Member junction --------------------------------------------------------
-- Pure junction: (card_id, user_id) → ∅  [3NF vacuously]
CREATE TABLE IF NOT EXISTS card_members (
    card_id BIGINT NOT NULL REFERENCES cards(id)  ON DELETE CASCADE,
    user_id BIGINT NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
    PRIMARY KEY (card_id, user_id)
);

-- Comments --------------------------------------------------------------------
-- id → content, card_id, author_id, created_at, updated_at
CREATE TABLE IF NOT EXISTS comments (
    id         BIGSERIAL   PRIMARY KEY,
    content    TEXT        NOT NULL,
    card_id    BIGINT      NOT NULL REFERENCES cards(id)  ON DELETE CASCADE,
    author_id  BIGINT      NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Attachments -----------------------------------------------------------------
-- id → filename, stored_name, file_size, content_type, card_id, uploader_id, created_at
CREATE TABLE IF NOT EXISTS attachments (
    id           BIGSERIAL    PRIMARY KEY,
    filename     VARCHAR(255) NOT NULL,
    stored_name  VARCHAR(255) NOT NULL,
    file_size    BIGINT       NOT NULL,
    content_type VARCHAR(100) NOT NULL,
    card_id      BIGINT       NOT NULL REFERENCES cards(id)  ON DELETE CASCADE,
    uploader_id  BIGINT       NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- =============================================================================
-- INDEXES (for FK-heavy join patterns)
-- =============================================================================
CREATE INDEX IF NOT EXISTS idx_boards_owner          ON boards(owner_id);
CREATE INDEX IF NOT EXISTS idx_board_members_user    ON board_members(user_id);
CREATE INDEX IF NOT EXISTS idx_board_members_board   ON board_members(board_id);
CREATE INDEX IF NOT EXISTS idx_board_invites_token   ON board_invites(token);
CREATE INDEX IF NOT EXISTS idx_board_invites_board   ON board_invites(board_id);
CREATE INDEX IF NOT EXISTS idx_lists_board           ON lists(board_id);
CREATE INDEX IF NOT EXISTS idx_cards_list            ON cards(list_id);
CREATE INDEX IF NOT EXISTS idx_card_labels_card      ON card_labels(card_id);
CREATE INDEX IF NOT EXISTS idx_card_labels_label     ON card_labels(label_id);
CREATE INDEX IF NOT EXISTS idx_card_members_card     ON card_members(card_id);
CREATE INDEX IF NOT EXISTS idx_card_members_user     ON card_members(user_id);
CREATE INDEX IF NOT EXISTS idx_comments_card         ON comments(card_id);
CREATE INDEX IF NOT EXISTS idx_attachments_card      ON attachments(card_id);

-- =============================================================================
-- TRIGGERS
-- =============================================================================
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cards_set_updated_at    ON cards;
DROP TRIGGER IF EXISTS comments_set_updated_at ON comments;

CREATE TRIGGER cards_set_updated_at
    BEFORE UPDATE ON cards
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER comments_set_updated_at
    BEFORE UPDATE ON comments
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =============================================================================
-- SEED DATA  (3 default accounts — passwords are hashed "password123")
-- After running schema, start the backend and register accounts via the API,
-- or update hashed_password with values from: python -c "from passlib.hash import bcrypt; print(bcrypt.hash('admin123'))"
-- =============================================================================
-- (Intentionally left empty — use the backend /api/auth/register endpoint)

-- ── v2 (see migrate_v2.py): priorities, checklists, audit trail, notifications, archive ──
ALTER TABLE boards ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE boards ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE lists  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE lists  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE cards  ADD COLUMN IF NOT EXISTS start_date TIMESTAMPTZ;
ALTER TABLE cards  ADD COLUMN IF NOT EXISTS priority_id BIGINT;
ALTER TABLE cards  ADD COLUMN IF NOT EXISTS cover_color VARCHAR(20);
ALTER TABLE cards  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE cards  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
-- New tables: priorities, checklists, checklist_items, activities, notifications
-- are created from models.py by migrate_v2.py (Base.metadata.create_all).
