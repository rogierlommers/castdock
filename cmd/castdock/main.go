package main

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/rlommers/castdock/internal/auth"
	"github.com/rlommers/castdock/internal/config"
	"github.com/rlommers/castdock/internal/discovery"
	"github.com/rlommers/castdock/internal/server"
	"github.com/rlommers/castdock/internal/storage"
	"github.com/rlommers/castdock/internal/syndication"
	"github.com/rlommers/castdock/internal/traffic"
)

func main() {
	if err := run(); err != nil {
		slog.Error("castdock stopped", "error", err)
		os.Exit(1)
	}
}

func run() error {
	startedAt := time.Now()
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	logger := newLogger(os.Stdout, cfg.LogLevel)
	slog.SetDefault(logger)

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	store, err := storage.Open(ctx, cfg.DatabasePath, logger)
	if err != nil {
		return err
	}
	defer store.Close()

	meter := traffic.NewMeter(store, logger)
	meterCtx, stopMeter := context.WithCancel(context.Background())
	defer stopMeter()
	meter.Start(meterCtx)
	// stopTraffic runs after other background work settles, so its last
	// requests are counted before the final flush.
	stopTraffic := func() {
		stopMeter()
		meter.Wait()
	}

	fetcher := syndication.NewFetcher(cfg.HTTPTimeout, cfg.MaxFeedBytes, cfg.AllowPrivateFeeds)
	fetcher.WrapTransports(syndication.TransportWrappers{
		Feed:    traffic.Wrapper(meter, "Feed refresh"),
		Preview: traffic.Wrapper(meter, "Podcast preview"),
		Media:   traffic.Wrapper(meter, "Chapters and ID3"),
	})
	feedService := syndication.NewService(ctx, store, fetcher, logger, cfg.RefreshConcurrency)
	chapterService := syndication.NewChapterService(ctx, store, fetcher, logger)
	authentication := auth.New("", "", cfg.SessionTTL)
	if cfg.AuthenticationEnabled() {
		authentication, err = auth.NewPersistent(cfg.AuthUsername, cfg.AuthPassword, cfg.SessionSecret, cfg.SessionTTL, store)
		if err != nil {
			return err
		}
	} else if err := store.ClearSessions(ctx); err != nil {
		return err
	}
	var directory discovery.Provider
	switch cfg.DiscoveryProvider {
	case config.DiscoveryPodcastIndex:
		podcastIndex := discovery.NewPodcastIndex(cfg.PodcastIndexKey, cfg.PodcastIndexSecret)
		podcastIndex.WrapTransport(traffic.Wrapper(meter, "Directory lookup"))
		directory = podcastIndex
	case config.DiscoveryApple:
		apple := discovery.NewApple()
		apple.WrapTransport(traffic.Wrapper(meter, "Directory lookup"))
		directory = apple
	}
	discoveryService := discovery.NewService(directory, store, discovery.Options{Logger: logger, Previewer: fetcher, Saved: store})
	webServer, err := server.New(store, feedService, logger, server.Options{
		MaxOPMLBytes:   cfg.MaxOPMLBytes,
		MaxOPMLFeeds:   cfg.MaxOPMLFeeds,
		AccessLog:      cfg.AccessLogEnabled,
		Authentication: authentication,
		Chapters:       chapterService,
		Discovery:      discoveryService,
		Traffic:        meter,
		CheckHost:      cfg.HostCheckEnabled(),
		AllowedHosts:   cfg.AllowedHosts,
		SystemConfig: server.SystemConfiguration{
			StartedAt:             startedAt,
			ListenAddress:         cfg.ListenAddr,
			DatabasePath:          cfg.DatabasePath,
			RefreshInterval:       cfg.RefreshInterval,
			RefreshConcurrency:    cfg.RefreshConcurrency,
			HTTPTimeout:           cfg.HTTPTimeout,
			MaxFeedBytes:          cfg.MaxFeedBytes,
			MaxOPMLBytes:          cfg.MaxOPMLBytes,
			MaxOPMLFeeds:          cfg.MaxOPMLFeeds,
			AllowPrivateFeeds:     cfg.AllowPrivateFeeds,
			LogLevel:              cfg.LogLevel.String(),
			AccessLogEnabled:      cfg.AccessLogEnabled,
			AuthenticationEnabled: cfg.AuthenticationEnabled(),
			SessionTTL:            cfg.SessionTTL,
			DiscoveryProvider:     discoveryService.Info().Provider,
			HostCheckEnabled:      cfg.HostCheckEnabled(),
			AllowedHosts:          cfg.AllowedHosts,
		},
	})
	if err != nil {
		return err
	}

	if cfg.HostCheckEnabled() {
		logger.Info("Host check enabled: requests must use an IP address, a local name, or a host in CASTDOCK_ALLOWED_HOSTS", "allowed_hosts", strings.Join(cfg.AllowedHosts, ","))
	}

	httpServer := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           webServer.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      2 * time.Minute,
		IdleTimeout:       2 * time.Minute,
	}
	httpServer.RegisterOnShutdown(webServer.CloseStreams)
	serverErrors := make(chan error, 1)
	go func() {
		logger.Info("CastDock listening", "address", cfg.ListenAddr)
		serverErrors <- httpServer.ListenAndServe()
	}()
	chapterService.Start()
	if cfg.RefreshInterval > 0 {
		go scheduleRefresh(ctx, logger, feedService, cfg.RefreshInterval)
	}

	select {
	case <-ctx.Done():
		shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer shutdownCancel()
		shutdownErr := httpServer.Shutdown(shutdownCtx)
		feedService.WaitForRefreshes()
		chapterService.Wait()
		stopTraffic()
		return shutdownErr
	case err := <-serverErrors:
		cancel()
		feedService.WaitForRefreshes()
		chapterService.Wait()
		stopTraffic()
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}
}

func newLogger(output io.Writer, level slog.Level) *slog.Logger {
	return slog.New(slog.NewTextHandler(output, &slog.HandlerOptions{
		Level: level,
		ReplaceAttr: func(_ []string, attribute slog.Attr) slog.Attr {
			if attribute.Key == slog.TimeKey {
				attribute.Value = slog.StringValue(attribute.Value.Time().Format("2006-01-02 15:04:05"))
			}
			return attribute
		},
	}))
}

func scheduleRefresh(ctx context.Context, logger *slog.Logger, service *syndication.Service, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			result := service.RefreshAll(ctx)
			if result.Busy {
				logger.Info("scheduled refresh skipped; library refresh already running")
				continue
			}
			logger.Info("scheduled refresh complete", "refreshed", result.Refreshed, "failed", result.Failed, "canceled", result.Canceled)
		}
	}
}
