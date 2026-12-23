package discovery

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/internal/syndication"
)

const (
	previewTTL            = time.Hour
	previewDescriptionLen = 1500
	previewEpisodes       = 3
	previewBudget         = 30
)

// ErrPreviewFailed reports that a show's own feed could not be fetched or parsed.
var ErrPreviewFailed = errors.New("the podcast feed could not be loaded")

// FeedPreviewer fetches and parses a feed without storing it.
type FeedPreviewer interface {
	Preview(ctx context.Context, rawURL string) (podcast.ParsedFeed, error)
}

// Preview is what a show is about, read from its own feed.
type Preview struct {
	Title          string
	Description    string
	SiteURL        string
	EpisodeCount   int
	LastPublished  time.Time // zero when unknown
	LatestEpisodes []PreviewEpisode
	Subscribed     bool
}

// PreviewEpisode is one recent episode in a Preview.
type PreviewEpisode struct {
	Title           string
	PublishedAt     time.Time // zero when unknown
	DurationSeconds int
}

// Preview loads a show's description and recent episodes from its feed.
// Results are cached; failures are not. It asks no directory, so it works
// without a provider: a saved-for-later show has details with discovery off.
func (s *Service) Preview(ctx context.Context, rawURL string) (Preview, error) {
	if s == nil {
		return Preview{}, ErrDisabled
	}
	if s.previewer == nil {
		return Preview{}, ErrUnsupported
	}
	feedURL, err := syndication.NormalizeURL(rawURL)
	if err != nil {
		return Preview{}, fmt.Errorf("%w: use a valid HTTP or HTTPS feed URL", ErrInvalidQuery)
	}
	key := "preview\x00" + feedURL
	preview, cached := Preview{}, false
	if value, ok := s.cache.get(key); ok {
		preview, cached = value.(Preview), true
	}
	if !cached {
		if !s.previewLimiter.allow() {
			return Preview{}, fmt.Errorf("%w: preview budget exhausted", ErrUnavailable)
		}
		parsed, err := s.previewer.Preview(ctx, feedURL)
		if err != nil {
			if errors.Is(err, context.Canceled) {
				return Preview{}, err
			}
			if errors.Is(err, syndication.ErrUnsafeURL) {
				return Preview{}, fmt.Errorf("%w: this feed URL is not allowed", ErrInvalidQuery)
			}
			// Name only the host: private feed URLs can carry tokens.
			s.logger.Warn("podcast preview failed", "host", hostOf(feedURL), "error", err)
			return Preview{}, fmt.Errorf("%w: %v", ErrPreviewFailed, err)
		}
		preview = newPreview(parsed)
		s.cache.put(key, preview, previewTTL)
	}
	marked, err := s.mark(ctx, []Podcast{{FeedURL: feedURL}})
	if err != nil {
		return Preview{}, err
	}
	preview.Subscribed = marked[0].Subscribed
	return preview, nil
}

func newPreview(feed podcast.ParsedFeed) Preview {
	preview := Preview{
		Title:        singleLine(feed.Title, 300),
		Description:  singleLine(feed.Description, previewDescriptionLen),
		EpisodeCount: len(feed.Episodes),
	}
	if site, err := syndication.NormalizeURL(feed.SiteURL); err == nil {
		preview.SiteURL = site
	}
	episodes := append([]podcast.ParsedEpisode(nil), feed.Episodes...)
	sort.SliceStable(episodes, func(i, j int) bool {
		left, right := episodes[i].PublishedAt, episodes[j].PublishedAt
		if left == nil || right == nil {
			return left != nil
		}
		return left.After(*right)
	})
	for _, episode := range episodes {
		if len(preview.LatestEpisodes) == previewEpisodes {
			break
		}
		item := PreviewEpisode{Title: singleLine(episode.Title, 300), DurationSeconds: max(episode.DurationSeconds, 0)}
		if episode.PublishedAt != nil {
			item.PublishedAt = episode.PublishedAt.UTC()
		}
		if item.Title == "" {
			continue
		}
		preview.LatestEpisodes = append(preview.LatestEpisodes, item)
	}
	if len(episodes) > 0 && episodes[0].PublishedAt != nil {
		preview.LastPublished = episodes[0].PublishedAt.UTC()
	}
	return preview
}

func hostOf(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return parsed.Hostname()
}
