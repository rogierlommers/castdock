import Foundation

enum APIError: LocalizedError {
    case invalidServerURL
    case invalidCredentials
    case unauthorized
    case invalidResponse
    case server(Int)
    /// A server-provided, user-facing error message.
    case message(String)
    case keychain
    /// The server refused to save a show for later because the library already has it.
    case alreadySubscribed

    var errorDescription: String? {
        switch self {
        case .invalidServerURL: "Enter a valid HTTP or HTTPS CastDock URL."
        case .invalidCredentials: "The username or password is incorrect."
        case .unauthorized: "CastDock requires authentication."
        case .invalidResponse: "CastDock returned an invalid response."
        case .server(let status): "CastDock returned HTTP \(status)."
        case .message(let message): message
        case .keychain: "The connection could not be stored securely."
        case .alreadySubscribed: "This podcast is already in your library."
        }
    }
}

actor APIClient {
    /// Names this app in `X-CastDock-Client`: it marks writes as native and labels the app in the
    /// server's network events and traffic statistics.
    static let clientName: String = {
        #if os(macOS)
        "macos"
        #else
        "ios"
        #endif
    }()

    /// The platform as shown to the user, such as in the System screen's app version.
    static let platformName = clientName == "macos" ? "macOS" : "iOS"

    private let configuration: ServerConfiguration
    private let session: URLSession
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()
    private var reauthenticationTask: Task<Void, Error>?

    init(configuration: ServerConfiguration, session: URLSession? = nil) {
        self.configuration = configuration
        if let session {
            self.session = session
        } else {
            let sessionConfiguration = URLSessionConfiguration.default
            sessionConfiguration.httpCookieStorage = .shared
            sessionConfiguration.httpShouldSetCookies = true
            sessionConfiguration.timeoutIntervalForRequest = 30
            self.session = URLSession(configuration: sessionConfiguration)
        }
        encoder.dateEncodingStrategy = .iso8601
    }

    func connect() async throws -> HomeResponse {
        try await checkHealth()
        try await login()
        return try await home()
    }

    func checkHealth() async throws {
        let (_, response) = try await request(path: "/healthz")
        guard response.statusCode == 200 else { throw APIError.server(response.statusCode) }
    }

    func login() async throws {
        let payload = ["username": configuration.username, "password": configuration.password]
        let body = try encoder.encode(payload)
        let (_, response) = try await request(path: "/api/session", method: "POST", body: body)
        if response.statusCode == 401 { throw APIError.invalidCredentials }
        guard response.statusCode == 204 else { throw APIError.server(response.statusCode) }
    }

    /// Ends this device's session on the server. Waits a few seconds at most and reports nothing:
    /// the caller forgets the server either way.
    func logout() async {
        guard let url = URL(string: "/api/session", relativeTo: configuration.serverURL) else { return }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        request.httpMethod = "DELETE"
        request.setValue(Self.clientName, forHTTPHeaderField: "X-CastDock-Client")
        _ = try? await session.data(for: request)
    }

    func home() async throws -> HomeResponse {
        let (data, response) = try await authenticatedRequest(path: "/api/home")
        guard response.statusCode == 200 else { throw APIError.server(response.statusCode) }
        return try decoder.decode(HomeResponse.self, from: data)
    }

    func episode(id: Int64) async throws -> Episode {
        let (data, response) = try await authenticatedRequest(path: "/api/episodes/\(id)")
        guard response.statusCode == 200 else { throw APIError.server(response.statusCode) }
        return try decoder.decode(Episode.self, from: data)
    }

    func chapters(episodeID: Int64) async throws -> EpisodeChapters {
        try await decoded(path: "/api/episodes/\(episodeID)/chapters")
    }

    func feed(id: Int64, page: Int = 1) async throws -> FeedDetail {
        let (data, response) = try await authenticatedRequest(path: "/api/feeds/\(id)?page=\(max(page, 1))")
        guard response.statusCode == 200 else { throw APIError.server(response.statusCode) }
        return try decoder.decode(FeedDetail.self, from: data)
    }

    /// Newest episodes first; a non-empty search keeps only episodes whose title, show notes or
    /// podcast title contain it, without changing the order.
    func recentEpisodes(search: String = "", page: Int = 1) async throws -> EpisodePage {
        var query = ["page": String(max(page, 1))]
        let search = search.trimmingCharacters(in: .whitespacesAndNewlines)
        if !search.isEmpty { query["q"] = search }
        return try await decoded(path: "/api/episodes/recent", query: query)
    }

    func searchEpisodes(_ search: String, page: Int = 1) async throws -> EpisodePage {
        try await decoded(path: "/api/episodes/search", query: ["q": search, "page": String(max(page, 1))])
    }

    func feeds() async throws -> [Feed] {
        let list: FeedList = try await decoded(path: "/api/feeds")
        return list.items
    }

    func history() async throws -> [Episode] {
        let history: PlayHistory = try await decoded(path: "/api/history")
        return history.items
    }

    func system() async throws -> SystemInfo {
        try await decoded(path: "/api/system")
    }

    func systemTraffic(range: SystemTraffic.Range) async throws -> SystemTraffic {
        try await decoded(path: "/api/system/traffic", query: ["range": range.rawValue])
    }

    /// The server's live network-event history. Each element is a complete, newest-first snapshot,
    /// sent once on connect and again whenever an event is recorded. The stream ends when the server
    /// closes the connection; cancelling the consuming task closes it early.
    nonisolated func networkEventSnapshots() -> AsyncThrowingStream<[SystemInfo.NetworkEvent], Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    try await self.streamNetworkEvents(into: continuation)
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    private func streamNetworkEvents(into continuation: AsyncThrowingStream<[SystemInfo.NetworkEvent], Error>.Continuation) async throws {
        var (bytes, response) = try await openNetworkEventStream()
        if response.statusCode == 401 {
            try await reauthenticate()
            (bytes, response) = try await openNetworkEventStream()
            if response.statusCode == 401 { throw APIError.unauthorized }
        }
        guard response.statusCode == 200 else { throw APIError.server(response.statusCode) }
        var parser = NetworkEventStreamParser()
        for try await line in bytes.lines {
            if let snapshot = try parser.consume(line) { continuation.yield(snapshot) }
        }
    }

    private func openNetworkEventStream() async throws -> (URLSession.AsyncBytes, HTTPURLResponse) {
        guard let url = URL(string: "/api/system/network-events/stream", relativeTo: configuration.serverURL) else {
            throw APIError.invalidServerURL
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue(Self.clientName, forHTTPHeaderField: "X-CastDock-Client")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        let (bytes, response) = try await session.bytes(for: request)
        guard let response = response as? HTTPURLResponse else { throw APIError.invalidResponse }
        return (bytes, response)
    }

    func subscribe(url: String) async throws -> SubscribeResult {
        let body = try encoder.encode(["url": url])
        let (data, response) = try await authenticatedRequest(path: "/api/feeds", method: "POST", body: body)
        try Self.ensure(response, data: data, accepts: [200, 201])
        return try decoder.decode(SubscribeResult.self, from: data)
    }

    // MARK: Discovery

    func discoveryInfo() async throws -> DiscoveryInfo {
        try await decoded(path: "/api/discover")
    }

    /// Searches the server's podcast directory. Empty filters are left out; the server ignores ones its directory does not honor.
    func searchDirectory(_ term: String, country: String = "", language: String = "") async throws -> [DirectoryPodcast] {
        let list: DirectoryPodcastList = try await decoded(path: "/api/discover/search", query: Self.discoveryQuery(["q": term, "country": country, "lang": language]))
        return list.items
    }

    func trendingPodcasts(country: String = "", language: String = "") async throws -> [DirectoryPodcast] {
        let list: DirectoryPodcastList = try await decoded(path: "/api/discover/trending", query: Self.discoveryQuery(["country": country, "lang": language]))
        return list.items
    }

    /// Reads a show's own feed through the server (same safety rules as subscribing; nothing is stored).
    func previewPodcast(feedURL: String) async throws -> DirectoryPreview {
        try await decoded(path: "/api/discover/preview", query: ["url": feedURL])
    }

    // MARK: Saved for later

    /// The server's saved-for-later list, most recently saved first. Returns nil when the server is
    /// from before the list existed (it answers 404), so the app can leave the feature out.
    func savedPodcasts() async throws -> [SavedPodcast]? {
        let (data, response) = try await authenticatedRequest(path: "/api/saved-podcasts")
        if response.statusCode == 404 { return nil }
        try Self.ensure(response, data: data, accepts: [200])
        return try decoder.decode(SavedPodcastList.self, from: data).items
    }

    /// Saves a directory result for later. The server stores the text and artwork sent here and
    /// fetches nothing; a show that is already saved comes back as it was stored.
    func savePodcast(_ podcast: DirectoryPodcast) async throws -> SavedPodcast {
        let body = try encoder.encode(SavePodcastRequest(
            feedUrl: podcast.feedUrl, title: podcast.title, author: podcast.author,
            artworkUrl: podcast.artworkURL?.absoluteString, description: podcast.description
        ))
        let (data, response) = try await authenticatedRequest(path: "/api/saved-podcasts", method: "POST", body: body)
        if response.statusCode == 409, Self.errorCode(in: data) == "already_subscribed" { throw APIError.alreadySubscribed }
        try Self.ensure(response, data: data, accepts: [200, 201])
        return try decoder.decode(SavedPodcast.self, from: data)
    }

    /// Takes a show off the saved list. An entry that is already gone (removed or subscribed to
    /// from another device) counts as removed.
    func removeSavedPodcast(id: Int64) async throws {
        let (data, response) = try await authenticatedRequest(path: "/api/saved-podcasts/\(id)", method: "DELETE")
        try Self.ensure(response, data: data, accepts: [204, 404])
    }

    private static func discoveryQuery(_ values: [String: String]) -> [String: String] {
        values.filter { !$0.value.isEmpty }
    }

    func refreshAllFeeds() async throws -> Bool {
        let (data, response) = try await authenticatedRequest(path: "/api/feeds/refresh", method: "POST", body: Data())
        try Self.ensure(response, data: data, accepts: [202])
        return try decoder.decode(RefreshStarted.self, from: data).started
    }

    /// Refreshes one feed now and waits for the result; a failed publisher fetch throws its message (502).
    func refreshFeed(id: Int64) async throws {
        let (data, response) = try await authenticatedRequest(path: "/api/feeds/\(id)/refresh", method: "POST", body: Data())
        try Self.ensure(response, data: data, accepts: [200])
    }

    func importStatus() async throws -> OPMLImport? {
        let status: OPMLImportStatus = try await decoded(path: "/api/library/import")
        return status.job
    }

    func importOPML(_ contents: Data, filename: String) async throws -> OPMLImport {
        let boundary = "CastDock-\(UUID().uuidString)"
        let safeName = filename.replacingOccurrences(of: "\"", with: "").replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\n", with: "")
        var body = Data()
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"opml\"; filename=\"\(safeName)\"\r\nContent-Type: text/x-opml\r\n\r\n".utf8))
        body.append(contents)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        let (data, response) = try await authenticatedRequest(
            path: "/api/library/import",
            method: "POST",
            body: body,
            contentType: "multipart/form-data; boundary=\(boundary)"
        )
        try Self.ensure(response, data: data, accepts: [202])
        return try decoder.decode(OPMLImport.self, from: data)
    }

    func exportOPML() async throws -> Data {
        let (data, response) = try await authenticatedRequest(path: "/api/library/export.opml")
        try Self.ensure(response, data: data, accepts: [200])
        return data
    }

    func queue(id: Int64) async throws { try await emptyAction(path: "/api/episodes/\(id)/queue") }
    func archive(id: Int64) async throws { try await emptyAction(path: "/api/episodes/\(id)/archive") }
    /// Marks the episode played and archived. The request carries this device's clock, which the
    /// server compares later playback saves with: a save sent just before this one can then no
    /// longer undo it, and a device whose clock runs behind can listen again at once. Servers from
    /// before the timestamp existed ignore the body.
    func markPlayed(id: Int64, at date: Date = Date()) async throws {
        let body = try encoder.encode(PlayedUpdate(date))
        let (_, response) = try await authenticatedRequest(path: "/api/episodes/\(id)/played", method: "POST", body: body)
        guard response.statusCode == 204 else { throw APIError.server(response.statusCode) }
    }

    func reorder(id: Int64, position: Int) async throws {
        let body = try encoder.encode(QueueReorder(episodeId: id, targetPosition: position))
        let (_, response) = try await authenticatedRequest(path: "/api/queue/reorder", method: "POST", body: body)
        guard response.statusCode == 204 else { throw APIError.server(response.statusCode) }
    }

    func savePlayback(episodeID: Int64, update: PlaybackUpdate) async throws -> PlaybackUpdateResponse {
        let body = try encoder.encode(update)
        let (data, response) = try await authenticatedRequest(path: "/api/episodes/\(episodeID)/playback", method: "POST", body: body)
        guard response.statusCode == 200 else { throw APIError.server(response.statusCode) }
        return try decoder.decode(PlaybackUpdateResponse.self, from: data)
    }

    func updatePlaybackSpeed(feedID: Int64, speed: Double) async throws {
        let body = try encoder.encode(["playbackSpeed": speed])
        let (_, response) = try await authenticatedRequest(path: "/api/feeds/\(feedID)/playback-options", method: "POST", body: body)
        guard response.statusCode == 204 else { throw APIError.server(response.statusCode) }
    }

    /// Deletes the subscription and every episode, playback state and chapter the server stored for it.
    func unsubscribe(feedID: Int64) async throws {
        let (data, response) = try await authenticatedRequest(path: "/api/feeds/\(feedID)", method: "DELETE")
        try Self.ensure(response, data: data, accepts: [204])
    }

    private func decoded<Value: Decodable>(path: String, query: [String: String] = [:]) async throws -> Value {
        var components = URLComponents()
        components.path = path
        if !query.isEmpty {
            components.queryItems = query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
            // URLComponents leaves "+" literal, which form decoding on the server reads as a space.
            components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        let (data, response) = try await authenticatedRequest(path: components.string ?? path)
        try Self.ensure(response, data: data, accepts: [200])
        return try decoder.decode(Value.self, from: data)
    }

    private struct ErrorBody: Decodable {
        struct Detail: Decodable {
            let message: String
            let code: String?
        }
        let error: Detail
    }

    private static func errorCode(in data: Data) -> String? {
        (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error.code
    }

    private static func ensure(_ response: HTTPURLResponse, data: Data, accepts statuses: Set<Int>) throws {
        guard !statuses.contains(response.statusCode) else { return }
        if let body = try? JSONDecoder().decode(ErrorBody.self, from: data), !body.error.message.isEmpty {
            throw APIError.message(body.error.message)
        }
        throw APIError.server(response.statusCode)
    }

    private func emptyAction(path: String) async throws {
        let (_, response) = try await authenticatedRequest(path: path, method: "POST", body: Data())
        guard response.statusCode == 204 else { throw APIError.server(response.statusCode) }
    }

    private func authenticatedRequest(
        path: String,
        method: String = "GET",
        body: Data? = nil,
        contentType: String = "application/json"
    ) async throws -> (Data, HTTPURLResponse) {
        let firstResponse = try await request(path: path, method: method, body: body, contentType: contentType)
        guard firstResponse.1.statusCode == 401 else { return firstResponse }

        try await reauthenticate()
        let retryResponse = try await request(path: path, method: method, body: body, contentType: contentType)
        if retryResponse.1.statusCode == 401 { throw APIError.unauthorized }
        return retryResponse
    }

    private func reauthenticate() async throws {
        if let reauthenticationTask {
            return try await reauthenticationTask.value
        }
        let task = Task { [self] in try await login() }
        reauthenticationTask = task
        defer { reauthenticationTask = nil }
        try await task.value
    }

    private func request(
        path: String,
        method: String = "GET",
        body: Data? = nil,
        contentType: String = "application/json"
    ) async throws -> (Data, HTTPURLResponse) {
        guard let url = URL(string: path, relativeTo: configuration.serverURL) else { throw APIError.invalidServerURL }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.httpMethod = method
        request.setValue(Self.clientName, forHTTPHeaderField: "X-CastDock-Client")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.httpBody = body
            request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await session.data(for: request)
        guard let response = response as? HTTPURLResponse else { throw APIError.invalidResponse }
        return (data, response)
    }
}

/// Reads the server's `text/event-stream` of network-event snapshots line by line.
///
/// The server sends each snapshot as `event: network-events` followed by a single `data:` line of
/// JSON, plus `:` keepalive comments. Blank lines are not relied on, because `AsyncBytes.lines`
/// does not report them.
struct NetworkEventStreamParser {
    private var eventName: String?

    /// Returns a snapshot when `line` completes a `network-events` message.
    /// Throws `APIError.invalidResponse` for a snapshot that is not valid event JSON.
    mutating func consume(_ line: String) throws -> [SystemInfo.NetworkEvent]? {
        if line.isEmpty || line.hasPrefix(":") {
            if line.isEmpty { eventName = nil }
            return nil
        }
        if let name = Self.value(of: "event", in: line) {
            eventName = name
            return nil
        }
        guard let data = Self.value(of: "data", in: line) else { return nil }
        defer { eventName = nil }
        guard eventName == "network-events" else { return nil }
        do {
            return try JSONDecoder().decode([SystemInfo.NetworkEvent].self, from: Data(data.utf8))
        } catch {
            throw APIError.invalidResponse
        }
    }

    private static func value(of field: String, in line: String) -> String? {
        guard line.hasPrefix(field + ":") else { return nil }
        let value = line.dropFirst(field.count + 1)
        return String(value.hasPrefix(" ") ? value.dropFirst() : value)
    }
}
