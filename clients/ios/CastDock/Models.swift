import Foundation

struct ServerConfiguration: Codable, Equatable {
    var serverURL: URL
    var username: String
    var password: String

    static func make(url input: String, username: String, password: String) throws -> ServerConfiguration {
        var value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if !value.contains("://") { value = "http://" + value }
        guard var components = URLComponents(string: value),
              let scheme = components.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              components.host != nil else {
            throw APIError.invalidServerURL
        }
        components.path = components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard components.path.isEmpty, let url = components.url else { throw APIError.invalidServerURL }
        return ServerConfiguration(serverURL: url, username: username, password: password)
    }

    var displayHostname: String {
        guard let host = serverURL.host else { return serverURL.absoluteString }
        guard let port = serverURL.port else { return host }
        let displayHost = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
        return "\(displayHost):\(port)"
    }
}

struct HomeResponse: Decodable {
    let inbox: [Episode]
    let upNext: [Episode]
}

struct Feed: Decodable, Identifiable, Equatable, Sendable {
    let id: Int64
    let url: String
    let title: String
    let description: String
    let siteUrl: String?
    let imageUrl: String?
    let episodeCount: Int
    let lastError: String?
    let lastSuccess: String?
    let lastEpisodePublished: String?

    /// The title, or the feed host while a new subscription has not been fetched yet.
    var displayTitle: String {
        if !title.isEmpty { return title }
        return URL(string: url)?.host ?? url
    }
    var hasBeenFetched: Bool { lastSuccess != nil }
    var latestEpisodeDate: Date? { APIDate.parse(lastEpisodePublished) }

    var imageURL: URL? { imageUrl.flatMap(URL.init(string:)) }
    var siteURL: URL? {
        guard let url = siteUrl.flatMap(URL.init(string:)),
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return nil }
        return url
    }
}

struct FeedDetail: Decodable {
    let feed: Feed
    let items: [Episode]
    let page: Int
    let hasPrevious: Bool
    let hasNext: Bool
}

struct Episode: Decodable, Identifiable, Equatable, Sendable {
    let id: Int64
    let feedId: Int64
    let podcastTitle: String
    let title: String
    let description: String
    let descriptionHtml: String?
    let publishedAt: String?
    let durationSeconds: Int
    let enclosureUrl: String
    let enclosureType: String
    let imageUrl: String?
    let state: EpisodeState
    let queuePosition: Int?
    let positionSeconds: Double
    let playedDuration: Double
    let completed: Bool
    let playbackUpdatedAt: String?
    let playbackSpeed: Double

    var enclosureURL: URL? { URL(string: enclosureUrl) }
    var publishedDate: Date? {
        APIDate.parse(publishedAt)
    }
    var playbackUpdatedDate: Date? { APIDate.parse(playbackUpdatedAt) }
    var imageURL: URL? { imageUrl.flatMap(URL.init(string:)) }
    /// "12 Dec 2026 · 48 min", omitting whichever part is unknown.
    var metadataText: String? {
        var parts: [String] = []
        if let publishedDate { parts.append(publishedDate.formatted(date: .abbreviated, time: .omitted)) }
        if durationSeconds > 0 {
            let style: Duration.UnitsFormatStyle = .units(allowed: [.hours, .minutes], width: .abbreviated)
            parts.append(Duration.seconds(max(durationSeconds, 60)).formatted(style))
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
    var playTimeLeft: String? {
        PlayTimeFormatter.timeLeft(
            duration: Double(durationSeconds),
            position: positionSeconds,
            playbackRate: playbackSpeed,
            completed: completed
        )
    }
}

/// One chapter as the server stores it, in playback order.
struct Chapter: Decodable, Equatable, Sendable {
    let startSeconds: Double
    let endSeconds: Double?
    let title: String
    let url: String?
    let imageUrl: String?
    /// Marks a position, such as an advertisement, that belongs outside a table of contents.
    let hidden: Bool

    /// The publisher link, accepted only as http(s) even though the server already checks it.
    var linkURL: URL? {
        guard let url = url.flatMap(URL.init(string:)),
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              url.host != nil else { return nil }
        return url
    }
}

/// `GET /api/episodes/{id}/chapters`. The server looks chapters up in the background;
/// `pending` means asking again shortly may return them.
struct EpisodeChapters: Decodable, Equatable, Sendable {
    let status: String
    let source: String?
    let chapters: [Chapter]

    var isPending: Bool { status == "pending" }
    /// Chapters meant for a table of contents.
    var listed: [Chapter] { chapters.filter { !$0.hidden && $0.startSeconds.isFinite } }
}

/// Chapter navigation shared by the Now Playing controls and the chapter list.
enum ChapterNavigation {
    /// A start this close ahead of the playhead counts as reached, so seeking onto a chapter selects it.
    static let startTolerance: Double = 0.5
    /// Previous restarts the current chapter once more than this has played.
    static let restartThreshold: Double = 3

    /// The chapter playing at `time`, or nil before the first chapter.
    static func currentIndex(in chapters: [Chapter], at time: Double) -> Int? {
        chapters.lastIndex { $0.startSeconds <= time + startTolerance }
    }

    static func previousStart(in chapters: [Chapter], at time: Double) -> Double? {
        guard !chapters.isEmpty else { return nil }
        guard let index = currentIndex(in: chapters, at: time) else { return 0 }
        let current = chapters[index]
        if index == 0 || time - current.startSeconds > restartThreshold { return current.startSeconds }
        return chapters[index - 1].startSeconds
    }

    static func nextStart(in chapters: [Chapter], at time: Double) -> Double? {
        let next = (currentIndex(in: chapters, at: time) ?? -1) + 1
        return chapters.indices.contains(next) ? chapters[next].startSeconds : nil
    }
}

enum PlayTimeFormatter {
    static func timeLeft(duration: Double, position: Double, playbackRate: Double, completed: Bool = false) -> String? {
        guard !completed,
              duration.isFinite, duration > 0,
              position.isFinite, position >= 0,
              playbackRate.isFinite, (0.5...3).contains(playbackRate) else { return nil }

        let totalMinutes = Int(ceil(max(0, duration - position) / playbackRate / 60))
        guard totalMinutes >= 60 else {
            return "\(totalMinutes) \(totalMinutes == 1 ? "minute" : "minutes")"
        }

        let hours = totalMinutes / 60
        let minutes = totalMinutes % 60
        let hoursText = "\(hours) \(hours == 1 ? "hour" : "hours")"
        guard minutes > 0 else { return hoursText }
        return "\(hoursText) \(minutes) \(minutes == 1 ? "minute" : "minutes")"
    }
}

enum EpisodeState: String, Decodable, Sendable {
    case inbox
    case queued
    case archived
}

struct PlaybackUpdate: Encodable {
    let position: Double
    let duration: Double
    let completed: Bool
    let playing: Bool
    let clientUpdatedAt: String
}

struct PlaybackUpdateResponse: Decodable {
    let nextEpisodeUrl: String?
}

struct QueueReorder: Encodable {
    let episodeId: Int64
    let targetPosition: Int
}

struct EpisodePage: Decodable {
    let items: [Episode]
    let page: Int
    let hasPrevious: Bool
    let hasNext: Bool
}

struct PlayHistory: Decodable {
    let items: [Episode]
}

struct FeedList: Decodable {
    let items: [Feed]
}

struct SubscribeResult: Decodable {
    enum Outcome: String, Decodable {
        case created
        case existing
        case createdWithRefreshError = "created_with_refresh_error"
    }

    let outcome: Outcome
    let feed: Feed
    let refreshError: String?
}

struct RefreshStarted: Decodable {
    let started: Bool
}

struct OPMLImportStatus: Decodable {
    let job: OPMLImport?
}

struct OPMLImport: Decodable, Equatable {
    enum State: String, Decodable {
        case running
        case completed
        case canceled
    }

    struct Failure: Decodable, Equatable, Hashable {
        let url: String
        let message: String
    }

    let id: String
    let state: State
    let total: Int
    let processed: Int
    let imported: Int
    let skipped: Int
    let refreshed: Int
    let failed: Int
    let canceled: Int
    let failures: [Failure]
    let failuresOmitted: Int
}

struct SystemInfo: Decodable {
    struct Runtime: Decodable {
        let applicationVersion: String
        let goVersion: String
        let startedAt: String
        let uptime: String
    }

    struct Statistics: Decodable {
        let feedCount: Int
        let episodeCount: Int
        let inboxCount: Int
        let queuedCount: Int
        let archivedCount: Int
        let completedCount: Int
        let inProgressCount: Int
        let databaseBytes: Int64
        let latestFeedScan: String?
    }

    struct NetworkEvent: Decodable, Hashable {
        let occurredAt: String
        let client: String
        let description: String
        let method: String
        let path: String
        let status: Int
    }

    struct Configuration: Decodable {
        let listenAddress: String
        let databasePath: String
        let refreshInterval: String
        let refreshConcurrency: Int
        let httpTimeout: String
        let maxFeedBytes: Int64
        let maxOPMLBytes: Int64
        let maxOPMLFeeds: Int
        let allowPrivateFeeds: Bool
        let logLevel: String
        let accessLogEnabled: Bool
        let authenticationEnabled: Bool
        let sessionTTL: String
    }

    let runtime: Runtime
    let statistics: Statistics
    let networkEvents: [NetworkEvent]
    let configuration: Configuration
}

enum APIDate {
    static func parse(_ value: String?) -> Date? {
        guard let value else { return nil }
        return (try? Date(value, strategy: .iso8601))
            ?? (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(value))
    }
}

// MARK: Discovery

/// Which podcast directory the server uses, and which filters it honors.
struct DiscoveryInfo: Decodable, Equatable {
    struct Capabilities: Decodable, Equatable {
        let search: Bool
        let trending: Bool
        let categories: Bool
        let countryFilter: Bool
        let languageFilter: Bool
    }

    let enabled: Bool
    let provider: String?
    let capabilities: Capabilities
}

/// An untrusted directory suggestion: plain text and server-validated HTTP(S) URLs.
struct DirectoryPodcast: Decodable, Identifiable, Equatable {
    let title: String
    let author: String
    let feedUrl: String
    let artworkUrl: String?
    let description: String
    let language: String?
    let categories: [String]
    let episodeCount: Int?
    let lastUpdated: String?
    let subscribed: Bool

    var id: String { feedUrl }
    var displayTitle: String { title.isEmpty ? (URL(string: feedUrl)?.host() ?? feedUrl) : title }
    var artworkURL: URL? { DirectoryPodcast.safeURL(artworkUrl) }
    var lastUpdatedDate: Date? { APIDate.parse(lastUpdated) }

    /// "42 episodes · latest 3 days ago", or nil when the directory has neither.
    var factsText: String? { DirectoryPodcast.facts(episodeCount: episodeCount, latest: lastUpdatedDate) }

    static func facts(episodeCount: Int?, latest: Date?, now: Date = .now) -> String? {
        var parts: [String] = []
        if let episodeCount, episodeCount > 0 { parts.append("\(episodeCount) \(episodeCount == 1 ? "episode" : "episodes")") }
        if let latest { parts.append("latest \(latest.formatted(.relative(presentation: .named)))") }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// Only absolute HTTP(S) URLs from the directory are ever loaded or opened.
    static func safeURL(_ value: String?) -> URL? {
        guard let value, let url = URL(string: value), let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http", url.host() != nil else { return nil }
        return url
    }
}

struct DirectoryPodcastList: Decodable {
    let items: [DirectoryPodcast]
}

/// A summary read from a show's own feed for the details sheet. Nothing is stored server-side.
struct DirectoryPreview: Decodable, Equatable {
    struct Episode: Decodable, Equatable {
        let title: String
        let publishedAt: String?
        let durationSeconds: Int?

        var detailText: String {
            var parts: [String] = []
            if let date = APIDate.parse(publishedAt) { parts.append(date.formatted(date: .abbreviated, time: .omitted)) }
            if let durationSeconds, durationSeconds > 0 {
                parts.append(Duration.seconds(max(durationSeconds, 60)).formatted(.units(allowed: [.hours, .minutes], width: .abbreviated)))
            }
            return parts.joined(separator: " · ")
        }
    }

    let title: String
    let description: String
    let siteUrl: String?
    let episodeCount: Int
    let lastPublished: String?
    let latestEpisodes: [Episode]
    let subscribed: Bool

    var siteURL: URL? { DirectoryPodcast.safeURL(siteUrl) }
    var lastPublishedDate: Date? { APIDate.parse(lastPublished) }
}
