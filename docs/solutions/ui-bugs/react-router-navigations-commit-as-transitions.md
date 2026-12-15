---
title: React Router navigations commit as transitions
date: 2026-12-15
module: Web routing
problem_type: ui_bug
component: frontend
severity: medium
tags: [web, react-router, transitions, search, focus, flaky-tests]
---

# React Router navigations commit as transitions

## Context

`BrowserRouter` and `MemoryRouter` wrap every history update in
`React.startTransition`. `pushState`/`replaceState` change `window.location` at
once, but the route, `useLocation` and `useSearchParams` only update when React
commits that transition, which an urgent update such as a keystroke can overtake.
Two CI flakes came from treating the navigation as synchronous.

## Guidance

**Inputs that write the URL must not echo it back blindly.** The Library search
debounces its draft into `?q=`. It used to copy every `q` change into the draft
with `useEffect(() => setDraft(query), [query])`. When its own write committed
after the user had typed more, the effect replaced the newer text: a typed
character was lost, and in CI the stale effect even refilled a just-cleared box
(`?q=eExample`). `SubscriptionsPage` now remembers the query it last wrote and
copies the URL into the draft only for a query from elsewhere (Back, a link).
`LibraryRoutes.test.tsx` reproduces the race by typing outside `act()` while the
router transition is still pending.

**Tests must wait for the rendered route, not `location.pathname`.** The shell
sets the document title and focuses the page heading when the route commits.
A browser test that waited only for `location.pathname` opened and closed the
Now Playing sheet before the Library route committed, so the late route effect
moved focus from the restored mini player to the heading. Wait for
`document.title` (or the heading) after each navigation instead.
