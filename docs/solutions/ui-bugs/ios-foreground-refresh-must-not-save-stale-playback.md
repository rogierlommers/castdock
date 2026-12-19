---
title: Foreground refresh must not turn stale playback into a newer write
date: 2026-12-04
category: ui-bugs
module: iOS playback synchronization
problem_type: ui_bug
component: frontend
symptoms:
  - Web-side episode completion is not reflected consistently after returning to iOS
  - Now Playing retains an episode completed on another client
root_cause: async_timing
resolution_type: code_fix
severity: medium
tags: [ios, swiftui, playback, lifecycle, last-write-wins]
---

# Foreground refresh must not turn stale playback into a newer write

## Problem

Returning to CastDock could retain stale playback despite an existing foreground
refresh. A lifecycle save could also undo a completion made in the web client.

## Symptoms

- Refreshing Inbox and Up Next did not reconcile the loaded Now Playing episode.
- Returning through the inactive scene phase could upload old playback before
  the foreground read.

## What Didn't Work

The original lifecycle hook already fetched Home when the app became active.
Adding another GET alone would not have fixed its other branch: every non-active
phase triggered a save, including background → inactive on the way back in.
That save assigned the old position and incomplete flag a new client timestamp.

## Solution

In `clients/apple/CastDockKit/Sources/CastDockKit/AppModel.swift`, refresh on entry to active and only
consider a lifecycle save when leaving active. In
`clients/apple/CastDockKit/Sources/CastDockKit/PlayerController.swift`, make ordinary synchronization
conditional on unsaved playback changes:

```swift
guard !suppressPlaybackSync,
      playbackSyncRevision != savedPlaybackSyncRevision else { return }
await save(completed: false)
```

Track UI/read invalidation separately from playback-write dirtiness: changing
subscription speed invalidates an in-flight read but does not itself justify
writing episode position or completion. Invalidate reads both when selecting a
speed and when its write settles: a refresh can begin while that POST is still
in flight. A successful playback save acknowledges only the write revision
captured before its request.

After fetching Home, also fetch a paused loaded episode. Clear it if completed;
otherwise adopt its server position and speed. Check the playback revision across
both requests so a delayed response cannot undo a new local action. Do not seek
or restart actively playing audio as part of this refresh.

## Why This Works

`internal/storage/store.go` accepts playback updates by client timestamp and
replaces the persisted completion flag. The crucial distinction is therefore
between a new local playback change and a lifecycle event that merely revisits
old state. Suppressing unchanged writes preserves the newer web update before
the iOS client even reads it.

The dirty-state guard belongs in the player, not just the lifecycle caller:
audio-interruption notifications can also arrive while an episode is already
paused. Conversely, an AVPlayer-observed pause must remain dirty until saved,
even when it precedes the interruption notification.

## Prevention

- Test background → inactive separately from active → inactive, asserting that
  unchanged paused state produces no playback POST.
- Test a web-completed loaded episode and a delayed response after a confirmed
  speed change, not only the Home arrays.
- Cover both interruption orderings: notification first and AVPlayer pause first.

## Related Issues

- Regression coverage: `clients/apple/CastDockKit/Tests/CastDockKitTests/CastDockKitTests.swift`.
- Physical-device handoff checks: `clients/apple/ios/CastDock/README.md`.
