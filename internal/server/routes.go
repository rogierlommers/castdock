package server

import (
	"net/http"

	httpSwagger "github.com/swaggo/http-swagger/v2"
)

type routeClassification string

const (
	routeServiceOperation      routeClassification = "service-operation"
	routeOpenAPIDocument       routeClassification = "openapi-document"
	routeSwaggerImplementation routeClassification = "swagger-implementation"
	routeSPAFallback           routeClassification = "spa-fallback-and-assets"
)

type serviceRouteDescription struct {
	Pattern        string
	Classification routeClassification
	Handler        string
}

func serviceRouteDescriptions() []serviceRouteDescription {
	return []serviceRouteDescription{
		{"GET /api/session", routeServiceOperation, "apiSession"},
		{"POST /api/session", routeServiceOperation, "createAPISession"},
		{"DELETE /api/session", routeServiceOperation, "deleteAPISession"},
		{"GET /api/home", routeServiceOperation, "apiHome"},
		{"GET /api/feeds", routeServiceOperation, "apiFeeds"},
		{"POST /api/feeds", routeServiceOperation, "apiSubscribeFeed"},
		{"GET /api/feeds/{id}", routeServiceOperation, "apiFeedDetail"},
		{"DELETE /api/feeds/{id}", routeServiceOperation, "apiUnsubscribeFeed"},
		{"POST /api/feeds/refresh", routeServiceOperation, "apiRefreshAllFeeds"},
		{"POST /api/feeds/{id}/refresh", routeServiceOperation, "apiRefreshFeed"},
		{"GET /api/episodes/{id}", routeServiceOperation, "apiEpisodeDetail"},
		{"GET /api/episodes/{id}/chapters", routeServiceOperation, "apiEpisodeChapters"},
		{"GET /api/episodes/recent", routeServiceOperation, "apiRecentEpisodes"},
		{"GET /api/episodes/archive", routeServiceOperation, "apiArchivedEpisodes"},
		{"GET /api/episodes/search", routeServiceOperation, "apiSearchEpisodes"},
		{"POST /api/episodes/{id}/queue", routeServiceOperation, "apiQueueEpisode"},
		{"POST /api/episodes/{id}/archive", routeServiceOperation, "apiArchiveEpisode"},
		{"POST /api/episodes/{id}/played", routeServiceOperation, "apiMarkEpisodePlayed"},
		{"POST /api/feeds/{id}/playback-options", routeServiceOperation, "apiUpdateFeedPlaybackOptions"},
		{"POST /api/library/import", routeServiceOperation, "apiImportOPML"},
		{"GET /api/library/import", routeServiceOperation, "apiImportStatus"},
		{"GET /api/library/export.opml", routeServiceOperation, "apiExportOPML"},
		{"GET /api/discover", routeServiceOperation, "apiDiscover"},
		{"GET /api/discover/search", routeServiceOperation, "apiDiscoverSearch"},
		{"GET /api/discover/trending", routeServiceOperation, "apiDiscoverTrending"},
		{"GET /api/discover/categories", routeServiceOperation, "apiDiscoverCategories"},
		{"GET /api/discover/preview", routeServiceOperation, "apiDiscoverPreview"},
		{"GET /api/saved-podcasts", routeServiceOperation, "apiSavedPodcasts"},
		{"POST /api/saved-podcasts", routeServiceOperation, "apiSavePodcast"},
		{"DELETE /api/saved-podcasts/{id}", routeServiceOperation, "apiRemoveSavedPodcast"},
		{"GET /api/history", routeServiceOperation, "apiHistory"},
		{"GET /api/system", routeServiceOperation, "apiSystem"},
		{"GET /api/system/network-events/stream", routeServiceOperation, "apiNetworkEventsStream"},
		{"GET /api/system/traffic", routeServiceOperation, "apiSystemTraffic"},
		{"POST /api/queue/reorder", routeServiceOperation, "reorderQueue"},
		{"POST /api/episodes/{id}/playback", routeServiceOperation, "savePlayback"},
		{"GET /healthz", routeServiceOperation, "health"},
		{"GET /api/openapi.yaml", routeOpenAPIDocument, "openAPI"},
		{"GET /swagger", routeSwaggerImplementation, "swaggerRedirect"},
		{"GET /swagger/", routeSwaggerImplementation, "swagger"},
		{"GET /", routeSPAFallback, "spa"},
	}
}

func (s *Server) registerRoutes(mux *http.ServeMux, openAPI []byte, spa http.Handler) {
	handlers := map[string]http.Handler{
		"apiSession":                   http.HandlerFunc(s.apiSession),
		"createAPISession":             http.HandlerFunc(s.createAPISession),
		"deleteAPISession":             http.HandlerFunc(s.deleteAPISession),
		"apiHome":                      http.HandlerFunc(s.apiHome),
		"apiFeeds":                     http.HandlerFunc(s.apiFeeds),
		"apiSubscribeFeed":             http.HandlerFunc(s.apiSubscribeFeed),
		"apiFeedDetail":                http.HandlerFunc(s.apiFeedDetail),
		"apiUnsubscribeFeed":           http.HandlerFunc(s.apiUnsubscribeFeed),
		"apiRefreshAllFeeds":           http.HandlerFunc(s.apiRefreshAllFeeds),
		"apiRefreshFeed":               http.HandlerFunc(s.apiRefreshFeed),
		"apiEpisodeDetail":             http.HandlerFunc(s.apiEpisodeDetail),
		"apiEpisodeChapters":           http.HandlerFunc(s.apiEpisodeChapters),
		"apiRecentEpisodes":            http.HandlerFunc(s.apiRecentEpisodes),
		"apiArchivedEpisodes":          http.HandlerFunc(s.apiArchivedEpisodes),
		"apiSearchEpisodes":            http.HandlerFunc(s.apiSearchEpisodes),
		"apiQueueEpisode":              http.HandlerFunc(s.apiQueueEpisode),
		"apiArchiveEpisode":            http.HandlerFunc(s.apiArchiveEpisode),
		"apiMarkEpisodePlayed":         http.HandlerFunc(s.apiMarkEpisodePlayed),
		"apiUpdateFeedPlaybackOptions": http.HandlerFunc(s.apiUpdateFeedPlaybackOptions),
		"apiImportOPML":                http.HandlerFunc(s.apiImportOPML),
		"apiImportStatus":              http.HandlerFunc(s.apiImportStatus),
		"apiExportOPML":                http.HandlerFunc(s.apiExportOPML),
		"apiDiscover":                  http.HandlerFunc(s.apiDiscover),
		"apiDiscoverSearch":            http.HandlerFunc(s.apiDiscoverSearch),
		"apiDiscoverTrending":          http.HandlerFunc(s.apiDiscoverTrending),
		"apiDiscoverCategories":        http.HandlerFunc(s.apiDiscoverCategories),
		"apiDiscoverPreview":           http.HandlerFunc(s.apiDiscoverPreview),
		"apiSavedPodcasts":             http.HandlerFunc(s.apiSavedPodcasts),
		"apiSavePodcast":               http.HandlerFunc(s.apiSavePodcast),
		"apiRemoveSavedPodcast":        http.HandlerFunc(s.apiRemoveSavedPodcast),
		"apiHistory":                   http.HandlerFunc(s.apiHistory),
		"apiSystem":                    http.HandlerFunc(s.apiSystem),
		"apiNetworkEventsStream":       http.HandlerFunc(s.apiNetworkEventsStream),
		"apiSystemTraffic":             http.HandlerFunc(s.apiSystemTraffic),
		"reorderQueue":                 http.HandlerFunc(s.reorderQueue),
		"savePlayback":                 http.HandlerFunc(s.savePlayback),
		"health":                       http.HandlerFunc(s.health),
		"openAPI": http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/yaml; charset=utf-8")
			_, _ = w.Write(openAPI)
		}),
		"swaggerRedirect": http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "/swagger/index.html", http.StatusPermanentRedirect)
		}),
		"swagger": httpSwagger.Handler(httpSwagger.URL("/api/openapi.yaml")),
		"spa":     spa,
	}
	for _, route := range serviceRouteDescriptions() {
		mux.Handle(route.Pattern, handlers[route.Handler])
	}
}
