package server

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
	webassets "github.com/rlommers/castdock/web"
)

// inboxWithShowNotes is a library whose home response is far over the
// compression threshold.
func inboxWithShowNotes(count int) []podcast.Episode {
	episodes := make([]podcast.Episode, 0, count)
	for id := 1; id <= count; id++ {
		notes := fmt.Sprintf(`<p>Episode %d with <a href="https://example.com/%d">a guest</a> and <strong>notes</strong>.</p>`, id, id)
		episodes = append(episodes, podcast.Episode{
			ID: int64(id), FeedID: 1, FeedTitle: "Show", Title: fmt.Sprintf("Episode %d", id),
			Description: strings.Repeat("Plain notes. ", 20), DescriptionHTML: strings.Repeat(notes, 10),
			EnclosureURL: fmt.Sprintf("https://cdn.example.com/%d.mp3", id), State: podcast.EpisodeStateInbox,
		})
	}
	return episodes
}

func get(t *testing.T, handler http.Handler, path string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(http.MethodGet, "http://castdock.test"+path, nil)
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}

func gunzip(t *testing.T, compressed []byte) []byte {
	t.Helper()
	reader, err := gzip.NewReader(bytes.NewReader(compressed))
	if err != nil {
		t.Fatalf("the body is not gzip: %v", err)
	}
	plain, err := io.ReadAll(reader)
	if err != nil {
		t.Fatalf("read gzip body: %v", err)
	}
	return plain
}

func TestLargeAPIResponsesAreGzippedWhenTheClientAcceptsIt(t *testing.T) {
	server := newTestServer(t, &fakeRepository{inbox: inboxWithShowNotes(40)})
	plain := get(t, server.Handler(), "/api/home", nil)
	if plain.Code != http.StatusOK || plain.Header().Get("Content-Encoding") != "" || plain.Body.Len() < 10*compressionMinBytes {
		t.Fatalf("plain response: status %d, encoding %q, %d bytes", plain.Code, plain.Header().Get("Content-Encoding"), plain.Body.Len())
	}

	compressed := get(t, server.Handler(), "/api/home", map[string]string{"Accept-Encoding": "gzip, deflate, br"})
	if compressed.Code != http.StatusOK || compressed.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("status %d, Content-Encoding %q, want 200 and gzip", compressed.Code, compressed.Header().Get("Content-Encoding"))
	}
	if got := gunzip(t, compressed.Body.Bytes()); !bytes.Equal(got, plain.Body.Bytes()) {
		t.Fatalf("the decompressed body differs from the plain one (%d and %d bytes)", len(got), plain.Body.Len())
	}
	if compressed.Body.Len()*2 > plain.Body.Len() {
		t.Fatalf("gzip sent %d bytes for %d: not worth it", compressed.Body.Len(), plain.Body.Len())
	}
	if compressed.Header().Get("Content-Length") != "" {
		t.Fatalf("Content-Length = %q on a compressed response", compressed.Header().Get("Content-Length"))
	}
	// Everything else about the response is unchanged.
	for _, name := range []string{"Content-Type", "Cache-Control", "X-Content-Type-Options", "Content-Security-Policy"} {
		if compressed.Header().Get(name) != plain.Header().Get(name) || plain.Header().Get(name) == "" {
			t.Errorf("%s = %q compressed, %q plain", name, compressed.Header().Get(name), plain.Header().Get(name))
		}
	}
	// Both variants tell a cache that the answer depends on Accept-Encoding.
	for name, response := range map[string]*httptest.ResponseRecorder{"plain": plain, "compressed": compressed} {
		if !strings.Contains(strings.Join(response.Header().Values("Vary"), ","), "Accept-Encoding") {
			t.Errorf("%s response: Vary = %q", name, response.Header().Values("Vary"))
		}
	}
}

func TestResponsesStayPlainWhenGzipIsNotAskedForOrNotWorthIt(t *testing.T) {
	server := newTestServer(t, &fakeRepository{inbox: inboxWithShowNotes(40)})
	for name, test := range map[string]struct {
		path    string
		headers map[string]string
	}{
		"no Accept-Encoding":    {"/api/home", nil},
		"identity only":         {"/api/home", map[string]string{"Accept-Encoding": "identity"}},
		"gzip refused":          {"/api/home", map[string]string{"Accept-Encoding": "gzip;q=0, br"}},
		"wildcard only":         {"/api/home", map[string]string{"Accept-Encoding": "*"}},
		"other codings only":    {"/api/home", map[string]string{"Accept-Encoding": "br, zstd"}},
		"range request":         {"/api/home", map[string]string{"Accept-Encoding": "gzip", "Range": "bytes=0-99"}},
		"small response":        {"/healthz", map[string]string{"Accept-Encoding": "gzip"}},
		"small error":           {"/api/episodes/invalid", map[string]string{"Accept-Encoding": "gzip"}},
		"small session answer":  {"/api/session", map[string]string{"Accept-Encoding": "gzip"}},
		"unknown API route 404": {"/api/unknown", map[string]string{"Accept-Encoding": "gzip"}},
	} {
		t.Run(name, func(t *testing.T) {
			want := get(t, server.Handler(), test.path, nil)
			got := get(t, server.Handler(), test.path, test.headers)
			if got.Header().Get("Content-Encoding") != "" {
				t.Fatalf("Content-Encoding = %q, want none", got.Header().Get("Content-Encoding"))
			}
			if got.Code != want.Code || !bytes.Equal(got.Body.Bytes(), want.Body.Bytes()) || got.Body.Len() == 0 {
				t.Fatalf("status %d with %d bytes, want %d with %d", got.Code, got.Body.Len(), want.Code, want.Body.Len())
			}
		})
	}
}

func TestHeadRequestsAreNotCompressed(t *testing.T) {
	server := newTestServer(t, &fakeRepository{inbox: inboxWithShowNotes(40)})
	// A response that a GET would compress.
	for _, path := range []string{"/api/home", "/api/openapi.yaml"} {
		request := httptest.NewRequest(http.MethodHead, "http://castdock.test"+path, nil)
		request.Header.Set("Accept-Encoding", "gzip")
		response := httptest.NewRecorder()
		server.Handler().ServeHTTP(response, request)
		if response.Code != http.StatusOK || response.Header().Get("Content-Encoding") != "" {
			t.Fatalf("HEAD %s: status %d, Content-Encoding %q", path, response.Code, response.Header().Get("Content-Encoding"))
		}
	}
}

func TestWebBundleIsGzippedAndKeepsItsCachePolicy(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	assets, err := fs.Glob(webassets.Files, "dist/assets/*.js")
	if err != nil || len(assets) == 0 {
		t.Fatalf("find the embedded bundle: %v, %v", assets, err)
	}
	path := "/" + strings.TrimPrefix(assets[0], "dist/")
	plain := get(t, server.Handler(), path, nil)
	compressed := get(t, server.Handler(), path, map[string]string{"Accept-Encoding": "gzip"})
	if plain.Body.Len() < compressionMinBytes {
		t.Skipf("the embedded bundle is a %d-byte placeholder", plain.Body.Len())
	}
	if compressed.Header().Get("Content-Encoding") != "gzip" || !bytes.Equal(gunzip(t, compressed.Body.Bytes()), plain.Body.Bytes()) {
		t.Fatalf("bundle: Content-Encoding %q, %d bytes for %d", compressed.Header().Get("Content-Encoding"), compressed.Body.Len(), plain.Body.Len())
	}
	if got := compressed.Header().Get("Cache-Control"); got != assetCacheControl {
		t.Fatalf("Cache-Control = %q, want %q", got, assetCacheControl)
	}
	if !strings.Contains(compressed.Header().Get("Content-Type"), "javascript") {
		t.Fatalf("Content-Type = %q", compressed.Header().Get("Content-Type"))
	}
}

// The access log and the traffic statistics count what was sent, so a
// compressed response is recorded at its compressed size.
func TestCompressedResponsesAreCountedAtTheirSentSize(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logs, nil))
	server, err := New(&fakeRepository{inbox: inboxWithShowNotes(40)}, nil, logger, Options{MaxOPMLBytes: 1024, MaxOPMLFeeds: 10, AccessLog: true})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	response := get(t, server.Handler(), "/api/home", map[string]string{"Accept-Encoding": "gzip"})
	var entry struct {
		Message string `json:"msg"`
		Status  int    `json:"status"`
		Bytes   int    `json:"response_bytes"`
	}
	for line := range strings.SplitSeq(strings.TrimSpace(logs.String()), "\n") {
		if err := json.Unmarshal([]byte(line), &entry); err == nil && entry.Message == "http request" {
			break
		}
	}
	if entry.Message != "http request" || entry.Status != http.StatusOK {
		t.Fatalf("no access log entry for the request: %s", logs.String())
	}
	if entry.Bytes != response.Body.Len() || response.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("logged %d bytes, sent %d (Content-Encoding %q)", entry.Bytes, response.Body.Len(), response.Header().Get("Content-Encoding"))
	}
}

// The event stream must reach the client event by event, so it is never
// compressed or held back, even for a client that accepts gzip.
func TestEventStreamIsNeitherCompressedNorHeldBack(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	httpServer := httptest.NewServer(server.Handler())
	t.Cleanup(httpServer.Close)
	t.Cleanup(server.CloseStreams)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, httpServer.URL+"/api/system/network-events/stream", nil)
	if err != nil {
		t.Fatalf("NewRequest() error = %v", err)
	}
	// Set by hand, so the client leaves the body as the server sent it.
	request.Header.Set("Accept-Encoding", "gzip")
	response, err := httpServer.Client().Do(request)
	if err != nil {
		t.Fatalf("open stream: %v", err)
	}
	t.Cleanup(func() { response.Body.Close() })
	if response.Header.Get("Content-Encoding") != "" || response.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatalf("Content-Encoding %q, Content-Type %q", response.Header.Get("Content-Encoding"), response.Header.Get("Content-Type"))
	}
	first := make(chan string, 1)
	go func() {
		line, _ := bufio.NewReader(response.Body).ReadString('\n')
		first <- line
	}()
	select {
	case line := <-first:
		if !strings.HasPrefix(line, "event: network-events") {
			t.Fatalf("first line = %q", line)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the first snapshot was held back")
	}
}

// compress runs a handler the way the server middleware does.
func compress(t *testing.T, acceptEncoding string, handler http.HandlerFunc) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(http.MethodGet, "http://castdock.test/", nil)
	if acceptEncoding != "" {
		request.Header.Set("Accept-Encoding", acceptEncoding)
	}
	recorder := httptest.NewRecorder()
	if !compressionWanted(request) {
		handler(recorder, request)
		return recorder
	}
	response := &compressedResponse{ResponseWriter: recorder}
	handler(response, request)
	response.finish()
	return recorder
}

var largeJSON = []byte(`{"items":[` + strings.Repeat(`{"title":"An episode","notes":"Some show notes"},`, 200) + `{}]}`)

func TestCompressionKeepsTheStatusAndJoinsSmallWrites(t *testing.T) {
	response := compress(t, "gzip", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Length", fmt.Sprint(len(largeJSON)))
		w.Header().Set("ETag", `"abc"`)
		w.WriteHeader(http.StatusNotFound)
		// Many writes, none of them over the threshold on its own.
		for start := 0; start < len(largeJSON); start += 100 {
			if _, err := w.Write(largeJSON[start:min(start+100, len(largeJSON))]); err != nil {
				t.Errorf("Write() error = %v", err)
			}
		}
	})
	if response.Code != http.StatusNotFound || response.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("status %d, Content-Encoding %q", response.Code, response.Header().Get("Content-Encoding"))
	}
	if !bytes.Equal(gunzip(t, response.Body.Bytes()), largeJSON) {
		t.Fatal("the decompressed body differs")
	}
	if response.Header().Get("Content-Length") != "" || response.Header().Get("ETag") != `W/"abc"` {
		t.Fatalf("Content-Length %q, ETag %q", response.Header().Get("Content-Length"), response.Header().Get("ETag"))
	}
}

// Without a Content-Type net/http detects one from the body, which it could
// not do from compressed bytes; the detected type must survive.
func TestCompressionKeepsTheDetectedContentType(t *testing.T) {
	page := []byte("<!doctype html><html><body>" + strings.Repeat("<p>Some text.</p>", 200) + "</body></html>")
	response := compress(t, "gzip", func(w http.ResponseWriter, _ *http.Request) { w.Write(page) })
	if response.Header().Get("Content-Encoding") != "gzip" || !bytes.Equal(gunzip(t, response.Body.Bytes()), page) {
		t.Fatalf("Content-Encoding %q, %d bytes", response.Header().Get("Content-Encoding"), response.Body.Len())
	}
	if got := response.Header().Get("Content-Type"); got != "text/html; charset=utf-8" {
		t.Fatalf("Content-Type = %q, want the type of the uncompressed page", got)
	}
}

func TestCompressionLeavesOtherResponsesAlone(t *testing.T) {
	png := append([]byte("\x89PNG\r\n\x1a\n"), bytes.Repeat([]byte{0x42}, 4096)...)
	for name, test := range map[string]struct {
		handler    http.HandlerFunc
		wantStatus int
		wantBody   []byte
		wantHeader map[string]string
	}{
		"image": {func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "image/png")
			w.Write(png)
		}, http.StatusOK, png, nil},
		"type detected as an image": {func(w http.ResponseWriter, _ *http.Request) {
			w.Write(png)
		}, http.StatusOK, png, map[string]string{"Content-Type": "image/png"}},
		"already encoded": {func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Content-Encoding", "br")
			w.Write(largeJSON)
		}, http.StatusOK, largeJSON, map[string]string{"Content-Encoding": "br"}},
		"partial content": {func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Content-Range", "bytes 0-9999/20000")
			w.WriteHeader(http.StatusPartialContent)
			w.Write(largeJSON)
		}, http.StatusPartialContent, largeJSON, nil},
		"declared short": {func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Content-Length", "2")
			w.Write([]byte("{}"))
		}, http.StatusOK, []byte("{}"), map[string]string{"Content-Length": "2"}},
		"short with a status": {func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusTeapot)
			w.Write([]byte(`{"short":true}`))
		}, http.StatusTeapot, []byte(`{"short":true}`), nil},
		"no content": {func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusNoContent)
		}, http.StatusNoContent, nil, nil},
		"redirect without a body": {func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Location", "/elsewhere")
			w.WriteHeader(http.StatusFound)
		}, http.StatusFound, nil, map[string]string{"Location": "/elsewhere"}},
		"nothing written": {func(http.ResponseWriter, *http.Request) {}, http.StatusOK, nil, nil},
		// The type is detected from the first real bytes, not from nothing.
		"empty write first": {func(w http.ResponseWriter, _ *http.Request) {
			w.Write(nil)
			w.Write(png)
		}, http.StatusOK, png, map[string]string{"Content-Type": "image/png"}},
	} {
		t.Run(name, func(t *testing.T) {
			response := compress(t, "gzip", test.handler)
			if response.Code != test.wantStatus || !bytes.Equal(response.Body.Bytes(), test.wantBody) {
				t.Fatalf("status %d with %d bytes, want %d with %d", response.Code, response.Body.Len(), test.wantStatus, len(test.wantBody))
			}
			if encoding := response.Header().Get("Content-Encoding"); encoding != test.wantHeader["Content-Encoding"] {
				t.Fatalf("Content-Encoding = %q", encoding)
			}
			for header, want := range test.wantHeader {
				if got := response.Header().Get(header); got != want {
					t.Errorf("%s = %q, want %q", header, got, want)
				}
			}
		})
	}
}

// A handler that flushes before the threshold is streaming: what it wrote
// must go out at once, uncompressed, and so must everything after it.
func TestAnEarlyFlushSendsTheResponseAsItIs(t *testing.T) {
	response := compress(t, "gzip", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		w.WriteHeader(http.StatusAccepted)
		io.WriteString(w, "first\n")
		recorder := w.(*compressedResponse).ResponseWriter.(*httptest.ResponseRecorder)
		if recorder.Body.Len() != 0 || recorder.Flushed {
			t.Errorf("sent before the flush: %q", recorder.Body.String())
		}
		w.(http.Flusher).Flush()
		if recorder.Body.String() != "first\n" || !recorder.Flushed || recorder.Code != http.StatusAccepted {
			t.Errorf("after the flush: status %d, flushed %v, body %q", recorder.Code, recorder.Flushed, recorder.Body.String())
		}
		w.Write(bytes.Repeat([]byte("later "), 1000))
	})
	if response.Header().Get("Content-Encoding") != "" || !strings.HasPrefix(response.Body.String(), "first\nlater later") {
		t.Fatalf("Content-Encoding %q, body starts %q", response.Header().Get("Content-Encoding"), response.Body.String()[:20])
	}
}

// A flush in the middle of a compressed response still delivers everything
// written before it.
func TestAFlushWhileCompressingDeliversWhatWasWritten(t *testing.T) {
	response := compress(t, "gzip", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write(largeJSON)
		w.(http.Flusher).Flush()
		recorder := w.(*compressedResponse).ResponseWriter.(*httptest.ResponseRecorder)
		reader, err := gzip.NewReader(bytes.NewReader(recorder.Body.Bytes()))
		if err != nil {
			t.Errorf("after the flush the body is not gzip: %v", err)
			return
		}
		sofar := make([]byte, len(largeJSON))
		if _, err := io.ReadFull(reader, sofar); err != nil || !bytes.Equal(sofar, largeJSON) {
			t.Errorf("after the flush the client cannot read what was written: %v", err)
		}
		w.Write([]byte("tail"))
	})
	if got := gunzip(t, response.Body.Bytes()); !bytes.Equal(got, append(append([]byte{}, largeJSON...), "tail"...)) {
		t.Fatalf("the decompressed body is %d bytes", len(got))
	}
}

func TestAcceptsGzip(t *testing.T) {
	for header, want := range map[string]bool{
		"":                      false,
		"gzip":                  true,
		"GZIP":                  true,
		"x-gzip":                true,
		"gzip, deflate, br":     true,
		"br;q=1.0, gzip;q=0.8":  true,
		"deflate, gzip ; q=0.5": true,
		"gzip;q=0":              false,
		"gzip;q=0.0":            false,
		"gzip; q=nonsense":      false,
		"identity":              false,
		"*":                     false,
		"br, zstd":              false,
		"gzipped":               false,
	} {
		request := httptest.NewRequest(http.MethodGet, "http://castdock.test/", nil)
		if header != "" {
			request.Header.Set("Accept-Encoding", header)
		}
		if got := acceptsGzip(request); got != want {
			t.Errorf("acceptsGzip(%q) = %v, want %v", header, got, want)
		}
	}
}

func TestCompressibleType(t *testing.T) {
	for contentType, want := range map[string]bool{
		"application/json":                true,
		"application/json; charset=utf-8": true,
		"application/problem+json":        true,
		"text/html; charset=utf-8":        true,
		"text/css":                        true,
		"text/javascript; charset=utf-8":  true,
		"application/javascript":          true,
		"image/svg+xml":                   true,
		"text/x-opml; charset=utf-8":      true,
		"application/yaml":                true,
		"text/event-stream":               false,
		"image/png":                       false,
		"audio/mpeg":                      false,
		"font/woff2":                      false,
		"application/octet-stream":        false,
		"":                                false,
		"not a type;;":                    false,
	} {
		if got := compressibleType(contentType); got != want {
			t.Errorf("compressibleType(%q) = %v, want %v", contentType, got, want)
		}
	}
}

// Requests share pooled gzip writers; each response must still be whole.
func TestConcurrentCompressedResponsesDoNotMix(t *testing.T) {
	server := newTestServer(t, &fakeRepository{inbox: inboxWithShowNotes(40)})
	want := get(t, server.Handler(), "/api/home", nil).Body.Bytes()
	var wait sync.WaitGroup
	for range 16 {
		wait.Go(func() {
			for range 10 {
				response := get(t, server.Handler(), "/api/home", map[string]string{"Accept-Encoding": "gzip"})
				reader, err := gzip.NewReader(response.Body)
				if err != nil {
					t.Errorf("not gzip: %v", err)
					return
				}
				if got, err := io.ReadAll(reader); err != nil || !bytes.Equal(got, want) {
					t.Errorf("a concurrent response was damaged: %d bytes, %v", len(got), err)
					return
				}
			}
		})
	}
	wait.Wait()
}
