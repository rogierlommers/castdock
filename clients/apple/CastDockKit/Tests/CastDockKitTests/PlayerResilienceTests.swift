import AVFoundation
import os
import XCTest
@testable import CastDockKit

/// A one-shot gate a test opens when the code under test may go on.
final class Gate: @unchecked Sendable {
    private let state = OSAllocatedUnfairLock(initialState: (open: false, waiters: [CheckedContinuation<Void, Never>]()))

    func wait() async {
        await withCheckedContinuation { continuation in
            let isOpen = state.withLock { state in
                if !state.open { state.waiters.append(continuation) }
                return state.open
            }
            if isOpen { continuation.resume() }
        }
    }

    func open() {
        let waiters = state.withLock { state in
            state.open = true
            defer { state.waiters = [] }
            return state.waiters
        }
        waiters.forEach { $0.resume() }
    }
}

/// What a playback save sent, as recorded by a test's request handler.
struct RecordedSave: Equatable {
    let episodeID: String
    let position: Double
    let playing: Bool
    let completed: Bool
}

func recordedSave(_ request: URLRequest) -> RecordedSave? {
    guard request.httpMethod == "POST", let path = request.url?.path, path.hasSuffix("/playback"),
          let update = try? JSONSerialization.jsonObject(with: requestBody(request)) as? [String: Any] else { return nil }
    return RecordedSave(
        episodeID: path.split(separator: "/")[2].description,
        position: update["position"] as? Double ?? -1,
        playing: update["playing"] as? Bool ?? false,
        completed: update["completed"] as? Bool ?? false
    )
}

func ok(_ request: URLRequest, _ body: String = "{}", status: Int = 200, headers: [String: String]? = nil) -> (HTTPURLResponse, Data) {
    (HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!, Data(body.utf8))
}

final class PlayerResilienceTests: XCTestCase {
    override func tearDown() {
        TestURLProtocol.requestHandler = nil
        TestURLProtocol.responseDelivery = nil
        super.tearDown()
    }

    @MainActor
    private func makePlayer() -> (PlayerController, StubAVPlayer) {
        let engine = StubAVPlayer()
        let player = PlayerController(player: engine)
        player.cachedMediaURL = nil
        return (player, engine)
    }

    /// Records every playback save and answers everything with `body`.
    private func recordSaves(answering body: @escaping @Sendable (URLRequest) -> String = { _ in "{}" }) -> OSAllocatedUnfairLock<[RecordedSave]> {
        let saves = OSAllocatedUnfairLock(initialState: [RecordedSave]())
        TestURLProtocol.requestHandler = { request in
            if let save = recordedSave(request) { saves.withLock { $0.append(save) } }
            return ok(request, body(request))
        }
        return saves
    }

    @MainActor
    func testAPauseTheSystemMakesIsSaved() async throws {
        let (player, engine) = makePlayer()
        let saves = recordSaves()
        defer { player.stop() }
        await player.load(try makeEpisode(), client: try makeClient(), autoplay: true)
        player.playbackTimeDidChange(to: 20)
        try await waitUntil { saves.withLock { $0.count } == 1 }

        // Headphones are unplugged: AVPlayer pauses without the app asking for it.
        engine.simulateStatus(.paused)

        try await waitUntil { saves.withLock { $0.count } == 2 }
        XCTAssertEqual(saves.withLock { $0.last }, RecordedSave(episodeID: "1", position: 20, playing: false, completed: false))
        XCTAssertFalse(player.isPlaying)

        // The interruption that follows asks for the same pause again; it is not sent twice.
        player.pause()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(saves.withLock { $0.count }, 2)
    }

    @MainActor
    func testTheClockIsNotRecordedUntilANewEpisodeReachesItsResumePosition() async throws {
        let (player, engine) = makePlayer()
        let client = try makeClient()
        let saves = recordSaves()
        defer { player.stop() }
        await player.load(try makeEpisode(), client: client, autoplay: true)
        player.playbackTimeDidChange(to: 40)
        try await waitUntil { saves.withLock { $0.count } == 1 }

        // The next episode's media is still loading: its seek to position 12 has not landed.
        let seekLanded = Gate()
        engine.holdResumeSeeks { await seekLanded.wait() }
        let next = try JSONDecoder().decode(Episode.self, from: Data(episodeJSON(id: 2).utf8))
        let loading = Task { await player.load(next, client: client, autoplay: true) }
        try await waitUntil { player.episode?.id == 2 }

        XCTAssertFalse(player.isPlaying, "The previous episode must not keep playing under the new one's name.")
        // The player's clock still reports the previous episode's time, then the new item's zero.
        player.playbackTimeDidChange(to: 41)
        player.playbackTimeDidChange(to: 0)
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(player.currentTime, 12)
        XCTAssertEqual(saves.withLock { $0.filter { $0.episodeID == "2" } }, [], "Nothing may be saved for an episode that has not started.")

        seekLanded.open()
        await loading.value
        engine.holdResumeSeeks(until: nil)
        player.playbackTimeDidChange(to: 13)
        try await waitUntil { saves.withLock { $0.contains { $0.episodeID == "2" } } }
        XCTAssertEqual(saves.withLock { $0.last }, RecordedSave(episodeID: "2", position: 13, playing: true, completed: false))
    }

    @MainActor
    func testTheEndOfAnItemThatWasReplacedDoesNotCompleteTheLoadedEpisode() async throws {
        let (player, engine) = makePlayer()
        let saves = recordSaves()
        defer { player.stop() }
        await player.load(try makeEpisode(), client: try makeClient())
        let endedItem = try XCTUnwrap(engine.currentItem)

        // The notification is delivered, but another item is in place before its handler runs.
        NotificationCenter.default.post(name: .AVPlayerItemDidPlayToEndTime, object: endedItem)
        engine.replaceCurrentItem(with: AVPlayerItem(url: URL(string: "https://example.com/other.mp3")!))
        try await Task.sleep(for: .milliseconds(100))

        XCTAssertEqual(saves.withLock { $0 }, [])
        XCTAssertEqual(player.episode?.id, 1)
    }

    @MainActor
    func testACompletionThatCouldNotBeSavedIsSentByTheNextRefresh() async throws {
        let (player, _) = makePlayer()
        let client = try makeClient()
        let model = AppModel.isolated(configuration: nil, client: client, player: player)
        player.cachedMediaURL = nil
        player.completionRetryDelays = []
        defer { player.stop() }
        await player.load(try makeEpisode(), client: client, autoplay: true)
        player.playbackTimeDidChange(to: 60)

        // The episode ends while the phone is offline.
        TestURLProtocol.requestHandler = { _ in throw URLError(.notConnectedToInternet) }
        await player.playbackDidReachEnd()
        XCTAssertEqual(player.episode?.id, 1)
        XCTAssertFalse(player.isPlaying)

        // Still offline: leaving the app must not save the episode as merely paused at its end.
        await player.sync()

        let nextJSON = episodeJSON(id: 2, position: 0)
        let saves = recordSaves { request in
            switch request.url?.path {
            case "/api/home": #"{"inbox":[],"upNext":[\#(nextJSON)]}"#
            case "/api/episodes/1": episodeJSON(position: 55)
            case "/api/episodes/2": nextJSON
            default: "{}"
            }
        }
        await model.refresh()

        XCTAssertEqual(saves.withLock { $0 }, [RecordedSave(episodeID: "1", position: 60, playing: false, completed: true)])
        XCTAssertEqual(player.episode?.id, 2, "Up Next moves on once the completion is saved.")
        XCTAssertFalse(player.isPlaying, "A refresh must not start audio on its own.")
        XCTAssertNil(player.errorMessage)
    }

    @MainActor
    func testPlayOnAnEpisodeWhoseCompletionIsOwedSavesItAndPlaysTheNext() async throws {
        let (player, _) = makePlayer()
        let client = try makeClient()
        player.completionRetryDelays = []
        defer { player.stop() }
        await player.load(try makeEpisode(), client: client, autoplay: true)
        TestURLProtocol.requestHandler = { _ in throw URLError(.notConnectedToInternet) }
        await player.playbackDidReachEnd()

        let nextJSON = episodeJSON(id: 2, position: 0)
        let saves = recordSaves { request in
            switch request.url?.path {
            case "/api/home": #"{"inbox":[],"upNext":[\#(nextJSON)]}"#
            case "/api/episodes/2": nextJSON
            default: "{}"
            }
        }
        player.togglePlayback()

        try await waitUntil { player.episode?.id == 2 && player.isPlaying }
        XCTAssertEqual(saves.withLock { $0.first?.completed }, true)
    }

    @MainActor
    func testACachedFileThatWillNotPlayIsReplacedByThePublishersAudio() async throws {
        let (player, engine) = makePlayer()
        let cachedFile = FileManager.default.temporaryDirectory.appending(path: "CastDockTests-\(UUID().uuidString).mp3")
        let discarded = OSAllocatedUnfairLock(initialState: [Int64]())
        player.cachedMediaURL = { _ in cachedFile }
        player.onCachedMediaFailed = { episode in discarded.withLock { $0.append(episode.id) } }
        _ = recordSaves()
        defer { player.stop() }
        await player.load(try makeEpisode(), client: try makeClient(), autoplay: true)
        let cachedItem = try XCTUnwrap(engine.currentItem)
        XCTAssertEqual((cachedItem.asset as? AVURLAsset)?.url, cachedFile)
        player.playbackTimeDidChange(to: 25)

        await player.playbackFailed(for: cachedItem, reason: "Cannot Open")

        let remoteItem = try XCTUnwrap(engine.currentItem)
        XCTAssertEqual((remoteItem.asset as? AVURLAsset)?.url.absoluteString, "https://example.com/episode.mp3")
        XCTAssertEqual(discarded.withLock { $0 }, [1])
        XCTAssertEqual(engine.lastResumeSeekTime?.seconds, 25, "Playback continues where the cached file stopped.")
        XCTAssertTrue(player.isPlaying)
        XCTAssertNil(player.errorMessage)

        // A late failure report for the replaced item changes nothing.
        await player.playbackFailed(for: cachedItem, reason: "Cannot Open")
        XCTAssertTrue(player.isPlaying)

        // The publisher's audio fails too: now the listener is told.
        await player.playbackFailed(for: remoteItem, reason: "Cannot Open")
        XCTAssertFalse(player.isPlaying)
        XCTAssertEqual(player.errorMessage, "This episode could not be played: Cannot Open")

        // A failed item never plays again, so Play tries a new one from the same position.
        player.togglePlayback()
        try await waitUntil { player.isPlaying }
        XCTAssertFalse(engine.currentItem === remoteItem)
        XCTAssertEqual(engine.lastResumeSeekTime?.seconds, 25)
        XCTAssertNil(player.errorMessage)
    }

    @MainActor
    func testResumingAfterALongPauseContinuesWhereAnotherDeviceStopped() async throws {
        let (player, engine) = makePlayer()
        player.reconcileBeforeResumeAfter = 0
        let saves = recordSaves { _ in episodeJSON(position: 45) }
        defer { player.stop() }
        await player.load(try makeEpisode(), client: try makeClient())

        player.togglePlayback()

        try await waitUntil { player.isPlaying }
        XCTAssertEqual(player.currentTime, 45)
        XCTAssertEqual(engine.lastSeekTime?.seconds, 45)
        XCTAssertEqual(saves.withLock { $0 }, [], "Adopting the server's position is not a change to save.")
    }

    @MainActor
    func testResumingAnEpisodeFinishedOnAnotherDeviceDoesNotPlayItAgain() async throws {
        let (player, _) = makePlayer()
        player.reconcileBeforeResumeAfter = 0
        _ = recordSaves { _ in episodeJSON(completed: true, position: 60) }
        defer { player.stop() }
        await player.load(try makeEpisode(), client: try makeClient())

        player.togglePlayback()

        try await waitUntil { player.episode == nil }
        XCTAssertFalse(player.isPlaying)
    }

    @MainActor
    func testResumingDoesNotWaitForAServerThatDoesNotAnswer() async throws {
        let (player, _) = makePlayer()
        player.reconcileBeforeResumeAfter = 0
        player.resumeReconcileTimeout = .milliseconds(50)
        TestURLProtocol.requestHandler = { request in ok(request, episodeJSON(position: 45)) }
        TestURLProtocol.responseDelivery = { _, _ in }
        defer { player.stop() }
        await player.load(try makeEpisode(), client: try makeClient())

        player.togglePlayback()

        try await waitUntil { player.isPlaying }
        XCTAssertEqual(player.currentTime, 12)
    }

    @MainActor
    func testPauseWhileResumingIsComparedCancelsTheStart() async throws {
        let (player, _) = makePlayer()
        player.reconcileBeforeResumeAfter = 0
        let answer = OSAllocatedUnfairLock<(@Sendable () -> Void)?>(initialState: nil)
        TestURLProtocol.requestHandler = { request in ok(request, episodeJSON(position: 45)) }
        TestURLProtocol.responseDelivery = { _, deliver in answer.withLock { $0 = deliver } }
        defer { player.stop() }
        await player.load(try makeEpisode(), client: try makeClient())

        player.togglePlayback()
        try await waitUntil { answer.withLock { $0 != nil } }
        player.togglePlayback()
        answer.withLock { $0 }?()
        try await Task.sleep(for: .milliseconds(100))

        XCTAssertFalse(player.isPlaying)
        XCTAssertEqual(player.currentTime, 12)
    }
}
