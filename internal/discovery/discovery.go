// Package discovery searches public podcast directories so users can find
// feeds to subscribe to. Directory results are untrusted suggestions: a result
// becomes a subscription only through the regular subscribe path, which fetches
// and validates the real feed.
package discovery

import (
	"context"
	"errors"
	"time"
)

var (
	// ErrDisabled reports that no directory is configured.
	ErrDisabled = errors.New("podcast discovery is disabled")
	// ErrUnsupported reports an operation the active directory does not offer.
	ErrUnsupported = errors.New("operation not supported by the podcast directory")
	// ErrUnavailable reports a rate limit (local or upstream) or an upstream timeout.
	ErrUnavailable = errors.New("podcast directory is unavailable")
	// ErrUpstream reports an unexpected directory response.
	ErrUpstream = errors.New("podcast directory returned an invalid response")
	// ErrInvalidQuery reports a rejected search term or filter.
	ErrInvalidQuery = errors.New("invalid discovery query")
)

// Limits on queries and results.
const (
	MinTermRunes      = 2
	MaxTermRunes      = 100
	DefaultLimit      = 20
	MaxLimit          = 50
	maxDescriptionLen = 500
)

// Podcast is one directory entry, already normalized by the provider.
type Podcast struct {
	Title        string
	Author       string
	FeedURL      string
	ArtworkURL   string
	Description  string
	Language     string
	Categories   []string
	EpisodeCount int       // zero when unknown
	LastUpdated  time.Time // zero when unknown
}

// Category is a directory category usable as a trending filter.
type Category struct {
	ID   string
	Name string
}

// Capabilities describes what the active directory supports.
type Capabilities struct {
	Search     bool
	Trending   bool
	Categories bool
	// CountryFilter means search and trending honor a two-letter ISO 3166-1 country.
	CountryFilter bool
	// LanguageFilter means search and trending honor a two-letter ISO 639-1 language.
	LanguageFilter bool
}

// SearchQuery is a validated directory search.
type SearchQuery struct {
	Term     string
	Country  string
	Language string
	Limit    int
}

// TrendingQuery is a validated trending lookup.
type TrendingQuery struct {
	Category string
	Country  string
	Language string
	Limit    int
}

// Provider is one podcast directory.
type Provider interface {
	Name() string
	Capabilities() Capabilities
	Search(context.Context, SearchQuery) ([]Podcast, error)
	Trending(context.Context, TrendingQuery) ([]Podcast, error)
	Categories(context.Context) ([]Category, error)
}
