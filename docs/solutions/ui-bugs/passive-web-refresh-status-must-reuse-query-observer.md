---
title: Keep the web refresh footer a passive observer
date: 2026-12-04
module: Web refresh status
problem_type: design_pattern
component: frontend
severity: low
tags: [web, react-query, refresh-status, playback]
---

# Keep the web refresh footer a passive observer

## Context

The always-visible web timestamp needs to report freshness without changing
what refreshes. The web client treats queries as immediately stale, and its
player already observes Home across routes. Adding another active Home query
just for the footer could trigger a mount refetch; inventing a separate status
store would also need its own reset and error-recovery rules.

## Guidance

Pass the existing Home observer's `dataUpdatedAt` and error state through
`clients/web/src/player/PlayerProvider.tsx`. The footer only renders that
metadata. A render, route change, canceled read, or failed read must not invent
a success timestamp. Home cache writes outside the query function currently
follow authoritative API reads; preserve that property if introducing
optimistic updates, or the timestamp would no longer mean a server refresh.

Keep three different observations distinct: the Home response received by this
browser, the publisher feed's refresh time, and successful playback saves.
The web footer describes the first. Matching the iOS footer's placement does
not require writing playback state or pretending those observations are equal.

## Why This Matters

A diagnostic label should not cause the request or playback write it claims
to observe. Reusing the authenticated query cache also makes sign-out clear
the timestamp without introducing another persistent copy of protected state.

## When to Apply

Use this approach for passive freshness displays when an existing long-lived
query observer already owns the relevant data. If a later feature needs
playback-save status, observe the real save result separately rather than
changing the meaning of the Home timestamp.

## Verification

Unit tests cover pending, success, failure, cancellation, recovery, navigation,
and sign-out without adding a status request. Chromium checks the fixed footer
at 320px, 375px, and desktop widths, including with the full player open.
Current user-facing semantics live in `clients/web/README.md`.
