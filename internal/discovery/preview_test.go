package discovery

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/internal/syndication"
)

type fakePreviewer struct {
	feed  podcast.ParsedFeed
	err   error
	calls int
	urls  []string
}

func (f *fakePreviewer) Preview(_ context.Context, rawURL string) (podcast.ParsedFeed, error) {
	f.calls++
	f.urls = append(f.urls, rawURL)
	return f.feed, f.err
}

func at(day int) *time.Time {
	value := time.Date(2026, 12, day, 6, 0, 0, 0, time.FixedZone("CET", 3600))
	return &value
}

func TestServicePreviewSummarizesTheFeed(t *testing.T) {
	previewer := &fakePreviewer{feed: podcast.ParsedFeed{
		Title: "  The   Show ", Description: "About " + strings.Repeat("words ", 400), SiteURL: "https://show.example/",
		Episodes: []podcast.ParsedEpisode{
			{Title: "Older", PublishedAt: at(1), DurationSeconds: 600},
			{Title: "Undated"},
			{Title: "Newest", PublishedAt: at(14), DurationSeconds: 3600},
			{Title: "Middle", PublishedAt: at(7)},
			{Title: "Oldest", PublishedAt: at(1)},
		},
	}}
	library := fakeLibrary{{URL: "http://show.example/feed"}}
	service := NewService(&fakeProvider{capabilities: allCapabilities()}, library, Options{Previewer: previewer})

	preview, err := service.Preview(context.Background(), "https://show.example/feed#ignored")
	if err != nil {
		t.Fatalf("Preview() error = %v", err)
	}
	if previewer.urls[0] != "https://show.example/feed" {
		t.Fatalf("previewer url = %q", previewer.urls[0])
	}
	if preview.Title != "The Show" || preview.SiteURL != "https://show.example/" || preview.EpisodeCount != 5 || !preview.Subscribed {
		t.Fatalf("preview = %+v", preview)
	}
	if runes := []rune(preview.Description); len(runes) != previewDescriptionLen || runes[len(runes)-1] != '…' {
		t.Fatalf("description length = %d", len(runes))
	}
	var titles []string
	for _, episode := range preview.LatestEpisodes {
		titles = append(titles, episode.Title)
	}
	if strings.Join(titles, ",") != "Newest,Middle,Older" {
		t.Fatalf("latest episodes = %v", titles)
	}
	if !preview.LastPublished.Equal(*at(14)) || preview.LastPublished.Location() != time.UTC {
		t.Fatalf("last published = %v", preview.LastPublished)
	}

	if _, err := service.Preview(context.Background(), "https://show.example/feed"); err != nil {
		t.Fatalf("cached Preview() error = %v", err)
	}
	if previewer.calls != 1 {
		t.Fatalf("calls = %d, want cached", previewer.calls)
	}
}

func TestServicePreviewErrors(t *testing.T) {
	previewer := &fakePreviewer{err: fmt.Errorf("%w: resolves to a private address", syndication.ErrUnsafeURL)}
	service := NewService(&fakeProvider{capabilities: allCapabilities()}, nil, Options{Previewer: previewer})
	if _, err := service.Preview(context.Background(), "ftp://show.example/feed"); !errors.Is(err, ErrInvalidQuery) {
		t.Fatalf("bad scheme error = %v", err)
	}
	if _, err := service.Preview(context.Background(), "https://internal.example/feed"); !errors.Is(err, ErrInvalidQuery) {
		t.Fatalf("unsafe URL error = %v", err)
	}
	previewer.err = errors.New("fetch feed: unexpected HTTP status 404")
	if _, err := service.Preview(context.Background(), "https://gone.example/feed"); !errors.Is(err, ErrPreviewFailed) {
		t.Fatalf("fetch error = %v", err)
	}
	previewer.err = nil
	previewer.feed = podcast.ParsedFeed{Title: "Back"}
	if preview, err := service.Preview(context.Background(), "https://gone.example/feed"); err != nil || preview.Title != "Back" {
		t.Fatalf("failure was cached: %+v, %v", preview, err)
	}

	if _, err := NewService(&fakeProvider{capabilities: allCapabilities()}, nil, Options{}).Preview(context.Background(), "https://a.example/feed"); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("no previewer error = %v", err)
	}
	var missing *Service
	if _, err := missing.Preview(context.Background(), "https://a.example/feed"); !errors.Is(err, ErrDisabled) {
		t.Fatalf("no service error = %v", err)
	}
}

// With discovery off there is no directory, but the saved-for-later list still
// opens a show's details, and a preview reads only the show's own feed.
func TestServicePreviewWorksWithoutADirectory(t *testing.T) {
	previewer := &fakePreviewer{feed: podcast.ParsedFeed{Title: "Saved Show", Episodes: []podcast.ParsedEpisode{{Title: "One", PublishedAt: at(3)}}}}
	library := fakeLibrary{{URL: "https://mine.example/feed"}}
	service := NewService(nil, library, Options{Previewer: previewer})
	if service.Info().Enabled {
		t.Fatal("a service without a directory should report discovery as off")
	}

	preview, err := service.Preview(context.Background(), "https://saved.example/feed")
	if err != nil || preview.Title != "Saved Show" || preview.EpisodeCount != 1 || preview.Subscribed {
		t.Fatalf("preview = %+v, error = %v", preview, err)
	}
	// Cached like any other preview, and still marked against the library.
	if _, err := service.Preview(context.Background(), "https://saved.example/feed"); err != nil || previewer.calls != 1 {
		t.Fatalf("second preview: error = %v, feed requests = %d", err, previewer.calls)
	}
	if mine, err := service.Preview(context.Background(), "https://mine.example/feed"); err != nil || !mine.Subscribed {
		t.Fatalf("subscribed preview = %+v, error = %v", mine, err)
	}

	// The directory itself stays off.
	if _, err := service.Search(context.Background(), SearchQuery{Term: "go"}); !errors.Is(err, ErrDisabled) {
		t.Fatalf("search error = %v", err)
	}
}
