import Foundation
import SwiftUI

@MainActor
public final class AppModel: ObservableObject {
    @Published public internal(set) var configuration: ServerConfiguration?
    @Published public internal(set) var inbox: [Episode] = []
    @Published public internal(set) var upNext: [Episode] = []
    /// Whether a home answer has been applied since connecting. Until then Inbox and Up Next are
    /// unknown rather than empty, and Listen shows its first-load state instead of them.
    @Published private(set) var hasLoadedHome = false
    @Published public internal(set) var isLoading = false
    @Published public internal(set) var errorMessage: String?
    @Published public private(set) var lastSyncAt: Date?
    @Published public private(set) var lastSyncError: String?
    @Published private(set) var cachedArtworkURLs: [Int64: URL] = [:]
    @Published private(set) var cachedAudioURLs: [Int64: URL] = [:]
    @Published private(set) var cachedFiles: [CachedMediaFile] = []

    public let player: PlayerController

    private let keychain: any ConfigurationStore
    private let mediaCache: EpisodeMediaCache
    private(set) var apiClient: APIClient?
    private var mediaCacheTask: Task<Void, Never>?
    private var completeUpNext: [Episode] = []
    private var playRequestGeneration = 0
    private var activeRefreshes = 0
    private var homeRequestsStarted = 0
    private var latestAppliedHomeRequest = 0

    /// The app's model: connects with the configuration saved in the Keychain, if there is one.
    public convenience init() {
        let store = KeychainStore()
        self.init(configuration: store.load(), store: store)
    }

    init(
        configuration: ServerConfiguration?,
        client: APIClient? = nil,
        player: PlayerController = PlayerController(),
        store: any ConfigurationStore = KeychainStore(),
        mediaCache: EpisodeMediaCache = EpisodeMediaCache()
    ) {
        self.configuration = configuration
        self.player = player
        keychain = store
        self.mediaCache = mediaCache
        apiClient = client ?? configuration.map { APIClient(configuration: $0) }
        player.onSyncCompleted = { [weak self] client, error in
            guard let self, self.apiClient === client else { return }
            self.recordSync(error: error)
        }
        player.cachedMediaURL = { [weak self] episode in
            guard let self else { return nil }
            let cachedURL = await self.mediaCache.cachedAudioURL(for: episode)
            self.cachedAudioURLs[episode.id] = cachedURL
            return cachedURL
        }
        player.onCachedMediaFailed = { [weak self] episode in
            guard let self else { return }
            self.cachedAudioURLs[episode.id] = nil
            await self.mediaCache.discardAudio(for: episode)
            self.cachedFiles = await self.mediaCache.files()
        }
        player.artworkURL = { [weak self] episode in
            self?.artworkURL(for: episode)
        }
        player.onEpisodeLoaded = { [weak self] episodeID in
            guard let self else { return }
            self.upNext = self.completeUpNext.filter { $0.id != episodeID }
        }
        player.onPlaybackCompleted = { [weak self] episodeID in
            guard let self else { return }
            self.completeUpNext.removeAll { $0.id == episodeID }
            self.upNext.removeAll { $0.id == episodeID }
            self.cachedArtworkURLs[episodeID] = nil
            self.cachedAudioURLs[episodeID] = nil
            self.cachedFiles.removeAll { $0.episodeID == episodeID }
            self.mediaCacheTask?.cancel()
            Task { [weak self] in
                guard let self else { return }
                await self.mediaCache.removeEpisode(episodeID)
                await self.refresh()
            }
        }
    }

    public func connect(serverURL: String, username: String, password: String) async -> Bool {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            let configuration = try ServerConfiguration.make(url: serverURL, username: username, password: password)
            let client = APIClient(configuration: configuration)
            let home = try await client.connect()
            try keychain.save(configuration)
            self.configuration = configuration
            apiClient = client
            apply(home)
            recordSync(error: nil)
            return true
        } catch {
            errorMessage = error.localizedDescription
            return false
        }
    }

    /// Chapters for an episode; nil without a connection.
    func chapters(for episodeID: Int64) async throws -> EpisodeChapters? {
        guard let apiClient else { return nil }
        return try await apiClient.chapters(episodeID: episodeID)
    }

    public func refresh() async {
        _ = await refreshFromServer()
    }

    public func handleScenePhaseChange(from previousPhase: ScenePhase, to phase: ScenePhase) async {
        if phase == .active {
            player.reconcilePlaybackState()
            await refresh()
        } else if previousPhase == .active {
            // Returning through .inactive must not give stale, paused state a new write timestamp.
            await player.sync()
        }
    }

    public func syncNow() async -> Bool {
        await refreshFromServer()
    }

    private func refreshFromServer() async -> Bool {
        guard let apiClient else { return false }
        // Refreshes overlap (a pull, an action's follow-up, a scene change); the indicator
        // stays until the last one ends.
        activeRefreshes += 1
        isLoading = true
        defer {
            activeRefreshes -= 1
            if activeRefreshes == 0 { isLoading = false }
        }
        do {
            try await fetchLatestState(using: apiClient)
            guard !Task.isCancelled, self.apiClient === apiClient else { return false }
            errorMessage = nil
            player.clearConnectivityError()
            recordSync(error: nil)
            return true
        } catch APIError.unauthorized {
            guard !Task.isCancelled, self.apiClient === apiClient else { return false }
            do {
                try await apiClient.login()
                try await fetchLatestState(using: apiClient)
                guard !Task.isCancelled, self.apiClient === apiClient else { return false }
                errorMessage = nil
                player.clearConnectivityError()
                recordSync(error: nil)
                return true
            } catch {
                guard !Task.isCancelled, self.apiClient === apiClient else { return false }
                errorMessage = error.localizedDescription
                await disconnect()
                return false
            }
        } catch {
            guard !Task.isCancelled, self.apiClient === apiClient else { return false }
            errorMessage = error.localizedDescription
            recordSync(error: error.localizedDescription)
            return false
        }
    }

    private func recordSync(error: String?) {
        lastSyncError = error
        if error == nil { lastSyncAt = Date() }
    }

    private func fetchLatestState(using client: APIClient) async throws {
        let playbackRevision = player.playbackRevision
        homeRequestsStarted += 1
        let request = homeRequestsStarted
        let home = try await client.home()
        guard apiClient === client else { return }
        // Answers can arrive out of order; one requested before the state now shown is older than it.
        guard request > latestAppliedHomeRequest else { return }
        latestAppliedHomeRequest = request
        apply(home)

        guard let episode = player.episode, !player.isPlaying,
              player.playbackRevision == playbackRevision else { return }
        let latestEpisode = try await client.episode(id: episode.id)
        // A foreground request must not undo playback started or sought while it was in flight.
        guard apiClient === client, player.playbackRevision == playbackRevision else { return }
        await player.reconcileEpisode(latestEpisode)
    }

    @discardableResult
    func queue(_ episode: Episode) async -> Bool { await mutate { try await $0.queue(id: episode.id) } }

    func feedDetail(id: Int64, page: Int = 1) async throws -> FeedDetail {
        try await withClient { try await $0.feed(id: id, page: page) }
    }

    /// The server's live network-event snapshots; fails immediately when not connected.
    func networkEventSnapshots() -> AsyncThrowingStream<[SystemInfo.NetworkEvent], Error> {
        guard let apiClient else { return AsyncThrowingStream { $0.finish(throwing: APIError.unauthorized) } }
        return apiClient.networkEventSnapshots()
    }

    /// Runs a read or library-management request against the current connection.
    func withClient<Value>(_ operation: (APIClient) async throws -> Value) async throws -> Value {
        guard let apiClient else { throw APIError.unauthorized }
        return try await operation(apiClient)
    }

    public func artworkURL(for episode: Episode) -> URL? {
        if let cachedURL = cachedArtworkURLs[episode.id],
           FileManager.default.fileExists(atPath: cachedURL.path) {
            return cachedURL
        }
        return episode.imageURL
    }

    func title(forCachedEpisodeID episodeID: Int64) -> String {
        if let playingEpisode = player.episode, playingEpisode.id == episodeID { return playingEpisode.title }
        return (inbox + upNext).first(where: { $0.id == episodeID })?.title ?? "Episode \(episodeID)"
    }

    func refreshCachedFiles() async {
        cachedFiles = await mediaCache.files()
    }

    @discardableResult
    func archive(_ episode: Episode) async -> Bool {
        await mutate(removingCachedMediaFor: episode.id) { try await $0.archive(id: episode.id) }
    }

    /// Marking the loaded episode goes through the player transition so a later playback save cannot revive it.
    @discardableResult
    func markPlayed(_ episode: Episode) async -> Bool {
        if player.episode?.id == episode.id { return await markNowPlayingAsPlayed() }
        return await mutate(removingCachedMediaFor: episode.id) { try await $0.markPlayed(id: episode.id) }
    }

    @discardableResult
    func markNowPlayingAsPlayed() async -> Bool {
        guard let episode = player.episode else { return false }
        player.pauseForPlayedTransition()
        let succeeded = await mutate(removingCachedMediaFor: episode.id) { try await $0.markPlayed(id: episode.id) }
        // Another episode may have been started while the request ran; that one keeps playing.
        guard player.episode?.id == episode.id else { return succeeded }
        if succeeded {
            player.stop()
        } else {
            player.resumePlaybackSyncAfterFailedTransition()
        }
        return succeeded
    }

    /// Unsubscribes on the server, which deletes all of the feed's data, then drops this device's
    /// cached artwork and audio for the feed's episodes. A loaded episode of the feed is stopped.
    @discardableResult
    func unsubscribe(feedID: Int64) async -> Bool {
        guard let apiClient else { return false }
        var episodeIDs = Set((inbox + completeUpNext).filter { $0.feedId == feedID }.map(\.id))
        let pausedEpisodeID = player.episode.flatMap { $0.feedId == feedID ? $0.id : nil }
        if let pausedEpisodeID {
            episodeIDs.insert(pausedEpisodeID)
            player.pauseForPlayedTransition()
        }
        do {
            try await apiClient.unsubscribe(feedID: feedID)
        } catch {
            if let pausedEpisodeID, player.episode?.id == pausedEpisodeID { player.resumePlaybackSyncAfterFailedTransition() }
            errorMessage = error.localizedDescription
            return false
        }
        // Whatever is loaded now decides: an episode of another podcast started while the request
        // ran keeps playing, and one of this feed started meanwhile is stopped as well.
        if let loaded = player.episode, loaded.feedId == feedID {
            episodeIDs.insert(loaded.id)
            player.stop()
        }
        completeUpNext.removeAll { $0.feedId == feedID }
        upNext.removeAll { $0.feedId == feedID }
        inbox.removeAll { $0.feedId == feedID }
        mediaCacheTask?.cancel()
        for episodeID in episodeIDs {
            cachedArtworkURLs[episodeID] = nil
            cachedAudioURLs[episodeID] = nil
            await mediaCache.removeEpisode(episodeID)
        }
        cachedFiles = await mediaCache.files()
        // The refreshed home state also prunes any other cached file that no longer belongs to it.
        await refresh()
        return true
    }

    func queueAtTop(_ episode: Episode) async {
        guard let apiClient else { return }
        do {
            try await apiClient.queue(id: episode.id)
            try await apiClient.reorder(id: episode.id, position: 1)
        } catch {
            errorMessage = error.localizedDescription
        }
        await refresh()
    }

    @discardableResult
    public func playNow(_ episode: Episode) async -> Bool {
        guard !Task.isCancelled else { return false }
        playRequestGeneration += 1
        let generation = playRequestGeneration
        player.beginPlaybackSelection()
        if player.episode?.id == episode.id {
            await player.playForSelection()
            return !Task.isCancelled && playRequestGeneration == generation && player.isPlaying
        }
        guard let apiClient else { return false }
        await player.sync()
        guard !Task.isCancelled, playRequestGeneration == generation, self.apiClient === apiClient else { return false }
        do {
            let latest = try await apiClient.episode(id: episode.id)
            try Task.checkCancellation()
            guard self.apiClient === apiClient, playRequestGeneration == generation else { return false }
            await player.load(latest, client: apiClient, autoplay: true)
            guard !Task.isCancelled, self.apiClient === apiClient, playRequestGeneration == generation else { return false }
            errorMessage = nil
            return player.episode?.id == episode.id && player.isPlaying
        } catch is CancellationError {
            return false
        } catch {
            guard !Task.isCancelled, self.apiClient === apiClient, playRequestGeneration == generation else { return false }
            errorMessage = error.localizedDescription
            return false
        }
    }

    func moveQueue(from offsets: IndexSet, to destination: Int) {
        guard let source = offsets.first, source != destination, source < upNext.count else { return }
        let episode = upNext[source]
        upNext.move(fromOffsets: offsets, toOffset: destination)
        let currentEpisodeID = player.episode?.id
        var reorderedEpisodes = upNext.makeIterator()
        for index in completeUpNext.indices where completeUpNext[index].id != currentEpisodeID {
            if let reorderedEpisode = reorderedEpisodes.next() {
                completeUpNext[index] = reorderedEpisode
            }
        }
        let target = (completeUpNext.firstIndex(where: { $0.id == episode.id }) ?? source) + 1
        Task {
            do {
                try await apiClient?.reorder(id: episode.id, position: target)
            } catch {
                errorMessage = error.localizedDescription
            }
            await refresh()
        }
    }

    public func disconnect() async {
        playRequestGeneration += 1
        player.stop()
        mediaCacheTask?.cancel()
        mediaCacheTask = nil
        // Ends the session on the server too, so the cookie this device held stops being valid.
        // Best effort: disconnecting must also work when the server is gone.
        await apiClient?.logout()
        await mediaCache.clear()
        keychain.clear()
        HTTPCookieStorage.shared.cookies?.forEach(HTTPCookieStorage.shared.deleteCookie)
        configuration = nil
        apiClient = nil
        lastSyncAt = nil
        lastSyncError = nil
        inbox = []
        upNext = []
        completeUpNext = []
        hasLoadedHome = false
        cachedArtworkURLs = [:]
        cachedAudioURLs = [:]
        cachedFiles = []
    }

    private func mutate(
        removingCachedMediaFor episodeID: Int64? = nil,
        _ operation: (APIClient) async throws -> Void
    ) async -> Bool {
        guard let apiClient else { return false }
        do {
            try await operation(apiClient)
            if let episodeID { await removeCachedMedia(for: episodeID) }
            await refresh()
            return true
        } catch {
            errorMessage = error.localizedDescription
            return false
        }
    }

    private func apply(_ home: HomeResponse) {
        inbox = home.inbox
        completeUpNext = home.upNext
        upNext = home.upNext.filter { $0.id != player.episode?.id }
        // In the same update as the lists: Listen creates its list of episodes when this turns true.
        hasLoadedHome = true
        synchronizeMediaCache(for: home)
    }

    private func synchronizeMediaCache(for home: HomeResponse) {
        mediaCacheTask?.cancel()
        let episodes = home.inbox + home.upNext
        let audioEpisodeIDs = Set(home.upNext.map(\.id))
        mediaCacheTask = Task { [weak self] in
            guard let self else { return }
            await self.mediaCache.removeInactive(keeping: Set(episodes.map(\.id)))
            let existingSnapshot = await self.mediaCache.snapshot(for: episodes)
            guard !Task.isCancelled else { return }
            self.cachedArtworkURLs = existingSnapshot.artworkURLs
            self.cachedAudioURLs = existingSnapshot.audioURLs

            let snapshot = await self.mediaCache.synchronize(
                episodes: episodes,
                audioEpisodeIDs: audioEpisodeIDs
            )
            guard !Task.isCancelled else { return }
            self.cachedArtworkURLs = snapshot.artworkURLs
            self.cachedAudioURLs = snapshot.audioURLs
            self.cachedFiles = await self.mediaCache.files()
        }
    }

    private func removeCachedMedia(for episodeID: Int64) async {
        mediaCacheTask?.cancel()
        cachedArtworkURLs[episodeID] = nil
        cachedAudioURLs[episodeID] = nil
        await mediaCache.removeEpisode(episodeID)
        cachedFiles = await mediaCache.files()
    }
}
