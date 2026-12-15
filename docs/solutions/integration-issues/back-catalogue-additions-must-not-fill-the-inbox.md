---
title: Back-catalogue additions to a feed must not fill the inbox
date: 2026-12-15
category: integration-issues
module: storage
problem_type: logic_error
component: feed refresh
severity: medium
symptoms:
  - Hundreds of years-old episodes of one subscription appeared in the inbox after a routine refresh
  - The feed refreshed successfully and the new rows were not duplicates of stored episodes
root_cause: logic_error
resolution_type: code_fix
tags: [syndication, inbox, episode-lifecycle, rss, guid]
---

# Back-catalogue additions to a feed must not fill the inbox

## Problem

A Substack-hosted show grew its feed from 160 to 443 items in one day, adding
its 2016–2023 history from earlier hosts (SoundCloud, ART19 and UUID GUIDs). One
scheduled refresh stored 360 new rows, and 354 of them landed in the inbox.

`SaveParsedFeed` decided the state of a new row only from whether this was the
feed's first successful refresh: first refresh `archived`, every later unseen
GUID `inbox`. "Not seen before" was treated as "newly published", which is wrong
whenever a publisher imports old episodes, migrates hosts and reissues GUIDs, or
lifts a cap on how many items the feed carries.

## Solution

Before upserting, a later refresh reads the newest stored `published_at` for the
feed. A newly inserted episode published more than `backCatalogueGrace` (seven
days) before that goes to the archive; the rest go to the inbox as before. The
state only applies on insert, so existing episodes keep theirs.

- The grace period tolerates backdated releases and episodes published out of
  order.
- Undated episodes still reach the inbox: there is nothing to compare.
- A feed with no dated episodes stored (an empty first refresh) has no reference
  point, so its first episodes still reach the inbox.

Tests: `TestLaterRefreshArchivesBackCatalogueAdditions` and
`TestLaterRefreshWithoutDatedEpisodesKeepsInbox` in
`internal/storage/store_test.go`.

## Cleaning up an affected library

Episodes that already landed in the inbox are fixed by archiving them; for an
inbox episode that is only a state change, because inbox rows hold no queue
position. With authentication on, use the web client or the per-episode
`POST /api/episodes/{id}/archive`. A direct SQL fix needs a backup first and a
`WHERE` clause narrowed to the feed, `state = 'inbox'` and the refresh's
`created_at`.
