package server

import (
	"compress/gzip"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// compressionMinBytes is the smallest response body worth compressing: below
// it the gzip framing and the CPU cost outweigh what is saved.
const compressionMinBytes = 1024

var gzipWriters = sync.Pool{New: func() any { return gzip.NewWriter(io.Discard) }}

// compressionWanted reports whether a request's responses may be gzipped at
// all. HEAD has no body, and a range request asks for bytes of the stored
// representation, which a compressed stream cannot honor.
func compressionWanted(r *http.Request) bool {
	return r.Method != http.MethodHead && r.Header.Get("Range") == "" && acceptsGzip(r)
}

// acceptsGzip reports whether Accept-Encoding names gzip with a quality
// above zero. A bare "*" is not taken as a request for gzip.
func acceptsGzip(r *http.Request) bool {
	for _, header := range r.Header.Values("Accept-Encoding") {
		for part := range strings.SplitSeq(header, ",") {
			coding, parameters, _ := strings.Cut(part, ";")
			if coding = strings.ToLower(strings.TrimSpace(coding)); coding != "gzip" && coding != "x-gzip" {
				continue
			}
			for parameter := range strings.SplitSeq(parameters, ";") {
				name, value, _ := strings.Cut(strings.TrimSpace(parameter), "=")
				if strings.EqualFold(strings.TrimSpace(name), "q") {
					quality, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
					if err != nil || quality <= 0 {
						return false
					}
				}
			}
			return true
		}
	}
	return false
}

// compressibleType reports whether a response of this content type shrinks
// under gzip. Event streams are excluded however they compress: they must
// reach the client event by event.
func compressibleType(contentType string) bool {
	mediaType, _, err := mime.ParseMediaType(contentType)
	if err != nil {
		return false
	}
	switch {
	case mediaType == "text/event-stream":
		return false
	case strings.HasPrefix(mediaType, "text/"),
		strings.HasSuffix(mediaType, "+json"), strings.HasSuffix(mediaType, "+xml"):
		return true
	}
	switch mediaType {
	case "application/json", "application/javascript", "application/xml",
		"application/yaml", "application/x-yaml", "application/wasm":
		return true
	}
	return false
}

type compressionState int

const (
	// compressionUndecided: nothing has been sent yet; the status and the
	// first bytes are held until there is enough to decide.
	compressionUndecided compressionState = iota
	compressionOff
	compressionOn
)

// compressedResponse gzips a response body when that is worthwhile, and
// otherwise passes everything through untouched. It sits inside
// responseMetrics, so the bytes counted for the access log and the traffic
// statistics are the bytes actually sent.
//
// The decision waits for compressionMinBytes of body, so it holds back the
// status and the first bytes. A handler that flushes before then is
// streaming, and is passed through as it is.
type compressedResponse struct {
	http.ResponseWriter
	state   compressionState
	status  int
	pending []byte
	gzip    *gzip.Writer
}

func (w *compressedResponse) WriteHeader(status int) {
	switch {
	case w.state == compressionOn:
		return
	case w.state == compressionOff, status < http.StatusOK:
		w.ResponseWriter.WriteHeader(status)
		return
	}
	if w.status == 0 {
		w.status = status
	}
}

func (w *compressedResponse) Write(contents []byte) (int, error) {
	switch w.state {
	case compressionOff:
		return w.ResponseWriter.Write(contents)
	case compressionOn:
		return w.gzip.Write(contents)
	}
	if len(contents) == 0 {
		return 0, nil
	}
	if len(w.pending) == 0 && !w.eligible(contents) {
		w.passThrough()
		return w.ResponseWriter.Write(contents)
	}
	w.pending = append(w.pending, contents...)
	if len(w.pending) < compressionMinBytes {
		return len(contents), nil
	}
	if err := w.compress(); err != nil {
		return 0, err
	}
	return len(contents), nil
}

// eligible decides from the response headers whether the body may be
// compressed, given its first bytes.
func (w *compressedResponse) eligible(first []byte) bool {
	header := w.Header()
	if header.Get("Content-Encoding") != "" || header.Get("Content-Range") != "" || w.status == http.StatusPartialContent {
		return false
	}
	if length, err := strconv.Atoi(header.Get("Content-Length")); err == nil && length < compressionMinBytes {
		return false
	}
	contentType := header.Get("Content-Type")
	if contentType == "" {
		// net/http would detect the type from these same bytes; once they
		// are compressed it no longer could.
		contentType = http.DetectContentType(first)
		header.Set("Content-Type", contentType)
	}
	return compressibleType(contentType)
}

func (w *compressedResponse) compress() error {
	header := w.Header()
	header.Set("Content-Encoding", "gzip")
	header.Del("Content-Length")
	header.Del("Accept-Ranges")
	if tag := header.Get("ETag"); tag != "" && !strings.HasPrefix(tag, "W/") {
		// The compressed body is another representation of the resource.
		header.Set("ETag", "W/"+tag)
	}
	w.state = compressionOn
	if w.status != 0 {
		w.ResponseWriter.WriteHeader(w.status)
	}
	w.gzip = gzipWriters.Get().(*gzip.Writer)
	w.gzip.Reset(w.ResponseWriter)
	pending := w.pending
	w.pending = nil
	_, err := w.gzip.Write(pending)
	return err
}

// passThrough sends what was held back and stops interfering.
func (w *compressedResponse) passThrough() {
	w.state = compressionOff
	if w.status != 0 {
		w.ResponseWriter.WriteHeader(w.status)
	}
	if pending := w.pending; len(pending) > 0 {
		w.pending = nil
		_, _ = w.ResponseWriter.Write(pending)
	}
}

// Flush sends everything written so far to the client.
func (w *compressedResponse) Flush() {
	switch w.state {
	case compressionUndecided:
		w.passThrough()
	case compressionOn:
		_ = w.gzip.Flush()
	}
	if flusher, ok := w.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

// Unwrap lets http.ResponseController reach the connection.
func (w *compressedResponse) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// finish ends the response once the handler has returned: a body that
// stayed under compressionMinBytes is sent as it is, and a compressed one
// gets its gzip trailer.
func (w *compressedResponse) finish() {
	switch w.state {
	case compressionUndecided:
		w.passThrough()
	case compressionOn:
		_ = w.gzip.Close()
		w.gzip.Reset(io.Discard)
		gzipWriters.Put(w.gzip)
		w.gzip = nil
		// Anything written after this point goes nowhere rather than into
		// a pooled writer.
		w.state = compressionOff
	}
}
