package discovery

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

const podcastIndexBaseURL = "https://api.podcastindex.org/api/1.0"

// PodcastIndex queries the open Podcast Index directory (podcastindex.org).
// It filters by language but has no notion of country.
type PodcastIndex struct {
	key, secret string
	baseURL     string
	client      *http.Client
	now         func() time.Time
}

// NewPodcastIndex returns a Podcast Index provider. The secret is used only to
// sign requests and is never logged or returned.
func NewPodcastIndex(key, secret string) *PodcastIndex {
	return &PodcastIndex{key: key, secret: secret, baseURL: podcastIndexBaseURL, client: newHTTPClient(), now: time.Now}
}

func (p *PodcastIndex) Name() string { return "Podcast Index" }

func (p *PodcastIndex) requestsPerMinute() int { return 60 }

func (p *PodcastIndex) Capabilities() Capabilities {
	return Capabilities{Search: true, Trending: true, Categories: true, LanguageFilter: true}
}

type podcastIndexFeed struct {
	URL            string            `json:"url"`
	Title          string            `json:"title"`
	Author         string            `json:"author"`
	OwnerName      string            `json:"ownerName"`
	Description    string            `json:"description"`
	Image          string            `json:"image"`
	Artwork        string            `json:"artwork"`
	Language       string            `json:"language"`
	Categories     map[string]string `json:"categories"`
	EpisodeCount   int               `json:"episodeCount"`
	LastUpdateTime int64             `json:"lastUpdateTime"`
	NewestItemTime int64             `json:"newestItemPublishTime"`
	NewestPubdate  int64             `json:"newestItemPubdate"`
	Dead           int               `json:"dead"`
}

type podcastIndexFeeds struct {
	Feeds []podcastIndexFeed `json:"feeds"`
}

func (p *PodcastIndex) Search(ctx context.Context, query SearchQuery) ([]Podcast, error) {
	// search/byterm has no language parameter, so fetch extra results and
	// filter locally when a language is requested.
	fetch := query.Limit
	if query.Language != "" {
		fetch = min(query.Limit*4, 200)
	}
	var response podcastIndexFeeds
	if err := p.get(ctx, "/search/byterm", url.Values{"q": {query.Term}, "max": {strconv.Itoa(fetch)}}, &response); err != nil {
		return nil, err
	}
	return p.podcasts(response.Feeds, query.Language), nil
}

func (p *PodcastIndex) Trending(ctx context.Context, query TrendingQuery) ([]Podcast, error) {
	values := url.Values{"max": {strconv.Itoa(query.Limit)}}
	if query.Language != "" {
		values.Set("lang", query.Language)
	}
	if query.Category != "" {
		values.Set("cat", query.Category)
	}
	var response podcastIndexFeeds
	if err := p.get(ctx, "/podcasts/trending", values, &response); err != nil {
		return nil, err
	}
	return p.podcasts(response.Feeds, query.Language), nil
}

func (p *PodcastIndex) Categories(ctx context.Context) ([]Category, error) {
	var response struct {
		Feeds []struct {
			ID   int    `json:"id"`
			Name string `json:"name"`
		} `json:"feeds"`
	}
	if err := p.get(ctx, "/categories/list", nil, &response); err != nil {
		return nil, err
	}
	categories := make([]Category, 0, len(response.Feeds))
	for _, category := range response.Feeds {
		if name := singleLine(category.Name, 64); category.ID > 0 && name != "" {
			categories = append(categories, Category{ID: strconv.Itoa(category.ID), Name: name})
		}
	}
	sort.Slice(categories, func(i, j int) bool { return categories[i].Name < categories[j].Name })
	return categories, nil
}

func (p *PodcastIndex) podcasts(feeds []podcastIndexFeed, language string) []Podcast {
	podcasts := make([]Podcast, 0, len(feeds))
	for _, feed := range feeds {
		if feed.Dead != 0 || (language != "" && !languageMatches(feed.Language, language)) {
			continue
		}
		artwork := feed.Artwork
		if artwork == "" {
			artwork = feed.Image
		}
		author := feed.Author
		if author == "" {
			author = feed.OwnerName
		}
		categoryIDs := make([]string, 0, len(feed.Categories))
		for id := range feed.Categories {
			categoryIDs = append(categoryIDs, id)
		}
		sort.Slice(categoryIDs, func(i, j int) bool {
			left, _ := strconv.Atoi(categoryIDs[i])
			right, _ := strconv.Atoi(categoryIDs[j])
			return left < right
		})
		categories := make([]string, 0, len(categoryIDs))
		for _, id := range categoryIDs {
			categories = append(categories, feed.Categories[id])
		}
		// Prefer the newest episode's date; fall back to the feed's update time.
		updated := max(feed.NewestItemTime, feed.NewestPubdate)
		if updated == 0 {
			updated = feed.LastUpdateTime
		}
		var lastUpdated time.Time
		if updated > 0 {
			lastUpdated = time.Unix(updated, 0).UTC()
		}
		podcasts = append(podcasts, Podcast{
			Title: feed.Title, Author: author, FeedURL: feed.URL, ArtworkURL: artwork,
			Description: feed.Description, Language: feed.Language, Categories: categories,
			EpisodeCount: feed.EpisodeCount, LastUpdated: lastUpdated,
		})
	}
	return podcasts
}

// languageMatches compares a feed language such as "en-US" with a two-letter code.
func languageMatches(feedLanguage, want string) bool {
	feedLanguage = strings.ToLower(strings.TrimSpace(feedLanguage))
	return feedLanguage == want || strings.HasPrefix(feedLanguage, want+"-") || strings.HasPrefix(feedLanguage, want+"_")
}

func (p *PodcastIndex) get(ctx context.Context, path string, values url.Values, target any) error {
	endpoint := p.baseURL + path
	if len(values) > 0 {
		endpoint += "?" + values.Encode()
	}
	request, err := http.NewRequest(http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	date := strconv.FormatInt(p.now().Unix(), 10)
	request.Header.Set("X-Auth-Key", p.key)
	request.Header.Set("X-Auth-Date", date)
	request.Header.Set("Authorization", podcastIndexSignature(p.key, p.secret, date))
	return getJSON(ctx, p.client, request, target)
}

// podcastIndexSignature is the documented request signature:
// the hex SHA-1 of key, secret, and Unix date concatenated.
func podcastIndexSignature(key, secret, date string) string {
	sum := sha1.Sum([]byte(key + secret + date))
	return hex.EncodeToString(sum[:])
}

// WrapTransport wraps the directory client's transport, for example to measure
// traffic; call it once, before the provider is used.
func (p *PodcastIndex) WrapTransport(wrap func(http.RoundTripper) http.RoundTripper) {
	wrapClientTransport(p.client, wrap)
}
