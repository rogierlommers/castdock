# CastDock web client

This directory contains the React and TypeScript single-page application. Vite
builds it into `../../web/dist`, where the Go service embeds it in the CastDock
binary. Production does not run Node or a separate frontend service.

## Requirements

- Node.js 22.22 or newer; CI and container builds use Node.js 24
- A CastDock backend on `http://127.0.0.1:8080` for local API access

## Development

```sh
npm ci
npm run dev
```

Open the Vite URL shown in the terminal. The development server proxies
`/api`, `/healthz`, and `/swagger` to the Go backend so cookies and browser
write-origin checks use same-origin requests.

## Data freshness

All web API requests bypass the browser HTTP cache (`cache: "no-store"`), and
the service sends `Cache-Control: no-store` on all `/api/` responses, including
errors and the network-event stream. This prevents browsers and compliant
reverse proxies from storing API data; the client also bypasses responses cached
before this policy was introduced. Fingerprinted static assets remain cached.

The in-memory query cache is new on each full page load. Queries are immediately
stale: returning to a visible tab or reconnecting automatically refetches observed
queries, while inactive pages fetch again when opened. These reads do not reload
the page or restart active audio. They refresh query-backed data, not an already
loaded player's independent playback position or episode selection.

The player checks a paused episode itself: when the tab gets focus or becomes
visible, and when Play is pressed, it asks the server for that episode (unless it
saved or fetched it within the last ten seconds). It moves to a position another
client saved, stops an episode that was finished or removed elsewhere, and keeps
its own position only when you sought meanwhile or an earlier save had failed
and the server's copy is not newer. A playing episode is never moved.

An always-visible bottom bar shows **Last refreshed** in the browser's local
date/time, including on mobile and while the full player is open. It reports the
last successful Home response (Inbox and Up Next), not publisher feed-refresh
times or playback saves. A failed Home refresh displays an error instead until
a refresh succeeds. The existing query cache owns the timestamp: the footer
does not add requests, timers, storage, or playback writes, and signing out
clears it along with the protected query data.

## Checks and production build

```sh
npm run check:api
npm run check
npm run test
npx playwright install chromium
npm run test:browser
npm run build
```

`check:api` verifies that `src/api/generated.ts` matches
[`api/openapi.yaml`](../../api/openapi.yaml). Run `npm run generate:api` after
an intentional API contract change. The generated production bundle under
`web/dist` must not be committed.

The minimal `go.mod` in this directory is a module boundary, not a web-client
Go dependency. It prevents root commands such as `go test ./...` from walking
frontend source and `node_modules`, where npm packages may contain unrelated Go
code. npm, Vite, and the production Node build do not consume this file.
