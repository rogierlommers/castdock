@preconcurrency import AVFoundation
import MediaPlayer
import Combine
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

struct PlayerErrorState {
    var media: String?
    var connectivity: String?

    var visibleMessage: String? { connectivity ?? media }

    mutating func clearConnectivity() {
        connectivity = nil
    }
}

/// The shared audio session on iOS. macOS has no audio session to activate, so the defaults do nothing there.
actor PlaybackAudioSession {
    private let activateSession: @Sendable () throws -> Void
    private let deactivateSession: @Sendable () throws -> Void
    private var activeRequestID: UUID?

    init(
        activate: @escaping @Sendable () throws -> Void = {
            #if os(iOS)
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .spokenAudio)
            try Task.checkCancellation()
            try session.setActive(true)
            #endif
        },
        deactivate: @escaping @Sendable () throws -> Void = {
            #if os(iOS)
            try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            #endif
        }
    ) {
        activateSession = activate
        deactivateSession = deactivate
    }

    func activate(for requestID: UUID) throws {
        try Task.checkCancellation()
        try activateSession()
        activeRequestID = requestID
        if Task.isCancelled {
            deactivate(for: requestID)
            throw CancellationError()
        }
    }

    func deactivate(for requestID: UUID) {
        guard activeRequestID == requestID else { return }
        try? deactivateSession()
        activeRequestID = nil
    }
}

@MainActor
public final class PlayerController: ObservableObject {
    @Published public private(set) var episode: Episode?
    @Published public private(set) var isPlaying = false
    @Published public private(set) var currentTime: Double = 0
    @Published public private(set) var duration: Double = 0
    @Published public private(set) var playbackRate: Double = 1
    @Published private(set) var playbackRateError: String?
    @Published private var errors = PlayerErrorState()

    public var errorMessage: String? { errors.visibleMessage }

    public static let availablePlaybackRates: [Double] = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]
    var onPlaybackCompleted: ((Int64) -> Void)?
    var onEpisodeLoaded: ((Int64) -> Void)?
    var onSyncCompleted: ((APIClient, String?) -> Void)?
    var cachedMediaURL: ((Episode) async -> URL?)?
    /// Where the Now Playing artwork comes from: the cached file when there is one, else the episode image.
    var artworkURL: ((Episode) -> URL?)?
    var artworkSession: URLSession = .shared

    private let player: AVPlayer
    private var client: APIClient?
    private var timeObserver: Any?
    private var endObserver: NSObjectProtocol?
    private var playbackStateObservation: NSKeyValueObservation?
    private var interruptionObserver: AnyCancellable?
    private var startPlaybackTask: Task<Void, Never>?
    private let audioSession: PlaybackAudioSession
    private var pendingAudioRequestID: UUID?
    private var speedUpdateTask: Task<Void, Never>?
    private var speedUpdateGeneration = 0
    private var confirmedPlaybackRate: Double = 1
    private var pendingPlaybackRate: Double?
    private var lastPeriodicSync = Date.distantPast
    private var suppressPlaybackSync = false
    // Speed changes invalidate reads, but only position/play-state changes need playback writes.
    private(set) var playbackRevision = 0
    private var playbackSyncRevision = 0
    private var savedPlaybackSyncRevision = 0
    /// When playback last changed on this device; decides whether unsaved progress or the server's copy is newer.
    private var lastPlaybackChangeAt = Date.distantPast
    private var hasUnsavedPlayback: Bool { playbackSyncRevision != savedPlaybackSyncRevision }
    private var mediaLoadGeneration = 0
    private var nowPlayingArtwork: MPMediaItemArtwork?
    private var artworkTask: Task<Void, Never>?
    /// Artwork larger than this is not shown on the Lock Screen; publisher images are untrusted.
    nonisolated static let maxArtworkBytes = 10 * 1024 * 1024
    /// Waits between attempts to save a completion; tests shorten it.
    var completionRetryDelays: [Duration] = [.seconds(1), .seconds(2), .seconds(4), .seconds(8)]

    init(player: AVPlayer = AVPlayer(), audioSession: PlaybackAudioSession = PlaybackAudioSession()) {
        self.player = player
        self.audioSession = audioSession
        configureRemoteCommands()
        playbackStateObservation = player.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
            Task { @MainActor [weak self] in self?.reconcilePlaybackState() }
        }
        #if os(iOS)
        interruptionObserver = NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)
            .sink { [weak self] notification in
                guard let type = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                      type == AVAudioSession.InterruptionType.began.rawValue else { return }
                Task { @MainActor [weak self] in self?.pause() }
            }
        #endif
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 1, preferredTimescale: 2), queue: .main) { [weak self] time in
            DispatchQueue.main.async { [weak self] in
                // A tick delivered after the item was unloaded carries no position for the shown episode.
                guard let self, self.player.currentItem != nil else { return }
                let position = max(time.seconds, 0)
                if self.isPlaying, self.currentTime != position { self.recordPlaybackChange() }
                self.currentTime = position
                self.duration = self.player.currentItem?.duration.seconds.isFinite == true ? self.player.currentItem!.duration.seconds : 0
                self.updateNowPlaying()
                if self.isPlaying && Date().timeIntervalSince(self.lastPeriodicSync) >= 5 {
                    self.lastPeriodicSync = Date()
                    Task { await self.sync() }
                }
            }
        }
    }

    func load(_ episode: Episode, client: APIClient, autoplay: Bool = false) async {
        guard !Task.isCancelled else { return }
        cancelPlaybackStart()
        mediaLoadGeneration += 1
        let loadGeneration = mediaLoadGeneration
        let localMediaURL = await cachedMediaURL?(episode)
        guard !Task.isCancelled, mediaLoadGeneration == loadGeneration else { return }
        playbackRevision += 1
        savedPlaybackSyncRevision = playbackSyncRevision
        speedUpdateGeneration += 1
        speedUpdateTask?.cancel()
        speedUpdateTask = nil
        pendingPlaybackRate = nil
        self.episode = episode
        loadNowPlayingArtwork(for: episode)
        onEpisodeLoaded?(episode.id)
        self.client = client
        errors = PlayerErrorState()
        playbackRateError = nil
        // A finished episode is stored at its end; playing it again starts from the beginning.
        let resumePosition = episode.completed ? 0 : episode.positionSeconds
        currentTime = resumePosition
        duration = Double(episode.durationSeconds)
        playbackRate = min(max(episode.playbackSpeed, 0.5), 3)
        confirmedPlaybackRate = playbackRate
        lastPeriodicSync = .distantPast
        suppressPlaybackSync = false
        guard let url = localMediaURL ?? episode.enclosureURL else {
            // The previous episode's audio must not keep playing under this episode's name:
            // its position, and later its completion, would be saved against this episode.
            unloadMedia()
            errors.media = "This episode does not contain a playable audio URL."
            return
        }
        if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
        let item = AVPlayerItem(url: url)
        player.replaceCurrentItem(with: item)
        endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            Task { @MainActor in await self?.playbackDidReachEnd() }
        }
        let resumeAt = CMTime(seconds: resumePosition, preferredTimescale: 600)
        await player.seek(to: resumeAt, toleranceBefore: .zero, toleranceAfter: .zero)
        guard !Task.isCancelled, mediaLoadGeneration == loadGeneration else { return }
        updateNowPlaying()
        if autoplay { await playForSelection() }
    }

    private func unloadMedia() {
        if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
        endObserver = nil
        player.pause()
        player.replaceCurrentItem(with: nil)
        isPlaying = false
        updateNowPlaying()
    }

    public func togglePlayback() {
        if isPlaying || startPlaybackTask != nil {
            pause()
        } else {
            play()
        }
    }

    @discardableResult
    func play() -> Task<Void, Never>? {
        guard player.currentItem != nil else { return nil }
        if let startPlaybackTask { return startPlaybackTask }
        recordPlaybackChange()
        let requestID = UUID()
        let audioSession = audioSession
        pendingAudioRequestID = requestID
        startPlaybackTask = Task { [weak self] in
            guard !Task.isCancelled else { return }
            do {
                try await audioSession.activate(for: requestID)
                guard !Task.isCancelled, let self else {
                    await audioSession.deactivate(for: requestID)
                    return
                }
                self.startPlaybackTask = nil
                self.pendingAudioRequestID = nil
                self.player.playImmediately(atRate: Float(self.playbackRate))
                self.reconcilePlaybackState()
            } catch {
                guard !Task.isCancelled, let self else {
                    await audioSession.deactivate(for: requestID)
                    return
                }
                self.startPlaybackTask = nil
                self.pendingAudioRequestID = nil
                self.errors.media = error.localizedDescription
            }
        }
        return startPlaybackTask
    }

    func beginPlaybackSelection() {
        mediaLoadGeneration += 1
        cancelPlaybackStart()
    }

    func playForSelection() async {
        guard !Task.isCancelled, let start = play() else { return }
        let requestID = pendingAudioRequestID
        await withTaskCancellationHandler {
            await start.value
        } onCancel: { [weak self] in
            // Task.value does not propagate cancellation to an unstructured task.
            start.cancel()
            Task { @MainActor [weak self] in
                guard let self, self.pendingAudioRequestID == requestID else { return }
                self.cancelPlaybackStart()
            }
        }
    }

    private func cancelPlaybackStart() {
        startPlaybackTask?.cancel()
        startPlaybackTask = nil
        if let requestID = pendingAudioRequestID {
            let audioSession = audioSession
            Task { await audioSession.deactivate(for: requestID) }
        }
        pendingAudioRequestID = nil
    }

    func reconcilePlaybackState() {
        // Waiting for buffered media still has playback intent and should offer Pause.
        let playing = player.currentItem != nil && player.timeControlStatus != .paused
        if isPlaying && !playing { recordPlaybackChange() }
        if isPlaying != playing { isPlaying = playing }
        updateNowPlaying()
    }

    /// Adopts the server's copy of the loaded, paused episode, unless this device holds newer
    /// progress that never reached the server (offline listening, a failed save): that is sent
    /// instead, so a refresh cannot rewind it.
    func reconcileEpisode(_ latest: Episode) async {
        guard episode?.id == latest.id, !isPlaying, startPlaybackTask == nil, !suppressPlaybackSync else { return }
        if hasUnsavedPlayback {
            let serverIsNewer = latest.playbackUpdatedDate.map { $0 > lastPlaybackChangeAt } ?? false
            if !serverIsNewer {
                await sync()
                return
            }
        }
        adopt(latest)
    }

    private func adopt(_ latest: Episode) {
        if latest.completed {
            stop()
            return
        }
        playbackRevision += 1
        savedPlaybackSyncRevision = playbackSyncRevision
        episode = latest
        currentTime = latest.positionSeconds
        duration = Double(latest.durationSeconds)
        player.seek(to: CMTime(seconds: currentTime, preferredTimescale: 600))
        if speedUpdateTask == nil {
            playbackRate = min(max(latest.playbackSpeed, 0.5), 3)
            confirmedPlaybackRate = playbackRate
        }
        updateNowPlaying()
    }

    func pause() {
        if isPlaying || startPlaybackTask != nil { recordPlaybackChange() }
        cancelPlaybackStart()
        player.pause()
        isPlaying = false
        updateNowPlaying()
        Task { await sync() }
    }

    public func seek(by seconds: Double) {
        recordPlaybackChange()
        let maximum = duration > 0 ? duration : currentTime + max(seconds, 0)
        let target = min(max(currentTime + seconds, 0), maximum)
        player.seek(to: CMTime(seconds: target, preferredTimescale: 600))
        currentTime = target
        Task { await sync() }
    }

    /// Jumps to an absolute position, such as a chapter start.
    func seek(to seconds: Double) {
        guard seconds.isFinite else { return }
        seek(by: seconds - currentTime)
    }

    @discardableResult
    public func setPlaybackRate(_ rate: Double) -> Task<Void, Never>? {
        let rate = min(max(rate, 0.5), 3)
        guard rate != playbackRate else { return speedUpdateTask }
        playbackRevision += 1
        playbackRate = rate
        if isPlaying { player.rate = Float(rate) }
        updateNowPlaying()

        guard let episode, let client else { return nil }
        playbackRateError = nil
        pendingPlaybackRate = rate
        guard speedUpdateTask == nil else { return speedUpdateTask }
        let generation = speedUpdateGeneration
        speedUpdateTask = Task { [weak self] in
            guard let self else { return }
            await persistPlaybackRates(feedID: episode.feedId, client: client, generation: generation)
        }
        return speedUpdateTask
    }

    func stop() {
        cancelPlaybackStart()
        mediaLoadGeneration += 1
        playbackRevision += 1
        savedPlaybackSyncRevision = playbackSyncRevision
        speedUpdateGeneration += 1
        speedUpdateTask?.cancel()
        speedUpdateTask = nil
        pendingPlaybackRate = nil
        suppressPlaybackSync = false
        player.pause()
        player.replaceCurrentItem(with: nil)
        episode = nil
        isPlaying = false
        playbackRateError = nil
        errors = PlayerErrorState()
        artworkTask?.cancel()
        artworkTask = nil
        nowPlayingArtwork = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        #if os(macOS)
        MPNowPlayingInfoCenter.default().playbackState = .stopped
        #endif
    }

    private func persistPlaybackRates(feedID: Int64, client: APIClient, generation: Int) async {
        defer {
            if generation == speedUpdateGeneration { speedUpdateTask = nil }
        }
        while !Task.isCancelled, generation == speedUpdateGeneration, let rate = pendingPlaybackRate {
            pendingPlaybackRate = nil
            do {
                try await client.updatePlaybackSpeed(feedID: feedID, speed: rate)
                guard !Task.isCancelled, generation == speedUpdateGeneration else { return }
                playbackRevision += 1
                confirmedPlaybackRate = rate
                playbackRateError = nil
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled, generation == speedUpdateGeneration else { return }
                playbackRevision += 1
                guard pendingPlaybackRate == nil else { continue }
                playbackRate = confirmedPlaybackRate
                if isPlaying { player.rate = Float(confirmedPlaybackRate) }
                updateNowPlaying()
                playbackRateError = error.localizedDescription
            }
        }
    }

    func sync() async {
        guard !suppressPlaybackSync, playbackSyncRevision != savedPlaybackSyncRevision else { return }
        await save(completed: false)
    }

    private func recordPlaybackChange() {
        playbackRevision += 1
        playbackSyncRevision += 1
        lastPlaybackChangeAt = Date()
    }

    func pauseForPlayedTransition() {
        cancelPlaybackStart()
        playbackRevision += 1
        suppressPlaybackSync = true
        player.pause()
        isPlaying = false
        updateNowPlaying()
    }

    func resumePlaybackSyncAfterFailedTransition() {
        suppressPlaybackSync = false
    }

    /// Saves the completion and starts the server's next Up Next episode.
    ///
    /// The phone is usually locked here, and iOS suspends an app soon after its audio stops, so the
    /// save, the next-episode lookup and the start of playback run under a background task.
    /// `suppressPlaybackSync` stays set until the next episode loads: it keeps a refresh that is in flight
    /// at the same moment from calling `reconcileEpisode`, which would see the finished episode as
    /// completed and `stop()` the player, cancelling the load of the next episode.
    func playbackDidReachEnd() async {
        guard let episode, let client else { return }
        let generation = mediaLoadGeneration
        let backgroundTask = BackgroundTask(name: "Advance Up Next")
        defer { backgroundTask.end() }
        let isCurrent = { [weak self] in
            guard let self else { return false }
            return self.mediaLoadGeneration == generation && self.episode?.id == episode.id
        }
        isPlaying = false
        suppressPlaybackSync = true
        updateNowPlaying()
        defer { if isCurrent() { suppressPlaybackSync = false } }

        var retries = 0
        var response: PlaybackUpdateResponse?
        while response == nil {
            do {
                response = try await client.savePlayback(episodeID: episode.id, update: playbackUpdate(completed: true))
            } catch {
                guard isCurrent() else { return }
                errors.connectivity = error.localizedDescription
                onSyncCompleted?(client, error.localizedDescription)
                guard retries < completionRetryDelays.count else { return }
                try? await Task.sleep(for: completionRetryDelays[retries])
                retries += 1
                guard isCurrent() else { return }
            }
        }
        onSyncCompleted?(client, nil)
        errors.clearConnectivity()
        // Runs after the next episode loads, so the refresh it starts sees the new episode.
        defer { onPlaybackCompleted?(episode.id) }
        guard isCurrent() else { return }
        savedPlaybackSyncRevision = playbackSyncRevision

        do {
            var nextID = response?.nextEpisodeUrl.flatMap { Int64($0.split(separator: "/").last ?? "") }
            if nextID == nil, retries > 0 {
                // A failed attempt may have reached the server and advanced the queue already, so a
                // retry no longer reports the next episode; Up Next's head is the same episode.
                nextID = try await client.home().upNext.first?.id
            }
            guard let nextID, isCurrent() else { return }
            let next = try await client.episode(id: nextID)
            guard isCurrent() else { return }
            await load(next, client: client, autoplay: true)
        } catch {
            guard isCurrent() else { return }
            errors.connectivity = error.localizedDescription
            onSyncCompleted?(client, error.localizedDescription)
        }
    }

    private func playbackUpdate(completed: Bool) -> PlaybackUpdate {
        PlaybackUpdate(
            position: completed ? max(duration, currentTime) : currentTime,
            duration: duration,
            completed: completed,
            playing: !completed && isPlaying,
            clientUpdatedAt: Self.timestampFormatter.string(from: Date())
        )
    }

    /// Millisecond precision keeps writes made in the same second in order on the server.
    private static let timestampFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    private func save(completed: Bool) async {
        guard let episode, let client else { return }
        let revision = playbackSyncRevision
        do {
            _ = try await client.savePlayback(episodeID: episode.id, update: playbackUpdate(completed: completed))
            onSyncCompleted?(client, nil)
            savedPlaybackSyncRevision = max(savedPlaybackSyncRevision, revision)
            errors.clearConnectivity()
        } catch {
            errors.connectivity = error.localizedDescription
            onSyncCompleted?(client, error.localizedDescription)
        }
    }

    func clearConnectivityError() {
        errors.clearConnectivity()
    }

    private func configureRemoteCommands() {
        let commands = MPRemoteCommandCenter.shared()
        commands.playCommand.addTarget { [weak self] _ in Task { @MainActor in self?.play() }; return .success }
        commands.pauseCommand.addTarget { [weak self] _ in Task { @MainActor in self?.pause() }; return .success }
        commands.skipForwardCommand.preferredIntervals = [15]
        commands.skipForwardCommand.addTarget { [weak self] _ in Task { @MainActor in self?.seek(by: 15) }; return .success }
        commands.skipBackwardCommand.preferredIntervals = [15]
        commands.skipBackwardCommand.addTarget { [weak self] _ in Task { @MainActor in self?.seek(by: -15) }; return .success }
    }

    private func updateNowPlaying() {
        guard let episode else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: episode.title,
            MPMediaItemPropertyAlbumTitle: episode.podcastTitle,
            MPMediaItemPropertyPlaybackDuration: duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: currentTime,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? Float(playbackRate) : 0
        ]
        if let nowPlayingArtwork { info[MPMediaItemPropertyArtwork] = nowPlayingArtwork }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        #if os(macOS)
        // macOS routes the media keys and its Now Playing control by this state, not by the audio session.
        MPNowPlayingInfoCenter.default().playbackState = isPlaying ? .playing : .paused
        #endif
    }

    /// Loads the episode artwork for the Lock Screen and Control Center without delaying playback;
    /// a result for an episode that is no longer loaded is dropped.
    private func loadNowPlayingArtwork(for episode: Episode) {
        artworkTask?.cancel()
        artworkTask = nil
        nowPlayingArtwork = nil
        guard let url = artworkURL?(episode) ?? episode.imageURL else { return }
        let session = artworkSession
        artworkTask = Task { [weak self] in
            guard let image = await Self.fetchArtworkImage(from: url, session: session) else { return }
            guard let self, !Task.isCancelled, self.episode?.id == episode.id else { return }
            self.nowPlayingArtwork = Self.makeArtwork(image)
            self.artworkTask = nil
            self.updateNowPlaying()
        }
    }

    nonisolated private static func fetchArtworkImage(from url: URL, session: URLSession) async -> PlatformImage? {
        let data: Data
        if url.isFileURL {
            guard let fileData = try? Data(contentsOf: url, options: .mappedIfSafe) else { return nil }
            data = fileData
        } else {
            guard let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else { return nil }
            let request = URLRequest(url: url, cachePolicy: .returnCacheDataElseLoad, timeoutInterval: 20)
            guard let (body, response) = try? await session.data(for: request),
                  let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                  http.expectedContentLength <= Int64(maxArtworkBytes) else { return nil }
            data = body
        }
        guard data.count <= maxArtworkBytes, let image = PlatformImage(data: data) else { return nil }
        // The system shows artwork small; a bounded copy keeps oversized publisher images out of memory.
        let maxSide: CGFloat = 1024
        let largest = max(image.size.width, image.size.height)
        guard largest > maxSide else { return image }
        let scale = maxSide / largest
        let target = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        #if canImport(UIKit)
        return await image.byPreparingThumbnail(ofSize: target) ?? image
        #else
        return NSImage(size: target, flipped: false) { rect in
            image.draw(in: rect)
            return true
        }
        #endif
    }

    /// Nonisolated so the request handler, which MediaPlayer calls off the main thread, is not main-actor isolated.
    nonisolated private static func makeArtwork(_ image: PlatformImage) -> MPMediaItemArtwork {
        MPMediaItemArtwork(boundsSize: image.size) { _ in image }
    }
}

/// Keeps the app running briefly in the background; ends itself if iOS's time runs out first.
/// A Mac app is not suspended when its audio stops, so there it does nothing.
@MainActor
private final class BackgroundTask {
    #if os(iOS)
    private var identifier = UIBackgroundTaskIdentifier.invalid

    init(name: String) {
        identifier = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            self?.end()
        }
    }

    func end() {
        guard identifier != .invalid else { return }
        UIApplication.shared.endBackgroundTask(identifier)
        identifier = .invalid
    }
    #else
    init(name: String) {}

    func end() {}
    #endif
}
