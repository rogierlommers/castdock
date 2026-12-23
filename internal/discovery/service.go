package discovery

import (
	"container/list"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/rlommers/castdock/internal/podcast"
)

const (
	searchTTL     = 10 * time.Minute
	trendingTTL   = time.Hour
	categoriesTTL = 24 * time.Hour
	cacheEntries  = 200
	defaultBudget = 30
)

var (
	twoLetterCode = regexp.MustCompile(`^[a-z]{2}$`)
	categoryID    = regexp.MustCompile(`^[0-9A-Za-z_-]{1,32}$`)
)

// FeedLister reports the library's subscriptions so results can be marked.
type FeedLister interface {
	ListFeeds(context.Context) ([]podcast.Feed, error)
}

// SavedLister reports the saved-for-later list so results can be marked.
// Discovery only reads it: saving and removing go through the API's own
// routes, as subscribing does.
type SavedLister interface {
	ListSavedPodcasts(context.Context) ([]podcast.SavedPodcast, error)
}

// Result is a directory podcast plus whether the library already has it.
type Result struct {
	Podcast
	Subscribed bool
	// SavedID is the podcast's entry in the saved-for-later list, or zero.
	SavedID int64
}

// Info describes the configured directory for clients.
type Info struct {
	Enabled      bool
	Provider     string
	Capabilities Capabilities
}

// Options tunes a Service; zero values pick defaults.
type Options struct {
	Logger *slog.Logger
	Now    func() time.Time
	// Previewer loads a show's own feed for Preview; nil disables previews.
	Previewer FeedPreviewer
	// Saved lists the saved-for-later podcasts; nil leaves results unmarked.
	Saved SavedLister
}

// Service validates queries, caches directory answers, guards the directory's
// request budget, and marks results that are already subscribed.
type Service struct {
	provider Provider
	library  FeedLister
	saved    SavedLister
	logger   *slog.Logger
	now      func() time.Time
	limiter  *rateLimiter
	cache    *resultCache

	previewer      FeedPreviewer
	previewLimiter *rateLimiter
}

// NewService wraps provider. A nil provider yields a service without a
// directory: search, trending and categories are disabled, previews still work.
func NewService(provider Provider, library FeedLister, options Options) *Service {
	if options.Logger == nil {
		options.Logger = slog.New(slog.DiscardHandler)
	}
	if options.Now == nil {
		options.Now = time.Now
	}
	service := &Service{provider: provider, library: library, logger: options.Logger, now: options.Now, previewer: options.Previewer, saved: options.Saved}
	// Previews read a show's own feed and need no directory, so their cache
	// and budget exist without a provider too: the saved-for-later list shows
	// a show's details with discovery off.
	service.cache = newResultCache(cacheEntries, options.Now)
	service.previewLimiter = newRateLimiter(previewBudget, options.Now)
	if provider != nil {
		budget := defaultBudget
		if budgeted, ok := provider.(interface{ requestsPerMinute() int }); ok {
			budget = budgeted.requestsPerMinute()
		}
		service.limiter = newRateLimiter(budget, options.Now)
	}
	return service
}

func (s *Service) Info() Info {
	if s == nil || s.provider == nil {
		return Info{}
	}
	return Info{Enabled: true, Provider: s.provider.Name(), Capabilities: s.provider.Capabilities()}
}

// Search looks up podcasts by term. Filters the directory cannot honor are ignored.
func (s *Service) Search(ctx context.Context, query SearchQuery) ([]Result, error) {
	if s == nil || s.provider == nil {
		return nil, ErrDisabled
	}
	query.Term = strings.Join(strings.Fields(query.Term), " ")
	if runes := utf8.RuneCountInString(query.Term); runes < MinTermRunes || runes > MaxTermRunes {
		return nil, fmt.Errorf("%w: search must contain %d to %d characters", ErrInvalidQuery, MinTermRunes, MaxTermRunes)
	}
	var err error
	if query.Limit, err = validLimit(query.Limit); err != nil {
		return nil, err
	}
	if query.Country, query.Language, err = s.filters(query.Country, query.Language); err != nil {
		return nil, err
	}
	key := strings.Join([]string{"search", strings.ToLower(query.Term), query.Country, query.Language, strconv.Itoa(query.Limit)}, "\x00")
	podcasts, err := s.cachedPodcasts(key, searchTTL, "search", func() ([]Podcast, error) {
		return s.provider.Search(ctx, query)
	}, query.Limit)
	if err != nil {
		return nil, err
	}
	return s.mark(ctx, podcasts)
}

// Trending lists currently popular podcasts.
func (s *Service) Trending(ctx context.Context, query TrendingQuery) ([]Result, error) {
	if s == nil || s.provider == nil {
		return nil, ErrDisabled
	}
	capabilities := s.provider.Capabilities()
	if !capabilities.Trending {
		return nil, ErrUnsupported
	}
	var err error
	if query.Limit, err = validLimit(query.Limit); err != nil {
		return nil, err
	}
	if query.Country, query.Language, err = s.filters(query.Country, query.Language); err != nil {
		return nil, err
	}
	query.Category = strings.TrimSpace(query.Category)
	if query.Category != "" && !categoryID.MatchString(query.Category) {
		return nil, fmt.Errorf("%w: invalid category", ErrInvalidQuery)
	}
	if !capabilities.Categories {
		query.Category = ""
	}
	key := strings.Join([]string{"trending", query.Category, query.Country, query.Language, strconv.Itoa(query.Limit)}, "\x00")
	podcasts, err := s.cachedPodcasts(key, trendingTTL, "trending", func() ([]Podcast, error) {
		return s.provider.Trending(ctx, query)
	}, query.Limit)
	if err != nil {
		return nil, err
	}
	return s.mark(ctx, podcasts)
}

// Categories lists the directory's categories for trending filters.
func (s *Service) Categories(ctx context.Context) ([]Category, error) {
	if s == nil || s.provider == nil {
		return nil, ErrDisabled
	}
	if !s.provider.Capabilities().Categories {
		return nil, ErrUnsupported
	}
	if cached, ok := s.cache.get("categories"); ok {
		return cached.([]Category), nil
	}
	if !s.limiter.allow() {
		if stale, ok := s.cache.getStale("categories"); ok {
			return stale.([]Category), nil
		}
		return nil, fmt.Errorf("%w: request budget exhausted", ErrUnavailable)
	}
	categories, err := s.provider.Categories(ctx)
	if err != nil {
		s.logFailure("categories", err)
		if stale, ok := s.cache.getStale("categories"); ok && !errors.Is(err, context.Canceled) {
			return stale.([]Category), nil
		}
		return nil, err
	}
	s.cache.put("categories", categories, categoriesTTL)
	return categories, nil
}

func (s *Service) cachedPodcasts(key string, ttl time.Duration, operation string, fetch func() ([]Podcast, error), limit int) ([]Podcast, error) {
	if cached, ok := s.cache.get(key); ok {
		return cached.([]Podcast), nil
	}
	if !s.limiter.allow() {
		if stale, ok := s.cache.getStale(key); ok {
			return stale.([]Podcast), nil
		}
		return nil, fmt.Errorf("%w: request budget exhausted", ErrUnavailable)
	}
	podcasts, err := fetch()
	if err != nil {
		s.logFailure(operation, err)
		if stale, ok := s.cache.getStale(key); ok && !errors.Is(err, context.Canceled) {
			return stale.([]Podcast), nil
		}
		return nil, err
	}
	podcasts = normalizePodcasts(podcasts, limit)
	s.cache.put(key, podcasts, ttl)
	return podcasts, nil
}

// filters validates country and language codes and drops the ones the
// directory cannot honor.
func (s *Service) filters(country, language string) (string, string, error) {
	country = strings.ToLower(strings.TrimSpace(country))
	language = strings.ToLower(strings.TrimSpace(language))
	if country != "" && !twoLetterCode.MatchString(country) {
		return "", "", fmt.Errorf("%w: country must be a two-letter code", ErrInvalidQuery)
	}
	if language != "" && !twoLetterCode.MatchString(language) {
		return "", "", fmt.Errorf("%w: language must be a two-letter code", ErrInvalidQuery)
	}
	capabilities := s.provider.Capabilities()
	if !capabilities.CountryFilter {
		country = ""
	}
	if !capabilities.LanguageFilter {
		language = ""
	}
	return country, language, nil
}

func (s *Service) mark(ctx context.Context, podcasts []Podcast) ([]Result, error) {
	subscribed := map[string]bool{}
	if s.library != nil {
		feeds, err := s.library.ListFeeds(ctx)
		if err != nil {
			return nil, err
		}
		for _, feed := range feeds {
			subscribed[FeedKey(feed.URL)] = true
		}
	}
	savedIDs := map[string]int64{}
	if s.saved != nil {
		saved, err := s.saved.ListSavedPodcasts(ctx)
		if err != nil {
			return nil, err
		}
		for _, item := range saved {
			savedIDs[FeedKey(item.FeedURL)] = item.ID
		}
	}
	results := make([]Result, len(podcasts))
	for index, podcast := range podcasts {
		key := FeedKey(podcast.FeedURL)
		results[index] = Result{Podcast: podcast, Subscribed: subscribed[key]}
		if !subscribed[key] {
			results[index].SavedID = savedIDs[key]
		}
	}
	return results, nil
}

func (s *Service) logFailure(operation string, err error) {
	if errors.Is(err, context.Canceled) || errors.Is(err, ErrUnsupported) {
		return
	}
	s.logger.Warn("podcast directory request failed", "provider", s.provider.Name(), "operation", operation, "error", err)
}

func validLimit(limit int) (int, error) {
	if limit == 0 {
		return DefaultLimit, nil
	}
	if limit < 1 || limit > MaxLimit {
		return 0, fmt.Errorf("%w: limit must be between 1 and %d", ErrInvalidQuery, MaxLimit)
	}
	return limit, nil
}

// resultCache is a small LRU with per-entry expiry. Expired entries stay
// until evicted so a failing directory can fall back to them. Errors are
// never cached.
type resultCache struct {
	mu       sync.Mutex
	capacity int
	order    *list.List
	entries  map[string]*list.Element
	now      func() time.Time
}

type cacheEntry struct {
	key     string
	value   any
	expires time.Time
}

func newResultCache(capacity int, now func() time.Time) *resultCache {
	return &resultCache{capacity: capacity, order: list.New(), entries: make(map[string]*list.Element), now: now}
}

func (c *resultCache) get(key string) (any, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	element, ok := c.entries[key]
	if !ok {
		return nil, false
	}
	entry := element.Value.(*cacheEntry)
	if !c.now().Before(entry.expires) {
		return nil, false
	}
	c.order.MoveToFront(element)
	return entry.value, true
}

// getStale returns an entry whether or not it has expired.
func (c *resultCache) getStale(key string) (any, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	element, ok := c.entries[key]
	if !ok {
		return nil, false
	}
	return element.Value.(*cacheEntry).value, true
}

func (c *resultCache) put(key string, value any, ttl time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if element, ok := c.entries[key]; ok {
		element.Value = &cacheEntry{key: key, value: value, expires: c.now().Add(ttl)}
		c.order.MoveToFront(element)
		return
	}
	c.entries[key] = c.order.PushFront(&cacheEntry{key: key, value: value, expires: c.now().Add(ttl)})
	for c.order.Len() > c.capacity {
		oldest := c.order.Back()
		c.order.Remove(oldest)
		delete(c.entries, oldest.Value.(*cacheEntry).key)
	}
}
