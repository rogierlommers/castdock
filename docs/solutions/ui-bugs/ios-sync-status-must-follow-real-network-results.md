---
title: Keep iOS sync-status observation separate from playback writes
date: 2026-12-04
module: iOS playback synchronization
problem_type: design_pattern
component: frontend
severity: low
tags: [ios, swiftui, playback, sync-status, last-write-wins]
---

# Keep iOS sync-status observation separate from playback writes

## Context

The sync footer added on the feature branch needs to reflect library refreshes
and playback saves. These are separate async paths. Treating every call to the
player's sync method as success would be misleading: unchanged paused playback
deliberately performs no request.

More importantly, forcing a playback write just to update a status timestamp
would violate cross-client handoff safety. Playback uses last-write-wins client
timestamps, so an otherwise unnecessary write can overwrite newer web state.

## Guidance

- Observe existing network results rather than scheduling additional writes.
  In `clients/apple/CastDockKit/Sources/CastDockKit/PlayerController.swift`, the completion callback runs
  after a playback response or error, not at entry to `sync()`.
- In `clients/apple/CastDockKit/Sources/CastDockKit/AppModel.swift`, publish refresh success only after
  Home loading and any required paused-episode reconciliation finish. A Home
  response followed by a failed episode read is not a successful full refresh.
- Tie status callbacks to the current API client. An old connection's result
  must not repopulate status after disconnect or server replacement.
- Keep the successful observation time separate from playback's write timestamp;
  use a `Date` for status and localized formatting only at the view boundary.

## Applicability and verification

Use this distinction when extending sync diagnostics or adding more observers;
do not use footer state as a trigger to save playback. The feature's simulator
test run passed all 26 tests, including failure/recovery, playback-status updates,
and failure during paused-episode reconciliation. Layout still needs a visual
check on a simulator or physical device.
