-- Timestamps were stored as RFC 3339 with trailing fractional zeros trimmed, so
-- string comparison misordered values within the same second (for example
-- "05.121Z" < "05.12Z"), and the playback last-write-wins guard dropped newer
-- writes. Rewrite every stored UTC timestamp to the fixed-width form
-- YYYY-MM-DDTHH:MM:SS.nnnnnnnnnZ (30 characters) that the service now writes.

UPDATE feeds SET
    created_at = CASE WHEN length(created_at) BETWEEN 20 AND 29 AND substr(created_at, -1) = 'Z' THEN
        substr(created_at, 1, 19) || '.' || substr(CASE WHEN substr(created_at, 20, 1) = '.' THEN substr(created_at, 21, length(created_at) - 21) ELSE '' END || '000000000', 1, 9) || 'Z'
        ELSE created_at END,
    updated_at = CASE WHEN length(updated_at) BETWEEN 20 AND 29 AND substr(updated_at, -1) = 'Z' THEN
        substr(updated_at, 1, 19) || '.' || substr(CASE WHEN substr(updated_at, 20, 1) = '.' THEN substr(updated_at, 21, length(updated_at) - 21) ELSE '' END || '000000000', 1, 9) || 'Z'
        ELSE updated_at END;

UPDATE episodes SET
    published_at = CASE WHEN length(published_at) BETWEEN 20 AND 29 AND substr(published_at, -1) = 'Z' THEN
        substr(published_at, 1, 19) || '.' || substr(CASE WHEN substr(published_at, 20, 1) = '.' THEN substr(published_at, 21, length(published_at) - 21) ELSE '' END || '000000000', 1, 9) || 'Z'
        ELSE published_at END,
    created_at = CASE WHEN length(created_at) BETWEEN 20 AND 29 AND substr(created_at, -1) = 'Z' THEN
        substr(created_at, 1, 19) || '.' || substr(CASE WHEN substr(created_at, 20, 1) = '.' THEN substr(created_at, 21, length(created_at) - 21) ELSE '' END || '000000000', 1, 9) || 'Z'
        ELSE created_at END,
    updated_at = CASE WHEN length(updated_at) BETWEEN 20 AND 29 AND substr(updated_at, -1) = 'Z' THEN
        substr(updated_at, 1, 19) || '.' || substr(CASE WHEN substr(updated_at, 20, 1) = '.' THEN substr(updated_at, 21, length(updated_at) - 21) ELSE '' END || '000000000', 1, 9) || 'Z'
        ELSE updated_at END,
    chapters_retry_at = CASE WHEN length(chapters_retry_at) BETWEEN 20 AND 29 AND substr(chapters_retry_at, -1) = 'Z' THEN
        substr(chapters_retry_at, 1, 19) || '.' || substr(CASE WHEN substr(chapters_retry_at, 20, 1) = '.' THEN substr(chapters_retry_at, 21, length(chapters_retry_at) - 21) ELSE '' END || '000000000', 1, 9) || 'Z'
        ELSE chapters_retry_at END;

UPDATE playback SET
    client_updated_at = CASE WHEN length(client_updated_at) BETWEEN 20 AND 29 AND substr(client_updated_at, -1) = 'Z' THEN
        substr(client_updated_at, 1, 19) || '.' || substr(CASE WHEN substr(client_updated_at, 20, 1) = '.' THEN substr(client_updated_at, 21, length(client_updated_at) - 21) ELSE '' END || '000000000', 1, 9) || 'Z'
        ELSE client_updated_at END,
    updated_at = CASE WHEN length(updated_at) BETWEEN 20 AND 29 AND substr(updated_at, -1) = 'Z' THEN
        substr(updated_at, 1, 19) || '.' || substr(CASE WHEN substr(updated_at, 20, 1) = '.' THEN substr(updated_at, 21, length(updated_at) - 21) ELSE '' END || '000000000', 1, 9) || 'Z'
        ELSE updated_at END;
