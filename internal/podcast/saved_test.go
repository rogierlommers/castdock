package podcast

import (
	"errors"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestNewSavedPodcastCleansText(t *testing.T) {
	saved, err := NewSavedPodcast(SavedPodcast{
		FeedURL: "https://show.example/feed", Title: "  The\tShow\nLive ", Author: "A\u0000 Host",
		ArtworkURL: "https://show.example/art.jpg", Description: " First line. \r\n\n\tSecond   line.\u0007 ",
	})
	if err != nil {
		t.Fatalf("NewSavedPodcast() error = %v", err)
	}
	want := SavedPodcast{
		FeedURL: "https://show.example/feed", Title: "The Show Live", Author: "A Host",
		ArtworkURL: "https://show.example/art.jpg", Description: "First line.\nSecond line.",
	}
	if saved != want {
		t.Fatalf("saved = %+v, want %+v", saved, want)
	}
}

func TestNewSavedPodcastBoundsTextAndDropsBadArtwork(t *testing.T) {
	saved, err := NewSavedPodcast(SavedPodcast{
		FeedURL: "http://show.example/feed", Title: strings.Repeat("ü", MaxSavedNameRunes+50), Author: strings.Repeat("a", MaxSavedNameRunes+1),
		ArtworkURL: "data:image/png;base64,AAAA", Description: strings.Repeat("d", MaxSavedDescriptionRunes*2) + "\xff",
	})
	if err != nil {
		t.Fatalf("NewSavedPodcast() error = %v", err)
	}
	if utf8.RuneCountInString(saved.Title) != MaxSavedNameRunes || utf8.RuneCountInString(saved.Author) != MaxSavedNameRunes {
		t.Fatalf("title/author runes = %d/%d", utf8.RuneCountInString(saved.Title), utf8.RuneCountInString(saved.Author))
	}
	if utf8.RuneCountInString(saved.Description) != MaxSavedDescriptionRunes || !utf8.ValidString(saved.Description) {
		t.Fatalf("description runes = %d", utf8.RuneCountInString(saved.Description))
	}
	if saved.ArtworkURL != "" {
		t.Fatalf("artwork = %q, want it dropped", saved.ArtworkURL)
	}
}

func TestNewSavedPodcastRejectsUnusableFeedURLs(t *testing.T) {
	for _, feedURL := range []string{
		"", "show.example/feed", "ftp://show.example/feed", "javascript:alert(1)", "https://", "https://user:pass@show.example/feed",
		"https://show.example/" + strings.Repeat("a", MaxSavedURLBytes),
	} {
		if _, err := NewSavedPodcast(SavedPodcast{FeedURL: feedURL, Title: "Show"}); !errors.Is(err, ErrInvalidSavedPodcast) {
			t.Errorf("NewSavedPodcast(%.40q) error = %v, want ErrInvalidSavedPodcast", feedURL, err)
		}
	}
}

func TestFeedKeyIgnoresSchemeHostCaseAndTrailingSlash(t *testing.T) {
	want := FeedKey("https://show.example/feed")
	for _, same := range []string{"http://show.example/feed", "https://SHOW.Example/feed/", " https://show.example/feed "} {
		if got := FeedKey(same); got != want {
			t.Errorf("FeedKey(%q) = %q, want %q", same, got, want)
		}
	}
	for _, different := range []string{"https://show.example/feed?id=2", "https://show.example/Feed", "https://other.example/feed"} {
		if FeedKey(different) == want {
			t.Errorf("FeedKey(%q) matches a different feed", different)
		}
	}
	if FeedKey("not a url") != "not a url" {
		t.Errorf("FeedKey of an unparseable value should be the value itself")
	}
}
