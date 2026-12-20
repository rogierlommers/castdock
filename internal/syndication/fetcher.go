package syndication

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/mmcdole/gofeed"
	contenthtml "github.com/rlommers/castdock/internal/content"
	"github.com/rlommers/castdock/internal/podcast"
)

var ErrFeedTooLarge = errors.New("feed exceeds configured size limit")

type FetchResult struct {
	Feed         podcast.ParsedFeed
	NotModified  bool
	ETag         string
	LastModified string
}

const userAgent = "CastDock/1.0 (+self-hosted podcast reader)"

type Fetcher struct {
	client *http.Client
	// mediaClient fetches chapter documents and enclosure headers. It shares
	// the feed transport and its private-network policy but allows longer
	// redirect chains.
	mediaClient *http.Client
	// previewClient is client under its own name, so previews can be
	// measured apart from refreshes.
	previewClient *http.Client
	parser        *gofeed.Parser
	maxBytes      int64
}

func NewFetcher(timeout time.Duration, maxBytes int64, allowPrivate bool) *Fetcher {
	dialer := &net.Dialer{Timeout: timeout, KeepAlive: 30 * time.Second}
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          32,
		MaxIdleConnsPerHost:   2,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: timeout,
	}
	if !allowPrivate {
		transport.Proxy = nil
		transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(address)
			if err != nil {
				return nil, fmt.Errorf("split feed address: %w", err)
			}
			addresses, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil {
				return nil, fmt.Errorf("resolve feed host: %w", err)
			}
			for _, resolved := range addresses {
				if safeIP(resolved.IP) {
					return dialer.DialContext(ctx, network, net.JoinHostPort(resolved.IP.String(), port))
				}
			}
			return nil, ErrUnsafeURL
		}
	}

	client := &http.Client{Timeout: timeout, Transport: transport, CheckRedirect: checkRedirects(5)}
	mediaClient := &http.Client{Timeout: timeout, Transport: transport, CheckRedirect: checkRedirects(maxMediaRedirects)}
	previewClient := &http.Client{Timeout: timeout, Transport: transport, CheckRedirect: checkRedirects(5)}
	return &Fetcher{client: client, mediaClient: mediaClient, previewClient: previewClient, parser: gofeed.NewParser(), maxBytes: maxBytes}
}

// TransportWrappers wrap the fetcher's transport per kind of request, for
// example to measure traffic. A nil wrapper leaves that kind unchanged.
type TransportWrappers struct {
	Feed    func(http.RoundTripper) http.RoundTripper
	Preview func(http.RoundTripper) http.RoundTripper
	Media   func(http.RoundTripper) http.RoundTripper
}

// WrapTransports applies wrappers; call it once, before the fetcher is used.
func (f *Fetcher) WrapTransports(wrappers TransportWrappers) {
	for _, pair := range []struct {
		client *http.Client
		wrap   func(http.RoundTripper) http.RoundTripper
	}{{f.client, wrappers.Feed}, {f.previewClient, wrappers.Preview}, {f.mediaClient, wrappers.Media}} {
		if pair.wrap != nil {
			pair.client.Transport = pair.wrap(pair.client.Transport)
		}
	}
}

func checkRedirects(limit int) func(*http.Request, []*http.Request) error {
	return func(req *http.Request, via []*http.Request) error {
		if len(via) >= limit {
			return fmt.Errorf("stopped after %d redirects", limit)
		}
		_, err := NormalizeURL(req.URL.String())
		return err
	}
}

func (f *Fetcher) Fetch(ctx context.Context, feed podcast.Feed) (FetchResult, error) {
	return f.fetch(ctx, f.client, feed)
}

func (f *Fetcher) fetch(ctx context.Context, client *http.Client, feed podcast.Feed) (FetchResult, error) {
	normalized, err := NormalizeURL(feed.URL)
	if err != nil {
		return FetchResult{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, normalized, nil)
	if err != nil {
		return FetchResult{}, fmt.Errorf("create feed request: %w", err)
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1")
	if feed.ETag != "" {
		req.Header.Set("If-None-Match", feed.ETag)
	}
	if feed.LastModified != "" {
		req.Header.Set("If-Modified-Since", feed.LastModified)
	}

	resp, err := client.Do(req)
	if err != nil {
		return FetchResult{}, fmt.Errorf("fetch feed: %w", withoutRequestURL(err))
	}
	defer resp.Body.Close()
	result := FetchResult{ETag: resp.Header.Get("ETag"), LastModified: resp.Header.Get("Last-Modified")}
	if resp.StatusCode == http.StatusNotModified {
		result.NotModified = true
		return result, nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return FetchResult{}, fmt.Errorf("fetch feed: unexpected HTTP status %d", resp.StatusCode)
	}
	if resp.ContentLength > f.maxBytes {
		return FetchResult{}, feedTooLargeError(resp.ContentLength, f.maxBytes)
	}
	contents, err := io.ReadAll(io.LimitReader(resp.Body, f.maxBytes+1))
	if err != nil {
		return FetchResult{}, fmt.Errorf("read feed: %w", err)
	}
	if int64(len(contents)) > f.maxBytes {
		return FetchResult{}, feedTooLargeError(0, f.maxBytes)
	}

	parsed, err := f.parser.Parse(strings.NewReader(string(contents)))
	if err != nil {
		return FetchResult{}, fmt.Errorf("parse feed: %w", err)
	}
	result.Feed = mapFeed(parsed)
	result.Feed.ETag = result.ETag
	result.Feed.LastModified = result.LastModified
	return result, nil
}

func feedTooLargeError(responseSize, limit int64) error {
	if responseSize > 0 {
		return fmt.Errorf("%w: response size %d bytes exceeds configured limit %d bytes; increase CASTDOCK_MAX_FEED_BYTES", ErrFeedTooLarge, responseSize, limit)
	}
	return fmt.Errorf("%w: response exceeds configured limit %d bytes; increase CASTDOCK_MAX_FEED_BYTES", ErrFeedTooLarge, limit)
}

func mapFeed(feed *gofeed.Feed) podcast.ParsedFeed {
	result := podcast.ParsedFeed{
		Title:       truncateRunes(strings.TrimSpace(feed.Title), podcast.MaxTitleRunes),
		Description: plainText(truncateBytes(feed.Description, podcast.MaxShowNotesBytes)),
		SiteURL:     strings.TrimSpace(feed.Link),
	}
	if feed.Image != nil {
		result.ImageURL = strings.TrimSpace(feed.Image.URL)
	}
	items := newestItems(feed.Items, podcast.MaxFeedEpisodes)
	result.SkippedEpisodes = len(feed.Items) - len(items)
	for _, item := range items {
		rawDescription := truncateBytes(firstNonEmpty(item.Content, item.Description), podcast.MaxShowNotesBytes)
		descriptionHTML := contenthtml.SanitizeShowNotes(rawDescription)
		episode := podcast.ParsedEpisode{
			GUID:            strings.TrimSpace(item.GUID),
			Title:           truncateRunes(strings.TrimSpace(item.Title), podcast.MaxTitleRunes),
			Description:     plainText(descriptionHTML),
			DescriptionHTML: descriptionHTML,
			PublishedAt:     item.PublishedParsed,
		}
		if episode.PublishedAt == nil {
			episode.PublishedAt = item.UpdatedParsed
		}
		if len(item.Enclosures) > 0 {
			episode.EnclosureURL = strings.TrimSpace(item.Enclosures[0].URL)
			episode.EnclosureType = strings.TrimSpace(item.Enclosures[0].Type)
		}
		if item.Image != nil {
			episode.ImageURL = strings.TrimSpace(item.Image.URL)
		}
		episode.ChaptersURL, episode.Chapters = feedChapters(item.Extensions)
		if item.ITunesExt != nil {
			episode.DurationSeconds = parseDuration(item.ITunesExt.Duration)
			if episode.ImageURL == "" {
				episode.ImageURL = strings.TrimSpace(item.ITunesExt.Image)
			}
		}
		if episode.GUID == "" {
			episode.GUID = firstNonEmpty(episode.EnclosureURL, item.Link)
		}
		if episode.GUID == "" {
			sum := sha256.Sum256([]byte(episode.Title + "\x00" + item.Published))
			episode.GUID = "castdock:" + hex.EncodeToString(sum[:])
		}
		result.Episodes = append(result.Episodes, episode)
	}
	return result
}

// newestItems returns at most limit items: all of them in feed order when
// they fit, otherwise the most recently published, with undated items last.
// Choosing happens before any item is sanitized, so an oversized feed costs
// no more than a feed at the limit.
func newestItems(items []*gofeed.Item, limit int) []*gofeed.Item {
	if len(items) <= limit {
		return items
	}
	newest := append([]*gofeed.Item(nil), items...)
	sort.SliceStable(newest, func(i, j int) bool {
		left, right := itemDate(newest[i]), itemDate(newest[j])
		if left == nil || right == nil {
			return left != nil && right == nil
		}
		return left.After(*right)
	})
	return newest[:limit]
}

func itemDate(item *gofeed.Item) *time.Time {
	if item.PublishedParsed != nil {
		return item.PublishedParsed
	}
	return item.UpdatedParsed
}

func truncateRunes(value string, limit int) string {
	if utf8.RuneCountInString(value) <= limit {
		return value
	}
	return string([]rune(value)[:limit])
}

// truncateBytes cuts value to at most limit bytes without splitting a
// character.
func truncateBytes(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	for limit > 0 && !utf8.RuneStart(value[limit]) {
		limit--
	}
	return value[:limit]
}

func plainText(value string) string { return contenthtml.PlainText(value) }

func parseDuration(value string) int {
	value = strings.TrimSpace(value)
	if value == "" {
		return 0
	}
	parts := strings.Split(value, ":")
	if len(parts) == 1 {
		seconds, _ := strconv.Atoi(parts[0])
		return max(seconds, 0)
	}
	total := 0
	for _, part := range parts {
		unit, err := strconv.Atoi(part)
		if err != nil || unit < 0 {
			return 0
		}
		total = total*60 + unit
	}
	return total
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

// Preview fetches and parses a feed without storing anything, for showing
// what a show is about before subscribing. The usual URL, redirect,
// private-network and size rules apply.
func (f *Fetcher) Preview(ctx context.Context, rawURL string) (podcast.ParsedFeed, error) {
	result, err := f.fetch(ctx, f.previewClient, podcast.Feed{URL: rawURL})
	if err != nil {
		return podcast.ParsedFeed{}, err
	}
	return result.Feed, nil
}
