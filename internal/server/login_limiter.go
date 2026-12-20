package server

import (
	"sync"
	"time"
)

// Failed logins are limited per remote address: loginFailureBurst attempts at
// once, then one more every loginFailureInterval. A reverse proxy presents
// every client under its own address, so there the allowance is shared, which
// still bounds password guessing; forwarded-for headers are caller-supplied
// and are not trusted to tell clients apart.
const (
	loginFailureBurst        = 10
	loginFailureInterval     = 6 * time.Second
	loginLimiterMaxAddresses = 4096
)

type loginLimiter struct {
	mu       sync.Mutex
	now      func() time.Time
	attempts map[string]loginAttempts
}

// loginAttempts is how many recent attempts still count against an address;
// the count drains by one every loginFailureInterval.
type loginAttempts struct {
	count   float64
	updated time.Time
}

func newLoginLimiter() *loginLimiter {
	return &loginLimiter{now: time.Now, attempts: make(map[string]loginAttempts)}
}

// admit counts a login attempt against the address and returns zero, or
// returns how long the address must wait when its allowance is spent. Counting
// before the credentials are checked keeps parallel attempts within the
// allowance; a successful login gives it back through succeeded.
func (l *loginLimiter) admit(address string) time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	key := l.key(address, now)
	count := l.drained(l.attempts[key], now)
	if count > loginFailureBurst-1 {
		l.attempts[key] = loginAttempts{count: count, updated: now}
		return time.Duration((count - (loginFailureBurst - 1)) * float64(loginFailureInterval))
	}
	l.attempts[key] = loginAttempts{count: count + 1, updated: now}
	return 0
}

func (l *loginLimiter) succeeded(address string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.attempts, address)
}

func (l *loginLimiter) drained(attempts loginAttempts, now time.Time) float64 {
	count := attempts.count - float64(now.Sub(attempts.updated))/float64(loginFailureInterval)
	if count < 0 {
		return 0
	}
	return count
}

// key is the address itself, or one shared entry once the table is full of
// addresses that still have attempts counted, so the table cannot grow without
// bound and further addresses are limited together.
func (l *loginLimiter) key(address string, now time.Time) string {
	if _, tracked := l.attempts[address]; tracked || len(l.attempts) < loginLimiterMaxAddresses {
		return address
	}
	for tracked, attempts := range l.attempts {
		if l.drained(attempts, now) == 0 {
			delete(l.attempts, tracked)
		}
	}
	if len(l.attempts) < loginLimiterMaxAddresses {
		return address
	}
	return ""
}
