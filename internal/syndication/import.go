package syndication

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
)

var (
	ErrImportInProgress = errors.New("an OPML import is already in progress")
	ErrShuttingDown     = errors.New("the feed service is shutting down")
)

type ImportState string

const (
	ImportRunning   ImportState = "running"
	ImportCompleted ImportState = "completed"
	ImportCanceled  ImportState = "canceled"
)

// maxImportFailures bounds the failure details kept in memory and returned to
// clients; the counts stay exact.
const maxImportFailures = 50

type ImportFailure struct {
	URL     string
	Message string
}

// ImportProgress describes one OPML import. Total counts the feed URLs in the
// document and Processed counts the URLs whose outcome is known: skipped and
// failed subscriptions immediately, new subscriptions once their first fetch
// has finished. Imported counts new subscriptions, including ones whose first
// fetch later failed.
type ImportProgress struct {
	ID              string
	State           ImportState
	Total           int
	Processed       int
	Imported        int
	Skipped         int
	Refreshed       int
	Failed          int
	Canceled        int
	Failures        []ImportFailure
	FailuresOmitted int
	StartedAt       time.Time
	FinishedAt      *time.Time
}

func (p *ImportProgress) recordFailure(rawURL string, err error) {
	p.Failed++
	if len(p.Failures) < maxImportFailures {
		p.Failures = append(p.Failures, ImportFailure{URL: rawURL, Message: err.Error()})
		return
	}
	p.FailuresOmitted++
}

func (p ImportProgress) clone() ImportProgress {
	p.Failures = append([]ImportFailure(nil), p.Failures...)
	if p.FinishedAt != nil {
		finished := *p.FinishedAt
		p.FinishedAt = &finished
	}
	return p
}

// StartImport subscribes to the given normalized feed URLs and returns once
// the subscriptions are stored. The first fetch of each new subscription then
// runs in the background under the application context, so it outlives the
// upload request and stops at shutdown. Only one import runs at a time.
func (s *Service) StartImport(urls []string) (ImportProgress, error) {
	if s.appContext.Err() != nil {
		return ImportProgress{}, ErrShuttingDown
	}
	if !s.importMu.TryLock() {
		return ImportProgress{}, ErrImportInProgress
	}
	progress := ImportProgress{ID: newImportID(), State: ImportRunning, Total: len(urls), StartedAt: time.Now().UTC()}
	feeds := make([]podcast.Feed, 0, len(urls))
	for _, rawURL := range urls {
		feed, created, err := s.repository.AddFeed(s.appContext, rawURL)
		switch {
		case errors.Is(err, context.Canceled):
			// Counted as canceled when the job finishes.
		case err != nil:
			progress.Processed++
			progress.recordFailure(rawURL, err)
		case !created:
			progress.Processed++
			progress.Skipped++
		default:
			progress.Imported++
			feeds = append(feeds, feed)
		}
	}
	s.setImport(progress)
	s.logger.Info("OPML import started", "import_id", progress.ID, "feeds", progress.Total, "new", progress.Imported, "skipped", progress.Skipped, "failed", progress.Failed)

	go func() {
		defer s.importMu.Unlock()
		s.run(s.appContext, feeds, func(feed podcast.Feed, err error) {
			s.updateImport(func(p *ImportProgress) {
				switch {
				case errors.Is(err, context.Canceled):
					return
				case err != nil:
					p.recordFailure(feed.URL, err)
				default:
					p.Refreshed++
				}
				p.Processed++
			})
		})
		s.updateImport(func(p *ImportProgress) {
			finished := time.Now().UTC()
			p.FinishedAt = &finished
			p.State = ImportCompleted
			if remaining := p.Total - p.Processed; remaining > 0 {
				p.State = ImportCanceled
				p.Canceled = remaining
				p.Processed = p.Total
			}
		})
		final, _ := s.ImportStatus()
		s.logger.Info("OPML import complete",
			"import_id", final.ID,
			"state", final.State,
			"new", final.Imported,
			"skipped", final.Skipped,
			"refreshed", final.Refreshed,
			"failed", final.Failed,
			"canceled", final.Canceled,
			"duration", final.FinishedAt.Sub(final.StartedAt),
		)
	}()
	return progress.clone(), nil
}

// ImportStatus returns the running or most recent import since startup.
func (s *Service) ImportStatus() (ImportProgress, bool) {
	s.importStateMu.Lock()
	defer s.importStateMu.Unlock()
	if s.lastImport == nil {
		return ImportProgress{}, false
	}
	return s.lastImport.clone(), true
}

func (s *Service) setImport(progress ImportProgress) {
	s.importStateMu.Lock()
	defer s.importStateMu.Unlock()
	s.lastImport = &progress
}

func (s *Service) updateImport(update func(*ImportProgress)) {
	s.importStateMu.Lock()
	defer s.importStateMu.Unlock()
	update(s.lastImport)
}

func newImportID() string {
	var value [8]byte
	_, _ = rand.Read(value[:])
	return hex.EncodeToString(value[:])
}
