ALTER TABLE episodes
    ADD COLUMN chapters_url TEXT NOT NULL DEFAULT '';

ALTER TABLE episodes
    ADD COLUMN chapters_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (chapters_status IN ('pending', 'fetched', 'none', 'failed'));

ALTER TABLE episodes
    ADD COLUMN chapters_source TEXT NOT NULL DEFAULT ''
    CHECK (chapters_source IN ('', 'json', 'psc', 'id3'));

ALTER TABLE episodes
    ADD COLUMN chapters_attempts INTEGER NOT NULL DEFAULT 0 CHECK (chapters_attempts >= 0);

ALTER TABLE episodes
    ADD COLUMN chapters_retry_at TEXT;

ALTER TABLE episodes
    ADD COLUMN chapters_error TEXT NOT NULL DEFAULT '';

CREATE INDEX episodes_chapters_pending_idx
    ON episodes(state, published_at DESC, id DESC)
    WHERE chapters_status = 'pending';

CREATE TABLE episode_chapters (
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
    start_seconds REAL NOT NULL CHECK (start_seconds >= 0),
    end_seconds REAL CHECK (end_seconds IS NULL OR end_seconds > start_seconds),
    title TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL DEFAULT '',
    image_url TEXT NOT NULL DEFAULT '',
    hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
    PRIMARY KEY (episode_id, ordinal)
);
