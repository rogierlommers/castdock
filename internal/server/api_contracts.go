package server

import (
	"net/http"
	"time"

	contenthtml "github.com/rlommers/castdock/internal/content"
	"github.com/rlommers/castdock/internal/podcast"
)

type apiSessionRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

type apiSessionResponse struct {
	AuthenticationEnabled bool `json:"authenticationEnabled"`
	Authenticated         bool `json:"authenticated"`
}

type apiHomeResponse struct {
	Inbox          []apiEpisodeResponse `json:"inbox"`
	UpNext         []apiEpisodeResponse `json:"upNext"`
	CurrentPlaying *apiEpisodeResponse  `json:"currentPlaying,omitempty"`
}

type apiEpisodeResponse struct {
	ID              int64                `json:"id"`
	FeedID          int64                `json:"feedId"`
	PodcastTitle    string               `json:"podcastTitle"`
	Title           string               `json:"title"`
	Description     string               `json:"description"`
	DescriptionHTML string               `json:"descriptionHtml"`
	PublishedAt     *time.Time           `json:"publishedAt,omitempty"`
	DurationSeconds int                  `json:"durationSeconds"`
	EnclosureURL    string               `json:"enclosureUrl"`
	EnclosureType   string               `json:"enclosureType"`
	ImageURL        string               `json:"imageUrl,omitempty"`
	State           podcast.EpisodeState `json:"state"`
	QueuePosition   *int                 `json:"queuePosition,omitempty"`
	PositionSeconds float64              `json:"positionSeconds"`
	PlayedDuration  float64              `json:"playedDuration"`
	Completed       bool                 `json:"completed"`
	PlaybackUpdated *time.Time           `json:"playbackUpdatedAt,omitempty"`
	PlaybackSpeed   float64              `json:"playbackSpeed"`
}

func newAPIEpisode(episode podcast.Episode) apiEpisodeResponse {
	imageURL := episode.ImageURL
	if imageURL == "" {
		imageURL = episode.FeedImageURL
	}
	return apiEpisodeResponse{
		ID: episode.ID, FeedID: episode.FeedID, PodcastTitle: episode.FeedTitle,
		Title: episode.Title, Description: episode.Description, DescriptionHTML: contenthtml.SanitizeShowNotes(episode.DescriptionHTML), PublishedAt: episode.PublishedAt,
		DurationSeconds: episode.DurationSeconds, EnclosureURL: episode.EnclosureURL,
		EnclosureType: episode.EnclosureType, ImageURL: imageURL, State: episode.State,
		QueuePosition: episode.QueuePosition, PositionSeconds: episode.PositionSeconds,
		PlayedDuration: episode.PlayedDuration, Completed: episode.Completed,
		PlaybackUpdated: episode.PlaybackUpdated, PlaybackSpeed: episode.FeedPlaybackSpeed,
	}
}

type apiEpisodeChaptersResponse struct {
	Status   podcast.ChapterStatus `json:"status"`
	Source   podcast.ChapterSource `json:"source,omitempty"`
	Chapters []apiChapterResponse  `json:"chapters"`
}

type apiChapterResponse struct {
	StartSeconds float64  `json:"startSeconds"`
	EndSeconds   *float64 `json:"endSeconds,omitempty"`
	Title        string   `json:"title"`
	URL          string   `json:"url,omitempty"`
	ImageURL     string   `json:"imageUrl,omitempty"`
	Hidden       bool     `json:"hidden"`
}

func newAPIEpisodeChapters(chapters podcast.EpisodeChapters) apiEpisodeChaptersResponse {
	response := apiEpisodeChaptersResponse{
		Status: chapters.Status, Source: chapters.Source,
		Chapters: make([]apiChapterResponse, 0, len(chapters.Chapters)),
	}
	for _, chapter := range chapters.Chapters {
		response.Chapters = append(response.Chapters, apiChapterResponse{
			StartSeconds: chapter.StartSeconds, EndSeconds: chapter.EndSeconds, Title: chapter.Title,
			URL: chapter.URL, ImageURL: chapter.ImageURL, Hidden: chapter.Hidden,
		})
	}
	return response
}

func apiEpisodes(episodes []podcast.Episode) []apiEpisodeResponse {
	result := make([]apiEpisodeResponse, 0, len(episodes))
	for _, episode := range episodes {
		result = append(result, newAPIEpisode(episode))
	}
	return result
}

func (s *Server) apiSession(w http.ResponseWriter, r *http.Request) {
	response := apiSessionResponse{
		AuthenticationEnabled: s.authentication.Enabled(),
		Authenticated:         true,
	}
	if response.AuthenticationEnabled {
		authenticated, err := s.authenticated(r)
		if err != nil {
			s.internalError(w, r, err)
			return
		}
		response.Authenticated = authenticated
	}
	s.writeJSON(w, response)
}
