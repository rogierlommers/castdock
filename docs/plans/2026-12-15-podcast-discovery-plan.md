---
title: Podcast Discovery (Search and Browse) - Plan
type: feat
date: 2026-12-15
topic: podcast-discovery
execution: code
status: ready
---

# Podcast Discovery (Search and Browse) - Plan

## Goal

Let the user find and subscribe to new shows without already knowing the RSS URL.
They search a public podcast directory by name or browse what's trending, then subscribe with one click.

## Non-goals

- No episode-level search in the directory, no recommendations, no "similar shows".
- No storing of directory results. Search is stateless apart from a short in-memory cache.
- No change to how subscribing works: `POST /api/feeds` stays the only way to add a feed, with its existing fetch, SSRF and sanitization rules.

## Key decisions

1. **Podcast Index is the main provider, Apple iTunes Search is the fallback.**
   Podcast Index is open, free (key and secret), supports search, trending, categories and language filters, and returns RSS URLs directly.
   Apple needs no key, so it's a working default, but it is not open, is limited to about 20 requests a minute, and has no clean category browsing.
2. **The directory is called by the Go service, never by clients.**
   That keeps the Podcast Index secret on the server, keeps clients on the service API (an AGENTS.md boundary), and gives iOS the feature without more work on the server.
3. **New `internal/discovery/` package.**
   Directory lookup isn't feed retrieval, so it doesn't belong in `internal/syndication/`.
   It depends only on `net/http` plus a small result model. Domain packages don't import it. `cmd/castdock` wires it in, and `internal/server` exposes it.
4. **Results are suggestions, not data.**
   Every field from the directory is untrusted. A result becomes a subscription only through `POST /api/feeds`, which fetches and validates the real feed.
5. **Privacy is made explicit.**
   Search terms go to a third party. The README states this, the provider can be turned off, and requests carry a generic `CastDock/<version>` User-Agent with nothing identifying.

## Configuration

These are new environment variables. They go into `internal/config`, `.env.example`, `README.md` and Compose together.

| Variable | Default | Meaning |
|---|---|---|
| `CASTDOCK_DISCOVERY_PROVIDER` | `auto` | `auto`: Podcast Index when both keys are set, otherwise Apple. `podcastindex`, `apple`, or `off`. |
| `CASTDOCK_PODCASTINDEX_KEY` | empty | Podcast Index API key. |
| `CASTDOCK_PODCASTINDEX_SECRET` | empty | Podcast Index API secret. Never logged or rendered. |

Validation: `podcastindex` with a missing key or secret is a startup error. A key without a secret, or the reverse, is also a startup error.

System page: show only the effective provider name (`Podcast Index`, `Apple`, `Off`) through the explicit allow-list. Never show the key or secret.

## Backend

### `internal/discovery`

```go
type Podcast struct {
    Title, Author, FeedURL, ArtworkURL, Description, Language string
    Categories   []string
    EpisodeCount int
    LastUpdated  time.Time // zero when unknown
}

type Category struct{ ID, Name string }

type Capabilities struct {
    Search, Trending, Categories bool
    CountryFilter  bool // Apple storefront (ISO 3166-1 alpha-2)
    LanguageFilter bool // Podcast Index feed language (ISO 639-1)
}

type Provider interface {
    Name() string
    Capabilities() Capabilities
    Search(ctx context.Context, q SearchQuery) ([]Podcast, error)
    Trending(ctx context.Context, q TrendingQuery) ([]Podcast, error)
    Categories(ctx context.Context) ([]Category, error)
}
```

- **`podcastindex.go`**
  - Search: `GET /api/1.0/search/byterm?q=…&max=…`.
  - Trending: `GET /api/1.0/podcasts/trending?max=…&cat=…&lang=…`.
  - Categories: `GET /api/1.0/categories/list`.
  - Auth headers: `X-Auth-Key`, `X-Auth-Date` (Unix seconds), `Authorization: hex(sha1(key+secret+date))`, and `User-Agent`. The clock is injected so tests are deterministic.
  - Drop dead feeds (the `dead` flag) and results without a usable URL.
  - Language: trending passes `lang` upstream. `search/byterm` has no language parameter, so the service filters search results by each result's `language` field (prefix match, so `en` keeps `en-us`).
  - Capabilities: `CountryFilter: false`, `LanguageFilter: true`.
- **`apple.go`**
  - Search: `GET https://itunes.apple.com/search?media=podcast&entity=podcast&term=…&limit=…` (`feedUrl`, `artworkUrl600`, `collectionName`, `artistName`, `genres`).
  - Trending: Apple's top-podcasts chart, then a single batched `lookup?id=a,b,c` to turn the chart's IDs into feed URLs.
  - Country: passes `country=` to search and lookup, and picks the matching storefront chart for trending.
  - Capabilities: `Categories: false`, `CountryFilter: true`, `LanguageFilter: false`. Apple results carry no language field, so a language filter can't be honoured.
- **HTTP client:** a dedicated `http.Client` with a 10 s timeout, a 2 MiB response cap, and at most 3 redirects, which must keep the original scheme and host. The base URL is fixed per provider and can be overridden only in tests.
- **Normalization:**
  - Feed and artwork URLs must parse as absolute `http(s)`. Otherwise the result is dropped (feed URL) or the field is cleared (artwork URL).
  - Descriptions are reduced to plain text with the existing `internal/content` helpers and cut to 500 characters.
  - Results are de-duplicated by feed URL.
  - At most 50 results per call.
- **Cache:** a small in-memory TTL cache inside `discovery.Service`:
  - search for 10 minutes, keyed by the normalized query, limit, country and language
  - trending for 1 hour
  - categories for 24 hours
  - Bounded size (about 200 entries, LRU). Errors are never cached.
- **Rate guard:** a token bucket per provider (Apple about 15 a minute, Podcast Index more generous). When it is empty, or upstream returns `429`, the result is `ErrUnavailable`.
- **`Service`** wraps the provider and the cache, and marks results as `subscribed`. To do that it compares normalized feed URLs against the library through a small interface (`SubscribedFeedURLs(ctx) (map[string]bool, error)`) that storage already satisfies through list feeds. URL normalization reuses the existing rules in `internal/syndication/url.go`, either exported or moved into a shared helper.

### HTTP API (`internal/server`, `api/openapi.yaml`)

| Route | Purpose |
|---|---|
| `GET /api/discover` | `{ enabled, provider, capabilities }`. Clients use it to show or hide the Discover UI. |
| `GET /api/discover/search?q=&country=&lang=&limit=` | `q` is 2 to 100 characters after trimming. `limit` defaults to 20, maximum 50. |
| `GET /api/discover/trending?category=&country=&lang=&limit=` | Trending shows, with an optional category ID. |
| `GET /api/discover/categories` | Category list. Returns `404 not_supported` for Apple. |

- `country` is a two-letter ISO 3166-1 code and `lang` a two-letter ISO 639-1 code, both checked to be exactly two ASCII letters (`400 invalid_query` otherwise; the web client offers a curated list). A filter the current provider doesn't support is ignored rather than rejected, and `GET /api/discover` reports which filters apply, so clients only show pickers that work.
- Response item: `DirectoryPodcast { title, author, feedUrl, artworkUrl?, description, language?, categories[], episodeCount?, lastUpdated?, subscribed }`.
- Errors use the existing `APIError` shape:
  - `400 invalid_query`
  - `503 discovery_disabled` when the provider is `off`
  - `503 directory_unavailable` for a rate limit or upstream timeout
  - `502 directory_error` for a bad upstream response
- All routes are protected like the other data APIs (session required when auth is enabled). They are all `GET`, so the browser write-origin checks don't apply.
- Add them to `serviceRouteDescriptions()` and the handler map, and regenerate `clients/web/src/api/generated.ts` (`check:api`).
- Handlers stay thin: parse, call `discovery.Service`, map errors.

### Logging

Log upstream failures at warn level with the provider and status code. Search terms are never logged above debug level. Keys and secrets are never logged.

## Web client

- **Route:** `/library/discover`, reached from a new "Discover" entry in Library next to Subscriptions. The existing "Podcast feed URL" form stays on Subscriptions as the manual path.
- **Search:** a search field, debounced about 400 ms, that queries once there are at least 2 characters. Uses TanStack Query keyed by the query string, so going back and forth is free. Submitting the form searches immediately.
- **Empty query:** a "Trending" grid, with category chips when `capabilities.categories` is set.
- **Filters:** a Country picker when `capabilities.countryFilter` is set, and a Language picker when `capabilities.languageFilter` is set. Both default to "Any", apply to search and trending alike, are part of the query key, and are remembered in `localStorage`. The option lists come from a short curated list in the client (about 30 common countries and languages) rather than a full ISO dump.
- **Result tile:**
  - Artwork goes through `safeHTTPURL` with `loading="lazy"` and `referrerPolicy="no-referrer"`. The CSP already allows `img-src http: https:`.
  - Title, author, and a description clamped to 3 lines.
  - A Subscribe button, or a disabled "Subscribed" state when `subscribed` is true.
- **Subscribe:** reuse the `subscribe` logic in `SubscriptionsPage.tsx`, extracted into a shared `subscribeToFeed(url)` helper in `library.tsx` next to `removeSubscription`. On success:
  - mark the tile Subscribed
  - show the same status messages (`existing`, `created_with_refresh_error`)
  - call `refreshLibraryQueries`
- **Disabled or unavailable:** if `GET /api/discover` says the feature is disabled, the Discover page explains how to turn it on (the tab stays visible so the Library shell needs no extra request). If it returns `directory_unavailable`, show an inline "Directory is busy, try again in a minute" message.
- **Accessibility and layout:**
  - results are in a list with `aria-live="polite"` result counts
  - buttons are at least 44 px
  - the grid collapses to one column at 320 px
  - styles use the existing tokens

## iOS client (deferred)

- Add a "Search Directory" section to `SubscriptionView.swift`: a `.searchable` field calls `/api/discover/search`, rows show artwork, title and author, and a Subscribe button calls the existing subscribe path in `APIClient.swift` and `AppModel.swift`.
- Hide it when `/api/discover` reports it disabled.
- Not scheduled: comes after server and web have been used for a while.

## Tests

- **Go**
  - provider tests against `httptest` servers with recorded JSON fixtures in `internal/discovery/testdata/`
  - the Podcast Index auth header with a fixed clock and key
  - dropping dead or invalid feeds, URL validation, description truncation, de-duplication
  - cache hits, cache expiry, errors not cached
  - rate guard and upstream `429` mapped to `ErrUnavailable`
  - response-size cap and redirect policy
  - `subscribed` marking with normalized URLs
- **Config:** defaults, `auto` resolution, invalid combinations.
- **Server:** handler validation and error mapping, auth enforcement, the route table and OpenAPI contract test (`api_contracts_test.go`), and the System page allow-list showing the provider name only.
- **Web**
  - unit tests for the Discover page: debounce, empty state, Subscribe flow, the subscribed state, disabled and unavailable states, filter pickers shown per capability and remembered across reloads
  - a browser test for a 320 px layout and keyboard flow
  - existing Subscriptions tests still pass after the helper is extracted
- **No live network in tests.** An optional manual smoke test against real Podcast Index keys is documented in the PR.

## Delivery

1. **PR 1, backend:** `internal/discovery`, config, routes, OpenAPI, README/`.env.example`/Compose, System page provider row, AGENTS.md (new boundary entry for `internal/discovery`, plus a line under Non-obvious Behavior).
2. **PR 2, web:** the Discover page, the shared subscribe helper, tests.
3. **Later, iOS:** directory search in the subscription screen, once server and web have been in use.

Each PR leaves `main` shippable and passes the full verification order from AGENTS.md.

## Decisions (2026-12-15)

1. **Default provider:** `auto`. Apple works with no setup; Podcast Index takes over once both keys are set.
2. **Web scope:** search and trending, plus filters.
3. **Filters:** a Country picker and a Language picker in the UI, remembered in the browser, no environment setting. Each directory supports only one of them: Apple filters by country, Podcast Index by language. The UI shows only the picker the active directory honours.
4. **iOS:** later, not part of this round.
