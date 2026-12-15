-- Hourly network traffic totals. direction is 'client' for requests CastDock's
-- clients send to the API and 'upstream' for requests CastDock sends to the
-- internet. category is a fixed label; URLs, hosts and search terms are never
-- stored. hour is the UTC start of the hour in the stored time layout.
CREATE TABLE traffic_hourly (
    hour TEXT NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('client', 'upstream')),
    category TEXT NOT NULL,
    client TEXT NOT NULL DEFAULT '',
    requests INTEGER NOT NULL DEFAULT 0 CHECK (requests >= 0),
    errors INTEGER NOT NULL DEFAULT 0 CHECK (errors >= 0),
    bytes_in INTEGER NOT NULL DEFAULT 0 CHECK (bytes_in >= 0),
    bytes_out INTEGER NOT NULL DEFAULT 0 CHECK (bytes_out >= 0),
    duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
    PRIMARY KEY (hour, direction, category, client)
) WITHOUT ROWID;
