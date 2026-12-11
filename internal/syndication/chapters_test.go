package syndication

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/mmcdole/gofeed"
	"github.com/rlommers/castdock/internal/podcast"
)

func TestMapFeedExtractsChapterMetadata(t *testing.T) {
	parsed, err := gofeed.NewParser().Parse(strings.NewReader(`<?xml version="1.0"?>
		<rss version="2.0" xmlns:pi="https://podcastindex.org/namespace/1.0" xmlns:psc="http://podlove.org/simple-chapters"><channel>
		<title>Example</title>
		<item><guid>json</guid><title>JSON</title>
			<pi:chapters url="https://example.com/legacy.txt" type="text/plain"/>
			<pi:chapters url="https://example.com/ep.json" type="application/json+chapters"/>
		</item>
		<item><guid>psc</guid><title>PSC</title>
			<psc:chapters version="1.2">
				<psc:chapter start="00:00:00.000" title="Intro"/>
				<psc:chapter start="05:12.5" title="Interview" href="https://guest.example.com" image="https://example.com/g.jpg"/>
				<psc:chapter start="nope" title="Broken"/>
			</psc:chapters>
		</item>
		<item><guid>unsafe</guid><title>Unsafe</title><pi:chapters url="file:///etc/passwd" type="application/json+chapters"/></item>
		<item><guid>plain</guid><title>Plain</title></item>
		</channel></rss>`))
	if err != nil {
		t.Fatalf("parse fixture: %v", err)
	}
	episodes := mapFeed(parsed).Episodes
	if episodes[0].ChaptersURL != "https://example.com/ep.json" || episodes[0].Chapters != nil {
		t.Fatalf("JSON episode = %+v", episodes[0])
	}
	psc := episodes[1].Chapters
	if len(psc) != 2 || psc[1].StartSeconds != 312.5 || psc[1].URL != "https://guest.example.com" || psc[1].ImageURL != "https://example.com/g.jpg" {
		t.Fatalf("PSC chapters = %+v", psc)
	}
	if episodes[2].ChaptersURL != "" || episodes[3].ChaptersURL != "" || episodes[3].Chapters != nil {
		t.Fatalf("episodes without usable chapters = %+v, %+v", episodes[2], episodes[3])
	}
}

func TestParseNormalPlayTime(t *testing.T) {
	for input, want := range map[string]float64{"0": 0, "90.5": 90.5, "01:30": 90, "1:02:03.250": 3723.25} {
		if got, ok := parseNormalPlayTime(input); !ok || got != want {
			t.Errorf("parseNormalPlayTime(%q) = %v, %v; want %v", input, got, ok, want)
		}
	}
	for _, input := range []string{"", "-1", "1:-2", "1e3", "a:b", "1:2:3:4", "1::2"} {
		if _, ok := parseNormalPlayTime(input); ok {
			t.Errorf("parseNormalPlayTime(%q) accepted", input)
		}
	}
}

func TestFetchChaptersFromJSONDocument(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json+chapters")
		fmt.Fprint(w, `{"version":"1.2.0","chapters":[
			{"startTime":0,"title":"Intro"},
			{"startTime":60.5,"endTime":120,"title":"Ad","toc":false,"img":"https://example.com/ad.png","url":"https://sponsor.example.com"},
			{"title":"No start"}]}`)
	}))
	defer server.Close()

	fetcher := NewFetcher(time.Second, 1024, true)
	source, chapters, err := fetcher.FetchChapters(context.Background(), podcast.ChapterTarget{ChaptersURL: server.URL, EnclosureURL: server.URL + "/a.mp3"})
	if err != nil || source != podcast.ChapterSourceJSON || len(chapters) != 2 {
		t.Fatalf("FetchChapters() = %q, %+v, %v", source, chapters, err)
	}
	if ad := chapters[1]; !ad.Hidden || *ad.EndSeconds != 120 || ad.ImageURL != "https://example.com/ad.png" || ad.URL != "https://sponsor.example.com" {
		t.Fatalf("ad chapter = %+v", ad)
	}
}

func TestFetchChaptersRejectsOversizedAndFailedDocuments(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/missing" {
			http.NotFound(w, r)
			return
		}
		w.Write(bytes.Repeat([]byte(" "), MaxChapterDocumentBytes+1))
	}))
	defer server.Close()

	fetcher := NewFetcher(time.Second, 1024, true)
	if _, _, err := fetcher.FetchChapters(context.Background(), podcast.ChapterTarget{ChaptersURL: server.URL + "/large"}); !errors.Is(err, ErrChapterDocumentTooLarge) {
		t.Fatalf("oversized document error = %v", err)
	}
	if _, _, err := fetcher.FetchChapters(context.Background(), podcast.ChapterTarget{ChaptersURL: server.URL + "/missing"}); err == nil || !strings.Contains(err.Error(), "404") {
		t.Fatalf("missing document error = %v", err)
	}
}

// mediaServer serves an MP3-like file behind a redirect chain like the
// tracking prefixes in front of real podcast hosts, recording requests.
type mediaServer struct {
	*httptest.Server
	file          []byte
	ignoreRange   bool
	mediaRequests atomic.Int32
	bytesServed   atomic.Int64
}

func newMediaServer(t *testing.T, file []byte, redirects int) *mediaServer {
	t.Helper()
	media := &mediaServer{file: file}
	media.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var hop int
		if _, err := fmt.Sscanf(r.URL.Path, "/hop/%d", &hop); err == nil {
			if hop < redirects {
				http.Redirect(w, r, fmt.Sprintf("/hop/%d", hop+1), http.StatusFound)
				return
			}
			http.Redirect(w, r, "/media/episode.mp3?signature=abc", http.StatusFound)
			return
		}
		media.mediaRequests.Add(1)
		counter := &countingWriter{ResponseWriter: w, count: &media.bytesServed}
		if media.ignoreRange {
			r.Header.Del("Range")
		}
		http.ServeContent(counter, r, "episode.mp3", time.Time{}, bytes.NewReader(media.file))
	}))
	t.Cleanup(media.Close)
	return media
}

type countingWriter struct {
	http.ResponseWriter
	count *atomic.Int64
}

func (w *countingWriter) Write(data []byte) (int, error) {
	written, err := w.ResponseWriter.Write(data)
	w.count.Add(int64(written))
	return written, err
}

func TestFetchID3ChaptersReadsOnlyTheTagThroughRedirects(t *testing.T) {
	tag, err := os.ReadFile("testdata/atp721-id3.bin")
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	media := newMediaServer(t, append(tag, make([]byte, 4<<20)...), 6)

	fetcher := NewFetcher(time.Second, 1024, true)
	source, chapters, err := fetcher.FetchChapters(context.Background(), podcast.ChapterTarget{
		EnclosureURL: media.URL + "/hop/1", EnclosureType: "audio/mpeg",
	})
	if err != nil || source != podcast.ChapterSourceID3 || len(chapters) != 16 {
		t.Fatalf("FetchChapters() = %q, %d chapters, %v", source, len(chapters), err)
	}
	if served := media.bytesServed.Load(); served > id3ProbeBytes {
		t.Fatalf("served %d bytes, want at most the %d-byte probe", served, id3ProbeBytes)
	}

	// Feed fetches keep their stricter redirect limit.
	if _, err := fetcher.Fetch(context.Background(), podcast.Feed{URL: media.URL + "/hop/1"}); err == nil || !strings.Contains(err.Error(), "redirects") {
		t.Fatalf("feed fetch through 6 redirects error = %v", err)
	}
}

func TestFetchID3ChaptersHandlesLargeTagsAndServersWithoutRanges(t *testing.T) {
	artwork := id3TestFrame(4, "APIC", 0, make([]byte, 200<<10))
	tag := id3Tag(4, 0, artwork, id3TestFrame(4, "CHAP", 0, chapFrame("c", 1000, 2000,
		id3TestFrame(4, "TIT2", 0, append([]byte{3}, "After artwork"...)),
	)))
	file := append(tag, make([]byte, 1<<20)...)

	for _, ignoreRange := range []bool{false, true} {
		t.Run(fmt.Sprintf("ignoreRange=%v", ignoreRange), func(t *testing.T) {
			media := newMediaServer(t, file, 1)
			media.ignoreRange = ignoreRange
			fetcher := NewFetcher(time.Second, 1024, true)
			_, chapters, err := fetcher.FetchChapters(context.Background(), podcast.ChapterTarget{EnclosureURL: media.URL + "/hop/1", EnclosureType: "audio/mpeg"})
			if err != nil || len(chapters) != 1 || chapters[0].Title != "After artwork" {
				t.Fatalf("FetchChapters() = %+v, %v", chapters, err)
			}
			wantRequests := int32(2)
			if ignoreRange {
				wantRequests = 1
			}
			if got := media.mediaRequests.Load(); got != wantRequests {
				t.Fatalf("media requests = %d, want %d", got, wantRequests)
			}
		})
	}
}

func TestFetchID3ChaptersRejectsOversizedTagsAndSkipsNonMP3(t *testing.T) {
	header := []byte{'I', 'D', '3', 4, 0, 0}
	header = append(header, syncsafeBytes(MaxID3TagBytes+1)...)
	media := newMediaServer(t, append(header, make([]byte, 1024)...), 0)
	fetcher := NewFetcher(time.Second, 1024, true)
	if _, _, err := fetcher.FetchChapters(context.Background(), podcast.ChapterTarget{EnclosureURL: media.URL + "/a.mp3"}); !errors.Is(err, ErrChapterDocumentTooLarge) {
		t.Fatalf("oversized tag error = %v", err)
	}

	before := media.mediaRequests.Load()
	source, chapters, err := fetcher.FetchChapters(context.Background(), podcast.ChapterTarget{EnclosureURL: media.URL + "/a.m4a", EnclosureType: "audio/x-m4a"})
	if err != nil || source != podcast.ChapterSourceNone || chapters != nil || media.mediaRequests.Load() != before {
		t.Fatalf("non-MP3 lookup = %q, %+v, %v", source, chapters, err)
	}
	for input, want := range map[[2]string]bool{
		{"https://x/a.mp3?x=1", ""}:           true,
		{"https://x/a", "audio/mpeg; codecs"}: true,
		{"https://x/a.mp3", "video/mp4"}:      false,
		{"https://x/a.m4a", ""}:               false,
	} {
		if got := mayCarryID3(input[0], input[1]); got != want {
			t.Errorf("mayCarryID3(%q, %q) = %v", input[0], input[1], got)
		}
	}
}

func TestFetchChaptersRejectsPrivateDestinations(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("private destination was contacted")
	}))
	defer server.Close()
	fetcher := NewFetcher(time.Second, 1024, false)
	for _, target := range []podcast.ChapterTarget{
		{ChaptersURL: server.URL + "/chapters.json"},
		{EnclosureURL: server.URL + "/episode.mp3"},
	} {
		if _, _, err := fetcher.FetchChapters(context.Background(), target); !errors.Is(err, ErrUnsafeURL) {
			t.Errorf("FetchChapters(%+v) error = %v, want ErrUnsafeURL", target, err)
		}
	}
}
