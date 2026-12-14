---
title: iOS Up Next advance must survive a concurrent refresh and a locked phone
date: 2026-12-14
category: ui-bugs
module: iOS player
problem_type: ui_bug
component: ios
symptoms:
  - The next Up Next episode sometimes does not start when the current one finishes on iOS
  - The player is empty after an episode ends, although Up Next still lists episodes
root_cause: race_condition
tags: [ios, playback, queue, background, race]
---

## Problem

When an item ended, `PlayerController` saved the completion and then fetched and
loaded the server's next episode. Three things could break that chain:

1. **Refresh race.** `onPlaybackCompleted` (and any other refresh, such as
   unlocking the phone) re-reads the current episode. Until the next episode
   finished loading, that was still the finished one, which the server now
   reports as `completed`. `reconcileEpisode` therefore called `stop()`, which
   bumps `mediaLoadGeneration` and silently aborts the in-flight `load(next…)`.
2. **No background time.** The phone is usually locked when an episode ends.
   Once audio stops, iOS suspends the app, often before the save, the episode
   fetch and `play()` complete.
3. **No retry.** A single failed completion write left the player stopped.

## Solution

`playbackDidReachEnd()`:

- keeps `suppressPlaybackSync` set until the next episode loads, so
  `reconcileEpisode` skips the transition, and calls `onPlaybackCompleted` only
  after the load;
- runs under a `UIApplication` background task;
- retries the completion write (1, 2, 4 and 8 s). After a retry it falls back to
  the head of Up Next, because the first attempt may already have advanced the
  queue on the server.

Playback timestamps now carry milliseconds, so writes made in the same second
keep their order.

## Prevention

Covered by `testRefreshDuringUpNextAdvanceDoesNotStopTheNextEpisode` and
`testFailedCompletionIsRetriedAndStillAdvancesUpNext`. Any new path that can
`stop()` or reload the player must respect an in-progress completion transition.
