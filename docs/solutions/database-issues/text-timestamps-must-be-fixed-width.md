---
title: TEXT timestamps must be fixed-width for SQLite string comparison
date: 2026-12-14
category: database-issues
module: Playback persistence
problem_type: database_issue
component: database
symptoms:
  - Up Next sometimes does not start the next episode when the current one finishes
  - A finished episode stays unplayed and in the queue although playback reached the end
root_cause: data_integrity
tags: [sqlite, timestamps, playback, last-write-wins, queue]
---

## Problem

Stored timestamps are `TEXT`, and the playback last-write-wins guard compares
them as strings (`excluded.client_updated_at >= playback.client_updated_at`).
They used to be written with `time.RFC3339Nano`, which trims trailing
fractional zeros. In the same second, `"…05.121Z"` therefore sorted *before*
`"…05.12Z"` (`'1' < 'Z'`), and `"…05.001Z"` sorted before `"…05Z"`.

A browser fires `pause` immediately before `ended`, so the web player saves an
ordinary position a few milliseconds before the completion write. When the
first write's milliseconds ended in zero (about 1 in 10), the server rejected the
completion as stale. It did not archive the episode, returned no
`nextEpisodeUrl`, and the player stopped instead of advancing.

## Solution

- `formatTime` writes the fixed-width layout
  `2006-01-02T15:04:05.000000000Z07:00` (always UTC, 30 characters).
- Migration `007_fixed_width_timestamps.sql` pads every existing timestamp
  column to that width so old and new values compare correctly.

## Prevention

Any new TEXT timestamp column must go through `formatTime`. Never write
`time.RFC3339`/`RFC3339Nano` strings into columns that SQL compares or sorts.
`TestSavePlaybackCompletionAfterTrailingZeroTimestampAdvancesQueue` covers the
regression.
