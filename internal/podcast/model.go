package podcast

import "time"

type EpisodeState string

const (
	EpisodeStateInbox    EpisodeState = "inbox"
	EpisodeStateQueued   EpisodeState = "queued"
	EpisodeStateArchived EpisodeState = "archived"
)

type Feed struct {
	ID                   int64
	URL                  string
	Title                string
	Description          string
	SiteURL              string
	ImageURL             string
	ETag                 string
	LastModified         string
	LastChecked          *time.Time
	LastSuccess          *time.Time
	LastEpisodePublished *time.Time
	LastError            string
	EpisodeCount         int
	PlaybackSpeed        float64
	CreatedAt            time.Time
	UpdatedAt            time.Time
}

func ValidPlaybackSpeed(speed float64) bool {
	return speed >= 0.5 && speed <= 3.0
}

type Episode struct {
	ID                int64
	FeedID            int64
	FeedTitle         string
	FeedImageURL      string
	FeedPlaybackSpeed float64
	GUID              string
	Title             string
	Description       string
	DescriptionHTML   string
	PublishedAt       *time.Time
	DurationSeconds   int
	EnclosureURL      string
	EnclosureType     string
	ImageURL          string
	PositionSeconds   float64
	PlayedDuration    float64
	Completed         bool
	Playing           bool
	PlaybackUpdated   *time.Time
	State             EpisodeState
	QueuePosition     *int
	CreatedAt         time.Time
	UpdatedAt         time.Time
}

type ParsedFeed struct {
	Title        string
	Description  string
	SiteURL      string
	ImageURL     string
	ETag         string
	LastModified string
	Episodes     []ParsedEpisode
	// SkippedEpisodes counts the feed's items beyond MaxFeedEpisodes, which
	// were left out of Episodes.
	SkippedEpisodes int
}

// Limits on what one fetch of a feed may store. A feed is untrusted input of
// up to the configured size, and every item is written in one transaction.
const (
	// MaxFeedEpisodes is the number of items taken from one fetch: the newest
	// by publication date. Episodes stored by earlier fetches are kept.
	MaxFeedEpisodes = 10_000
	// MaxTitleRunes bounds a podcast or episode title.
	MaxTitleRunes = 1_000
	// MaxShowNotesBytes bounds the publisher markup read for one episode's
	// show notes or one podcast's description.
	MaxShowNotesBytes = 256 << 10
)

type ParsedEpisode struct {
	GUID            string
	Title           string
	Description     string
	DescriptionHTML string
	PublishedAt     *time.Time
	DurationSeconds int
	EnclosureURL    string
	EnclosureType   string
	ImageURL        string
	// ChaptersURL is the Podcasting 2.0 <podcast:chapters> document, if any.
	ChaptersURL string
	// Chapters holds inline Podlove Simple Chapters; nil when the feed has
	// none.
	Chapters []Chapter
}

type LibraryStatistics struct {
	FeedCount       int
	EpisodeCount    int
	InboxCount      int
	QueuedCount     int
	ArchivedCount   int
	CompletedCount  int
	InProgressCount int
	DatabaseBytes   int64
	LatestFeedScan  *time.Time
	Listening       ListeningStatistics
	Trivia          LibraryTrivia
	// ChapterSources counts episodes with fetched chapters per source.
	ChapterSources map[ChapterSource]int
	// ChapterStatuses counts episodes per chapter lookup status.
	ChapterStatuses map[string]int
	// Formats counts episodes per enclosure MIME type, most common first.
	Formats []FormatCount
}

// ListeningStatistics are durations in seconds.
type ListeningStatistics struct {
	ListenedSeconds       float64
	LibrarySeconds        float64
	InboxRemainingSeconds float64
	QueueRemainingSeconds float64
	AverageEpisodeSeconds float64
	LongestEpisode        *EpisodeHighlight
}

// LibraryTrivia are odd facts about the library.
type LibraryTrivia struct {
	OldestEpisode          *EpisodeHighlight
	NewestEpisode          *EpisodeHighlight
	BusiestFeed            *FeedHighlight
	EpisodesLast30Days     int
	StaleFeedCount         int
	FailingFeedCount       int
	AverageEpisodesPerFeed float64
}

// EpisodeHighlight names one episode for a statistic.
type EpisodeHighlight struct {
	EpisodeID       int64
	Title           string
	FeedTitle       string
	PublishedAt     *time.Time
	DurationSeconds int
}

// FeedHighlight names one feed for a statistic.
type FeedHighlight struct {
	FeedID       int64
	Title        string
	EpisodeCount int
}

// FormatCount is the number of episodes with one enclosure type.
type FormatCount struct {
	Type  string
	Count int
}
