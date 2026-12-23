package podcast

import (
	"errors"
	"net/url"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Limits on the saved-for-later list. What a client sends to save a podcast
// is untrusted: it usually repeats a directory suggestion.
const (
	// MaxSavedPodcasts bounds the list, which clients load in one response.
	MaxSavedPodcasts = 500
	// MaxSavedNameRunes bounds a saved podcast's title and its author.
	MaxSavedNameRunes = 300
	// MaxSavedDescriptionRunes bounds a saved podcast's description.
	MaxSavedDescriptionRunes = 500
	// MaxSavedURLBytes bounds a saved podcast's feed and artwork URLs.
	MaxSavedURLBytes = 2048
)

var (
	// ErrInvalidSavedPodcast reports a podcast that cannot be saved as given.
	ErrInvalidSavedPodcast = errors.New("invalid saved podcast")
	// ErrAlreadySubscribed reports that the podcast is in the library, so
	// there is nothing to save for later.
	ErrAlreadySubscribed = errors.New("podcast is already subscribed")
	// ErrSavedListFull reports that the list holds MaxSavedPodcasts.
	ErrSavedListFull = errors.New("saved podcast list is full")
)

// SavedPodcast is a show the listener may want to subscribe to later. Saving
// fetches nothing: the fields are what the client knew when it saved the show.
type SavedPodcast struct {
	ID int64
	// FeedURL is a normalized HTTP(S) URL; subscribing uses it as it is.
	FeedURL string
	Title   string
	Author  string
	// ArtworkURL is a normalized HTTP(S) URL, or empty.
	ArtworkURL string
	// Description is plain text.
	Description string
	SavedAt     time.Time
}

// NewSavedPodcast applies the list's rules to a podcast about to be saved.
// FeedURL and ArtworkURL must already be normalized HTTP(S) URLs (ArtworkURL
// may be empty); text is treated as plain text, cleaned and cut to its limit.
func NewSavedPodcast(input SavedPodcast) (SavedPodcast, error) {
	if input.FeedURL == "" || len(input.FeedURL) > MaxSavedURLBytes || !isHTTPURL(input.FeedURL) {
		return SavedPodcast{}, ErrInvalidSavedPodcast
	}
	saved := SavedPodcast{
		FeedURL:     input.FeedURL,
		Title:       singleLine(input.Title, MaxSavedNameRunes),
		Author:      singleLine(input.Author, MaxSavedNameRunes),
		Description: truncateRunes(plainLines(input.Description), MaxSavedDescriptionRunes),
		SavedAt:     input.SavedAt,
	}
	// Artwork is decoration: an unusable address is dropped, not refused.
	if len(input.ArtworkURL) <= MaxSavedURLBytes && isHTTPURL(input.ArtworkURL) {
		saved.ArtworkURL = input.ArtworkURL
	}
	return saved, nil
}

// FeedKey reduces a feed URL to a comparison key that ignores scheme, host
// case, and a trailing slash, so the same show is recognized whether a
// directory, the saved list or the library names it.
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

func isHTTPURL(raw string) bool {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil {
		return false
	}
	return parsed.Scheme == "http" || parsed.Scheme == "https"
}

func singleLine(value string, limit int) string {
	return truncateRunes(strings.Join(strings.Fields(withoutControlCharacters(value)), " "), limit)
}

// plainLines keeps line breaks but trims every line and drops empty ones.
func plainLines(value string) string {
	lines := strings.Split(withoutControlCharacters(value), "\n")
	kept := lines[:0]
	for _, line := range lines {
		if line = strings.Join(strings.Fields(line), " "); line != "" {
			kept = append(kept, line)
		}
	}
	return strings.Join(kept, "\n")
}

// withoutControlCharacters turns invalid UTF-8 and control characters other
// than line breaks and tabs into spaces.
func withoutControlCharacters(value string) string {
	return strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' {
			return r
		}
		if r == utf8.RuneError || unicode.IsControl(r) {
			return ' '
		}
		return r
	}, strings.ToValidUTF8(value, " "))
}
