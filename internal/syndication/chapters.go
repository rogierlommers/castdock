package syndication

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"sort"
	"strconv"
	"strings"

	"github.com/mmcdole/gofeed/extensions"
	"github.com/rlommers/castdock/internal/podcast"
)

const (
	// MaxChapterDocumentBytes caps a Podcasting 2.0 chapters JSON document.
	MaxChapterDocumentBytes = 1 << 20
	// MaxID3TagBytes caps how much of an MP3 enclosure is read to find its
	// ID3v2 tag. Larger tags (usually embedded artwork) are skipped.
	MaxID3TagBytes = 1 << 20
	// id3ProbeBytes is the first range requested from an enclosure; it covers
	// typical chapter-only tags in one round trip.
	id3ProbeBytes = 64 << 10
	// maxMediaRedirects allows the tracking-prefix chains common in front of
	// podcast media hosts.
	maxMediaRedirects = 10
)

var (
	// ErrChapterDocumentTooLarge reports a chapter document or ID3 tag above
	// its limit.
	ErrChapterDocumentTooLarge = errors.New("chapter data exceeds size limit")
	errChapterHTTPStatus       = errors.New("unexpected HTTP status")
)

// feedChapters extracts chapter metadata from a feed item's extensions:
// the <podcast:chapters> document URL and inline Podlove Simple Chapters.
// gofeed keys Podlove by its canonical "psc" prefix but keeps the document's
// own prefix for the Podcasting 2.0 namespace, so any non-psc prefix with a
// chapters element carrying a url is accepted, preferring "podcast".
func feedChapters(itemExtensions ext.Extensions) (string, []podcast.Chapter) {
	var chapters []podcast.Chapter
	if psc, ok := itemExtensions["psc"]; ok {
		for _, element := range psc["chapters"] {
			if chapters == nil {
				chapters = []podcast.Chapter{}
			}
			for _, chapter := range element.Children["chapter"] {
				start, ok := parseNormalPlayTime(chapter.Attrs["start"])
				if !ok {
					continue
				}
				chapters = append(chapters, podcast.Chapter{
					StartSeconds: start,
					Title:        chapter.Attrs["title"],
					URL:          chapter.Attrs["href"],
					ImageURL:     chapter.Attrs["image"],
				})
			}
		}
	}

	prefixes := make([]string, 0, len(itemExtensions))
	for prefix := range itemExtensions {
		if prefix != "psc" && prefix != "podcast" {
			prefixes = append(prefixes, prefix)
		}
	}
	sort.Strings(prefixes)
	prefixes = append([]string{"podcast"}, prefixes...)
	chaptersURL := ""
	for _, prefix := range prefixes {
		for _, element := range itemExtensions[prefix]["chapters"] {
			candidate := strings.TrimSpace(element.Attrs["url"])
			if candidate == "" {
				continue
			}
			if _, err := NormalizeURL(candidate); err != nil {
				continue
			}
			if strings.Contains(strings.ToLower(element.Attrs["type"]), "json") {
				return candidate, chapters
			}
			if chaptersURL == "" {
				chaptersURL = candidate
			}
		}
	}
	return chaptersURL, chapters
}

// parseNormalPlayTime parses Podlove start times: seconds, MM:SS or
// HH:MM:SS, each with optional fractional seconds.
func parseNormalPlayTime(value string) (float64, bool) {
	value = strings.TrimSpace(value)
	if value == "" {
		return 0, false
	}
	parts := strings.Split(value, ":")
	if len(parts) > 3 {
		return 0, false
	}
	total := 0.0
	for index, part := range parts {
		if part == "" {
			return 0, false
		}
		last := index == len(parts)-1
		if !last {
			unit, err := strconv.Atoi(part)
			if err != nil || unit < 0 {
				return 0, false
			}
			total = total*60 + float64(unit)
			continue
		}
		seconds, err := strconv.ParseFloat(part, 64)
		if err != nil || seconds < 0 || strings.ContainsAny(part, "eE+-") {
			return 0, false
		}
		total = total*60 + seconds
	}
	return total, true
}

// FetchChapters looks up an episode's chapters: the Podcasting 2.0 JSON
// document when the feed names one, otherwise ID3v2 chapters at the start of
// an MP3 enclosure. It returns ChapterSourceNone with no chapters when the
// episode has none.
func (f *Fetcher) FetchChapters(ctx context.Context, target podcast.ChapterTarget) (podcast.ChapterSource, []podcast.Chapter, error) {
	if target.ChaptersURL != "" {
		chapters, err := f.fetchChapterDocument(ctx, target.ChaptersURL)
		if err != nil {
			return podcast.ChapterSourceNone, nil, err
		}
		return podcast.ChapterSourceJSON, chapters, nil
	}
	if target.EnclosureURL != "" && mayCarryID3(target.EnclosureURL, target.EnclosureType) {
		chapters, err := f.fetchID3Chapters(ctx, target.EnclosureURL)
		if err != nil {
			return podcast.ChapterSourceNone, nil, err
		}
		return podcast.ChapterSourceID3, chapters, nil
	}
	return podcast.ChapterSourceNone, nil, nil
}

func mayCarryID3(enclosureURL, enclosureType string) bool {
	mediaType := strings.ToLower(strings.TrimSpace(enclosureType))
	if mediaType, _, _ := strings.Cut(mediaType, ";"); mediaType != "" {
		return mediaType == "audio/mpeg" || mediaType == "audio/mp3" || mediaType == "audio/mpeg3" || mediaType == "audio/x-mpeg" || mediaType == "audio/x-mp3"
	}
	base := enclosureURL
	if before, _, ok := strings.Cut(base, "?"); ok {
		base = before
	}
	return strings.EqualFold(path.Ext(base), ".mp3")
}

type chapterDocument struct {
	Chapters []struct {
		StartTime *float64 `json:"startTime"`
		EndTime   *float64 `json:"endTime"`
		Title     string   `json:"title"`
		Img       string   `json:"img"`
		URL       string   `json:"url"`
		TOC       *bool    `json:"toc"`
	} `json:"chapters"`
}

func (f *Fetcher) fetchChapterDocument(ctx context.Context, rawURL string) ([]podcast.Chapter, error) {
	normalized, err := NormalizeURL(rawURL)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, normalized, nil)
	if err != nil {
		return nil, fmt.Errorf("create chapters request: %w", err)
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "application/json+chapters, application/json;q=0.9, */*;q=0.1")
	resp, err := f.mediaClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch chapters: %w", withoutRequestURL(err))
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("fetch chapters: %w %d", errChapterHTTPStatus, resp.StatusCode)
	}
	if resp.ContentLength > MaxChapterDocumentBytes {
		return nil, ErrChapterDocumentTooLarge
	}
	contents, err := io.ReadAll(io.LimitReader(resp.Body, MaxChapterDocumentBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read chapters: %w", err)
	}
	if len(contents) > MaxChapterDocumentBytes {
		return nil, ErrChapterDocumentTooLarge
	}
	var document chapterDocument
	if err := json.Unmarshal(contents, &document); err != nil {
		return nil, fmt.Errorf("parse chapters: %w", err)
	}
	chapters := make([]podcast.Chapter, 0, len(document.Chapters))
	for _, entry := range document.Chapters {
		if entry.StartTime == nil {
			continue
		}
		chapters = append(chapters, podcast.Chapter{
			StartSeconds: *entry.StartTime,
			EndSeconds:   entry.EndTime,
			Title:        entry.Title,
			URL:          entry.URL,
			ImageURL:     entry.Img,
			Hidden:       entry.TOC != nil && !*entry.TOC,
		})
	}
	return chapters, nil
}

// fetchID3Chapters reads only the ID3v2 tag at the start of an enclosure,
// never the audio: one range request that usually covers the whole tag, and
// a second, against the final redirected URL, when the tag is larger. A
// server that ignores Range is read only as far as the tag and then closed.
func (f *Fetcher) fetchID3Chapters(ctx context.Context, rawURL string) ([]podcast.Chapter, error) {
	normalized, err := NormalizeURL(rawURL)
	if err != nil {
		return nil, err
	}
	resp, err := f.rangeRequest(ctx, normalized, id3ProbeBytes)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	header := make([]byte, id3HeaderSize)
	if _, err := io.ReadFull(resp.Body, header); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return nil, nil
		}
		return nil, fmt.Errorf("read enclosure header: %w", err)
	}
	tagSize, ok := id3TagSize(header)
	if !ok {
		return nil, nil
	}
	if tagSize > MaxID3TagBytes {
		return nil, fmt.Errorf("%w: ID3 tag of %d bytes", ErrChapterDocumentTooLarge, tagSize)
	}
	tag := append(header, make([]byte, tagSize)...)
	readable := tagSize
	partial := resp.StatusCode == http.StatusPartialContent
	if partial {
		readable = min(tagSize, id3ProbeBytes-id3HeaderSize)
	}
	if _, err := io.ReadFull(resp.Body, tag[id3HeaderSize:id3HeaderSize+readable]); err != nil {
		return nil, fmt.Errorf("read ID3 tag: %w", err)
	}
	if readable < tagSize {
		resp.Body.Close()
		finalURL := resp.Request.URL.String()
		rest, err := f.rangeRequest(ctx, finalURL, id3HeaderSize+tagSize)
		if err != nil {
			return nil, err
		}
		defer rest.Body.Close()
		if _, err := io.ReadFull(rest.Body, tag); err != nil {
			return nil, fmt.Errorf("read ID3 tag: %w", err)
		}
	}
	return parseID3Chapters(tag)
}

// rangeRequest asks for the first length bytes of rawURL. It accepts a
// partial response starting at byte zero or a full response, which callers
// must read only as far as they need.
func (f *Fetcher) rangeRequest(ctx context.Context, rawURL string, length int) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, fmt.Errorf("create enclosure request: %w", err)
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Range", "bytes=0-"+strconv.Itoa(length-1))
	// Ask for identity so byte offsets refer to the file itself.
	req.Header.Set("Accept-Encoding", "identity")
	resp, err := f.mediaClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch enclosure: %w", withoutRequestURL(err))
	}
	switch resp.StatusCode {
	case http.StatusOK:
		return resp, nil
	case http.StatusPartialContent:
		if !strings.HasPrefix(resp.Header.Get("Content-Range"), "bytes 0-") {
			resp.Body.Close()
			return nil, errors.New("fetch enclosure: partial response does not start at byte 0")
		}
		return resp, nil
	default:
		resp.Body.Close()
		return nil, fmt.Errorf("fetch enclosure: %w %d", errChapterHTTPStatus, resp.StatusCode)
	}
}
