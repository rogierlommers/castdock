package discovery

import (
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/rlommers/castdock/internal/content"
	"github.com/rlommers/castdock/internal/syndication"
)

// normalizePodcasts validates and cleans provider output: entries without a
// usable feed URL are dropped, unusable artwork is cleared, descriptions are
// reduced to bounded plain text, and duplicate feeds are removed.
func normalizePodcasts(podcasts []Podcast, limit int) []Podcast {
	seen := make(map[string]bool, len(podcasts))
	result := make([]Podcast, 0, min(len(podcasts), limit))
	for _, podcast := range podcasts {
		feedURL, err := syndication.NormalizeURL(podcast.FeedURL)
		if err != nil {
			continue
		}
		key := FeedKey(feedURL)
		if seen[key] {
			continue
		}
		seen[key] = true
		podcast.FeedURL = feedURL
		if artwork, err := syndication.NormalizeURL(podcast.ArtworkURL); err == nil {
			podcast.ArtworkURL = artwork
		} else {
			podcast.ArtworkURL = ""
		}
		podcast.Title = singleLine(podcast.Title, 300)
		podcast.Author = singleLine(podcast.Author, 300)
		podcast.Description = truncateRunes(content.PlainText(podcast.Description), maxDescriptionLen)
		podcast.Language = strings.ToLower(singleLine(podcast.Language, 16))
		categories := make([]string, 0, len(podcast.Categories))
		for _, category := range podcast.Categories {
			if category = singleLine(category, 64); category != "" && len(categories) < 10 {
				categories = append(categories, category)
			}
		}
		podcast.Categories = categories
		if podcast.EpisodeCount < 0 {
			podcast.EpisodeCount = 0
		}
		result = append(result, podcast)
		if len(result) == limit {
			break
		}
	}
	return result
}

// FeedKey reduces a feed URL to a comparison key that ignores scheme, host
// case, and a trailing slash, so directory and library URLs match.
func FeedKey(raw string) string {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Host == "" {
		return strings.TrimSpace(raw)
	}
	key := strings.ToLower(parsed.Host) + strings.TrimSuffix(parsed.EscapedPath(), "/")
	if parsed.RawQuery != "" {
		key += "?" + parsed.RawQuery
	}
	return key
}

func singleLine(value string, limit int) string {
	return truncateRunes(strings.Join(strings.Fields(value), " "), limit)
}

func truncateRunes(value string, limit int) string {
	if utf8.RuneCountInString(value) <= limit {
		return value
	}
	runes := []rune(value)
	return strings.TrimSpace(string(runes[:limit-1])) + "…"
}
