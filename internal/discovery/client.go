package discovery

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sync"
	"time"

	"github.com/rlommers/castdock/internal/version"
)

const (
	requestTimeout   = 10 * time.Second
	maxResponseBytes = 2 << 20
	maxRedirects     = 3
)

// newHTTPClient returns a client for fixed directory endpoints: short timeout
// and at most a few redirects, which must stay on the original host and scheme.
func newHTTPClient() *http.Client {
	return &http.Client{
		Timeout: requestTimeout,
		CheckRedirect: func(request *http.Request, via []*http.Request) error {
			// via holds the requests made so far: the original and one per
			// redirect followed. This refuses redirect maxRedirects+1.
			if len(via) > maxRedirects {
				return errors.New("too many redirects")
			}
			original := via[0].URL
			if request.URL.Scheme != original.Scheme || request.URL.Hostname() != original.Hostname() {
				return errors.New("redirect leaves the directory host")
			}
			return nil
		},
	}
}

// wrapClientTransport applies a provider's WrapTransport.
func wrapClientTransport(client *http.Client, wrap func(http.RoundTripper) http.RoundTripper) {
	if wrap != nil {
		client.Transport = wrap(client.Transport)
	}
}

// userAgent identifies the application generically, never the user.
func userAgent() string {
	return "CastDock/" + version.String()
}

// getJSON performs a GET and decodes a bounded JSON response into target.
// Status 429 and timeouts map to ErrUnavailable; other failures to ErrUpstream.
func getJSON(ctx context.Context, client *http.Client, request *http.Request, target any) error {
	request = request.WithContext(ctx)
	request.Header.Set("Accept", "application/json")
	request.Header.Set("User-Agent", userAgent())
	response, err := client.Do(request)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			// Not the *url.Error: it holds the request URL, and so the search terms.
			return context.Canceled
		}
		var netErr net.Error
		if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
			return fmt.Errorf("%w: request timed out", ErrUnavailable)
		}
		// Drop the request URL (*url.Error) so search terms never reach logs.
		var urlErr *url.Error
		if errors.As(err, &urlErr) {
			err = urlErr.Err
		}
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	defer response.Body.Close()
	switch {
	case response.StatusCode == http.StatusTooManyRequests || response.StatusCode == http.StatusServiceUnavailable:
		return fmt.Errorf("%w: status %d", ErrUnavailable, response.StatusCode)
	case response.StatusCode < 200 || response.StatusCode > 299:
		return fmt.Errorf("%w: status %d", ErrUpstream, response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxResponseBytes+1))
	if err != nil {
		return fmt.Errorf("%w: read body: %v", ErrUpstream, err)
	}
	if len(body) > maxResponseBytes {
		return fmt.Errorf("%w: response exceeds %d bytes", ErrUpstream, maxResponseBytes)
	}
	if err := json.Unmarshal(body, target); err != nil {
		return fmt.Errorf("%w: decode: %v", ErrUpstream, err)
	}
	return nil
}

// rateLimiter is a token bucket guarding a directory's request budget.
type rateLimiter struct {
	mu       sync.Mutex
	capacity float64
	tokens   float64
	perToken time.Duration
	last     time.Time
	now      func() time.Time
}

func newRateLimiter(perMinute int, now func() time.Time) *rateLimiter {
	return &rateLimiter{
		capacity: float64(perMinute), tokens: float64(perMinute),
		perToken: time.Minute / time.Duration(perMinute), last: now(), now: now,
	}
}

// allow takes one token if available.
func (l *rateLimiter) allow() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	current := l.now()
	if elapsed := current.Sub(l.last); elapsed > 0 {
		l.tokens = min(l.capacity, l.tokens+float64(elapsed)/float64(l.perToken))
		l.last = current
	}
	if l.tokens < 1 {
		return false
	}
	l.tokens--
	return true
}
