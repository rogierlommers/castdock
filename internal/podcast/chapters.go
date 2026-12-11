package podcast

import (
	"math"
	"net/url"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// ChapterStatus tracks whether an episode's chapters have been resolved.
type ChapterStatus string

const (
	// ChapterStatusPending means chapters have not been looked up yet, or a
	// failed lookup will be retried.
	ChapterStatusPending ChapterStatus = "pending"
	// ChapterStatusFetched means chapters were found and stored.
	ChapterStatusFetched ChapterStatus = "fetched"
	// ChapterStatusNone means the lookup succeeded but the episode has no
	// chapters.
	ChapterStatusNone ChapterStatus = "none"
	// ChapterStatusFailed means every lookup attempt failed.
	ChapterStatusFailed ChapterStatus = "failed"
)

// ChapterSource names where stored chapters came from.
type ChapterSource string

const (
	ChapterSourceNone ChapterSource = ""
	// ChapterSourceJSON is a Podcasting 2.0 <podcast:chapters> JSON document.
	ChapterSourceJSON ChapterSource = "json"
	// ChapterSourcePSC is inline Podlove Simple Chapters in the feed.
	ChapterSourcePSC ChapterSource = "psc"
	// ChapterSourceID3 is ID3v2 CHAP frames at the start of an MP3 enclosure.
	ChapterSourceID3 ChapterSource = "id3"
)

const (
	MaxChapters          = 500
	MaxChapterTitleRunes = 500
	MaxChapterURLBytes   = 2048
)

type Chapter struct {
	StartSeconds float64
	EndSeconds   *float64
	Title        string
	URL          string
	ImageURL     string
	// Hidden chapters still mark a position (for example an advertisement)
	// but are not meant for a table of contents.
	Hidden bool
}

type EpisodeChapters struct {
	Status   ChapterStatus
	Source   ChapterSource
	Chapters []Chapter
}

// ChapterTarget is what a chapter lookup needs to know about an episode. The
// URLs double as an optimistic-concurrency guard: a lookup result is only
// stored when they still match the episode.
type ChapterTarget struct {
	EpisodeID     int64
	ChaptersURL   string
	EnclosureURL  string
	EnclosureType string
	Status        ChapterStatus
	Attempts      int
	RetryAt       *time.Time
}

// LookupDue reports whether a chapter lookup may run at now.
func (t ChapterTarget) LookupDue(now time.Time) bool {
	return t.Status == ChapterStatusPending && (t.RetryAt == nil || !t.RetryAt.After(now))
}

// NormalizeChapters applies CastDock's chapter rules to untrusted input:
// invalid times are dropped, chapters are ordered by start time, duplicates
// are removed, text and links are bounded, links must be http(s), and the
// list is capped at MaxChapters.
func NormalizeChapters(chapters []Chapter) []Chapter {
	result := make([]Chapter, 0, min(len(chapters), MaxChapters))
	for _, chapter := range chapters {
		if !validSeconds(chapter.StartSeconds) {
			continue
		}
		normalized := Chapter{
			StartSeconds: chapter.StartSeconds,
			Title:        truncateRunes(strings.Join(strings.Fields(chapter.Title), " "), MaxChapterTitleRunes),
			URL:          safeLink(chapter.URL),
			ImageURL:     safeLink(chapter.ImageURL),
			Hidden:       chapter.Hidden,
		}
		if chapter.EndSeconds != nil && validSeconds(*chapter.EndSeconds) && *chapter.EndSeconds > chapter.StartSeconds {
			end := *chapter.EndSeconds
			normalized.EndSeconds = &end
		}
		result = append(result, normalized)
	}
	sort.SliceStable(result, func(i, j int) bool { return result[i].StartSeconds < result[j].StartSeconds })
	deduplicated := result[:0]
	for index, chapter := range result {
		if index > 0 {
			previous := deduplicated[len(deduplicated)-1]
			if previous.StartSeconds == chapter.StartSeconds && previous.Title == chapter.Title {
				continue
			}
		}
		deduplicated = append(deduplicated, chapter)
	}
	if len(deduplicated) > MaxChapters {
		deduplicated = deduplicated[:MaxChapters]
	}
	return deduplicated
}

func validSeconds(value float64) bool {
	return value >= 0 && !math.IsNaN(value) && !math.IsInf(value, 0)
}

func safeLink(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > MaxChapterURLBytes {
		return ""
	}
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || parsed.User != nil {
		return ""
	}
	return parsed.String()
}

func truncateRunes(value string, limit int) string {
	if utf8.RuneCountInString(value) <= limit {
		return value
	}
	runes := []rune(value)
	return string(runes[:limit])
}
