-- Podcasts saved for later: shows the listener may want to subscribe to.
-- Nothing is fetched for a saved podcast; the row holds what a list needs to
-- show it. feed_key is the comparison key of feed_url (scheme, host case and a
-- trailing slash ignored), so a show is saved once and can be matched with a
-- subscription. Subscribing removes the row.
CREATE TABLE saved_podcasts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    feed_url TEXT NOT NULL,
    feed_key TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '',
    artwork_url TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    saved_at TEXT NOT NULL
);
