package syndication

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/mmcdole/gofeed"
	"github.com/rlommers/castdock/internal/podcast"
)

func TestMapFeed(t *testing.T) {
	parsed, err := gofeed.NewParser().Parse(strings.NewReader(`<?xml version="1.0"?>
		<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
		<title>Example</title><link>https://example.com</link><description><![CDATA[<p>A <strong>show</strong>.</p>]]></description>
		<item><title>Episode 1</title><guid>ep-1</guid><description><![CDATA[<script>bad()</script><p>Hello</p>]]></description>
		<itunes:duration>01:02:03</itunes:duration><enclosure url="https://cdn.example.com/one.mp3" type="audio/mpeg"/></item>
		</channel></rss>`))
	if err != nil {
		t.Fatalf("parse fixture: %v", err)
	}
	feed := mapFeed(parsed)
	if feed.Title != "Example" || feed.Description != "A show ." {
		t.Fatalf("unexpected feed: %+v", feed)
	}
	if len(feed.Episodes) != 1 || feed.Episodes[0].DurationSeconds != 3723 {
		t.Fatalf("unexpected episodes: %+v", feed.Episodes)
	}
	if strings.Contains(feed.Episodes[0].Description, "<") {
		t.Fatalf("description contains markup: %q", feed.Episodes[0].Description)
	}
	if strings.Contains(feed.Episodes[0].Description, "bad()") {
		t.Fatalf("description contains script text: %q", feed.Episodes[0].Description)
	}
	if feed.Episodes[0].DescriptionHTML != "<p>Hello</p>" {
		t.Fatalf("DescriptionHTML = %q", feed.Episodes[0].DescriptionHTML)
	}
}

func TestFetchReportsConfiguredSizeLimit(t *testing.T) {
	feedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(9))
		w.Write([]byte("123456789"))
	}))
	defer feedServer.Close()

	fetcher := NewFetcher(time.Second, 8, true)
	_, err := fetcher.Fetch(context.Background(), podcast.Feed{URL: feedServer.URL})
	if !errors.Is(err, ErrFeedTooLarge) {
		t.Fatalf("Fetch() error = %v, want ErrFeedTooLarge", err)
	}
	for _, expected := range []string{"response size 9 bytes", "configured limit 8 bytes", "CASTDOCK_MAX_FEED_BYTES"} {
		if !strings.Contains(err.Error(), expected) {
			t.Fatalf("Fetch() error missing %q: %v", expected, err)
		}
	}
}

type recordingTransport struct {
	name  string
	calls *[]string
	next  http.RoundTripper
}

func (t recordingTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	*t.calls = append(*t.calls, t.name)
	return t.next.RoundTrip(request)
}

func TestWrapTransportsSeparatesRefreshesFromPreviews(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`<?xml version="1.0"?><rss version="2.0"><channel><title>Show</title></channel></rss>`))
	}))
	defer server.Close()
	fetcher := NewFetcher(time.Second, 1<<20, true)
	var calls []string
	wrap := func(name string) func(http.RoundTripper) http.RoundTripper {
		return func(next http.RoundTripper) http.RoundTripper {
			return recordingTransport{name: name, calls: &calls, next: next}
		}
	}
	fetcher.WrapTransports(TransportWrappers{Feed: wrap("feed"), Preview: wrap("preview"), Media: wrap("media")})

	if _, err := fetcher.Fetch(context.Background(), podcast.Feed{URL: server.URL}); err != nil {
		t.Fatalf("Fetch() error = %v", err)
	}
	if _, err := fetcher.Preview(context.Background(), server.URL); err != nil {
		t.Fatalf("Preview() error = %v", err)
	}
	if strings.Join(calls, ",") != "feed,preview" {
		t.Fatalf("transport calls = %v", calls)
	}
}

func TestTransportErrorsOmitTheRequestURL(t *testing.T) {
	// A listener that is already closed: the request fails in the transport,
	// which is where net/http attaches the full URL to the error.
	closed := httptest.NewServer(http.NotFoundHandler())
	base := closed.URL
	closed.Close()
	fetcher := NewFetcher(time.Second, 1024, true)

	_, feedErr := fetcher.Fetch(context.Background(), podcast.Feed{URL: base + "/private/secret-token/feed.xml"})
	_, _, chaptersErr := fetcher.FetchChapters(context.Background(), podcast.ChapterTarget{ChaptersURL: base + "/secret-token/chapters.json"})
	_, _, enclosureErr := fetcher.FetchChapters(context.Background(), podcast.ChapterTarget{EnclosureURL: base + "/secret-token/episode.mp3", EnclosureType: "audio/mpeg"})

	for name, err := range map[string]error{"feed": feedErr, "chapters": chaptersErr, "enclosure": enclosureErr} {
		if err == nil {
			t.Fatalf("%s: request to a closed listener succeeded", name)
		}
		if strings.Contains(err.Error(), "secret-token") {
			t.Errorf("%s error exposes the private URL: %v", name, err)
		}
	}
}
