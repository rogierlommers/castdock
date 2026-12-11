package server

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/internal/storage"
)

type recordingChapterRequester struct{ requested []int64 }

func (r *recordingChapterRequester) Request(episodeID int64) {
	r.requested = append(r.requested, episodeID)
}

func newChapterTestServer(t *testing.T, repository Repository, requester ChapterRequester) *Server {
	t.Helper()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	server, err := New(repository, nil, logger, Options{MaxOPMLBytes: 1024, MaxOPMLFeeds: 10, Chapters: requester})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	return server
}

func TestAPIEpisodeChaptersReturnsStoredChapters(t *testing.T) {
	end := 107.5
	repository := &fakeRepository{chapters: podcast.EpisodeChapters{
		Status: podcast.ChapterStatusFetched, Source: podcast.ChapterSourceID3,
		Chapters: []podcast.Chapter{
			{StartSeconds: 0, EndSeconds: &end, Title: "The horror"},
			{StartSeconds: 107.5, Title: "Sponsor", URL: "https://atp.fm/gift", Hidden: true},
		},
	}}
	requester := &recordingChapterRequester{}
	server := newChapterTestServer(t, repository, requester)

	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/episodes/7/chapters", nil))

	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var body struct {
		Status   string           `json:"status"`
		Source   string           `json:"source"`
		Chapters []map[string]any `json:"chapters"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if body.Status != "fetched" || body.Source != "id3" || len(body.Chapters) != 2 {
		t.Fatalf("body = %s", response.Body.String())
	}
	if body.Chapters[0]["endSeconds"] != 107.5 || body.Chapters[1]["url"] != "https://atp.fm/gift" || body.Chapters[1]["hidden"] != true {
		t.Fatalf("chapters = %+v", body.Chapters)
	}
	if _, ok := body.Chapters[1]["endSeconds"]; ok {
		t.Fatalf("absent end time serialized: %+v", body.Chapters[1])
	}
	if len(requester.requested) != 0 {
		t.Fatalf("resolved chapters requested a lookup: %v", requester.requested)
	}
}

func TestAPIEpisodeChaptersQueuesPendingLookup(t *testing.T) {
	repository := &fakeRepository{chapters: podcast.EpisodeChapters{Status: podcast.ChapterStatusPending}}
	requester := &recordingChapterRequester{}
	server := newChapterTestServer(t, repository, requester)

	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/episodes/7/chapters", nil))

	if response.Code != http.StatusOK || response.Body.String() != "{\"status\":\"pending\",\"chapters\":[]}\n" {
		t.Fatalf("status=%d body=%q", response.Code, response.Body.String())
	}
	if len(requester.requested) != 1 || requester.requested[0] != 7 {
		t.Fatalf("requested = %v", requester.requested)
	}

	repository.chaptersErr = storage.ErrNotFound
	response = httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/episodes/8/chapters", nil))
	if response.Code != http.StatusNotFound {
		t.Fatalf("missing episode status = %d", response.Code)
	}
}
