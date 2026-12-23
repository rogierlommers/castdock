# CastDock

[![Test and publish container](https://github.com/rogierlommers/castdock/actions/workflows/ci-docker.yml/badge.svg?branch=main)](https://github.com/rogierlommers/castdock/actions/workflows/ci-docker.yml)
[![Docker Hub](https://img.shields.io/docker/pulls/rogierlommers/castdock)](https://hub.docker.com/r/rogierlommers/castdock)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**A self-hosted podcast library and player for one person.** CastDock is a single Go binary with SQLite that subscribes to your podcasts, keeps an Inbox and an Up Next queue, remembers where you stopped, and plays everything in the browser or a native iPhone and CarPlay app.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/listen-light.png">
  <img alt="CastDock's Listen page with Inbox, Up Next, and the episode action bar" src="docs/images/listen-dark.png">
</picture>

## Features

- **Inbox → Up Next → Archive.** New episodes land in the Inbox; queue them, reorder by drag or keyboard, and finished episodes archive themselves.
- **Playback that follows you.** Positions sync every few seconds between the web player and the iOS app; the newest write wins.
- **Chapters.** Read from Podlove Simple Chapters, Podcasting 2.0 JSON, or the MP3's own ID3 tags, with previous/next buttons and a seekable chapter list.
- **Per-podcast playback speed** from 0.5× to 3×, stored on the server and applied on every device.
- **Search** across podcast names, episode titles, and show notes, archived episodes included.
- **OPML import and export**, with background fetching and a progress bar for large imports.
- **Discover and save for later.** Search a podcast directory, subscribe in one click, or bookmark a show on a Saved for later list that is the same on every device.
- **Native iOS app** with offline downloads for Up Next, lock-screen controls, and CarPlay.
- **Native Mac app** with a sidebar, a Playback menu with keyboard shortcuts, and media-key control.
- **Small and private.** One container, one SQLite file, no media storage, optional login, and a self-hosted OpenAPI/Swagger contract.

| Full player with chapters | Library | Phone |
| --- | --- | --- |
| ![Full player showing a chapter list](docs/images/player-chapters.png) | ![Library subscriptions grid](docs/images/library.png) | ![Listen page on a phone](docs/images/mobile.png) |

## Quick start

Try it without keeping any data:

```sh
docker run --rm --publish 8080:8080 rogierlommers/castdock:latest
```

Then open <http://localhost:8080> and subscribe to a feed URL or import an OPML file.

For a permanent install, use Docker Compose and keep the database on a volume:

```yaml
services:
  castdock:
    image: rogierlommers/castdock:latest
    user: "1000:1000"
    ports:
      - "8080:8080"
    volumes:
      - /your_data/castdock:/data
    environment:
      CASTDOCK_DATABASE_PATH: "/data/castdock.db"
      CASTDOCK_AUTH_USERNAME: "me"
      # CastDock refuses to start until both placeholders are replaced.
      CASTDOCK_AUTH_PASSWORD: "replace-with-your-password"
      CASTDOCK_SESSION_SECRET: "replace-with-the-output-of: openssl rand -base64 48"
    restart: unless-stopped
```

All settings are listed under [Configuration](#configuration). See [`deploy/compose/README.md`](deploy/compose/README.md) for exposure, backup, and restore guidance.

The image has a health check: every 30 seconds Docker requests `/healthz` inside the container, and `docker ps` shows the container as `healthy` while the service and its database answer. It needs no configuration and follows the port in `CASTDOCK_LISTEN_ADDR`.

CastDock gzips its own responses (the API and the web client's files) for clients that accept it, so a reverse proxy in front of it does not need to compress them. There is no setting for this.

> [!WARNING]
> Authentication is optional and disabled when credentials are empty. Keep unauthenticated deployments on a trusted private network. Even with login enabled, prefer HTTPS through a trusted reverse proxy or private overlay network so credentials and session cookies are not sent over plaintext HTTP. Login attempts are limited per remote address (ten at once, then one every six seconds); behind a reverse proxy all clients share that allowance.

## Opinionated by design

CastDock is deliberately focused on personal self-hosting, not multi-tenant SaaS or broad podcast-platform compatibility. It assumes one trusted user, one service, SQLite, direct publisher audio streaming, and the Inbox → Up Next → Archive workflow described below. Defaults favor a small private deployment, understandable operations, and portable data over cloud scale or extensive customization. If those constraints match how you want to listen, CastDock aims to provide a coherent experience rather than a collection of interchangeable modes.

## How it works

Audio streams directly from each podcast publisher. CastDock stores metadata and playback state, not media files.

Episode chapters are collected in the background from three publisher sources, in order of preference: inline Podlove Simple Chapters in the feed, a Podcasting 2.0 `<podcast:chapters>` JSON document, or ID3v2 chapter frames at the start of an MP3 enclosure. For ID3 chapters CastDock requests only the first bytes of the file (64 KiB, or up to the tag size, at most 1 MiB) and never stores or proxies audio. Those requests count as a small hit in the publisher's download analytics. Inbox and queued episodes are looked up as they appear; other episodes when a client first asks for their chapters through `GET /api/episodes/{id}/chapters`. The web player's full view shows the current chapter, previous/next chapter buttons, and a chapter list that seeks on selection and links to each chapter's publisher URL; advertisement chapters marked as hidden are left out of the list. The iOS Now Playing card offers the same chapter navigation. The same private-network policy, timeouts, and size limits apply as for feeds.

Each subscription can define its own playback speed from 0.5× to 3× on the podcast page or directly in the web and iOS players. The preference is stored by the backend and applied automatically whenever an episode from that podcast is played.

Unsubscribing from a podcast page, on the web or in the iOS app, asks for confirmation first. After **Yes, unsubscribe** the server permanently deletes the subscription with all of its episodes, playback progress, and chapters; its episodes leave Up Next, the remaining queue is renumbered, and an episode of it in the player is stopped. The iOS app also deletes the artwork and audio it cached for those episodes. Export your subscriptions as OPML first if you might want them back.

The responsive web client provides **Listen**, **Library**, **Play History**, **Discover**, and **System** areas in one application shell. A persistent mini-player and expandable full player continue playing while client-side navigation moves between those areas. Selecting the episode artwork in the full player, or on the iOS Now Playing card, shows it as large as the screen allows; a tap, the close button, or Escape returns to the player. Listen combines Inbox and Up Next with lifecycle actions and accessible queue reordering. Library contains Podcasts (your subscriptions), Recent Published, Feed status, Statistics, and Import/export views; old `/library/discover` links open Discover. Feed status is one sortable table of every subscription: refresh health (failing feeds first, with the publisher error underneath), last check and last successful refresh, newest episode, episode count, playback speed, subscription date and a per-feed refresh button. Less important columns drop away on narrow screens. A search box filters by podcast name or feed address in the browser, and filter chips with live counts hide healthy feeds (Needs attention) or show only failing, quiet (no episode for 90 days) or never-checked feeds. Statistics shows the library counts as tiles and the library trivia (oldest and newest episode, busiest show, publishing pace, quiet and failing feeds). Podcasts has a live search that filters podcasts by name and finds episodes in any state, archived ones included, by title or show notes; title matches are listed first. Old Archive links redirect to Podcasts. Import/export holds OPML upload and download. An OPML upload is accepted as soon as its subscriptions are stored; the first fetch of each new podcast runs in the background while Import/export shows a progress bar and then a summary with any failed feeds, and Podcasts shows a short progress notice while new podcasts fill in. One import runs at a time, and its progress is kept in memory only: after a restart, imported subscriptions that were not fetched yet load on the next scheduled refresh. An active queued episode is hidden from Up Next on both web and iOS while its backend queue state remains intact until completion. Completing or marking a queued episode as played archives it and compacts the queue.

**Discover** searches the podcast directory (see [Configuration](#configuration)) and has two views: **Directory**, with search, trending shows and a Details dialog per show, and **Saved for later**. The bookmark on a directory result, or **Save for later** in its details, puts the show on the saved list without subscribing: CastDock stores the show's name, author, artwork address and description as the directory gave them and fetches nothing. The list lives on the server, so the web client, the iPhone app and the Mac app show the same one. From the list you can open a show's details, subscribe, or remove it. Subscribing to a show, from the list or anywhere else (the directory, a feed URL, an OPML import), takes it off the list, and a show you are subscribed to cannot be saved. The list holds at most 500 shows and is part of the SQLite database, so it is covered by the same backup.

**Play History** shows the 20 most recently played episodes. **Recent Published** lists the complete library newest-first in bounded pages (the API also accepts an optional `q` that filters by episode title, show notes or podcast without changing the order; the iOS Recent segment searches with it), including episode artwork, formatted show notes, played status, lifecycle state, and queue/archive actions. Publisher show-note HTML is sanitized during ingestion and again by the web client before rendering.

The read-only **System** page shows runtime and build information, **Statistics**, the 50 most recent client network events for the current process, and an explicit allow-list of effective configuration values. Statistics covers listening time (listened, left in Inbox and Up Next, longest episode), chapter sources and audio formats, process and SQLite internals, and network traffic over 24 hours, 7 days or 30 days: the volume of client requests per kind of network event and of CastDock's own internet requests (feed refreshes, podcast previews, chapter and ID3 reads, directory lookups). Traffic is kept in hourly totals in SQLite for 31 days; it records fixed labels only, never URLs, hosts or search terms. Responses to clients are counted as sent, so after compression. Network events update live while the page is open and include only the client label, request method and path, response status, and server timestamp; they are cleared on restart. The page never dumps the process environment, so future secret settings are not exposed automatically.

**Refresh all** starts one application-owned background refresh and returns to the Library immediately. Manual and scheduled full-library refreshes share a single-flight guard, so they cannot overlap; an in-progress refresh is canceled cleanly during application shutdown rather than being recorded as a feed failure.

## Native iOS client

The first native SwiftUI client lives in [`clients/apple/ios`](clients/apple/ios). It connects to the same JSON API as the web player and mirrors its **Listen**, **Library**, **Play History**, **Discover**, and **System** areas in a bottom tab bar, with a mini player outside Listen. It supports Inbox, Up Next, lifecycle actions, subscription pages, library search, a Library **Status** segment with the same per-feed refresh health, filters and search as the web Feed status page, a Library **Statistics** segment with the library counts and trivia, OPML import/export, play-time-left estimates, feed playback speed, ±15-second seeking, chapter navigation, five-second playback synchronization, background audio and lock-screen controls. It caches active episode artwork and automatically downloads Up Next audio for offline playback over any available network. Cached files have no application-level size cap, are listed with their sizes under **System**, and are deleted when their episode is archived or its podcast is unsubscribed. Completed episodes are removed from the visible Up Next list as soon as the server accepts the completion update. Open `clients/apple/ios/CastDock.xcodeproj` in Xcode; setup and scope details are in the [iOS README](clients/apple/ios/CastDock/README.md).

The iOS client also includes a CarPlay audio interface with Up Next and Inbox browsing, episode selection, and the system Now Playing controls. It shares the iPhone's player and server-backed state. The default **CastDock** scheme supports ordinary iPhone signing without CarPlay entitlements; the opt-in **CastDock CarPlay** scheme requires Apple's audio-app entitlement approval and a matching manually selected provisioning profile. See the [CarPlay setup and validation instructions](clients/apple/ios/CastDock/README.md#carplay).

## Native macOS client

A native SwiftUI Mac app lives in [`clients/apple/macos`](clients/apple/macos). It is built from the same Swift package as the iOS app ([`clients/apple/CastDockKit`](clients/apple/CastDockKit)), so it has the same **Listen**, **Library**, **Play History**, **Discover**, and **System** areas and the same playback, queue, and synchronization behavior, shown in a sidebar instead of a tab bar. A **Playback** menu adds keyboard shortcuts, the keyboard's media keys and the system Now Playing control work, and **Settings** (⌘,) shows the connected server. It identifies itself to the server as `macos`. See the [Mac app's README](clients/apple/macos/README.md).


## Run locally

Requirements: Go 1.27 or newer and Node.js 22.22 or newer (Node.js 24 is the CI and container baseline).

```sh
cp .env.example .env
./run.sh
```

`run.sh` loads `.env`, installs web dependencies when `clients/web/package-lock.json` has changed, rebuilds the embedded web bundle, and starts the Go service. Open <http://localhost:8080>. Runtime configuration is environment-variable-only; `.env` is a local shell convenience and is ignored by Git.

## Build and run with Docker Compose

```sh
cp .env.example .env
docker compose --env-file .env -f deploy/compose/compose.yaml up --build
```

See [`deploy/compose/README.md`](deploy/compose/README.md) for exposure, persistence, backup, and restore guidance.

## API documentation

With CastDock running, open the self-hosted Swagger UI at <http://localhost:8080/swagger/index.html>. The embedded OpenAPI 3.0 document is available directly at <http://localhost:8080/api/openapi.yaml> and lives in [`api/openapi.yaml`](api/openapi.yaml).

The contract covers the browser and native-client APIs, including sessions, library management, playback synchronization, episode chapters, queue reordering, System diagnostics, and OPML import/export. Browser writes retain exact same-origin protection, while native writes identify their client on API routes.

## Development checks

```sh
npm ci --prefix clients/web
npm --prefix clients/web run check:api
npm --prefix clients/web run check
npm --prefix clients/web run test
npm --prefix clients/web run test:browser
npm --prefix clients/web run build
gofmt -w cmd internal migrations api web/embed.go
go vet ./...
go test ./...
go test -race ./...
```

The frontend build is required before Go compilation in a clean checkout because the generated bundle is embedded in the binary. For local frontend development, run `npm --prefix clients/web run dev`; its Vite server proxies service routes to the Go backend. See [`clients/web/README.md`](clients/web/README.md).

Run one package or one test with:

```sh
go test ./internal/syndication
go test ./internal/syndication -run '^TestParseOPMLNestedAndDeduplicated$'
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `CASTDOCK_LISTEN_ADDR` | `0.0.0.0:8080` | HTTP listen address |
| `CASTDOCK_DATABASE_PATH` | `./data/castdock.db` | SQLite database path |
| `CASTDOCK_REFRESH_INTERVAL` | `1h` | Scheduled refresh cadence; `0` disables it |
| `CASTDOCK_REFRESH_CONCURRENCY` | `4` | Concurrent feed refreshes, from 1 to 32 |
| `CASTDOCK_HTTP_TIMEOUT` | `20s` | Outbound feed request timeout |
| `CASTDOCK_MAX_FEED_BYTES` | `33554432` | Maximum feed response size (32 MiB) |
| `CASTDOCK_MAX_OPML_BYTES` | `5242880` | Maximum OPML upload size |
| `CASTDOCK_MAX_OPML_FEEDS` | `500` | Maximum subscriptions accepted from one OPML file |
| `CASTDOCK_ALLOW_PRIVATE_FEEDS` | `false` | Allow feed URLs resolving to private addresses |
| `CASTDOCK_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error` |
| `CASTDOCK_ACCESS_LOG_ENABLED` | `false` | Emit one access log for each HTTP request |
| `CASTDOCK_AUTH_USERNAME` | empty | Single-user login name; both credentials must be set to enable authentication |
| `CASTDOCK_AUTH_PASSWORD` | empty | Single-user password; keep it secret and never commit a populated `.env` |
| `CASTDOCK_SESSION_SECRET` | empty | Required with authentication; at least 32 random bytes used to hash and bind persistent sessions |
| `CASTDOCK_SESSION_TTL` | `720h` | Login session lifetime across CastDock restarts |
| `CASTDOCK_ALLOWED_HOSTS` | empty | Comma-separated host names CastDock answers to, besides IP addresses and local names; `*` accepts every host |
| `CASTDOCK_DISCOVERY_PROVIDER` | `auto` | Podcast directory for search and browse: `auto`, `podcastindex`, `apple`, or `off` |
| `CASTDOCK_PODCASTINDEX_KEY` | empty | Podcast Index API key; set together with the secret |
| `CASTDOCK_PODCASTINDEX_SECRET` | empty | Podcast Index API secret; never logged or displayed |

Every runtime setting is read from the environment and validated during startup. There are no application config files or runtime CLI flags. Startup also refuses the sample password and session secret shown in this README (anything starting with `replace-with-`, and the samples earlier versions showed), because those values are public.

One refresh stores at most the 10,000 newest episodes of a feed and logs a warning when a feed lists more; episodes stored by earlier refreshes are kept. Titles longer than 1,000 characters and show notes beyond 256 KiB of publisher markup are cut.

When authentication is enabled, the SPA shell remains public so it can render Sign In, while protected APIs and Swagger require an opaque session. `/api/session` and `/healthz` remain public. Session tokens are random, only keyed hashes are stored in SQLite, and unexpired sessions survive backend restarts. Signing out through `DELETE /api/session` revokes the stored session immediately. Changing the username, password, or `CASTDOCK_SESSION_SECRET` invalidates existing sessions; disabling authentication clears them. Keep the secret stable and outside source control, and rotate it when a global logout is required. Generate a suitable value with `openssl rand -base64 48`. The System area reports only whether authentication is enabled and the session lifetime; it never displays credentials or the session secret.

CastDock checks the `Host` header of every request, so that a web page whose domain is re-pointed at your server (DNS rebinding) cannot read or change your library through your browser. IP addresses, `localhost`, single-label names such as `castdock`, and names under `.local`, `.localhost`, `.home.arpa` and `.internal` are always accepted, because the public DNS cannot answer for them. Any other name, such as `podcasts.example.com` or `nas.lan`, must be listed in `CASTDOCK_ALLOWED_HOSTS` (comma-separated, without scheme or port) when authentication is disabled; otherwise CastDock answers `421` with a message naming this setting. With authentication enabled the session cookie already ties a browser to the real host, so the check applies only when you list hosts. `*` turns the check off. Behind a reverse proxy, list the name the proxy forwards in `Host`; `X-Forwarded-Host` is not trusted. The System page shows whether the check is on and which hosts are listed.

Authenticated deployments must set `CASTDOCK_SESSION_SECRET` before upgrading to the persistent-session release. The migration creates an empty session table, so the upgrade itself requires one final login; sessions created afterward survive normal restarts. Restore the database and the matching session secret together when preserving sessions across disaster recovery, or use a new secret to invalidate restored sessions.

Podcast discovery searches a public directory so you can find shows without knowing their feed URL. With `auto`, CastDock uses [Podcast Index](https://podcastindex.org) when both of its keys are set (free at https://api.podcastindex.org) and Apple's public iTunes Search API otherwise; `off` hides discovery entirely. The Go service makes these requests, so keys never reach a browser or app, and answers are cached briefly and rate limited. Search terms, plus the chosen country or language filter, are sent to the directory; nothing else about you or your library is. Apple filters by country and Podcast Index by language. Directory results are only suggestions: subscribing still goes through the normal feed fetch and its safety checks. Saving a result for later contacts nobody: it stores the suggestion in CastDock's own database, and the saved list keeps working when discovery is `off`. Opening the details of a result or a saved show fetches that show's own feed (with the same safety checks, nothing stored) to show its description and latest episodes; that asks no directory, so it works with discovery `off` too. The System area shows only which directory is active.

Logs are written to stdout as human-readable `key=value` text. Set `CASTDOCK_LOG_LEVEL=debug` for playback-position saves and one detailed completion event per feed refresh. Set `CASTDOCK_ACCESS_LOG_ENABLED=true` independently to emit request method, path, status, response size, and duration at `info`. Logs intentionally identify feeds by database ID, title, and hostname rather than full URL because private feed URLs may contain subscription tokens.

At startup, CastDock logs the database migration check, every migration applied during that run, its duration, and a completion summary containing the current schema version and applied count. With debug logging enabled, already-applied migration files are listed as skipped.

## GitHub CI and Docker Hub publishing

`.github/workflows/ci-docker.yml` installs Node.js 24, verifies generated API types, runs frontend checks and Chromium tests, builds the embedded bundle, and then runs Go formatting, static analysis, and race-enabled tests before building a `linux/amd64` and `linux/arm64` container. Pull requests and runs on other branches build without publishing. Pushes to `main` and manually dispatched runs on `main` publish to [`rogierlommers/castdock`](https://hub.docker.com/r/rogierlommers/castdock). The workflow's actions are pinned to commits and the Dockerfile's base images to digests; Dependabot proposes the updates.

Configure these GitHub repository secrets before the first publishing run:

- `DOCKERHUB_USERNAME` — Docker Hub account name with write access to `rogierlommers/castdock`
- `DOCKERHUB_TOKEN` — Docker Hub access token; do not use an account password

`main` publishes `latest` and `1.0.<run number>`. The `1.0.<run number>` tag only goes up, so What's Up Docker can detect and roll out new releases. Pin a `1.0.x` tag to get those updates through WUD. Dependabot checks Go modules, the Docker base image, and GitHub Actions every Monday. Updates are grouped per ecosystem, producing at most one normal Go PR, one Docker PR, and one GitHub Actions PR per run instead of one PR per dependency.

## Repository layout

| Path | Ownership |
| --- | --- |
| `api/` | Embedded OpenAPI contract served by Swagger UI |
| `cmd/castdock/` | Process entrypoint, dependency wiring, scheduling, and shutdown |
| `internal/podcast/` | Podcast, feed, subscription, episode, and saved-for-later domain records and rules |
| `internal/playback/` | Playback-state validation |
| `internal/syndication/` | Safe RSS retrieval, parsing, chapter lookup, OPML import, and refresh orchestration |
| `internal/discovery/` | Podcast directory search and trending (Podcast Index, Apple) with caching and rate limits |
| `internal/storage/` | SQLite migrations and persistence |
| `internal/server/` | HTTP routes, middleware, API handlers, and SPA delivery |
| `clients/web/` | React/TypeScript web client source and frontend tests |
| `web/` | Go embed boundary and ignored generated production bundle |
| `migrations/` | Embedded, ordered SQLite migrations |
| `deploy/compose/` | Container image and Compose deployment |
| `.github/` | CI, Docker Hub publishing, and Dependabot configuration |
| `clients/` | Web, iOS, macOS, Android, and command-line clients that consume the HTTP API |

## Contributing

Issues and pull requests are welcome; read [CONTRIBUTING.md](CONTRIBUTING.md) first. Report security problems privately as described in [SECURITY.md](SECURITY.md).

## License

CastDock is open-source software licensed under the [MIT License](LICENSE).
