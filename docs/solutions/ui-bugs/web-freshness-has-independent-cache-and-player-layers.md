---
title: Web freshness has independent HTTP, query, and player layers
date: 2026-12-04
module: Web playback synchronization
problem_type: best_practice
component: frontend
severity: medium
tags: [web, caching, playback, lifecycle, diagnostics]
---

# Web freshness has independent HTTP, query, and player layers

## Context

The web player was reported to show old information even on a fresh opening,
while a browser reload immediately showed newer information. The exact stale
fields were unknown. The initial explanation focused on disabled tab-return
refetching, which cannot explain a genuinely new application instance by itself.

The scoped change adds cache protections, not a verified diagnosis of the
original intermittent symptom. The important diagnostic distinction is that a
reload resets multiple independent layers at once; its success does not prove
which layer was stale.

## Guidance

Separate three questions before widening a freshness fix:

1. **Did the request reach the server?** Closing a tab does not clear HTTP caches.
   A newly constructed query client cannot invalidate an HTTP response cached by
   the browser. The web API client now forces `cache: "no-store"` after caller
   options, while middleware sets `Cache-Control: no-store` before authentication
   and route dispatch. Both matter during rollout: a response header on a new
   response alone cannot help if the browser serves an older response locally.
2. **Did the query refetch?** The production query client now considers results
   immediately stale and refetches observed queries on visibility return and
   reconnect. Inactive pages refetch when reopened, avoiding eagerly downloading
   every previously visited page. Query invalidation is not a reason to clear
   authentication state or stop audio.
3. **Did the player adopt the response?** The loaded player is independent state.
   In `clients/web/src/player/PlayerProvider.tsx`, Home initializes playback only
   when no episode has been loaded. Refetching Home does not reconcile an already
   loaded episode or seek its audio. If stale playback persists with demonstrably
   fresh API responses, investigate reconciliation rather than repeatedly
   broadening cache invalidation. Do not write old local playback back merely to
   refresh it: playback writes are timestamp-based last-write-wins.

   Update, 2026-12-20: the player now does that reconciliation for a paused
   episode (`reconcileLoadedEpisode`), on focus, on becoming visible and before
   Play, by asking the server for the episode itself rather than reading Home. A
   playing episode is still never moved, and Home still only fills an empty
   player.

## Validation and applicability

The focused regressions cover the fetch cache policy, refetching observed queries
on focus/reconnect, lazy refresh of inactive queries, and response cache headers
for API successes, errors, authentication rejection, and the event stream.
Static-asset caching remains separate and unchanged.

This guidance applies to stale-state diagnosis, not a claim that the original
report is fully resolved. The current policy is documented in
`clients/web/README.md` and `api/openapi.yaml`.
