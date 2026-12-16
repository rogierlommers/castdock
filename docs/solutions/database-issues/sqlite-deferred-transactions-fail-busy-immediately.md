---
title: Deferred SQLite transactions fail with SQLITE_BUSY without waiting
date: 2026-12-16
category: database-issues
module: SQLite storage
problem_type: database_issue
component: database
symptoms:
  - Scheduled refreshes log "update feed: database is locked (5) (SQLITE_BUSY)" for several feeds
  - The failures happen within milliseconds, long before the 5 second busy_timeout
  - First-time feed imports never fail this way; only later refreshes do
root_cause: concurrency
resolution_type: config_change
severity: high
tags: [sqlite, wal, transactions, busy-timeout, concurrency, refresh]
---

# Deferred SQLite transactions fail with SQLITE_BUSY without waiting

## Problem

Full-library refreshes save feeds from several workers at once. Every hour a
handful of feeds failed with `SQLITE_BUSY` even though the connection set
`busy_timeout(5000)` and used WAL.

## Root cause

`database/sql`'s `BeginTx` issues a plain (deferred) `BEGIN`. `SaveParsedFeed`
first reads (`SELECT MAX(published_at)` for the back-catalogue cutoff, only on
later refreshes) and then writes. In WAL mode the read pins a snapshot; when
the transaction later needs the write lock and another connection has
committed since that snapshot, SQLite cannot upgrade it and returns
`SQLITE_BUSY` immediately. The busy handler is never invoked, because waiting
could not make the stale snapshot valid.

## Fix

The DSN in `storage.Open` sets `_txlock=immediate`, so the modernc driver
begins every transaction with `BEGIN IMMEDIATE`. The write lock is taken before
any read, contention waits through `busy_timeout`, and plain queries outside
transactions still read concurrently under WAL.

`TestConcurrentLaterRefreshesDoNotFailWithBusy` saves several feeds
concurrently as later refreshes and reproduces the error without the setting.

## Prevention

- Use `BeginTx` only for transactions that write; a read-only transaction now
  holds the write lock for its duration.
- Do not "fix" busy errors by raising `busy_timeout` or adding retries: neither
  helps a deferred read-then-write transaction.
