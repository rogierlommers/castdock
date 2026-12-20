package server

import (
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/rlommers/castdock/internal/podcast"
)

func TestShowNotesCacheSanitizesEachMarkupOnce(t *testing.T) {
	calls := map[string]int{}
	cache := newShowNotesCache(1<<20, func(markup string) string {
		calls[markup]++
		return "clean:" + markup
	})
	for range 3 {
		if got := cache.get("<p>one</p>"); got != "clean:<p>one</p>" {
			t.Fatalf("get() = %q", got)
		}
		if got := cache.get("<p>two</p>"); got != "clean:<p>two</p>" {
			t.Fatalf("get() = %q", got)
		}
	}
	if calls["<p>one</p>"] != 1 || calls["<p>two</p>"] != 1 {
		t.Fatalf("sanitizer calls = %v, want one per distinct markup", calls)
	}
}

func TestShowNotesCacheStaysWithinItsLimit(t *testing.T) {
	const limit = 4096
	cache := newShowNotesCache(limit, func(markup string) string { return markup })
	for index := range 500 {
		markup := fmt.Sprintf("%04d%s", index, strings.Repeat("x", 96))
		if got := cache.get(markup); got != markup {
			t.Fatalf("get() = %q, want %q", got, markup)
		}
		if cache.bytes > limit {
			t.Fatalf("cache holds %d bytes after %d entries, limit %d", cache.bytes, index+1, limit)
		}
	}
	held := 0
	for _, value := range cache.entries {
		held += len(value) + showNotesEntryOverhead
	}
	if held != cache.bytes || len(cache.entries) == 0 {
		t.Fatalf("accounted %d bytes, entries hold %d in %d entries", cache.bytes, held, len(cache.entries))
	}

	// A single description larger than a quarter of the limit is returned
	// sanitized but not kept.
	before := len(cache.entries)
	huge := strings.Repeat("y", limit)
	if got := cache.get(huge); got != huge || len(cache.entries) != before {
		t.Fatalf("an oversized description changed the cache: %d entries, was %d", len(cache.entries), before)
	}
}

func TestShowNotesCacheIsSafeForConcurrentRequests(t *testing.T) {
	cache := newShowNotesCache(2048, func(markup string) string { return strings.ToUpper(markup) })
	var wait sync.WaitGroup
	for worker := range 8 {
		wait.Add(1)
		go func() {
			defer wait.Done()
			for index := range 200 {
				markup := fmt.Sprintf("notes %d %d", worker%2, index%40)
				if got := cache.get(markup); got != strings.ToUpper(markup) {
					t.Errorf("get(%q) = %q", markup, got)
				}
			}
		}()
	}
	wait.Wait()
}

// The cache must never stand in for the sanitizer: stored markup that is
// unsafe leaves sanitized, on the first response and on every later one.
func TestEpisodeResponsesStaySanitizedThroughTheCache(t *testing.T) {
	episode := podcast.Episode{ID: 7, DescriptionHTML: `<p>Notes</p><script>alert(1)</script><img src="x" onerror="alert(2)">`}
	for attempt := 1; attempt <= 2; attempt++ {
		got := newAPIEpisode(episode).DescriptionHTML
		if !strings.Contains(got, "<p>Notes</p>") || strings.Contains(got, "script") || strings.Contains(got, "onerror") {
			t.Fatalf("attempt %d: descriptionHtml = %q", attempt, got)
		}
	}
}
