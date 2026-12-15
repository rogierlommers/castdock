package discovery

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	appleSearchBaseURL = "https://itunes.apple.com"
	appleChartsBaseURL = "https://rss.marketingtools.apple.com"
	appleDefaultRegion = "us"
	appleChartSize     = 50
	// Apple's chart host often stalls instead of failing, while good answers
	// take one or two seconds, so give each attempt a short deadline.
	appleChartAttempts       = 3
	appleChartAttemptTimeout = 5 * time.Second
)

// Apple queries the public iTunes Search API and Apple's top-podcast charts.
// It needs no key and filters by country (store front) but not by language:
// its results carry no language field.
type Apple struct {
	searchBaseURL string
	chartsBaseURL string
	client        *http.Client
	chartTimeout  time.Duration
}

func NewApple() *Apple {
	return &Apple{searchBaseURL: appleSearchBaseURL, chartsBaseURL: appleChartsBaseURL, client: newHTTPClient(), chartTimeout: appleChartAttemptTimeout}
}

func (a *Apple) Name() string { return "Apple" }

// requestsPerMinute stays well below Apple's documented ~20 calls a minute;
// a trending lookup makes two upstream calls for one token.
func (a *Apple) requestsPerMinute() int { return 10 }

func (a *Apple) Capabilities() Capabilities {
	return Capabilities{Search: true, Trending: true, CountryFilter: true}
}

type appleLookupResult struct {
	CollectionID   int64    `json:"collectionId"`
	CollectionName string   `json:"collectionName"`
	ArtistName     string   `json:"artistName"`
	FeedURL        string   `json:"feedUrl"`
	ArtworkURL600  string   `json:"artworkUrl600"`
	ArtworkURL100  string   `json:"artworkUrl100"`
	Genres         []string `json:"genres"`
	TrackCount     int      `json:"trackCount"`
	ReleaseDate    string   `json:"releaseDate"`
}

type appleLookupResponse struct {
	Results []appleLookupResult `json:"results"`
}

func (a *Apple) Search(ctx context.Context, query SearchQuery) ([]Podcast, error) {
	values := url.Values{
		"media": {"podcast"}, "entity": {"podcast"},
		"term": {query.Term}, "limit": {strconv.Itoa(query.Limit)},
	}
	if query.Country != "" {
		values.Set("country", query.Country)
	}
	var response appleLookupResponse
	if err := a.get(ctx, a.searchBaseURL+"/search?"+values.Encode(), &response); err != nil {
		return nil, err
	}
	return applePodcasts(response.Results), nil
}

func (a *Apple) Trending(ctx context.Context, query TrendingQuery) ([]Podcast, error) {
	if query.Category != "" {
		return nil, ErrUnsupported
	}
	country := query.Country
	if country == "" {
		country = appleDefaultRegion
	}
	var chart struct {
		Feed struct {
			Results []struct {
				ID string `json:"id"`
			} `json:"results"`
		} `json:"feed"`
	}
	chartURL := a.chartsBaseURL + "/api/v2/" + url.PathEscape(country) + "/podcasts/top/" + strconv.Itoa(appleChartSize) + "/podcasts.json"
	if err := a.getChart(ctx, chartURL, &chart); err != nil {
		return nil, err
	}
	ids := make([]string, 0, query.Limit)
	for _, entry := range chart.Feed.Results {
		if _, err := strconv.ParseInt(entry.ID, 10, 64); err == nil {
			ids = append(ids, entry.ID)
		}
		if len(ids) == query.Limit {
			break
		}
	}
	if len(ids) == 0 {
		return []Podcast{}, nil
	}
	// Charts carry no feed URLs; one batched lookup resolves them.
	values := url.Values{"id": {strings.Join(ids, ",")}, "entity": {"podcast"}, "country": {country}}
	var lookup appleLookupResponse
	if err := a.get(ctx, a.searchBaseURL+"/lookup?"+values.Encode(), &lookup); err != nil {
		return nil, err
	}
	byID := make(map[string]appleLookupResult, len(lookup.Results))
	for _, result := range lookup.Results {
		byID[strconv.FormatInt(result.CollectionID, 10)] = result
	}
	ordered := make([]appleLookupResult, 0, len(ids))
	for _, id := range ids {
		if result, ok := byID[id]; ok {
			ordered = append(ordered, result)
		}
	}
	return applePodcasts(ordered), nil
}

func (a *Apple) Categories(context.Context) ([]Category, error) { return nil, ErrUnsupported }

func applePodcasts(results []appleLookupResult) []Podcast {
	podcasts := make([]Podcast, 0, len(results))
	for _, result := range results {
		artwork := result.ArtworkURL600
		if artwork == "" {
			artwork = result.ArtworkURL100
		}
		categories := make([]string, 0, len(result.Genres))
		for _, genre := range result.Genres {
			if genre != "Podcasts" {
				categories = append(categories, genre)
			}
		}
		var lastUpdated time.Time
		if parsed, err := time.Parse(time.RFC3339, result.ReleaseDate); err == nil {
			lastUpdated = parsed.UTC()
		}
		podcasts = append(podcasts, Podcast{
			Title: result.CollectionName, Author: result.ArtistName, FeedURL: result.FeedURL,
			ArtworkURL: artwork, Categories: categories, EpisodeCount: result.TrackCount, LastUpdated: lastUpdated,
		})
	}
	return podcasts
}

// getChart retries the chart request a few times with a short deadline each.
func (a *Apple) getChart(ctx context.Context, endpoint string, target any) error {
	var err error
	for attempt := 0; attempt < appleChartAttempts; attempt++ {
		attemptCtx, cancel := context.WithTimeout(ctx, a.chartTimeout)
		err = a.get(attemptCtx, endpoint, target)
		cancel()
		if err == nil || ctx.Err() != nil {
			return err
		}
		if errors.Is(err, context.DeadlineExceeded) {
			err = fmt.Errorf("%w: request timed out", ErrUnavailable)
		}
	}
	return err
}

func (a *Apple) get(ctx context.Context, endpoint string, target any) error {
	request, err := http.NewRequest(http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	return getJSON(ctx, a.client, request, target)
}

// WrapTransport wraps the directory client's transport, for example to measure
// traffic; call it once, before the provider is used.
func (a *Apple) WrapTransport(wrap func(http.RoundTripper) http.RoundTripper) {
	wrapClientTransport(a.client, wrap)
}
