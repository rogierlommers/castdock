package syndication

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
)

const (
	chapterPollInterval  = time.Minute
	chapterBatchSize     = 20
	maxChapterAttempts   = 3
	maxRequestedChapters = 256
)

// chapterRetryDelays is the wait after each failed attempt but the last.
var chapterRetryDelays = [maxChapterAttempts - 1]time.Duration{15 * time.Minute, 2 * time.Hour}

type ChapterRepository interface {
	ChapterTarget(context.Context, int64) (podcast.ChapterTarget, error)
	PendingChapterTargets(context.Context, time.Time, int) ([]podcast.ChapterTarget, error)
	SaveEpisodeChapters(context.Context, podcast.ChapterTarget, podcast.ChapterSource, []podcast.Chapter) (bool, error)
	MarkChapterLookupFailed(context.Context, podcast.ChapterTarget, error, *time.Time) error
}

type chapterFetcher interface {
	FetchChapters(context.Context, podcast.ChapterTarget) (podcast.ChapterSource, []podcast.Chapter, error)
}

// ChapterService resolves episode chapters as application-owned background
// work. Inbox and queued episodes are looked up as they appear; other
// episodes only when a client asks for their chapters. Lookups run one at a
// time, and failures are retried with backoff before the episode is marked
// failed.
type ChapterService struct {
	appContext context.Context
	repository ChapterRepository
	fetcher    chapterFetcher
	logger     *slog.Logger
	now        func() time.Time

	wake      chan struct{}
	mu        sync.Mutex
	requested map[int64]struct{}
	started   bool
	done      chan struct{}
}

func NewChapterService(appContext context.Context, repository ChapterRepository, fetcher chapterFetcher, logger *slog.Logger) *ChapterService {
	if appContext == nil {
		appContext = context.Background()
	}
	return &ChapterService{
		appContext: appContext, repository: repository, fetcher: fetcher, logger: logger, now: time.Now,
		wake: make(chan struct{}, 1), requested: map[int64]struct{}{}, done: make(chan struct{}),
	}
}

// Start runs the lookup loop until the application context is canceled.
func (s *ChapterService) Start() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.started {
		return
	}
	s.started = true
	go s.run()
}

// Wait blocks until a started loop has stopped; call it after canceling the
// application context.
func (s *ChapterService) Wait() {
	s.mu.Lock()
	started := s.started
	s.mu.Unlock()
	if started {
		<-s.done
	}
}

// Request asks for a lookup of one episode's chapters, whatever its state.
// It never blocks; the episode is skipped if its lookup is not due.
func (s *ChapterService) Request(episodeID int64) {
	s.mu.Lock()
	if len(s.requested) < maxRequestedChapters {
		s.requested[episodeID] = struct{}{}
	}
	s.mu.Unlock()
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *ChapterService) run() {
	defer close(s.done)
	ticker := time.NewTicker(chapterPollInterval)
	defer ticker.Stop()
	for {
		s.drain(s.appContext)
		select {
		case <-s.appContext.Done():
			return
		case <-s.wake:
		case <-ticker.C:
		}
	}
}

// drain looks up requested episodes, then due inbox and queued episodes,
// until nothing new is due. Each episode is attempted at most once per drain.
func (s *ChapterService) drain(ctx context.Context) {
	seen := map[int64]bool{}
	for ctx.Err() == nil {
		targets, err := s.nextTargets(ctx, seen)
		if err != nil {
			if !errors.Is(err, context.Canceled) {
				s.logger.Warn("chapter lookup queue failed", "error", err)
			}
			return
		}
		if len(targets) == 0 {
			return
		}
		for _, target := range targets {
			if ctx.Err() != nil {
				return
			}
			seen[target.EpisodeID] = true
			if !s.lookup(ctx, target) {
				return
			}
		}
	}
}

func (s *ChapterService) nextTargets(ctx context.Context, seen map[int64]bool) ([]podcast.ChapterTarget, error) {
	s.mu.Lock()
	requested := make([]int64, 0, len(s.requested))
	for id := range s.requested {
		requested = append(requested, id)
	}
	clear(s.requested)
	s.mu.Unlock()

	now := s.now()
	var targets []podcast.ChapterTarget
	for _, id := range requested {
		if seen[id] {
			continue
		}
		target, err := s.repository.ChapterTarget(ctx, id)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			continue // deleted or unreadable; a later request retries
		}
		if target.LookupDue(now) {
			targets = append(targets, target)
		}
	}
	if len(targets) > 0 {
		return targets, nil
	}
	pending, err := s.repository.PendingChapterTargets(ctx, now, chapterBatchSize)
	if err != nil {
		return nil, err
	}
	for _, target := range pending {
		if !seen[target.EpisodeID] {
			targets = append(targets, target)
		}
	}
	return targets, nil
}

// lookup resolves one episode and reports whether the drain may continue.
func (s *ChapterService) lookup(ctx context.Context, target podcast.ChapterTarget) bool {
	started := time.Now()
	source, chapters, err := s.fetcher.FetchChapters(ctx, target)
	if err != nil {
		if ctx.Err() != nil {
			return false // canceled lookups are not failures
		}
		var retryAt *time.Time
		if target.Attempts < len(chapterRetryDelays) {
			retry := s.now().Add(chapterRetryDelays[target.Attempts])
			retryAt = &retry
		}
		if markErr := s.repository.MarkChapterLookupFailed(ctx, target, err, retryAt); markErr != nil {
			s.logger.Warn("failed to record chapter lookup error", "episode_id", target.EpisodeID, "error", markErr)
			return false
		}
		level := slog.LevelDebug
		if retryAt == nil {
			level = slog.LevelWarn
		}
		s.logger.Log(ctx, level, "chapter lookup failed", "episode_id", target.EpisodeID,
			"attempt", target.Attempts+1, "will_retry", retryAt != nil, "duration", time.Since(started), "error", err)
		return true
	}
	stored, err := s.repository.SaveEpisodeChapters(ctx, target, source, chapters)
	if err != nil {
		if ctx.Err() == nil {
			s.logger.Warn("failed to store chapters", "episode_id", target.EpisodeID, "error", err)
		}
		return false
	}
	s.logger.Debug("chapter lookup complete", "episode_id", target.EpisodeID, "source", string(source),
		"chapter_count", len(chapters), "stored", stored, "duration", time.Since(started))
	return true
}
