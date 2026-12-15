# CastDock Agent Guide

## Current State

- The Go service, React web client, and native SwiftUI iOS MVP are runnable. Android and Linux/macOS CLI clients remain scaffolds under `clients/`.
- The initial product is a single-user, self-hosted podcast library: it ingests external RSS feeds, tracks playback, serves an embedded React SPA, and exposes contracts for native and CLI clients.
- The deployment baseline is one Go service with SQLite under Docker Compose. Treat changes to those choices as architecture decisions, not incidental implementation details.
- `docs/solutions/` contains lessons from previous fixes, organized by category with YAML frontmatter (`module`, `tags`, `problem_type`). These are relevant when implementing or debugging related behavior.

## Commands

- Format: `gofmt -w cmd internal migrations web/embed.go`
- Web install: `npm ci --prefix clients/web`
- Web checks: `npm --prefix clients/web run check:api`; `npm --prefix clients/web run check`; `npm --prefix clients/web run test`; `npm --prefix clients/web run test:browser`
- Web build: `npm --prefix clients/web run build` (required before Go compilation from a clean checkout)
- Web development: `npm --prefix clients/web run dev` with the Go backend listening on `127.0.0.1:8080`
- Static checks: `go vet ./...`
- Tests: `go test ./...`; race checks: `go test -race ./...`
- Focused package/test: `go test ./internal/syndication` or `go test ./internal/syndication -run '^TestName$'`
- Run locally with `.env`: `./run.sh`; run directly after exporting the environment with `go run ./cmd/castdock`
- Validate Compose: `docker compose --env-file .env -f deploy/compose/compose.yaml config`
- Build iOS: `xcodebuild -project clients/ios/CastDock.xcodeproj -scheme CastDock -sdk iphonesimulator -destination 'platform=iOS Simulator,name=iPhone 18 Pro' build`
- Test iOS: `xcodebuild -project clients/ios/CastDock.xcodeproj -scheme CastDock -destination 'platform=iOS Simulator,name=iPhone 18 Pro' test`
- Keep this order for final verification: web install, API freshness, web check, web tests, browser tests, web build, format, vet, tests, race tests, then Compose validation when Docker is available.

## Boundaries

- `cmd/castdock/` is the composition root. Keep it to startup, configuration, dependency wiring, and lifecycle management.
- `internal/podcast/` and `internal/playback/` own domain rules. They must not import HTTP, SQLite, RSS parser, Docker, or Apple-framework concerns.
- `internal/syndication/` owns external feed retrieval, parsing, normalization, and refresh scheduling. It may depend on domain contracts; domain packages must not depend on it.
- `internal/discovery/` owns podcast-directory lookups (Podcast Index, Apple): its own bounded HTTP client, caching, rate limiting, and result normalization. Domain packages must not depend on it, and it never subscribes; clients subscribe through `POST /api/feeds`.
- `internal/storage/` implements persistence and owns SQLite-specific code. Do not expose SQL rows or migration details to domain or client code.
- `internal/server/` owns HTTP transport, API handlers, middleware, and embedded SPA delivery. Keep business rules out of handlers.
- `clients/web/` owns the React/TypeScript web client. It consumes only HTTP API contracts and builds to ignored `web/dist`.
- `web/` is the Go embed boundary for the completed production bundle. Production remains one Go binary and has no Node runtime or separate frontend service.
- Everything under `clients/` communicates through the service API. Clients must not depend on the SQLite schema or duplicate server-owned feed, playback, inbox, archive, or queue rules.
- The iOS app stores server URL and optional credentials only in Keychain, uses opaque API session cookies, and sends `X-CastDock-Client: ios` on native writes that lack browser Origin metadata.
- `migrations/` is the ordered history of persistent-schema changes. Never edit an applied migration; add a new one.
- Runtime configuration is environment-only. Add new settings to `internal/config`, `.env.example`, `README.md`, and Compose together; do not introduce runtime config files or CLI flags.
- `api/openapi.yaml` is the published HTTP contract. Update it with every documented route, request, response, or compatibility change; `/swagger/` must remain self-hosted.
- Access logs are opt-in through `CASTDOCK_ACCESS_LOG_ENABLED`; do not put per-request noise back under the general debug level. Migration progress and summaries are ordinary startup logs, with already-applied files visible at debug level.
- The System page uses an explicit configuration allow-list. Never enumerate environment variables or reflect configuration generically; future settings may contain secrets.
- Authentication is optional only when both credential variables are empty. Never log or render credentials; sessions are opaque, persistent hashed records delivered through HttpOnly, SameSite cookies. The SPA shell, `/api/session`, and `/healthz` remain public so Sign In can render; protected data APIs and Swagger remain Go-enforced.

## Safety and Operations

- Feed URLs, redirects, XML, episode descriptions, artwork, and enclosure URLs are untrusted input. Before adding fetching or rendering, define limits, timeouts, redirect checks, private-network policy, and HTML sanitization.
- Single-user does not mean safely unauthenticated on a public network. Keep the service private by default until the exposure and authentication model is explicit.
- Keep runtime data outside the container and preserve the documented SQLite backup/restore path in `deploy/compose/`; this release stores no downloaded media.
- Never commit credentials or filled `.env` files; document required variables in an example file when configuration is introduced.

## Non-obvious Behavior

- Playback updates are last-write-wins by client timestamp. The browser saves every five seconds while playing and on play, pause, seek, completion, and page hide; preserve out-of-order-write protection.
- Subscription playback speed is canonical backend state in the 0.5×–3× range. Web and future clients must apply the feed preference rather than maintaining an unrelated local default.
- Episode lifecycle is server-owned: initial feed history and existing migrated rows are `archived`, episodes discovered on later refreshes are `inbox`, and user-selected episodes are `queued`. A newly discovered episode published more than seven days before the feed's newest stored episode is back catalogue (a publisher importing its history or reissuing GUIDs) and is stored `archived`; undated episodes, and any episode of a feed with no dated episodes yet, still go to the inbox. Feed upserts must preserve an existing episode's state.
- Queue positions are unique and contiguous. Append, reorder, removal, and completed-playback transitions must remain transactional; completing a queued episode archives it and advances the web player.
- Marking an episode as played writes completed playback state and archives it in the same transaction; queued episodes must also compact the remaining queue.
- Unsubscribing (`DELETE /api/feeds/{id}`) deletes the feed row in one transaction; episodes, playback, and chapters go with it through `ON DELETE CASCADE` (which needs the `foreign_keys` pragma), and the remaining queue is renumbered. A refresh or chapter lookup that is still running for the feed finds no rows and writes nothing. Clients stop a loaded episode of the feed, and iOS deletes its cached media for the feed's episodes. On the web, both the feed page and a trash button on each Library tile unsubscribe after an inline confirmation, through the shared `removeSubscription` helper.
- Up Next is managed in Listen. Rows reorder with dnd-kit through a grip handle: drag with a pointer or touch, or focus the handle and press Space or Enter to pick up, the arrow keys to move, and Space, Enter or Escape to drop or cancel. The dropped order shows while `POST /api/queue/reorder` and the following refresh run, and handles are disabled meanwhile through `aria-disabled` (never HTML `disabled`, which would drop keyboard focus). Up/Down moves also sit in an expanded row's action bar (left out when Up Next holds one episode). Queue rules and positions remain server-owned.
- Episode actions use one row of iOS-style tiles (`EpisodeRow`, `ActionIcon`, the `--color-action*` tokens). The visible caption may be shorter than the action's `label`, which stays the accessible name and must contain the caption. Tiles must stay at least 44 px wide on one row down to 320 px.
- OPML imports store subscriptions during the upload request, then fetch new feeds as application-owned background work: one import at a time (`409 import_in_progress` otherwise), progress kept in memory and polled through `GET /api/library/import`, and shutdown waits for it like a library refresh.
- Graceful shutdown ends open System network-event streams (`GET /api/system/network-events/stream`) through `Server.CloseStreams`, registered with `http.Server.RegisterOnShutdown`, because `Shutdown` waits for active handlers but never cancels them. Any future long-lived handler must also select on that signal; clients reconnect with backoff.
- Full-library refreshes are application-owned background work, never request-owned. Manual and scheduled runs share a single-flight guard, shutdown waits for cancellation to settle, and `context.Canceled` must not be persisted as a feed error.
- Audio comes directly from publisher enclosure URLs. Do not add proxying or downloads without revisiting storage, range requests, SSRF, and backup behavior. The one deliberate exception is the bounded ID3 chapter read: a range request for the first 64 KiB of an MP3 enclosure (at most the 1 MiB tag cap), parsed in memory and never stored or served.
- Chapters are server-owned. Sources in order of preference are inline Podlove Simple Chapters (stored during the feed upsert), the Podcasting 2.0 JSON document, then ID3v2 `CHAP` frames. The `ChapterService` looks up inbox and queued episodes in the background, one at a time; other episodes only after `GET /api/episodes/{id}/chapters` reports them pending, and that handler never fetches remotely. A changed chapters URL or enclosure URL resets an episode to `pending`; lookup results are stored only if those URLs still match, failures retry with backoff before becoming `failed`, and cancellation is never recorded as a failure. The web client requests chapters only when the full player opens, and iOS only from the Now Playing card (both poll about a minute while pending), never from the players' load paths, so tests that script or count requests around episode loading are unaffected.
- Chapter and enclosure requests use the feed transport and private-network policy with up to 10 redirects, because media URLs often pass through tracking-prefix chains (ATP has six); feed requests keep the 5-redirect limit.
- Podcast discovery runs on the server only; directory keys never reach clients. Results are untrusted suggestions (plain-text descriptions, validated HTTP(S) URLs, duplicates dropped) cached in memory (search 10 minutes, trending 1 hour, categories 24 hours; errors never) behind a per-directory token bucket; when the directory fails or the budget is spent, an expired cached answer is served instead of an error. Apple's chart host often stalls, so its chart request is retried with a short per-attempt deadline. Apple honors only the country filter and Podcast Index only the language filter; `GET /api/discover` reports which, and unsupported filters are ignored. Search terms must never appear in logs or System network events. `GET /api/discover/preview` reads a show's own feed through the feed `Fetcher` (same URL, redirect, private-network and size rules as subscribing), stores nothing, caches the summary for an hour, logs only the host on failure, and is requested by the web only when a tile's Details dialog opens. On the web, Library → Discover (`DiscoverPage`) shows only the picker the directory honors, remembers it in `localStorage`, and subscribes through the shared `subscribeToFeed` helper that Subscriptions also uses. On iOS, Discover is a third Library segment (`DiscoverModel`, `DiscoverView.swift`) with the same rules: one honored filter remembered in `UserDefaults`, results that subscribe in place through `POST /api/feeds`, and a details sheet that requests the preview only when opened.
- Feed requests reject private, loopback, link-local, and carrier-grade NAT destinations by default, including after DNS resolution and redirects. `CASTDOCK_ALLOW_PRIVATE_FEEDS=true` is an explicit opt-out.
- Browser writes accept `same-origin` fetch metadata directly, reject `cross-site`, and require an exact Origin/Referer host match for `same-site` or missing metadata. Do not treat sibling subdomains as trusted merely because they are same-site.
- Network traffic statistics live in `internal/traffic/`. A `Meter` aggregates samples in memory into hourly buckets (UTC hour × direction `client`/`upstream` × category × client) and flushes them to `traffic_hourly` every minute, before every `GET /api/system/traffic`, and once more at shutdown after refreshes and chapter lookups settle; flushes prune hours older than 31 days and keep buckets pending when a write fails. Client samples come from the server middleware with the network-event description as category (so every service operation needs its own description); upstream samples come from `traffic.Transport` wrapped around the fetcher's feed, preview and media clients and the directory clients, and count only body bytes the caller actually read. Categories are fixed labels: never record URLs, hosts, paths, or search terms. `GET /api/system` also reports listening, trivia, chapter, format, and process/SQLite statistics; iOS decodes all of them as optional so it keeps working against older servers.
- Episode show notes keep a sanitized HTML representation plus plain text for search/fallback. Sanitize publisher markup during ingestion and again in the client immediately before rendering; never trust merely persisted markup.
