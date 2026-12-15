package traffic

import (
	"io"
	"net/http"
	"sync"
	"time"
)

// Transport counts the requests it carries as upstream traffic under one
// category. Each redirect hop is its own request.
type Transport struct {
	recorder Recorder
	category string
	next     http.RoundTripper
}

// NewTransport wraps next (http.DefaultTransport when nil).
func NewTransport(recorder Recorder, category string, next http.RoundTripper) *Transport {
	if next == nil {
		next = http.DefaultTransport
	}
	return &Transport{recorder: recorder, category: category, next: next}
}

// Wrapper returns a function that wraps a transport under category, the shape
// the fetcher and directory clients accept.
func Wrapper(recorder Recorder, category string) func(http.RoundTripper) http.RoundTripper {
	return func(next http.RoundTripper) http.RoundTripper { return NewTransport(recorder, category, next) }
}

// RoundTrip forwards the request and records it once its body is closed or
// fully read; the byte count is what the caller actually read, so a bounded
// read of a large response counts only the bytes taken.
func (t *Transport) RoundTrip(request *http.Request) (*http.Response, error) {
	started := time.Now()
	sent := max(request.ContentLength, 0)
	response, err := t.next.RoundTrip(request)
	if err != nil {
		t.recorder.Record(Sample{Direction: Upstream, Category: t.category, Failed: true, BytesOut: sent, Duration: time.Since(started), At: started})
		return response, err
	}
	failed := response.StatusCode >= 400
	if response.Body == nil || response.Body == http.NoBody {
		t.recorder.Record(Sample{Direction: Upstream, Category: t.category, Failed: failed, BytesOut: sent, Duration: time.Since(started), At: started})
		return response, nil
	}
	response.Body = &countingBody{ReadCloser: response.Body, finish: func(read int64) {
		t.recorder.Record(Sample{Direction: Upstream, Category: t.category, Failed: failed, BytesIn: read, BytesOut: sent, Duration: time.Since(started), At: started})
	}}
	return response, nil
}

type countingBody struct {
	io.ReadCloser
	read   int64
	once   sync.Once
	finish func(int64)
}

func (b *countingBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	b.read += int64(n)
	if err == io.EOF {
		b.once.Do(func() { b.finish(b.read) })
	}
	return n, err
}

func (b *countingBody) Close() error {
	err := b.ReadCloser.Close()
	b.once.Do(func() { b.finish(b.read) })
	return err
}

// CountingReader counts bytes read through it; the server wraps request
// bodies with it.
type CountingReader struct {
	io.ReadCloser
	n int64
}

func (r *CountingReader) Read(p []byte) (int, error) {
	n, err := r.ReadCloser.Read(p)
	r.n += int64(n)
	return n, err
}

// Count is the number of bytes read so far.
func (r *CountingReader) Count() int64 { return r.n }
