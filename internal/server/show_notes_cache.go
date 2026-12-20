package server

import (
	"crypto/sha256"
	"sync"

	contenthtml "github.com/rlommers/castdock/internal/content"
)

// showNotesCacheBytes bounds the sanitized show notes kept in memory.
const showNotesCacheBytes = 16 << 20

// sanitizedShowNotes is the response-time sanitizer for stored show notes.
// List responses such as GET /api/home carry every episode's notes, and
// sanitizing is by far their largest cost, so results are remembered by a
// hash of the stored markup. Every response still gets sanitizer output;
// only repeating the work for unchanged markup is skipped.
var sanitizedShowNotes = newShowNotesCache(showNotesCacheBytes, contenthtml.SanitizeShowNotes)

type showNotesCache struct {
	mu       sync.Mutex
	entries  map[[sha256.Size]byte]string
	bytes    int
	maxBytes int
	sanitize func(string) string
}

func newShowNotesCache(maxBytes int, sanitize func(string) string) *showNotesCache {
	return &showNotesCache{entries: map[[sha256.Size]byte]string{}, maxBytes: maxBytes, sanitize: sanitize}
}

// showNotesEntryOverhead approximates what an entry costs beyond its text.
const showNotesEntryOverhead = sha256.Size + 16

func (c *showNotesCache) get(markup string) string {
	if markup == "" {
		return c.sanitize(markup)
	}
	key := sha256.Sum256([]byte(markup))
	c.mu.Lock()
	cached, ok := c.entries[key]
	c.mu.Unlock()
	if ok {
		return cached
	}
	sanitized := c.sanitize(markup)
	size := len(sanitized) + showNotesEntryOverhead
	if size > c.maxBytes/4 {
		// One enormous description must not push everything else out.
		return sanitized
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, ok := c.entries[key]; ok {
		return sanitized
	}
	// Which entries make room does not matter: any of them is recomputed
	// on its next use.
	for evicted, value := range c.entries {
		if c.bytes+size <= c.maxBytes {
			break
		}
		c.bytes -= len(value) + showNotesEntryOverhead
		delete(c.entries, evicted)
	}
	c.entries[key] = sanitized
	c.bytes += size
	return sanitized
}
