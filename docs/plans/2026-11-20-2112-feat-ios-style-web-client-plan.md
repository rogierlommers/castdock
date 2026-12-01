---
title: iOS-Style Web Client - Plan
type: feat
date: 2026-11-20
topic: ios-style-web-client
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
deepened: 2026-11-20
---

# iOS-Style Web Client - Plan

## Goal Capsule

- **Objective:** Give browser users the same coherent listening workflow as the iOS app without interrupting playback when they navigate, while retaining CastDock's web-only library and operator capabilities.
- **Means:** Replace the Go-rendered application interface with one responsive web client that the Go service ships as embedded static assets. (KTD1, KTD7)
- **Product authority:** This Product Contract defines the user-visible scope; CastDock's existing backend domain rules remain authoritative for podcast, queue, lifecycle, playback, authentication, and system behavior.
- **Open blockers:** None.
- **Execution profile:** Four dependency-ordered pull requests keep the existing interface usable until final cutover; each merged PR leaves the default branch shippable.
- **Stop conditions:** Stop before cutover if API parity, iOS compatibility, authentication boundaries, show-note sanitization, or persistent-player browser checks fail.
- **Delivery owner:** The implementing agent completes local verification; shipping, deployment, and issue closure require separate user authorization.

---

## Product Contract

### Summary

CastDock will provide a responsive, iOS-style web application with persistent playback and client-side navigation.
It will combine the shared iOS listening experience with web-only Library, Play History, and System areas while removing the Go-rendered application interface.

### Problem Frame

CastDock currently maintains separate web and iOS interaction designs for the same listening workflow.
This duplication makes product changes harder to carry consistently across clients.

The web interface also relies on full-page navigation.
Moving between listening and management screens can interrupt playback and makes the application harder to navigate than the native client.

### Key Decisions

- **Replace every Go-rendered application screen** (session-settled: user-approved — chosen over migrating only Home and the player so duplicated web presentation is removed completely). Governs R1, R20.
- **Keep one production service** (session-settled: user-approved — chosen over a separate web container to preserve CastDock's current deployment shape). Governs R20.
- **Use an adaptive iOS-style shell.** A desktop sidebar becomes tab-based navigation on smaller screens. Governs R2.
- **Use one expandable persistent player.** A mini-player remains available throughout the application and opens the complete player instead of duplicating Now Playing on Listen. Governs R3, R4.
- **Match iOS interactions rather than only its appearance.** Shared workflows use the same concepts, action names, controls, row expansion, and state handling, adapted to browser input and screen size. Governs R5, R6, R7, R8, R9.
- **Place Recent Published and Archive inside Library.** They remain available without occupying primary navigation destinations. Governs R14, R16, R17.
- **Allow a new route structure.** Existing web URLs and bookmarks do not require redirects or compatibility behavior. Governs R21.
- **Exclude browser offline media.** iOS audio downloads and cache management remain platform-specific rather than expanding this migration into a PWA or browser download system.

The application regions follow this composition:

```mermaid
flowchart TB
  Shell[Adaptive application shell]
  Shell --> Nav[Sidebar on desktop / tabs on mobile]
  Shell --> Content[Current application area]
  Shell --> Mini[Persistent mini-player]
  Nav --> Listen[Listen]
  Nav --> Library[Library]
  Nav --> History[Play History]
  Nav --> System[System]
  Library --> Subscriptions[Subscriptions and feed details]
  Library --> Recent[Recent Published]
  Library --> Archive[Archive and search]
  Mini --> FullPlayer[Expanded player controls and show notes]
```

### Requirements

**Application experience**

- R1. The web client owns every user-facing application screen, including sign-in, Listen, Library, Play History, and System.
- R2. Primary navigation uses a sidebar on larger screens and touch-friendly tabs on smaller screens without changing the available product areas.
- R3. Audio playback and its visible state continue while the user navigates between application areas without a full page reload.
- R4. A persistent mini-player shows the active episode and opens a focused full-player surface from every authenticated area.
- R5. Workflows shared with iOS use interaction parity for section structure, expandable episode rows, action names, playback controls, and loading, error, and empty states.
- R6. The interface supports keyboard, touch, and assistive technology for navigation, playback, episode actions, dialogs, queue reordering, and status feedback.

**Listening and queue management**

- R7. Listen presents Inbox and Up Next with counts, artwork, podcast and episode titles, play-time-left estimates, saved progress, expandable actions, and sanitized show notes.
- R8. Inbox supports playing an episode, placing it at the top or bottom of Up Next, archiving it, and marking it played.
- R9. Up Next supports Play Now, archive, mark played, and direct reordering while omitting the active episode from the visible queue.
- R10. The full player supports direct publisher streaming, play and pause, seeking backward or forward 15 seconds, progress, play time left, show notes, mark played, and subscription playback speeds from 0.5x through 3x.
- R11. Playback synchronizes on the existing five-second cadence and relevant playback or page lifecycle events without weakening last-write-wins timestamp protection.
- R12. Completing a queued episode removes it from the visible queue and starts the next available episode according to server-owned queue behavior.
- R13. Supported browsers receive episode metadata, artwork, play and pause, and 15-second seek actions through their system media controls on a best-effort basis.

**Library**

- R14. Library includes subscription browsing, adding a feed, full-library refresh, OPML import and export, Recent Published, and Archive search.
- R15. A subscription detail shows podcast information, refresh state and errors, publisher-site access, playback-speed preference, and its paginated episodes with applicable lifecycle and queue actions.
- R16. Recent Published lists the full library newest-first with lifecycle and played state, saved progress, show notes, and applicable queue or archive actions.
- R17. Archive supports searching processed episodes and returning an episode to Up Next.

**History and system**

- R18. Play History shows the 20 most recently played episodes with playback time, lifecycle and completion state, show notes, and applicable queue or archive actions.
- R19. System remains read-only and shows runtime details, library and database statistics, the existing explicit configuration allow-list, and live recent network events.

**Service boundary and transition**

- R20. Go remains the only production server and owns authentication, APIs, persistence, feed processing, sanitization, queue rules, episode lifecycle, playback conflict handling, and system data while serving the compiled web client.
- R21. The new application may introduce routes without preserving or redirecting existing web page URLs.
- R22. Authentication uses the existing same-origin opaque HttpOnly session, with sign-in and sign-out presented by the web client and authorization enforced by Go.

### Key Flows

- F1. Sign in and enter the application
  - **Trigger:** A user opens CastDock without a valid session while authentication is enabled.
  - **Steps:** The client presents sign-in, submits credentials to the service, and opens Listen after authentication succeeds; authentication failure remains on sign-in with an actionable error.
  - **Outcome:** The user reaches the application without credentials being persisted in client-side storage.
  - **Covers R1, R22.**

- F2. Listen while navigating
  - **Trigger:** The user starts or resumes an episode and moves to another application area.
  - **Steps:** The mini-player remains visible, audio continues, playback keeps synchronizing, and selecting the mini-player opens full controls without changing the current area.
  - **Outcome:** Navigation does not interrupt the listening session.
  - **Covers R3, R4, R10, R11, R13.**

- F3. Process Inbox and manage Up Next
  - **Trigger:** The user expands an episode in Inbox or Up Next.
  - **Steps:** The client presents state-appropriate actions, applies accepted changes, updates the affected lists, and preserves server-owned ordering and lifecycle rules.
  - **Outcome:** Inbox and Up Next remain accurate without a page reload.
  - **Covers R7, R8, R9, R12.**

- F4. Manage the library
  - **Trigger:** The user opens Library to find content or manage subscriptions.
  - **Steps:** The user can move among subscriptions, feed details, Recent Published, and Archive; management actions update the relevant view without leaving the application shell.
  - **Outcome:** All existing web library operations remain available in one coherent area.
  - **Covers R14, R15, R16, R17.**

- F5. Inspect listening and service activity
  - **Trigger:** The user opens Play History or System.
  - **Steps:** History presents recent listening activity; System presents current read-only service data and continues receiving network-event updates while open.
  - **Outcome:** Listening history and operator visibility remain available without interrupting playback.
  - **Covers R18, R19.**

### Acceptance Examples

- AE1. **Covers R3, R4, R11.** Given an episode is playing, when the user moves from Listen to Library and then System, then audio continues, the mini-player retains the same episode and progress, and synchronization continues.
- AE2. **Covers R2, R5, R6.** Given the same authenticated account, when CastDock is opened on a wide screen and a narrow touch screen, then the primary areas remain available through the adaptive navigation and all episode and player actions remain operable.
- AE3. **Covers R9, R12.** Given the active episode came from Up Next and another episode follows it, when playback completes, then the completed episode is archived, the visible queue compacts, and the next episode starts.
- AE4. **Covers R11.** Given two clients submit playback updates out of order, when the older timestamp reaches the server last, then the newer saved state remains authoritative.
- AE5. **Covers R13.** Given a browser does not support system media controls, when an episode plays, then the in-application player remains fully usable without presenting system-control support as an error.
- AE6. **Covers R14, R15, R16, R17.** Given the old web interface is unavailable, when the user subscribes, refreshes feeds, imports or exports OPML, browses recent episodes, searches Archive, and changes a subscription speed, then every operation remains available through Library.
- AE7. **Covers R19.** Given System is open, when a new client request is recorded, then the recent network-event view updates without exposing configuration outside the existing allow-list.
- AE8. **Covers R22.** Given authentication is enabled and the session expires, when an API request is rejected, then the client returns to sign-in without exposing stored credentials or continuing to present protected data.
- AE9. **Covers R5, R7, R8, R9.** Given a list is loading, empty, fails to load, or an episode action fails, then the client presents the corresponding iOS-aligned state and does not silently discard the user's context.

### Success Criteria

- The old Go-rendered application interface can be removed without losing any shared iOS listening capability other than offline media and cache management.
- Library, Play History, System, authentication, and every existing web management operation in this contract are usable through the new client.
- Moving among application areas does not reload the document or interrupt active audio.
- Desktop and mobile layouts express the same information hierarchy and actions rather than becoming separate product designs.

### Scope Boundaries

- Browser offline playback, downloaded audio, artwork cache management, service workers, and installable PWA behavior are excluded.
- Existing web URLs, bookmarks, and route redirects are not preserved.
- Publisher audio remains direct; media proxying, server downloads, range handling, and new media storage are excluded.
- The iOS application is not redesigned by this work, although its shared interaction behavior remains the reference.
- Backend domain rules, lifecycle semantics, queue compaction, and playback conflict resolution are not moved into the web client.
- A separate frontend production service or container is excluded.

### Dependencies and Assumptions

- The Go service will expose authenticated browser contracts for every screen and operation in this Product Contract before the corresponding Go-rendered view is removed.
- Publisher enclosure and artwork delivery remain subject to browser network and media support.
- Episode show-note HTML remains sanitized by the service and treated as untrusted content at the rendering boundary.
- Browser system media controls vary by platform, so R13 is progressive enhancement rather than a compatibility gate.

### Sources and Research

- GitHub issue [#27, "Extract webplayer as dedicated element"](https://github.com/rogierlommers/castdock/issues/27) establishes the separate static-client direction and the one-service production boundary.
- `docs/plans/2026-11-07-1513-ios-mvp-plan.md` records the native client's original product contract and platform-specific exclusions.
- `clients/ios/CastDock/HomeView.swift`, `clients/ios/CastDock/AppModel.swift`, and `clients/ios/CastDock/PlayerController.swift` define the current shared listening interactions.
- `web/templates/`, `web/static/`, and `internal/server/server.go` establish the web capabilities that must remain available after the transition.

---

## Planning Contract

**Product Contract preservation:** Product Contract unchanged.

### Key Technical Decisions

- KTD1. **Use the issue-selected static client stack.** Build `clients/web` with React, TypeScript, Vite, React Router, TanStack Query, Vitest, and Testing Library; do not add SSR or a second production runtime. Governs R1-R6, R20.
- KTD2. **Expand the HTTP contract before replacing presentation.** Add browser capabilities under `/api/*`, preserve existing iOS response fields and status behavior, and publish every route in `api/openapi.yaml`. Governs R14-R22.
- KTD3. **Keep transport models inside the server layer.** Convert domain records into explicit JSON DTOs in `internal/server`; React and iOS consume those contracts without importing storage or domain implementation details. Governs R7-R22.
- KTD4. **Let TanStack Query own server state and a top-level player provider own playback state.** Route transitions may replace page components, but they never remount the single audio element or its sync controller. Governs R3, R4, R7-R13.
- KTD5. **Load the SPA shell publicly and protect data at the API boundary.** A public session-status contract chooses sign-in or the application, while Go remains the sole authority for opaque cookie creation, validation, expiry, and revocation. Governs R1, R20, R22.
- KTD6. **Sanitize publisher markup at both boundaries.** Keep backend response sanitization and sanitize again immediately before React renders show-note HTML; permit only safe HTTP(S) links and never render persisted markup directly. Governs R7, R10, R16, R18.
- KTD7. **Generate production assets during development, CI, and container builds.** Vite writes an untracked bundle to `web/dist`; Go embeds that completed bundle, and production still runs only the CastDock binary. (session-settled: user-approved — chosen over a separate web container to preserve the single-service deployment). Governs R20.
- KTD8. **Serve client routes through one SPA fallback.** Go serves hashed assets with immutable caching, serves `index.html` without long-lived caching, and leaves `/api/*`, `/swagger/*`, and `/healthz` outside the fallback. Governs R1, R2, R21.
- KTD9. **Use additive delivery until the final cutover.** API and client work land while templates remain available; the final group switches the root handler and then removes form routes, templates, and legacy scripts. Governs R1, R20, R21.
- KTD10. **Test user behavior at three layers.** Go handler tests prove contracts and security, Vitest with Testing Library proves component interactions, and a focused Vitest browser project plus browser QA proves route changes do not remount playback. Governs R3-R6, R22.
- KTD11. **Generate TypeScript transport types from OpenAPI.** Keep UI models and behavior handwritten, but generate API schemas from `api/openapi.yaml` and fail CI when generated output is stale. Governs R14-R22.

### API Surface

Existing episode detail, lifecycle, queue reorder, playback, playback-speed, and session mutation routes remain compatible.
The API-first work adds or extends these contracts:

| Contract | Purpose | Compatibility rule |
|---|---|---|
| `GET /api/session` | Report whether authentication is enabled and whether the current cookie is valid | Public, boolean-only response; never returns credentials or token material |
| `GET /api/home` | Return Inbox, Up Next, and optional current-playing episode | Existing `inbox` and `upNext` fields remain unchanged for iOS |
| `GET/POST /api/feeds` | List subscriptions and subscribe to a feed | Subscription result distinguishes created, existing, and created-with-refresh-error outcomes |
| `GET /api/feeds/{id}` | Return feed detail and a bounded episode page | Uses the same episode DTO and pagination envelope as other episode lists |
| `POST /api/feeds/refresh` | Start full-library refresh | Returns accepted with whether a run started or was already active |
| `POST /api/feeds/{id}/refresh` | Refresh one subscription | Preserves syndication limits and returns a structured failure |
| `GET /api/episodes/recent` | Return newest-first library page | Bounded page with next/previous indicators |
| `GET /api/episodes/archive` | Search and page archived episodes | Query is optional and remains server-evaluated |
| `GET /api/history` | Return the latest 20 played episodes | Uses sanitized episode DTOs |
| `POST /api/library/import` and `GET /api/library/export.opml` | Import and export subscriptions | Preserve upload limits and downloadable OPML semantics |
| `GET /api/system` | Return runtime, statistics, recent events, and allow-listed configuration | Explicit DTO only; never enumerate environment variables |
| `GET /api/system/network-events/stream` | Stream bounded event snapshots | Reuses the authenticated SSE store and never emits bodies, cookies, or query strings |

New list responses share a small pagination envelope with `items`, current page, and previous/next availability.
New mutation errors use a stable JSON error code and user-safe message while preserving the status codes that middleware and native clients already rely on.

### High-Level Technical Design

#### Runtime boundaries

```mermaid
flowchart TB
  Browser[React web client] -->|same-origin JSON and SSE| Server[Go HTTP server]
  IOS[iOS client] -->|existing JSON API| Server
  Server --> Domain[Podcast and playback domain contracts]
  Server --> Syndication[Syndication service]
  Server --> Storage[SQLite repository]
  Browser -->|direct publisher media| Publisher[Publisher audio and artwork]
  Server -->|embedded index and hashed assets| Browser
```

The browser never calls storage or reimplements queue, lifecycle, refresh, or playback-conflict rules.
The Go server remains the composition and authorization boundary.

#### Authentication states

```mermaid
stateDiagram-v2
  [*] --> CheckingSession
  CheckingSession --> Application: auth disabled or valid cookie
  CheckingSession --> SignIn: auth enabled and no valid cookie
  SignIn --> Application: session created
  SignIn --> SignIn: invalid credentials
  Application --> SignIn: API returns 401 or user signs out
```

The SPA shell is public so it can render Sign In.
Protected data remains unavailable until a same-origin API request passes Go session validation.

#### Playback and queue completion

```mermaid
sequenceDiagram
  participant View as Route view
  participant Player as Player provider
  participant Audio as Single audio element
  participant API as Go API
  View->>Player: Play episode
  Player->>API: Load canonical episode detail
  Player->>Audio: Set source, position, and speed
  loop Every five seconds while playing
    Player->>API: Save timestamped playback state
  end
  View->>View: Navigate to another route
  Note over Player,Audio: Provider and audio element remain mounted
  Audio->>Player: Playback ends
  Player->>API: Save completed state
  API-->>Player: Optional next episode reference
  Player->>API: Load next episode
  Player->>Audio: Start next episode
```

#### Build and packaging flow

```mermaid
flowchart TB
  Source[clients/web source] --> Node[Node 24 build and tests]
  Node --> Dist[web/dist production bundle]
  Dist --> Go[Go compile and embed]
  Go --> Binary[Single CastDock binary]
  Binary --> Container[Existing single-service container]
```

The generated bundle is not a source artifact.
CI and Docker must build it before compiling Go so stale or missing assets cannot ship.

### Output Structure

```text
clients/web/
  package.json
  package-lock.json
  tsconfig.json
  vite.config.ts
  index.html
  public/
    favicon.svg
  src/
    app/
    api/
    auth/
    components/
    features/
      listen/
      library/
      history/
      system/
    player/
    styles/
    test/
web/
  dist/                 # generated and ignored
  embed.go
internal/server/
  api_contracts.go
  api_library.go
  api_system.go
  spa.go
```

The tree defines ownership rather than exact leaf filenames.
Feature modules may split further when a component or hook has an independent behavior contract.

### Sequencing and Deployment

1. Additive APIs merge first while all existing pages and form routes remain operational.
2. The client shell and Listen/player features build against those published contracts without changing the production root route.
3. Library, Play History, and System complete feature parity before any template removal.
4. The final cutover builds and embeds the SPA, switches route ownership, removes legacy presentation, and updates contributor and deployment documentation.

No database migration or coordinated data backfill is required.
The only deployment ordering rule is that the final cutover cannot precede the additive API and complete client groups.

### Policy Gate Results

- **API and data:** The change is additive until cutover, introduces no persistence migration, keeps iOS-compatible fields, updates OpenAPI with every route, and uses contract tests before removing form routes.
- **Architecture:** Go owns domain, storage, syndication, security, and transport DTOs; React depends only on `/api/*`; the composition root and single-service topology remain unchanged.
- **Security:** Credentials are never persisted by React, session cookies remain opaque and HttpOnly, browser writes retain exact same-origin checks, show notes are sanitized twice, and System remains an explicit allow-list.
- **Frontend:** Query state, player state, route state, and component state have separate owners; every route has loading, error, empty, and unauthorized behavior; controls remain keyboard and touch operable.
- **Performance:** Episode collections remain paginated, server state is cached and invalidated by key, route modules may load lazily, and one audio element prevents duplicate media work.

### System-Wide Impact

- **HTTP contract:** `api/openapi.yaml` becomes the shared authority for browser and iOS calls; additive routes land before any form route is removed.
- **Authentication:** The shell becomes public presentation, but protected data stays behind the same Go middleware, session store, cookie flags, and exact-origin write policy.
- **Client parity:** iOS receives no required code change; compatibility is proved against its current decoding and status expectations.
- **Build and CI:** Node becomes a development and build-stage dependency, while the runtime image remains the existing Go binary on Alpine.
- **Operations:** Health, SQLite persistence, backup/restore, environment configuration, and direct publisher streaming stay unchanged; System's SSE URL and presentation move to the API/client boundary.
- **Documentation:** Contributor commands, deployment build flow, API documentation, architecture layout, and web-client development instructions must change with the cutover.

### Risks and Mitigations

| Risk | Mitigation |
|---|---|
| A missing API behavior is discovered after templates are removed | Keep old presentation through the parity groups and require route-by-route contract coverage before cutover |
| SPA authentication accidentally exposes protected data | Serve only the shell publicly; enforce every data request in Go and test expired, absent, and valid sessions |
| Publisher HTML causes XSS in React | Sanitize when constructing the API DTO and again before rendering; test scripts, event attributes, and unsafe links |
| Query invalidation and player state drift apart | Keep player ownership outside query-backed route components and refresh affected Home/detail keys after accepted mutations |
| Audio remounts during navigation | Mount one audio element above the router outlet and prove node identity and playback state across route changes in browser tests |
| Frontend assets are missing or stale in the binary | Build assets before Go compilation in local, CI, and Docker flows; fail the production build or startup check when `index.html` is absent |
| Session expiry leaves SSE open or retrying indefinitely | Revalidate the stream session on keepalive, close invalid streams, check session status after EventSource errors, and reconnect with bounded backoff only while valid |
| System JSON leaks future secrets | Serialize the current allow-list explicitly and add a regression test that unknown configuration never appears |
| Native clients regress while APIs expand | Preserve existing fields and routes and run Go contract tests plus the iOS test target before cutover |
| Browser media or autoplay support varies | Treat Media Session as progressive enhancement and keep explicit in-app controls and user-initiated playback authoritative |

### Research That Shaped the Plan

- Vite's backend-integration guidance supports a generated production bundle and traditional backend ownership; this plan uses the simpler static `index.html` output because Go serves the whole SPA rather than injecting Vite entries into server templates.
- React Router's declarative browser router fits the client-owned route structure and requires Go's non-API fallback to return the SPA shell.
- TanStack Query's server-state ownership fits CastDock's API-backed lists and mutations without moving canonical lifecycle state into React.
- Vitest shares Vite configuration, and current Vitest requires Node 22.12 or newer; Node 24 is the CI and container build baseline.
- Testing Library's user-facing query model supports the accessibility requirement and avoids tests coupled to React component internals.
- `docs/solutions/integration-issues/native-writes-must-use-api-routes.md` requires native writes to remain under `/api/*` rather than weakening browser-origin checks.
- `docs/solutions/design-patterns/bounded-client-network-event-history.md` requires bounded SSE snapshots, text-safe rendering, and no sensitive request metadata.

---

## Implementation Units

### PR1: Complete the browser API

**Waits on:** Nothing.

### U1. Add browser session and listening contracts

**Goal:** Provide the public session check and complete Home data needed to bootstrap the authenticated shell and restore the current player.

**Requirements:** R3-R5, R7-R13, R20, R22; F1-F3; AE1, AE3-AE5, AE8.

**Dependencies:** None.

**Files:** `internal/server/server.go`, `internal/server/api_contracts.go`, `internal/server/api_contracts_test.go`, `internal/server/server_test.go`, `api/openapi.yaml`.

**Approach:**
1. Add the public session-status read without changing existing session creation or deletion semantics.
2. Extend Home with an optional current-playing episode while preserving existing iOS fields.
3. Centralize episode conversion, pagination metadata, and JSON error writing in transport-only DTO helpers.
4. Keep the current middleware's exact-origin browser protection and `/api/*` native-client exception unchanged.

**Patterns to follow:** `newAPIEpisode`, `apiHome`, `authenticated`, `safeWriteRequest`, and the existing native session tests in `internal/server/server_test.go`.

**Test scenarios:**
- Covers F1 / AE8. Authentication disabled reports an authenticated application state without creating a cookie.
- Covers F1 / AE8. Authentication enabled with no, invalid, and valid cookies reports the correct session state without exposing credentials or tokens.
- Existing iOS login, logout, Home decoding, and unauthorized status behavior remain unchanged.
- Home includes sanitized optional current-playing data when one exists and omits it when none exists.
- Covers AE4. Playback timestamp validation and last-write-wins behavior remain unchanged after DTO extraction.

**Verification:** Go contract tests prove old and new session/Home callers; OpenAPI matches the observed statuses and fields.

### U2. Add Library JSON contracts

**Goal:** Expose every subscription, feed-detail, recent, archive, refresh, and OPML operation required by Library.

**Requirements:** R14-R17, R20; F4; AE6.

**Dependencies:** U1.

**Files:** `internal/server/server.go`, `internal/server/api_library.go`, `internal/server/api_library_test.go`, `api/openapi.yaml`.

**Approach:**
1. Add feed list, subscribe, feed detail, bounded episode pages, recent pages, and archive search reads.
2. Add JSON refresh mutations and API-namespaced OPML import/export while reusing syndication limits and services.
3. Preserve the subscribed-but-first-refresh-failed outcome as data the client can present rather than collapsing it into a generic failure.
4. Reuse server-owned episode state transitions and playback-speed validation rather than duplicating domain rules.

**Execution note:** Start with failing handler contract tests for each current template capability before adding endpoints.

**Patterns to follow:** Existing `library`, `feed`, `recent`, `archive`, `importOPML`, `exportOPML`, and refresh handlers; API write boundary from `docs/solutions/integration-issues/native-writes-must-use-api-routes.md`.

**Test scenarios:**
- Covers F4 / AE6. Feed list and detail responses include artwork fallback, dates, counts, playback speed, error state, and correct pagination flags.
- Subscription returns distinct created, existing, and created-with-refresh-error outcomes.
- Full refresh reports started versus already running without attaching work to the request lifetime.
- Archive search and Recent Published return bounded, ordered, sanitized episode DTOs and empty pages correctly.
- OPML import enforces byte and feed-count limits and returns imported, skipped, and failed counts; export remains a downloadable valid OPML document.
- Same-origin browser writes succeed, cross-origin writes fail, and native writes still require API routes.

**Verification:** Handler tests cover every Library action and `api/openapi.yaml` describes all request and response variants.

### U3. Add History and System JSON contracts

**Goal:** Expose Play History and the read-only System view without weakening the diagnostics privacy boundary.

**Requirements:** R18-R20; F5; AE7.

**Dependencies:** U1.

**Files:** `internal/server/server.go`, `internal/server/api_system.go`, `internal/server/api_system_test.go`, `internal/server/network_events.go`, `api/openapi.yaml`.

**Approach:**
1. Add the latest-20 history response using the shared sanitized episode DTO.
2. Build an explicit System DTO from runtime, statistics, recent events, and the existing configuration allow-list.
3. Add the authenticated SSE route under `/api/system` alongside the legacy System stream while retaining initial snapshot, coalesced notifications, keepalive, and bounded event fields.
4. Revalidate the stream's session on each keepalive interval and terminate the connection when the cookie is no longer valid.
5. Extend server-owned event descriptions for new API routes without recording queries, bodies, cookies, or headers.

**Patterns to follow:** `networkEventStore`, `networkEventsStream`, and `docs/solutions/design-patterns/bounded-client-network-event-history.md`.

**Test scenarios:**
- Play History requests exactly 20 entries and returns playback timestamps, lifecycle state, artwork fallback, and sanitized notes.
- Covers F5 / AE7. System returns current runtime and statistics plus only explicitly allow-listed configuration fields.
- SSE sends an initial newest-first snapshot, sends later snapshots after notifications, keeps the connection alive, and stops on request cancellation.
- A stream opened with a valid session terminates after that session expires or is revoked and emits no later snapshots.
- Unauthenticated History, System, and SSE requests return 401 under API semantics.
- Event recording strips query strings and never includes request bodies, cookie values, credentials, or unknown environment settings.

**Verification:** JSON and SSE handler tests preserve existing bounded-memory and privacy guarantees; OpenAPI covers both endpoints.

### PR2: Build the client shell and listening experience

**Waits on:** PR1 must merge first for contract ownership; work may start against PR1's reviewed OpenAPI contract.

### U4. Establish the web toolchain and shared client foundations

**Goal:** Create the typed Vite application, test projects, API client, design tokens, and generated-output boundary without changing production routing.

**Requirements:** R1, R2, R5, R6, R20.

**Dependencies:** U1-U3.

**Files:** `clients/web/package.json`, `clients/web/package-lock.json`, `clients/web/tsconfig.json`, `clients/web/vite.config.ts`, `clients/web/index.html`, `clients/web/public/favicon.svg`, `clients/web/src/main.tsx`, `clients/web/src/api/client.ts`, `clients/web/src/api/generated.ts`, `clients/web/src/api/client.test.ts`, `clients/web/src/styles/`, `clients/web/src/test/setup.ts`, `.gitignore`.

**Approach:**
1. Configure React, TypeScript, Router, Query, Vitest, Testing Library, a browser test project, and production output to `web/dist`.
2. Generate transport schemas from `api/openapi.yaml`, keep the generated file read-only by convention, and provide a deterministic stale-generation check for CI.
3. Implement one same-origin fetch client with typed success/error decoding and a central 401 signal.
4. Establish iOS-aligned colors, spacing, list sections, artwork placeholders, focus states, motion reduction, and responsive breakpoints without copying SwiftUI-specific layout code.
5. Give every interactive control a minimum 44-by-44 CSS-pixel pointer target through shared tokens and control primitives, including icon controls, mobile tabs, player controls, episode actions, and queue movement.
6. Ignore production bundles and test artifacts while committing the lockfile and generated transport types.

**Patterns to follow:** iOS hierarchy and interaction names in `clients/ios/CastDock/HomeView.swift` and `clients/ios/CastDock/EpisodeRow.swift`; current CSP-compatible external asset model.

**Test scenarios:**
- API client decodes success, no-content, structured error, malformed response, and unauthorized responses.
- Regenerating transport types produces no diff, and an OpenAPI schema change without regeneration fails the stale check.
- Date, duration, byte-size, and play-time-left formatters cover unknown and boundary values.
- Shared controls expose accessible names, visible focus, disabled state, reduced-motion behavior, and 44-by-44 CSS-pixel pointer targets at narrow viewport size.
- Production build emits an index and hashed assets only under `web/dist`.

**Verification:** Type checking, unit tests, and the production build pass from a clean package install; no generated bundle is tracked.

### U5. Build authentication and adaptive application navigation

**Goal:** Render Sign In or the authenticated adaptive shell and preserve application context across client-side navigation.

**Requirements:** R1-R6, R22; F1; AE2, AE8, AE9.

**Dependencies:** U4.

**Files:** `clients/web/src/app/App.tsx`, `clients/web/src/app/router.tsx`, `clients/web/src/app/AppShell.tsx`, `clients/web/src/app/AppShell.test.tsx`, `clients/web/src/auth/AuthProvider.tsx`, `clients/web/src/auth/AuthProvider.test.tsx`, `clients/web/src/features/auth/SignInPage.tsx`, `clients/web/src/components/`.

**Approach:**
1. Check session status at startup and keep credentials only in controlled sign-in fields until submission completes.
2. Place the query provider, authentication boundary, and player provider above the route outlet.
3. Implement desktop sidebar and mobile tabs for Listen, Library, Play History, and System with a shared not-found state for unsupported new routes.
4. After client-side navigation, update the document title and focus the destination heading inside the named main landmark; browser-history restoration focuses the restored route heading.
5. On API 401, close protected streams, clear query data, stop playback, and return to Sign In; sign-out uses the existing session deletion contract.

**Patterns to follow:** iOS `NavigationStack`, settings access, loading overlay, error presentation, and current opaque-cookie behavior.

**Test scenarios:**
- Covers F1 / AE8. Disabled authentication enters the app, valid authentication restores it, invalid credentials stay on Sign In, and expired sessions clear protected state.
- Covers AE2. Desktop and narrow viewport renders expose the same four destinations through the appropriate navigation control.
- Sidebar and mobile-tab navigation update the title, announce the destination through heading focus, and restore heading focus after browser Back.
- Keyboard users can traverse navigation, skip to content, open and close overlays, and retain visible focus.
- Covers AE9. Startup loading, network failure, unauthorized, unknown route, and sign-out states are distinct and actionable.
- Credentials are absent from local storage, session storage, URLs, logs, and query cache.

**Verification:** Testing Library proves authentication and responsive navigation behavior without inspecting component internals.

### U6. Build the persistent player, Inbox, and Up Next

**Goal:** Deliver the complete iOS-aligned listening workflow with one audio element that survives route changes.

**Requirements:** R3-R13; F2, F3; AE1, AE3-AE5, AE9.

**Dependencies:** U4, U5.

**Files:** `clients/web/src/player/PlayerProvider.tsx`, `clients/web/src/player/PlayerProvider.test.tsx`, `clients/web/src/player/PlayerProvider.browser.test.tsx`, `clients/web/src/player/PlayerSurface.tsx`, `clients/web/src/features/listen/ListenPage.tsx`, `clients/web/src/features/listen/ListenPage.test.tsx`, `clients/web/src/components/EpisodeRow.tsx`, `clients/web/src/components/ShowNotes.tsx`.

**Approach:**
1. Keep audio, timing, selected episode, sync scheduling, and Media Session integration in the top-level player provider.
2. Implement the mini-player and one modal expanded-player surface with speed persistence, seek controls, show notes, mark played, and error feedback.
3. Present that modal full-screen on narrow viewports and bounded on wide viewports; provide an explicit close control, Escape dismissal, contained focus, focus restoration to the mini-player, and no added browser-history entry.
4. Use Query data for Inbox and Up Next, then invalidate affected keys after lifecycle mutations while filtering the active episode from the visible queue.
5. Support queue-at-top, queue-at-bottom, Play Now, archive, mark played, pointer reordering, and keyboard move controls against server-owned operations.
6. Sanitize show-note HTML again at render time and restrict external links to safe schemes.

**Execution note:** Prove player persistence with a browser test before adding the remaining listening controls.

**Patterns to follow:** `clients/ios/CastDock/AppModel.swift`, `clients/ios/CastDock/PlayerController.swift`, `clients/ios/CastDock/HomeView.swift`, and current playback request validation.

**Test scenarios:**
- Covers F2 / AE1. Starting an episode, navigating through every route, and returning to Listen keeps the same audio node, position, rate, and play/pause state.
- Opening and closing the expanded player on narrow and wide viewports traps and restores focus, supports Escape and the close control, leaves the current route unchanged, and does not add a history entry.
- Player resumes the canonical saved position, syncs every five seconds while playing, and syncs on play, pause, seek, completion, and page hide.
- Covers F3 / AE3. Completion archives a queued episode, refreshes visible data, and starts the returned next episode; an empty queue stops cleanly.
- Covers AE4. Client timestamps are current ISO timestamps and rejected updates surface a connectivity error without fabricating saved progress.
- Covers AE5. Missing Media Session support leaves every in-app control working; supported browsers receive metadata and commands.
- Inbox and Up Next actions update the right lists after success and restore/refetch authoritative state after failure.
- Reordering supports pointer and keyboard flows, announces the new position, and handles first/last items without invalid requests.
- Sanitization removes scripts, event handlers, unsafe URLs, and publisher images while retaining allowed structure and HTTP(S) links.
- Missing enclosure, blocked autoplay, media error, empty lists, and mutation failures have accessible states.

**Verification:** Unit, interaction, and browser tests prove the listening flow; a real browser check confirms direct publisher audio and Media Session behavior where supported.

### PR3: Complete web-only product areas

**Waits on:** PR2 must merge first because these routes use its shell, API client, components, and query conventions.

### U7. Build Library and subscription management

**Goal:** Move every existing subscription, Recent Published, and Archive operation into the iOS-style Library area.

**Requirements:** R5, R6, R14-R17; F4; AE6, AE9.

**Dependencies:** U2, U4, U5, U6.

**Files:** `clients/web/src/features/library/LibraryRoutes.tsx`, `clients/web/src/features/library/SubscriptionsPage.tsx`, `clients/web/src/features/library/FeedPage.tsx`, `clients/web/src/features/library/RecentPage.tsx`, `clients/web/src/features/library/ArchivePage.tsx`, `clients/web/src/features/library/LibraryRoutes.test.tsx`, `clients/web/src/components/EpisodeRow.tsx`.

**Approach:**
1. Build Library sub-navigation for Subscriptions, Recent Published, and Archive while keeping them out of primary navigation.
2. Reuse episode rows, action controls, show notes, pagination, and mutation invalidation from Listen.
3. Add subscription, background refresh feedback, OPML import/export, feed detail, per-feed refresh, and playback-speed preference forms.
4. Preserve entered search and route context through client navigation but not across a deliberate reload unless encoded in the new route query.

**Patterns to follow:** Current `library.html`, `feed.html`, `recent.html`, and `archive.html` capabilities; shared iOS row expansion and action feedback.

**Test scenarios:**
- Covers F4 / AE6. Subscribe handles created, existing, created-with-refresh-error, and validation failure outcomes.
- Refresh All distinguishes started from already running and keeps the user in Library.
- OPML import validates file selection, presents import counts and server limit errors, and export initiates a file download.
- Feed detail renders empty and paginated episode states, refresh errors, safe publisher links, and persisted speed changes.
- Recent Published and Archive preserve ordering, search, pagination, sanitized notes, state badges, and lifecycle actions.
- Narrow and wide layouts retain equivalent controls and keyboard access.

**Verification:** Library interaction tests cover every capability formerly rendered by its four templates against mocked API contracts.

### U8. Build Play History and System

**Goal:** Preserve listening history and operator diagnostics inside the authenticated shell without interrupting playback.

**Requirements:** R3-R6, R18, R19; F5; AE1, AE7, AE9.

**Dependencies:** U3, U4-U6.

**Files:** `clients/web/src/features/history/HistoryPage.tsx`, `clients/web/src/features/history/HistoryPage.test.tsx`, `clients/web/src/features/system/SystemPage.tsx`, `clients/web/src/features/system/useNetworkEvents.ts`, `clients/web/src/features/system/SystemPage.test.tsx`.

**Approach:**
1. Render History through shared episode components with relative playback time and state-appropriate actions.
2. Render System as read-only sections for runtime, statistics, network events, and allow-listed configuration.
3. Manage one EventSource while System is mounted, parse snapshots as untrusted data, render every event as text, and close on unmount or auth loss.
4. On EventSource error, check `/api/session`; enter the central unauthorized flow when invalid, otherwise reconnect with bounded backoff only while System remains mounted.
5. Keep the persistent player mounted and usable over both routes.

**Patterns to follow:** `history.html`, `system.html`, `network_events.go`, and the bounded-event learning.

**Test scenarios:**
- History renders latest, empty, loading, failure, relative-time, artwork-fallback, notes, and lifecycle-action states.
- Covers F5 / AE7. System renders every allow-listed field and no unknown configuration key.
- Initial and later SSE snapshots render newest-first using text nodes; malformed events show disconnected status without replacing prior safe data.
- EventSource closes on route exit and logout; after an error it detects an expired session and signs out, or reconnects with bounded backoff only while System remains authenticated and mounted.
- Covers F2 / AE1. Navigation through History and System does not remount or pause the player.

**Verification:** Interaction tests cover History and System; browser QA confirms live SSE updates and uninterrupted playback.

### PR4: Cut over production and remove legacy presentation

**Waits on:** PR3 must merge first; the final merge is blocked until the complete client and API verification contract passes.

### U9. Embed the SPA, delete templates, and update delivery workflows

**Goal:** Make the new client the only web interface in the shipped binary and remove all obsolete server-rendered presentation.

**Requirements:** R1-R22; all flows and acceptance examples.

**Dependencies:** U1-U8.

**Files:** `web/embed.go`, `web/templates/` (delete), `web/static/` (delete after moving the favicon in U4), `internal/server/server.go`, `internal/server/spa.go`, `internal/server/spa_test.go`, `internal/server/server_test.go`, `deploy/compose/Dockerfile`, `.github/workflows/ci-docker.yml`, `README.md`, `AGENTS.md`, `web/README.md`, `clients/web/README.md`.

**Approach:**
1. Build the frontend before Go compilation, embed `web/dist`, and serve index/assets with the cache and fallback rules in KTD8.
2. Change authentication middleware so SPA navigation loads publicly while protected API, Swagger, and operational routes retain their intended access rules.
3. Remove template parsing, page data, form/redirect handlers, the legacy System stream route, legacy scripts, and template-only helpers after their contract tests have API/client replacements.
4. Replace HTML assertions with SPA serving, cache, fallback, auth, CSP, API isolation, and missing-bundle tests.
5. Update CI, the multi-stage container build, local commands, architecture documentation, and the issue-described deployment model.

**Execution note:** Treat this as a parity cutover: delete legacy code only after the replacement test for each behavior is present and passing.

**Patterns to follow:** Existing `web/embed.go`, security headers in server middleware, Docker's non-root runtime stage, and repository verification order.

**Test scenarios:**
- Root and every supported new client route serve the SPA shell; `/api/*`, `/swagger/*`, and `/healthz` never fall through to it.
- Hashed assets receive immutable caching, `index.html` remains revalidatable, and unknown asset paths return 404 rather than the shell.
- Authentication-enabled deployments can load Sign In, protected APIs return 401 without a session, and valid cookies unlock data.
- CSP permits only required self-hosted scripts/styles plus existing HTTP(S) artwork and media sources; no inline-script exception is added.
- A missing or stale production bundle fails build or startup verification rather than shipping an empty interface.
- Existing API, authentication, playback, refresh, storage, race, iOS, and Compose checks still pass after form handlers and templates are removed.
- Covers AE1-AE9. Browser acceptance checks exercise sign-in, persistent playback, Inbox and Up Next, Library, History, System/SSE, responsive navigation, and session expiry.

**Verification:** The final binary and container contain the production client, expose no Go-rendered application page, and pass the full repository and browser verification sequence.

---

## Verification Contract

Run focused checks while implementing each unit, then run the final sequence in this order:

| Gate | Command or evidence | Applies to |
|---|---|---|
| Frontend install | `npm ci --prefix clients/web` | U4-U9 |
| Frontend type check | `npm --prefix clients/web run check` | U4-U9 |
| OpenAPI type freshness | `npm --prefix clients/web run check:api` | U4-U9 |
| Frontend unit and interaction tests | `npm --prefix clients/web run test` | U4-U9 |
| Frontend browser tests | `npm --prefix clients/web run test:browser` | U6, U8, U9 |
| Frontend production build | `npm --prefix clients/web run build` | U4-U9; required before Go compilation after cutover |
| Go formatting | `gofmt -w cmd internal migrations web/embed.go` | U1-U3, U9 |
| Go static checks | `go vet ./...` | U1-U3, U9 |
| Go tests | `go test ./...` | U1-U3, U9 |
| Go race checks | `go test -race ./...` | U1-U3, U9 |
| iOS compatibility | `xcodebuild -project clients/ios/CastDock.xcodeproj -scheme CastDock -destination 'platform=iOS Simulator,name=iPhone 18 Pro' test` | PR1 and U9 when the documented simulator is available |
| Compose validation | `docker compose --env-file .env -f deploy/compose/compose.yaml config` | U9 when Docker and `.env` are available |
| Container smoke | Build the production image, start it with disposable data, and verify `/healthz`, SPA assets, sign-in, and one authenticated API read | U9 |
| Browser acceptance | Run `ce-test-browser` against the complete branch and verify AE1-AE9 in wide and narrow viewports | U9 |

Contract coverage must compare implemented routes against `api/openapi.yaml` so undocumented browser-only endpoints cannot enter the cutover.
Security review blocks cutover on credential persistence, cross-origin-write regression, unsafe show-note rendering, or System allow-list expansion.

---

## Definition of Done

- U1-U3: Every browser-required backend capability has an authenticated API contract, OpenAPI coverage, and handler tests; existing iOS contracts remain compatible.
- U4-U6: The adaptive shell and complete listening workflow pass type, interaction, browser, accessibility, auth, sanitization, and playback-continuity tests.
- U7-U8: Library, Play History, and System preserve every capability named in the Product Contract, including pagination, OPML, search, diagnostics, and SSE lifecycle.
- U9: Go serves only the embedded SPA for application UI; templates, form handlers, and legacy presentation scripts are removed.
- The production container remains one non-root Go service with SQLite persistence and direct publisher media streaming.
- README, API documentation, contributor commands, Docker build, CI, and project guidance describe the new source/build boundary accurately.
- All verification gates applicable to the environment pass in the required order; unavailable simulator or Docker checks are reported rather than implied.
- The final diff contains no generated bundle, abandoned migration experiments, duplicate old/new UI code, temporary preview routes, debug logging, or dead dependencies.
