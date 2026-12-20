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
    /// Called when the cached copy of an episode would not play, so the file can be deleted.
    var onCachedMediaFailed: ((Episode) async -> Void)?
    /// Where the Now Playing artwork comes from: the cached file when there is one, else the episode image.
    var artworkURL: ((Episode) -> URL?)?
    var artworkSession: URLSession = .shared

    private let player: AVPlayer
    private var client: APIClient?
    private var timeObserver: Any?
    private var endObserver: NSObjectProtocol?
    private var failureObserver: NSObjectProtocol?
    private var itemStatusObservation: NSKeyValueObservation?
    /// Whether the loaded item plays this device's cached file rather than the publisher's URL.
    private var loadedFromCache = false
    /// The loaded item failed. AVPlayer never plays a failed item again, so Play builds a new one.
    private var mediaFailed = false
    /// Set from the moment a new item is attached until its seek to the resume position lands.
    /// AVPlayer reports position 0 (or the previous item's position) in that window.
    private var resumeSeekPending = false
    /// The episode that played to its end while its completion could not be saved.
    private var unsavedCompletionEpisodeID: Int64?
    private var completionRetry: (id: UUID, task: Task<Void, Never>)?
    private var resumeTask: Task<Void, Never>?
    /// When the loaded episode's playback state last came from, or was accepted by, the server.
    private var lastServerExchangeAt = Date.distantPast
    /// A paused episode is compared with the server before it resumes once this much time has passed.
    var reconcileBeforeResumeAfter: TimeInterval = 10
    /// How long resuming waits for that comparison; tests shorten it.
    var resumeReconcileTimeout: Duration = .seconds(3)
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
    /// The change a save in flight is sending; a second request for the same change is not sent.
    private var savingPlaybackSyncRevision: Int?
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
            DispatchQueue.main.async { [weak self] in self?.playbackTimeDidChange(to: time.seconds) }
        }
    }

    /// One tick of the player's clock. A tick for an item that was unloaded, or that arrives before
    /// a newly loaded item has reached its resume position, carries no position for the shown
    /// episode: recording it would save 0, or the previous episode's position, against this one.
    func playbackTimeDidChange(to seconds: Double) {
        guard let item = player.currentItem, !resumeSeekPending, seconds.isFinite else { return }
        let position = max(seconds, 0)
        if isPlaying, currentTime != position { recordPlaybackChange() }
        currentTime = position
        let itemDuration = item.duration.seconds
        duration = itemDuration.isFinite ? itemDuration : 0
        updateNowPlaying()
        if isPlaying && Date().timeIntervalSince(lastPeriodicSync) >= 5 {
            lastPeriodicSync = Date()
            Task { await self.sync() }
        }
    }

    func load(_ episode: Episode, client: APIClient, autoplay: Bool = false) async {
        guard !Task.isCancelled else { return }
        cancelPlaybackStart()
        mediaLoadGeneration += 1
        let loadGeneration = mediaLoadGeneration
        let localMediaURL = await cachedMediaURL?(episode)
        guard !Task.isCancelled, mediaLoadGeneration == loadGeneration else { return }
        cancelResume()
        // Not cancelled: a completion loads the next episode from inside its own task, and one
        // for another episode ends at its next check of what is loaded.
        completionRetry = nil
        unsavedCompletionEpisodeID = nil
        // The previous episode must stop before this one is shown: while it kept playing, its
        // clock was recorded, and then saved, as this episode's position.
        resumeSeekPending = true
        player.pause()
        isPlaying = false
        playbackRevision += 1
        savedPlaybackSyncRevision = playbackSyncRevision
        lastServerExchangeAt = Date()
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
        loadedFromCache = localMediaURL != nil
        guard await attachMedia(at: url, resumeAt: resumePosition, generation: loadGeneration) else { return }
        updateNowPlaying()
        if autoplay { await playForSelection() }
    }

    /// Replaces the player's item and moves it to `resumeAt`. False when another load, or a stop,
    /// took over while the seek ran.
    private func attachMedia(at url: URL, resumeAt position: Double, generation: Int) async -> Bool {
        removeItemObservers()
        resumeSeekPending = true
        mediaFailed = false
        let item = AVPlayerItem(url: url)
        player.replaceCurrentItem(with: item)
        // The notifications hop to the main actor, where another episode may be loaded by the time
        // they run; they carry their item so a late one cannot be taken for the loaded episode's.
        endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self, weak item] _ in
            Task { @MainActor in
                guard let self, let item, self.player.currentItem === item else { return }
                await self.playbackDidReachEnd()
            }
        }
        failureObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: item, queue: .main) { [weak self, weak item] notification in
            let reason = (notification.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error)?.localizedDescription
            Task { @MainActor in
                guard let self, let item else { return }
                await self.playbackFailed(for: item, reason: reason)
            }
        }
        itemStatusObservation = item.observe(\.status, options: [.new]) { [weak self] item, _ in
            guard item.status == .failed else { return }
            let reason = item.error?.localizedDescription
            Task { @MainActor [weak self, weak item] in
                guard let self, let item else { return }
                await self.playbackFailed(for: item, reason: reason)
            }
        }
        let resumeAt = CMTime(seconds: position, preferredTimescale: 600)
        await player.seek(to: resumeAt, toleranceBefore: .zero, toleranceAfter: .zero)
        guard !Task.isCancelled, mediaLoadGeneration == generation else { return false }
        // Not the current item when a failed cached file was replaced while this seek ran; the
        // replacement clears the flag once its own seek lands, and the load goes on with it.
        if player.currentItem === item { resumeSeekPending = false }
        return true
    }

    private func removeItemObservers() {
        if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
        if let failureObserver { NotificationCenter.default.removeObserver(failureObserver) }
        endObserver = nil
        failureObserver = nil
        itemStatusObservation?.invalidate()
        itemStatusObservation = nil
    }

    /// The loaded item could not be played. A cached file that fails (a truncated download, an
    /// error page saved as audio) is deleted and the episode continues from the publisher's URL
    /// at the same position; anything else is reported, because AVPlayer fails silently.
    func playbackFailed(for item: AVPlayerItem, reason: String?) async {
        guard player.currentItem === item, let episode else { return }
        let wantedPlayback = isPlaying || startPlaybackTask != nil
        if loadedFromCache, let remoteURL = episode.enclosureURL {
            loadedFromCache = false
            cancelPlaybackStart()
            let generation = mediaLoadGeneration
            let position = currentTime
            await onCachedMediaFailed?(episode)
            guard mediaLoadGeneration == generation, self.episode?.id == episode.id else { return }
            guard await attachMedia(at: remoteURL, resumeAt: position, generation: generation) else { return }
            updateNowPlaying()
            if wantedPlayback { play() }
            return
        }
        cancelPlaybackStart()
        player.pause()
        isPlaying = false
        mediaFailed = true
        errors.media = reason.map { "This episode could not be played: \($0)" } ?? "This episode could not be played."
        updateNowPlaying()
        await sync()
    }

    private func unloadMedia() {
        removeItemObservers()
        resumeSeekPending = false
        mediaFailed = false
        loadedFromCache = false
        player.pause()
        player.replaceCurrentItem(with: nil)
        isPlaying = false
        updateNowPlaying()
    }

    public func togglePlayback() {
        if isPlaying || startPlaybackTask != nil || resumeTask != nil {
            pause()
        } else {
            resume()
        }
    }

    /// Play as the listener asks for it on a loaded episode (the play button, the Lock Screen, a
    /// headset). An episode that has been paused for a while may have been played further, or
    /// finished, on another device, so it is compared with the server first; the comparison is
    /// skipped when the server cannot be reached in time.
    func resume() {
        guard player.currentItem != nil, !isPlaying, startPlaybackTask == nil, resumeTask == nil else { return }
        guard let episode, let client, unsavedCompletionEpisodeID == nil,
              Date().timeIntervalSince(lastServerExchangeAt) >= reconcileBeforeResumeAfter else {
            play()
            return
        }
        let revision = playbackRevision
        let timeout = resumeReconcileTimeout
        resumeTask = Task { [weak self] in
            let latest = await Self.latestEpisode(id: episode.id, client: client, timeout: timeout)
            guard let self, !Task.isCancelled else { return }
            self.resumeTask = nil
            guard self.episode?.id == episode.id else { return }
            // A seek made while the request ran is newer than the answer.
            if let latest, self.playbackRevision == revision { await self.reconcileEpisode(latest) }
            // Finished elsewhere: reconciling stopped the player, and there is nothing to resume.
            guard !Task.isCancelled, self.episode?.id == episode.id else { return }
            self.play()
        }
    }

    private func cancelResume() {
        resumeTask?.cancel()
        resumeTask = nil
    }

    nonisolated private static func latestEpisode(id: Int64, client: APIClient, timeout: Duration) async -> Episode? {
        await withTaskGroup(of: Episode?.self) { group in
            group.addTask { try? await client.episode(id: id) }
            group.addTask {
                try? await Task.sleep(for: timeout)
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
    }

    @discardableResult
    func play() -> Task<Void, Never>? {
        guard player.currentItem != nil else { return nil }
        if let startPlaybackTask { return startPlaybackTask }
        if unsavedCompletionEpisodeID != nil, unsavedCompletionEpisodeID == episode?.id {
            // The episode is at its end and only its completion is missing: Play saves that and moves on.
            retryUnsavedCompletion(autoplayNext: true)
            return nil
        }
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
                if self.mediaFailed, let url = self.episode?.enclosureURL {
                    // For example a stream that failed while offline: try it again from where it stopped.
                    self.errors.media = nil
                    guard await self.attachMedia(at: url, resumeAt: self.currentTime, generation: self.mediaLoadGeneration) else { return }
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
        let pausedBySystem = isPlaying && !playing
        if pausedBySystem { recordPlaybackChange() }
        if isPlaying != playing { isPlaying = playing }
        updateNowPlaying()
        // A pause the system made (headphones unplugged, another app took the audio route) is
        // saved like one the listener made; otherwise the server keeps reporting the episode as playing.
        if pausedBySystem { Task { await self.sync() } }
    }

    /// Adopts the server's copy of the loaded, paused episode, unless this device holds newer
    /// progress that never reached the server (offline listening, a failed save): that is sent
    /// instead, so a refresh cannot rewind it.
    func reconcileEpisode(_ latest: Episode) async {
        guard episode?.id == latest.id, !isPlaying, startPlaybackTask == nil, !suppressPlaybackSync else { return }
        if unsavedCompletionEpisodeID == latest.id {
            if latest.completed {
                // An attempt that looked failed reached the server after all.
                adopt(latest)
            } else {
                // The server is reachable again: finish what the end of the episode could not save.
                await retryUnsavedCompletion(autoplayNext: false)?.value
            }
            return
        }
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
        lastServerExchangeAt = Date()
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
        cancelResume()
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
        // Moving back from the end means listening again; reaching the end again completes it.
        if target < maximum { unsavedCompletionEpisodeID = nil }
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
        cancelResume()
        completionRetry = nil
        unsavedCompletionEpisodeID = nil
        removeItemObservers()
        resumeSeekPending = false
        mediaFailed = false
        loadedFromCache = false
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
        // A system pause is reported twice (AVPlayer's state, then the interruption): one save is enough.
        guard !suppressPlaybackSync, unsavedCompletionEpisodeID == nil,
              playbackSyncRevision != savedPlaybackSyncRevision,
              playbackSyncRevision != savingPlaybackSyncRevision else { return }
        await save(completed: false)
    }

    private func recordPlaybackChange() {
        playbackRevision += 1
        playbackSyncRevision += 1
        lastPlaybackChangeAt = Date()
    }

    func pauseForPlayedTransition() {
        cancelResume()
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
    ///
    /// When every attempt fails (the episode ended offline) the completion stays owed: the next
    /// refresh that reaches the server, or the next Play, saves it through `retryUnsavedCompletion`.
    func playbackDidReachEnd() async {
        await completeLoadedEpisode(retryDelays: completionRetryDelays, autoplayNext: true)
    }

    /// Tries once more to save a completion that the end of the episode could not save.
    @discardableResult
    private func retryUnsavedCompletion(autoplayNext: Bool) -> Task<Void, Never>? {
        if let completionRetry { return completionRetry.task }
        guard unsavedCompletionEpisodeID != nil, unsavedCompletionEpisodeID == episode?.id else { return nil }
        let id = UUID()
        let task = Task { [weak self] in
            guard let self else { return }
            await self.completeLoadedEpisode(retryDelays: [], autoplayNext: autoplayNext)
            if self.completionRetry?.id == id { self.completionRetry = nil }
        }
        completionRetry = (id, task)
        return task
    }

    private func completeLoadedEpisode(retryDelays: [Duration], autoplayNext: Bool) async {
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
                guard retries < retryDelays.count else {
                    unsavedCompletionEpisodeID = episode.id
                    return
                }
                try? await Task.sleep(for: retryDelays[retries])
                retries += 1
                guard isCurrent() else { return }
            }
        }
        // Earlier attempts, now or when the episode ended, may have reached the server after all.
        let attemptedBefore = retries > 0 || unsavedCompletionEpisodeID == episode.id
        onSyncCompleted?(client, nil)
        errors.clearConnectivity()
        // Runs after the next episode loads, so the refresh it starts sees the new episode.
        defer { onPlaybackCompleted?(episode.id) }
        guard isCurrent() else { return }
        unsavedCompletionEpisodeID = nil
        savedPlaybackSyncRevision = playbackSyncRevision
        lastServerExchangeAt = Date()

        do {
            var nextID = response?.nextEpisodeUrl.flatMap { Int64($0.split(separator: "/").last ?? "") }
            if nextID == nil, attemptedBefore {
                // A failed attempt may have reached the server and advanced the queue already, so a
                // retry no longer reports the next episode; Up Next's head is the same episode.
                nextID = try await client.home().upNext.first?.id
            }
            guard let nextID, isCurrent() else { return }
            let next = try await client.episode(id: nextID)
            guard isCurrent() else { return }
            await load(next, client: client, autoplay: autoplayNext)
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
        savingPlaybackSyncRevision = revision
        defer { if savingPlaybackSyncRevision == revision { savingPlaybackSyncRevision = nil } }
        do {
            _ = try await client.savePlayback(episodeID: episode.id, update: playbackUpdate(completed: completed))
            onSyncCompleted?(client, nil)
            savedPlaybackSyncRevision = max(savedPlaybackSyncRevision, revision)
            lastServerExchangeAt = Date()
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
        commands.playCommand.addTarget { [weak self] _ in Task { @MainActor in self?.resume() }; return .success }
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
            guard let (bytes, response) = try? await session.bytes(for: request),
                  let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                  http.expectedContentLength <= Int64(maxArtworkBytes) else { return nil }
            // Read as it arrives, so a body without a declared length stops at the limit too
            // instead of being held in memory whole before it is measured.
            var body = Data()
            if http.expectedContentLength > 0 { body.reserveCapacity(Int(http.expectedContentLength)) }
            do {
                for try await byte in bytes {
                    guard body.count < maxArtworkBytes else { return nil }
                    body.append(byte)
                }
            } catch {
                return nil
            }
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
