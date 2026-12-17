import XCTest
import AVFoundation
import Combine
import CarPlay
import UIKit
import MediaPlayer
import os
@testable import CastDock

final class CastDockTests: XCTestCase {
    @MainActor
    func testCarPlayInstallsRootBeforeFetchingAndLeavesUnchangedPlaybackUnwritten() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: try carPlayConfiguration(), client: client, player: player)
        player.cachedMediaURL = nil
        await player.load(try makeEpisode(), client: client)
        let presenter = StubCarPlayPresenter()
        let events = OSAllocatedUnfairLock(initialState: [String]())
        presenter.onSetRoot = { events.withLock { $0.append("root") } }
        let latest = episodeJSON()
        TestURLProtocol.requestHandler = { request in
            events.withLock { $0.append("\(request.httpMethod ?? "GET") \(request.url!.path)") }
            let body = request.url?.path == "/api/home" ? #"{"inbox":[],"upNext":[]}"# : latest
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        let controller = CarPlayController(model: model, presenter: presenter)
        defer { controller.disconnect(); player.stop(); TestURLProtocol.requestHandler = nil }

        await controller.connect()

        XCTAssertTrue(presenter.root === controller.rootTemplate)
        XCTAssertEqual(controller.rootTemplate.templates.map(\.tabTitle), ["Up Next", "Inbox"])
        XCTAssertEqual(events.withLock { $0 }, ["root", "GET /api/home", "GET /api/episodes/1"])
        XCTAssertNil(model.lastSyncError)
    }

    @MainActor
    func testCarPlayShowsPhoneSetupWithoutFetchingAnUnconfiguredServer() async throws {
        let model = AppModel(configuration: nil, player: PlayerController(player: StubAVPlayer()))
        let presenter = StubCarPlayPresenter()
        let controller = CarPlayController(model: model, presenter: presenter)
        defer { controller.disconnect(); model.player.stop() }

        await controller.connect()

        XCTAssertEqual(controller.inboxTemplate.itemCount, 0)
        XCTAssertEqual(controller.inboxTemplate.emptyViewTitleVariants, ["Set up on iPhone"])
        XCTAssertFalse(controller.inboxTemplate.trailingNavigationBarButtons[0].isEnabled)
        XCTAssertFalse(controller.inboxTemplate.trailingNavigationBarButtons[1].isEnabled)
    }

    @MainActor
    func testCarPlayLoadingErrorsAndRecoveryPreservePreviouslyLoadedEpisodes() async throws {
        let model = AppModel(configuration: try carPlayConfiguration(), player: PlayerController(player: StubAVPlayer()))
        let controller = CarPlayController(model: model, presenter: StubCarPlayPresenter())
        defer { model.player.stop() }
        model.isLoading = true
        controller.updateTemplates()
        XCTAssertEqual(controller.inboxTemplate.emptyViewTitleVariants, ["Syncing…"])

        model.isLoading = false
        model.errorMessage = "The server is unavailable."
        controller.updateTemplates()
        XCTAssertEqual(controller.inboxTemplate.emptyViewTitleVariants, ["Unable to sync"])
        XCTAssertEqual(controller.inboxTemplate.emptyViewSubtitleVariants.first, model.errorMessage)

        model.inbox = [try makeEpisode()]
        controller.updateTemplates()
        XCTAssertEqual(controller.inboxTemplate.itemCount, 1)
        XCTAssertEqual(controller.inboxTemplate.sections.first?.header, "Sync failed · Showing previously loaded episodes")

        model.errorMessage = nil
        controller.updateTemplates()
        XCTAssertNil(controller.inboxTemplate.sections.first?.header)
        model.inbox = []
        controller.updateTemplates()
        XCTAssertEqual(controller.inboxTemplate.emptyViewTitleVariants, ["Inbox zero"])
        XCTAssertEqual(controller.upNextTemplate.emptyViewTitleVariants, ["Nothing queued"])
    }

    @MainActor
    func testCarPlayPagesWithinTheTemplateItemLimitWithoutChangingQueueOrder() throws {
        let model = AppModel(configuration: try carPlayConfiguration(), player: PlayerController(player: StubAVPlayer()))
        model.upNext = try (1...7).map { try JSONDecoder().decode(Episode.self, from: Data(episodeJSON(id: Int64($0)).utf8)) }
        let controller = CarPlayController(model: model, presenter: StubCarPlayPresenter(), itemLimit: 3)
        defer { model.player.stop() }
        controller.updateTemplates()

        for expected in [[1, 2], [3, 4], [5, 6], [7]] {
            let items = controller.upNextTemplate.sections[0].items.compactMap { $0 as? CPListItem }
            XCTAssertLessThanOrEqual(items.count, 3)
            XCTAssertEqual(items.compactMap { $0.userInfo as? Int64 }, expected.map { Int64($0) })
            if let more = items.last, more.text == "More episodes" {
                var completions = 0
                more.handler?(more) { completions += 1 }
                XCTAssertEqual(completions, 1)
            }
        }
        XCTAssertEqual(model.upNext.map(\.id), Array(1...7).map { Int64($0) })
        XCTAssertEqual(controller.upNextTemplate.leadingNavigationBarButtons.first?.title, "Previous")
    }

    @MainActor
    func testCarPlaySelectionUsesTheSharedPlayerAndFreshServerPlayback() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: try carPlayConfiguration(), client: client, player: player)
        player.cachedMediaURL = nil
        let presenter = StubCarPlayPresenter()
        let controller = CarPlayController(model: model, presenter: presenter)
        let latest = episodeJSON(position: 42, speed: 2)
        let requests = OSAllocatedUnfairLock(initialState: [String]())
        TestURLProtocol.requestHandler = { request in
            requests.withLock { $0.append("\(request.httpMethod ?? "GET") \(request.url!.path)") }
            let body = request.url?.path == "/api/home" ? #"{"inbox":[],"upNext":[]}"# : latest
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        defer { controller.disconnect(); player.stop(); TestURLProtocol.requestHandler = nil }
        await controller.connect()
        model.inbox = [try makeEpisode()]
        controller.updateTemplates()
        let item = try XCTUnwrap(controller.inboxTemplate.sections[0].items[0] as? CPListItem)
        let completed = expectation(description: "CarPlay finishes the selection spinner")
        var completionCount = 0

        item.handler?(item) { completionCount += 1; completed.fulfill() }
        await fulfillment(of: [completed], timeout: 2)

        XCTAssertEqual(completionCount, 1)
        XCTAssertTrue(model.player === player)
        XCTAssertEqual(player.episode?.id, 1)
        XCTAssertEqual(player.currentTime, 42)
        XCTAssertEqual(player.playbackRate, 2)
        XCTAssertTrue(player.isPlaying)
        XCTAssertTrue(presenter.shown.last === CPNowPlayingTemplate.shared)
        XCTAssertTrue(presenter.errors.isEmpty)
        XCTAssertEqual(requests.withLock { $0 }, ["GET /api/home", "GET /api/episodes/1"])

        controller.disconnect()
        XCTAssertTrue(player.isPlaying, "Disconnecting the car display must not stop the shared phone player.")
    }

    @MainActor
    func testCarPlayFailedSelectionCompletesAndShowsAnErrorWithoutStartingPlayback() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: try carPlayConfiguration(), client: client, player: player)
        let presenter = StubCarPlayPresenter()
        let controller = CarPlayController(model: model, presenter: presenter)
        TestURLProtocol.requestHandler = { request in
            if request.url?.path == "/api/episodes/1" { throw URLError(.notConnectedToInternet) }
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(#"{"inbox":[],"upNext":[]}"#.utf8))
        }
        defer { controller.disconnect(); player.stop(); TestURLProtocol.requestHandler = nil }
        await controller.connect()
        model.inbox = [try makeEpisode()]
        controller.updateTemplates()
        let item = try XCTUnwrap(controller.inboxTemplate.sections[0].items[0] as? CPListItem)
        let completed = expectation(description: "A failed selection finishes its spinner")

        item.handler?(item) { completed.fulfill() }
        await fulfillment(of: [completed], timeout: 2)

        XCTAssertFalse(player.isPlaying)
        XCTAssertNil(player.episode)
        XCTAssertEqual(presenter.errors, [URLError(.notConnectedToInternet).localizedDescription])
        XCTAssertTrue(presenter.shown.isEmpty)
    }

    @MainActor
    func testCarPlayDisconnectCancelsAnInFlightSelection() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: try carPlayConfiguration(), client: client, player: player)
        player.cachedMediaURL = nil
        let presenter = StubCarPlayPresenter()
        let controller = CarPlayController(model: model, presenter: presenter)
        let latest = episodeJSON()
        TestURLProtocol.requestHandler = { request in
            let body = request.url?.path == "/api/home" ? #"{"inbox":[],"upNext":[]}"# : latest
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        defer {
            controller.disconnect()
            player.stop()
            TestURLProtocol.requestHandler = nil
            TestURLProtocol.responseDelivery = nil
        }
        await controller.connect()
        model.inbox = [try makeEpisode()]
        controller.updateTemplates()
        let item = try XCTUnwrap(controller.inboxTemplate.sections[0].items[0] as? CPListItem)
        let requested = expectation(description: "Episode loading is in flight")
        let completed = expectation(description: "Canceled selection finishes its spinner")
        TestURLProtocol.responseDelivery = { _, _ in requested.fulfill() }

        item.handler?(item) { completed.fulfill() }
        await fulfillment(of: [requested], timeout: 2)
        controller.disconnect()
        await fulfillment(of: [completed], timeout: 2)

        XCTAssertNil(player.episode)
        XCTAssertFalse(player.isPlaying)
        XCTAssertTrue(presenter.shown.isEmpty)
        XCTAssertTrue(presenter.errors.isEmpty)
        XCTAssertNil(model.errorMessage, "Display cancellation is not a network error.")
    }

    @MainActor
    func testStoppedPlayerIgnoresAnOldMediaCacheLookup() async throws {
        let engine = StubAVPlayer()
        let player = PlayerController(player: engine)
        let requested = expectation(description: "Media lookup has started")
        var lookup: CheckedContinuation<URL?, Never>?
        player.cachedMediaURL = { _ in
            await withCheckedContinuation { continuation in
                lookup = continuation
                requested.fulfill()
            }
        }
        let client = try makeClient()
        let episode = try makeEpisode()
        let loading = Task { await player.load(episode, client: client, autoplay: true) }
        await fulfillment(of: [requested], timeout: 2)

        player.stop()
        lookup?.resume(returning: episode.enclosureURL)
        await loading.value

        XCTAssertNil(player.episode)
        XCTAssertNil(engine.currentItem)
        XCTAssertFalse(player.isPlaying)
    }

    @MainActor
    func testCarPlayDisconnectDuringAudioActivationDoesNotStartTheCanceledSelection() async throws {
        let activating = expectation(description: "The selected episode is activating audio")
        let deactivated = expectation(description: "The canceled request relinquishes audio")
        let release = DispatchSemaphore(value: 0)
        let session = PlaybackAudioSession(
            activate: {
                activating.fulfill()
                guard release.wait(timeout: .now() + 3) == .success else { throw APIError.invalidResponse }
            },
            deactivate: { deactivated.fulfill() }
        )
        let engine = StubAVPlayer()
        let player = PlayerController(player: engine, audioSession: session)
        let model = AppModel(configuration: try carPlayConfiguration(), client: try makeClient(), player: player)
        player.cachedMediaURL = nil
        let presenter = StubCarPlayPresenter()
        let controller = CarPlayController(model: model, presenter: presenter)
        let latest = episodeJSON()
        TestURLProtocol.requestHandler = { request in
            let body = request.url?.path == "/api/home" ? #"{"inbox":[],"upNext":[]}"# : latest
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        defer { release.signal(); controller.disconnect(); player.stop(); TestURLProtocol.requestHandler = nil }
        await controller.connect()
        model.inbox = [try makeEpisode()]
        controller.updateTemplates()
        let item = try XCTUnwrap(controller.inboxTemplate.sections[0].items[0] as? CPListItem)
        let completed = expectation(description: "The canceled selection completes")

        item.handler?(item) { completed.fulfill() }
        await fulfillment(of: [activating], timeout: 2)
        controller.disconnect()
        release.signal()
        await fulfillment(of: [completed, deactivated], timeout: 2)

        XCTAssertEqual(engine.timeControlStatus, .paused)
        XCTAssertFalse(player.isPlaying)
        XCTAssertTrue(presenter.shown.isEmpty)
        XCTAssertTrue(presenter.errors.isEmpty)
    }

    @MainActor
    func testReselectingTheCurrentEpisodeInvalidatesAnOlderMediaLookup() async throws {
        let client = try makeClient()
        let engine = StubAVPlayer()
        let player = PlayerController(player: engine)
        let model = AppModel(configuration: try carPlayConfiguration(), client: client, player: player)
        player.cachedMediaURL = nil
        let currentJSON = episodeJSON(id: 2).replacingOccurrences(of: "https://example.com/episode.mp3", with: "https://example.com/current.mp3")
        let current = try JSONDecoder().decode(Episode.self, from: Data(currentJSON.utf8))
        await player.load(current, client: client)
        let lookupStarted = expectation(description: "The older selection is waiting for cached media")
        var lookup: CheckedContinuation<URL?, Never>?
        player.cachedMediaURL = { _ in
            await withCheckedContinuation { continuation in
                lookup = continuation
                lookupStarted.fulfill()
            }
        }
        let olderJSON = episodeJSON()
        TestURLProtocol.requestHandler = { request in
            (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(olderJSON.utf8))
        }
        defer { player.stop(); TestURLProtocol.requestHandler = nil }
        let older = try makeEpisode()

        let olderSelection = Task { await model.playNow(older) }
        await fulfillment(of: [lookupStarted], timeout: 2)
        let currentSucceeded = await model.playNow(current)
        lookup?.resume(returning: older.enclosureURL)
        let olderSucceeded = await olderSelection.value

        XCTAssertTrue(currentSucceeded)
        XCTAssertFalse(olderSucceeded)
        XCTAssertEqual(player.episode?.id, current.id)
        let asset = try XCTUnwrap(engine.currentItem?.asset as? AVURLAsset)
        XCTAssertEqual(asset.url, current.enclosureURL)
        XCTAssertTrue(player.isPlaying)
        XCTAssertNil(model.errorMessage)
    }

    @MainActor
    func testCarPlaySceneManifestKeepsThePhoneSceneUnderSwiftUI() throws {
        let manifest = try XCTUnwrap(Bundle.main.infoDictionary?["UIApplicationSceneManifest"] as? [String: Any])
        XCTAssertEqual(manifest["UIApplicationSupportsMultipleScenes"] as? Bool, true)
        let configurations = try XCTUnwrap(manifest["UISceneConfigurations"] as? [String: Any])
        let carPlay = try XCTUnwrap(configurations["CPTemplateApplicationSceneSessionRoleApplication"] as? [[String: String]])
        XCTAssertEqual(carPlay.first?["UISceneClassName"], "CPTemplateApplicationScene")
        XCTAssertEqual(carPlay.first?["UISceneDelegateClassName"], "CastDock.CarPlaySceneDelegate")
        XCTAssertNil(configurations["UIWindowSceneSessionRoleApplication"], "The phone scene must remain SwiftUI-managed.")
        XCTAssertFalse(CastDockAppDelegate().responds(to: #selector(UIApplicationDelegate.application(_:configurationForConnecting:options:))), "Forwarding SwiftUI's existing scene configuration back to SwiftUI causes recursive scene delegation.")
    }

    private func carPlayConfiguration() throws -> ServerConfiguration {
        try ServerConfiguration.make(url: "https://castdock.example", username: "", password: "")
    }

    @MainActor
    func testNewerPhoneOrCarPlaySelectionWinsOverAnOlderEpisodeResponse() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: try carPlayConfiguration(), client: client, player: player)
        player.cachedMediaURL = nil
        let first = try makeEpisode()
        let secondJSON = episodeJSON(id: 2)
        let second = try JSONDecoder().decode(Episode.self, from: Data(secondJSON.utf8))
        let requested = expectation(description: "The earlier episode request is delayed")
        let oldResponse = OSAllocatedUnfairLock<(@Sendable () -> Void)?>(initialState: nil)
        let firstJSON = episodeJSON()
        TestURLProtocol.requestHandler = { request in
            let body = request.url?.path == "/api/episodes/2" ? secondJSON : firstJSON
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        TestURLProtocol.responseDelivery = { request, deliver in
            if request.url?.path == "/api/episodes/1" {
                oldResponse.withLock { $0 = deliver }
                requested.fulfill()
            } else {
                deliver()
            }
        }
        defer {
            player.stop()
            TestURLProtocol.requestHandler = nil
            TestURLProtocol.responseDelivery = nil
        }

        let olderSelection = Task { await model.playNow(first) }
        await fulfillment(of: [requested], timeout: 2)
        let newerSucceeded = await model.playNow(second)
        try XCTUnwrap(oldResponse.withLock { $0 })()
        let olderSucceeded = await olderSelection.value

        XCTAssertTrue(newerSucceeded)
        XCTAssertFalse(olderSucceeded)
        XCTAssertEqual(player.episode?.id, 2)
        XCTAssertTrue(player.isPlaying)
        XCTAssertNil(model.errorMessage)
    }

    func testNetworkEventStreamParserReadsSnapshotsAndIgnoresKeepalivesAndOtherEvents() throws {
        var parser = NetworkEventStreamParser()
        let snapshot = #"[{"occurredAt":"2026-12-14T10:00:00Z","client":"web","description":"Home synchronized","method":"GET","path":"/api/home","status":200}]"#
        XCTAssertNil(try parser.consume(": keepalive"))
        XCTAssertNil(try parser.consume("event: other"))
        XCTAssertNil(try parser.consume("data: [1]"))
        XCTAssertNil(try parser.consume("event: network-events"))
        let events = try XCTUnwrap(parser.consume("data: \(snapshot)"))
        XCTAssertEqual(events.map(\.description), ["Home synchronized"])
        XCTAssertNil(try parser.consume("data: \(snapshot)"), "Data without a new event name is not a snapshot.")
        XCTAssertNil(try parser.consume("event: network-events"))
        XCTAssertThrowsError(try parser.consume("data: {not json"))
    }

    func testNetworkEventSnapshotsStreamFromTheServer() async throws {
        let client = try makeClient()
        let body = """
        : keepalive

        event: network-events
        data: [\(networkEventJSON(at: "2026-12-14T10:00:01Z", description: "Episode queued", status: 404)),\(networkEventJSON(at: "2026-12-14T10:00:00Z", description: "Home synchronized"))]

        event: network-events
        data: []

        """
        let requests = OSAllocatedUnfairLock<[URLRequest]>(initialState: [])
        TestURLProtocol.requestHandler = { request in
            requests.withLock { $0.append(request) }
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "text/event-stream"])!, Data(body.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil }

        var snapshots: [[SystemInfo.NetworkEvent]] = []
        for try await snapshot in client.networkEventSnapshots() { snapshots.append(snapshot) }

        XCTAssertEqual(snapshots.map { $0.map(\.description) }, [["Episode queued", "Home synchronized"], []])
        XCTAssertEqual(snapshots.first?.first?.status, 404)
        let request = try XCTUnwrap(requests.withLock { $0.first })
        XCTAssertEqual(request.url?.path, "/api/system/network-events/stream")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-CastDock-Client"), "ios")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Accept"), "text/event-stream")
    }

    @MainActor
    func testNetworkEventFeedHighlightsOnlyArrivalsAndKeepsEachHighlightForItsDuration() async throws {
        let feed = NetworkEventFeed(highlightDuration: .milliseconds(300), retryDelays: [])
        let older = try networkEvent(at: "2026-12-14T10:00:00Z", description: "older")
        let newer = try networkEvent(at: "2026-12-14T10:00:01Z", description: "newer")
        feed.seed([older, newer])
        XCTAssertEqual(feed.rows.map(\.event.description), ["newer", "older"])
        XCTAssertTrue(feed.freshIDs.isEmpty, "The first snapshot is the baseline.")

        let (stream, continuation) = AsyncThrowingStream<[SystemInfo.NetworkEvent], Error>.makeStream()
        let running = Task { await feed.run { stream } }
        defer { running.cancel() }
        continuation.yield([newer, older])
        try await waitUntil { feed.connection == .live }
        XCTAssertTrue(feed.freshIDs.isEmpty)

        let arrived = try networkEvent(at: "2026-12-14T10:00:02Z", description: "arrived")
        continuation.yield([arrived, newer, older])
        try await waitUntil { feed.freshIDs.count == 1 }
        XCTAssertEqual(feed.rows.first?.event.description, "arrived")
        XCTAssertEqual(feed.freshIDs, [feed.rows[0].id])
        let existingIDs = feed.rows.dropFirst().map(\.id)

        try await Task.sleep(for: .milliseconds(150))
        let followed = try networkEvent(at: "2026-12-14T10:00:03Z", description: "followed")
        continuation.yield([followed, arrived, newer, older])
        try await waitUntil { feed.freshIDs.count == 2 }
        XCTAssertEqual(Array(feed.rows.dropFirst(2).map(\.id)), existingIDs, "Prepending keeps existing row IDs.")

        // "arrived" expires first; "followed" keeps its own highlight a little longer.
        try await waitUntil { feed.freshIDs.count == 1 }
        XCTAssertEqual(feed.freshIDs, [feed.rows[0].id])
        try await waitUntil { feed.freshIDs.isEmpty }
    }

    @MainActor
    func testNetworkEventFeedKeepsRowsAndReportsDisconnectedWhenTheStreamFails() async throws {
        let feed = NetworkEventFeed(retryDelays: [])
        feed.seed([try networkEvent(at: "2026-12-14T10:00:00Z", description: "keep me")])
        await feed.run { AsyncThrowingStream { $0.finish(throwing: APIError.invalidResponse) } }
        XCTAssertEqual(feed.connection, .disconnected)
        XCTAssertEqual(feed.rows.map(\.event.description), ["keep me"])
    }

    func testNetworkEventStableIDsDistinguishIdenticalEvents() throws {
        let event = try networkEvent(at: "2026-12-14T10:00:00Z", description: "same")
        let first = NetworkEventFeed.withStableIDs([event, event])
        XCTAssertEqual(Set(first.map(\.id)).count, 2)
        let later = NetworkEventFeed.withStableIDs([event, event, event])
        XCTAssertEqual(Array(later.dropFirst().map(\.id)), first.map(\.id))
    }

    private func networkEventJSON(at occurredAt: String, description: String, status: Int = 200) -> String {
        #"{"occurredAt":"\#(occurredAt)","client":"web","description":"\#(description)","method":"GET","path":"/api/home","status":\#(status)}"#
    }

    private func networkEvent(at occurredAt: String, description: String) throws -> SystemInfo.NetworkEvent {
        try JSONDecoder().decode(SystemInfo.NetworkEvent.self, from: Data(networkEventJSON(at: occurredAt, description: description).utf8))
    }

    @MainActor
    private func waitUntil(timeout: Duration = .seconds(2), _ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + timeout
        while !condition() {
            guard ContinuousClock.now < deadline else { return XCTFail("Timed out waiting for condition") }
            try await Task.sleep(for: .milliseconds(10))
        }
    }

    @MainActor
    func testRefreshDuringUpNextAdvanceDoesNotStopTheNextEpisode() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: try carPlayConfiguration(), client: client, player: player)
        player.cachedMediaURL = nil
        let finishedJSON = episodeJSON(id: 1, completed: true, position: 60)
        let nextJSON = episodeJSON(id: 2, position: 0)
        TestURLProtocol.requestHandler = { request in
            let body: String
            switch (request.httpMethod, request.url?.path) {
            case ("POST", "/api/episodes/1/playback"): body = #"{"nextEpisodeUrl":"/episodes/2"}"#
            case (_, "/api/home"): body = #"{"inbox":[],"upNext":[\#(nextJSON)]}"#
            case (_, "/api/episodes/1"): body = finishedJSON
            case (_, "/api/episodes/2"): body = nextJSON
            default: body = "{}"
            }
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        defer { player.stop(); TestURLProtocol.requestHandler = nil }
        await player.load(try makeEpisode(), client: client)

        // Hold the next episode's load while a refresh (for example, unlocking the phone) completes.
        let lookupStarted = expectation(description: "The next episode is loading")
        var lookup: CheckedContinuation<URL?, Never>?
        player.cachedMediaURL = { _ in
            await withCheckedContinuation { continuation in
                lookup = continuation
                lookupStarted.fulfill()
            }
        }
        let advance = Task { await player.playbackDidReachEnd() }
        await fulfillment(of: [lookupStarted], timeout: 2)
        await model.refresh()
        lookup?.resume(returning: nil)
        await advance.value

        XCTAssertEqual(player.episode?.id, 2)
        XCTAssertTrue(player.isPlaying)
        XCTAssertNil(player.errorMessage)
    }

    @MainActor
    func testFailedCompletionIsRetriedAndStillAdvancesUpNext() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        player.cachedMediaURL = nil
        player.completionRetryDelays = [.milliseconds(10)]
        let nextJSON = episodeJSON(id: 2, position: 0)
        let attempts = OSAllocatedUnfairLock(initialState: 0)
        TestURLProtocol.requestHandler = { request in
            let body: String
            switch (request.httpMethod, request.url?.path) {
            case ("POST", "/api/episodes/1/playback"):
                // The first attempt reaches the server but its response is lost; the retry then finds
                // the episode already archived, so the server reports no next episode.
                if attempts.withLock({ $0 += 1; return $0 }) == 1 { throw URLError(.networkConnectionLost) }
                body = "{}"
            case (_, "/api/home"): body = #"{"inbox":[],"upNext":[\#(nextJSON)]}"#
            case (_, "/api/episodes/2"): body = nextJSON
            default: body = "{}"
            }
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        defer { player.stop(); TestURLProtocol.requestHandler = nil }
        await player.load(try makeEpisode(), client: client)

        await player.playbackDidReachEnd()

        XCTAssertEqual(attempts.withLock { $0 }, 2)
        XCTAssertEqual(player.episode?.id, 2)
        XCTAssertTrue(player.isPlaying)
        XCTAssertNil(player.errorMessage)
    }

    @MainActor
    func testCanceledDisplayRefreshDoesNotRecordASyncError() async throws {
        let model = AppModel(configuration: try carPlayConfiguration(), client: try makeClient(), player: PlayerController(player: StubAVPlayer()))
        let requested = expectation(description: "Refresh is waiting for a response")
        TestURLProtocol.responseDelivery = { _, _ in requested.fulfill() }
        defer { TestURLProtocol.responseDelivery = nil; model.player.stop() }

        let refresh = Task { await model.refresh() }
        await fulfillment(of: [requested], timeout: 2)
        refresh.cancel()
        await refresh.value

        XCTAssertNil(model.errorMessage)
        XCTAssertNil(model.lastSyncError)
        XCTAssertNil(model.lastSyncAt)
        XCTAssertFalse(model.isLoading)
    }

    @MainActor
    func testCarPlayObservesPhoneLibraryChangesAndStopsObservingAfterDisconnect() async throws {
        let model = AppModel(configuration: try carPlayConfiguration(), client: try makeClient(), player: PlayerController(player: StubAVPlayer()))
        let presenter = StubCarPlayPresenter()
        let controller = CarPlayController(model: model, presenter: presenter)
        TestURLProtocol.requestHandler = { request in
            (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(#"{"inbox":[],"upNext":[]}"#.utf8))
        }
        defer { controller.disconnect(); model.player.stop(); TestURLProtocol.requestHandler = nil }
        await controller.connect()

        model.inbox = [try makeEpisode()]
        // Drain the actor work queued by objectWillChange without a time-based sleep.
        await Task.yield()
        await Task.yield()
        XCTAssertEqual(controller.inboxTemplate.itemCount, 1)
        let firstItem = controller.inboxTemplate.sections[0].items[0]
        controller.updateTemplates()
        XCTAssertTrue(firstItem === controller.inboxTemplate.sections[0].items[0], "An unchanged snapshot must not recreate list items.")

        controller.disconnect()
        model.inbox = []
        await Task.yield()
        await Task.yield()
        XCTAssertEqual(controller.inboxTemplate.itemCount, 1, "A disconnected scene must release its model observation.")
    }

    @MainActor
    func testSyncStatusRecordsSuccessFailureAndRecovery() async throws {
        let model = AppModel(configuration: nil, client: try makeClient(), player: PlayerController(player: StubAVPlayer()))
        defer { TestURLProtocol.requestHandler = nil; model.player.stop() }
        XCTAssertNil(model.lastSyncAt)
        XCTAssertNil(model.lastSyncError)

        TestURLProtocol.requestHandler = { _ in throw URLError(.notConnectedToInternet) }
        let firstResult = await model.syncNow()
        XCTAssertFalse(firstResult)
        XCTAssertNil(model.lastSyncAt, "A failed first sync must not invent a successful timestamp.")
        XCTAssertNotNil(model.lastSyncError)

        TestURLProtocol.requestHandler = { request in
            (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(#"{"inbox":[],"upNext":[]}"#.utf8))
        }
        let beforeSync = Date()
        let recovered = await model.syncNow()
        XCTAssertTrue(recovered)
        let lastSuccess = try XCTUnwrap(model.lastSyncAt)
        XCTAssertGreaterThanOrEqual(lastSuccess, beforeSync)
        XCTAssertLessThanOrEqual(lastSuccess, Date())
        XCTAssertNil(model.lastSyncError)

        TestURLProtocol.requestHandler = { _ in throw URLError(.timedOut) }
        await model.refresh()
        XCTAssertEqual(model.lastSyncAt, lastSuccess, "A failed refresh must preserve the previous success time.")
        XCTAssertEqual(model.lastSyncError, URLError(.timedOut).localizedDescription)

        await model.disconnect()
        XCTAssertNil(model.lastSyncAt)
        XCTAssertNil(model.lastSyncError)
    }

    @MainActor
    func testSyncStatusWaitsForPausedEpisodeReconciliation() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: nil, client: client, player: player)
        player.cachedMediaURL = nil
        await player.load(try makeEpisode(), client: client)
        TestURLProtocol.requestHandler = { request in
            if request.url?.path == "/api/episodes/1" { throw URLError(.timedOut) }
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(#"{"inbox":[],"upNext":[]}"#.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil; player.stop() }

        let succeeded = await model.syncNow()

        XCTAssertFalse(succeeded)
        XCTAssertNil(model.lastSyncAt, "Loading Home alone is not a successful full refresh.")
        XCTAssertNotNil(model.lastSyncError)
    }

    @MainActor
    func testPlaybackSyncUpdatesFooterAndRecoversFromErrors() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: nil, client: client, player: player)
        player.cachedMediaURL = nil
        await player.load(try makeEpisode(), client: client, autoplay: true)
        defer { TestURLProtocol.requestHandler = nil; player.stop() }
        TestURLProtocol.requestHandler = { _ in throw URLError(.notConnectedToInternet) }

        await player.sync()
        XCTAssertNotNil(model.lastSyncError)
        XCTAssertNil(model.lastSyncAt)

        TestURLProtocol.requestHandler = { request in
            XCTAssertEqual(request.url?.path, "/api/episodes/1/playback")
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(#"{}"#.utf8))
        }
        await player.sync()
        XCTAssertNil(model.lastSyncError)
        XCTAssertNotNil(model.lastSyncAt)
    }

    @MainActor
    func testReturningFromBackgroundDoesNotOverwriteWebPlaybackBeforeRefreshing() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: nil, client: client, player: player)
        // Avoid media-cache work and external media requests in lifecycle tests.
        player.cachedMediaURL = nil
        await player.load(try makeEpisode(), client: client)
        let requests = OSAllocatedUnfairLock(initialState: [String]())
        TestURLProtocol.requestHandler = { request in
            requests.withLock { $0.append("\(request.httpMethod ?? "GET") \(request.url!.path)") }
            let body = request.url!.path == "/api/home"
                ? #"{"inbox":[],"upNext":[]}"#
                : #"{}"#
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil; player.stop() }

        await model.handleScenePhaseChange(from: .background, to: .inactive)
        await model.handleScenePhaseChange(from: .active, to: .inactive)
        await model.handleScenePhaseChange(from: .inactive, to: .background)

        XCTAssertEqual(requests.withLock { $0 }, [], "Returning to the app must not POST stale playback over web changes.")
    }

    @MainActor
    func testForegroundRefreshClearsAnEpisodeCompletedOnTheWeb() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: nil, client: client, player: player)
        player.cachedMediaURL = nil
        await player.load(try makeEpisode(), client: client)
        let completedEpisode = episodeJSON(completed: true)
        let requests = OSAllocatedUnfairLock(initialState: [String]())
        TestURLProtocol.requestHandler = { request in
            requests.withLock { $0.append(request.url!.path) }
            let body = request.url!.path == "/api/home"
                ? #"{"inbox":[],"upNext":[]}"#
                : completedEpisode
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil; player.stop() }

        await model.handleScenePhaseChange(from: .inactive, to: .active)

        XCTAssertNil(player.episode, "Now Playing must not retain an episode completed on another client.")
        XCTAssertEqual(requests.withLock { $0 }, ["/api/home", "/api/episodes/1"])
        XCTAssertTrue(model.inbox.isEmpty)
        XCTAssertTrue(model.upNext.isEmpty)
    }

    @MainActor
    func testUnsubscribeDeletesTheFeedAndStopsItsLoadedEpisode() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: nil, client: client, player: player)
        player.cachedMediaURL = nil
        await player.load(try makeEpisode(), client: client)
        let requests = OSAllocatedUnfairLock(initialState: [String]())
        TestURLProtocol.requestHandler = { request in
            requests.withLock { $0.append("\(request.httpMethod ?? "") \(request.url!.path)") }
            if request.httpMethod == "DELETE" {
                XCTAssertEqual(request.value(forHTTPHeaderField: "X-CastDock-Client"), "ios")
                return (HTTPURLResponse(url: request.url!, statusCode: 204, httpVersion: nil, headerFields: nil)!, Data())
            }
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(#"{"inbox":[],"upNext":[]}"#.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil; player.stop() }

        let succeeded = await model.unsubscribe(feedID: 2)

        XCTAssertTrue(succeeded)
        XCTAssertNil(player.episode, "An episode of the removed subscription must leave Now Playing.")
        XCTAssertEqual(requests.withLock { $0 }.first, "DELETE /api/feeds/2")
        XCTAssertTrue(requests.withLock { $0 }.contains("GET /api/home"))
    }

    @MainActor
    func testFailedUnsubscribeKeepsTheLoadedEpisode() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: nil, client: client, player: player)
        player.cachedMediaURL = nil
        await player.load(try makeEpisode(), client: client)
        TestURLProtocol.requestHandler = { request in
            let body = #"{"error":{"code":"internal_error","message":"The request could not be completed."}}"#
            return (HTTPURLResponse(url: request.url!, statusCode: 500, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil; player.stop() }

        let succeeded = await model.unsubscribe(feedID: 2)

        XCTAssertFalse(succeeded)
        XCTAssertEqual(player.episode?.id, 1)
        XCTAssertEqual(model.errorMessage, "The request could not be completed.")
    }

    @MainActor
    func testForegroundRefreshAdoptsPausedPlaybackAndLatestLists() async throws {
        let client = try makeClient()
        let engine = StubAVPlayer()
        let player = PlayerController(player: engine)
        let model = AppModel(configuration: nil, client: client, player: player)
        player.cachedMediaURL = nil
        await player.load(try makeEpisode(), client: client)
        let latestEpisode = episodeJSON(position: 42, speed: 2)
        let latestHome = #"{"inbox":[\#(latestEpisode)],"upNext":[]}"#
        TestURLProtocol.requestHandler = { request in
            let body = request.url!.path == "/api/home" ? latestHome : latestEpisode
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil; player.stop() }

        await model.handleScenePhaseChange(from: .inactive, to: .active)

        XCTAssertEqual(model.inbox.map(\.id), [1])
        XCTAssertEqual(player.currentTime, 42)
        XCTAssertEqual(engine.lastSeekTime?.seconds, 42)
        XCTAssertEqual(player.playbackRate, 2)
        XCTAssertFalse(player.isPlaying)
    }

    @MainActor
    func testForegroundRefreshDoesNotRepositionOrStopActivePlayback() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: nil, client: client, player: player)
        player.cachedMediaURL = nil
        await player.load(try makeEpisode(), client: client, autoplay: true)
        let requests = OSAllocatedUnfairLock(initialState: [String]())
        TestURLProtocol.requestHandler = { request in
            requests.withLock { $0.append(request.url!.path) }
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(#"{"inbox":[],"upNext":[]}"#.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil; player.stop() }

        await model.handleScenePhaseChange(from: .inactive, to: .active)

        XCTAssertTrue(player.isPlaying)
        XCTAssertEqual(player.episode?.id, 1)
        XCTAssertEqual(player.currentTime, 12)
        XCTAssertEqual(requests.withLock { $0 }, ["/api/home"])
    }

    @MainActor
    func testPlayerObservesExternalPausesAndKeepsPauseAvailableWhileBuffering() async throws {
        let engine = StubAVPlayer()
        let player = PlayerController(player: engine)
        await player.load(try makeEpisode(), client: try makeClient(), autoplay: true)
        defer { player.stop() }
        engine.simulateStatus(.waitingToPlayAtSpecifiedRate)
        player.reconcilePlaybackState()
        XCTAssertTrue(player.isPlaying, "Buffering must still allow the user to pause playback.")
        let paused = expectation(description: "AVPlayer's external pause updates the button")
        let observation = player.$isPlaying.dropFirst().filter { !$0 }.prefix(1).sink { _ in paused.fulfill() }
        defer { observation.cancel() }

        engine.simulateStatus(.paused)

        await fulfillment(of: [paused], timeout: 2)
        XCTAssertFalse(player.isPlaying)
    }

    @MainActor
    func testAudioInterruptionUpdatesThePlayButtonWithoutAutoResuming() async throws {
        let engine = StubAVPlayer()
        let player = PlayerController(player: engine)
        await player.load(try makeEpisode(), client: try makeClient(), autoplay: true)
        defer { player.stop() }
        XCTAssertTrue(player.isPlaying)
        let paused = expectation(description: "Interruption changes the button to Play")
        let saved = expectation(description: "Interrupted playback saves its paused state")
        TestURLProtocol.requestHandler = { request in
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.path, "/api/episodes/1/playback")
            saved.fulfill()
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(#"{}"#.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil }
        let observation = player.$isPlaying.dropFirst().filter { !$0 }.prefix(1).sink { _ in paused.fulfill() }
        defer { observation.cancel() }

        NotificationCenter.default.post(
            name: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue]
        )
        await fulfillment(of: [paused, saved], timeout: 2)
        XCTAssertFalse(player.isPlaying)
        NotificationCenter.default.post(
            name: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            userInfo: [
                AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.ended.rawValue,
                AVAudioSessionInterruptionOptionKey: AVAudioSession.InterruptionOptions.shouldResume.rawValue,
            ]
        )
        await Task.yield()
        XCTAssertFalse(player.isPlaying, "Returning to CastDock must not take audio back automatically.")
    }

    @MainActor
    func testInterruptionWhileAlreadyPausedDoesNotWriteStalePlayback() async throws {
        let player = PlayerController(player: StubAVPlayer())
        await player.load(try makeEpisode(), client: try makeClient())
        defer { player.stop() }
        let staleWrite = expectation(description: "An unchanged paused episode must not be posted")
        staleWrite.isInverted = true
        TestURLProtocol.requestHandler = { request in
            staleWrite.fulfill()
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(#"{}"#.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil }

        postInterruption()

        await fulfillment(of: [staleWrite], timeout: 0.3)
        XCTAssertFalse(player.isPlaying)
    }

    @MainActor
    func testInterruptionStillSavesWhenAVPlayerPausesBeforeTheNotification() async throws {
        let engine = StubAVPlayer()
        let player = PlayerController(player: engine)
        await player.load(try makeEpisode(), client: try makeClient(), autoplay: true)
        defer { player.stop() }
        let saved = expectation(description: "AVPlayer's interrupted pause is persisted")
        TestURLProtocol.requestHandler = { request in
            saved.fulfill()
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(#"{}"#.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil }

        engine.simulateStatus(.paused)
        player.reconcilePlaybackState()
        XCTAssertFalse(player.isPlaying)
        postInterruption()

        await fulfillment(of: [saved], timeout: 2)
    }

    @MainActor
    func testDelayedForegroundResponseDoesNotUndoAConfirmedSpeedChange() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: nil, client: client, player: player)
        player.cachedMediaURL = nil
        await player.load(try makeEpisode(), client: client)
        let oldEpisode = episodeJSON()
        let requested = expectation(description: "The paused episode refresh is in flight")
        let delayedResponse = OSAllocatedUnfairLock<(@Sendable () -> Void)?>(initialState: nil)
        TestURLProtocol.responseDelivery = { request, deliver in
            if request.url?.path == "/api/episodes/1" {
                delayedResponse.withLock { $0 = deliver }
                requested.fulfill()
            } else {
                deliver()
            }
        }
        TestURLProtocol.requestHandler = { request in
            let body = request.url!.path == "/api/home" ? #"{"inbox":[],"upNext":[]}"# : oldEpisode
            let status = request.httpMethod == "POST" ? 204 : 200
            return (HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        defer {
            TestURLProtocol.responseDelivery = nil
            TestURLProtocol.requestHandler = nil
            player.stop()
        }

        let refresh = Task { await model.refresh() }
        await fulfillment(of: [requested], timeout: 2)
        await player.setPlaybackRate(2)?.value
        let deliver = try XCTUnwrap(delayedResponse.withLock { $0 })
        deliver()
        await refresh.value

        XCTAssertEqual(player.playbackRate, 2, "An older GET must not replace the speed the backend just accepted.")
        XCTAssertNil(player.playbackRateError)
    }

    @MainActor
    func testRefreshStartedDuringSpeedWriteDoesNotUndoItsConfirmation() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel(configuration: nil, client: client, player: player)
        player.cachedMediaURL = nil
        await player.load(try makeEpisode(), client: client)
        let oldEpisode = episodeJSON()
        let speedRequested = expectation(description: "The speed POST is in flight before refresh")
        let episodeRequested = expectation(description: "The old episode GET is in flight")
        let speedResponse = OSAllocatedUnfairLock<(@Sendable () -> Void)?>(initialState: nil)
        let episodeResponse = OSAllocatedUnfairLock<(@Sendable () -> Void)?>(initialState: nil)
        TestURLProtocol.responseDelivery = { request, deliver in
            if request.httpMethod == "POST" {
                speedResponse.withLock { $0 = deliver }
                speedRequested.fulfill()
            } else if request.url?.path == "/api/episodes/1" {
                episodeResponse.withLock { $0 = deliver }
                episodeRequested.fulfill()
            } else {
                deliver()
            }
        }
        TestURLProtocol.requestHandler = { request in
            let body = request.url!.path == "/api/home" ? #"{"inbox":[],"upNext":[]}"# : oldEpisode
            let status = request.httpMethod == "POST" ? 204 : 200
            return (HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        defer {
            TestURLProtocol.responseDelivery = nil
            TestURLProtocol.requestHandler = nil
            player.stop()
        }

        let speedUpdate = player.setPlaybackRate(2)
        await fulfillment(of: [speedRequested], timeout: 2)
        let refresh = Task { await model.refresh() }
        await fulfillment(of: [episodeRequested], timeout: 2)
        let confirmSpeed = try XCTUnwrap(speedResponse.withLock { $0 })
        confirmSpeed()
        await speedUpdate?.value
        let deliverEpisode = try XCTUnwrap(episodeResponse.withLock { $0 })
        deliverEpisode()
        await refresh.value

        XCTAssertEqual(player.playbackRate, 2, "A refresh overlapping a pending speed write must not undo its confirmation.")
        XCTAssertNil(player.playbackRateError)
    }

    private func postInterruption() {
        NotificationCenter.default.post(
            name: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue]
        )
    }

    @MainActor
    func testPendingPlayDoesNotRestartAfterStop() async throws {
        let engine = StubAVPlayer()
        let player = PlayerController(player: engine)
        await player.load(try makeEpisode(), client: try makeClient())

        let pendingPlay = player.play()
        player.stop()
        await pendingPlay?.value

        XCTAssertFalse(player.isPlaying)
        XCTAssertNil(player.episode)
        XCTAssertNil(engine.currentItem)
        XCTAssertEqual(engine.timeControlStatus, .paused)
    }

    @MainActor
    func testStopDuringAudioActivationRelinquishesTheSessionWithoutStartingPlayback() async throws {
        let began = expectation(description: "Audio activation has started")
        let relinquished = expectation(description: "Canceled activation relinquishes audio control")
        let releaseActivation = DispatchSemaphore(value: 0)
        let events = OSAllocatedUnfairLock(initialState: [String]())
        let audioSession = PlaybackAudioSession(
            activate: {
                began.fulfill()
                guard releaseActivation.wait(timeout: .now() + 2) == .success else { throw APIError.invalidResponse }
                events.withLock { $0.append("activated") }
            },
            deactivate: {
                events.withLock { $0.append("deactivated") }
                relinquished.fulfill()
            }
        )
        let player = PlayerController(player: StubAVPlayer(), audioSession: audioSession)
        await player.load(try makeEpisode(), client: try makeClient())

        let pendingPlay = player.play()
        await fulfillment(of: [began], timeout: 2)
        player.stop()
        releaseActivation.signal()
        await pendingPlay?.value
        await fulfillment(of: [relinquished], timeout: 2)

        XCTAssertEqual(events.withLock { $0 }, ["activated", "deactivated"])
        XCTAssertFalse(player.isPlaying)
        XCTAssertNil(player.episode)
    }

    func testReleasingAnOldAudioRequestCannotDeactivateANewerStart() async throws {
        let events = OSAllocatedUnfairLock(initialState: [String]())
        let audioSession = PlaybackAudioSession(
            activate: { events.withLock { $0.append("activated") } },
            deactivate: { events.withLock { $0.append("deactivated") } }
        )
        let oldRequest = UUID()
        let currentRequest = UUID()

        try await audioSession.activate(for: oldRequest)
        try await audioSession.activate(for: currentRequest)
        await audioSession.deactivate(for: oldRequest)

        XCTAssertEqual(events.withLock { $0 }, ["activated", "activated"])
        await audioSession.deactivate(for: currentRequest)
        XCTAssertEqual(events.withLock { $0 }, ["activated", "activated", "deactivated"])
    }

    func testEpisodeChaptersDecodeAndListOnlyTableOfContentsChapters() throws {
        let json = #"{"status":"fetched","source":"id3","chapters":[{"startSeconds":0,"endSeconds":107.5,"title":"The horror","hidden":false},{"startSeconds":107.5,"title":"Sponsor","url":"javascript:alert(1)","hidden":true},{"startSeconds":311,"title":"Jetty Pro updates","url":"https://hypercritical.co/jetty-pro/","hidden":false}]}"#
        let chapters = try JSONDecoder().decode(EpisodeChapters.self, from: Data(json.utf8))
        XCTAssertFalse(chapters.isPending)
        XCTAssertEqual(chapters.listed.map(\.title), ["The horror", "Jetty Pro updates"])
        XCTAssertEqual(chapters.chapters[0].endSeconds, 107.5)
        XCTAssertNil(chapters.chapters[1].linkURL)
        XCTAssertEqual(chapters.listed[1].linkURL?.absoluteString, "https://hypercritical.co/jetty-pro/")

        let pending = try JSONDecoder().decode(EpisodeChapters.self, from: Data(#"{"status":"pending","chapters":[]}"#.utf8))
        XCTAssertTrue(pending.isPending)
        XCTAssertTrue(pending.listed.isEmpty)
    }

    func testChapterNavigationMatchesTheWebPlayer() {
        let chapters = [10.0, 100, 300].map { Chapter(startSeconds: $0, endSeconds: nil, title: "", url: nil, imageUrl: nil, hidden: false) }
        XCTAssertNil(ChapterNavigation.currentIndex(in: chapters, at: 5))
        XCTAssertEqual(ChapterNavigation.currentIndex(in: chapters, at: 10), 0)
        XCTAssertEqual(ChapterNavigation.currentIndex(in: chapters, at: 99.6), 1)
        XCTAssertEqual(ChapterNavigation.currentIndex(in: chapters, at: 1_000), 2)

        XCTAssertEqual(ChapterNavigation.previousStart(in: chapters, at: 150), 100)
        XCTAssertEqual(ChapterNavigation.previousStart(in: chapters, at: 102), 10)
        XCTAssertEqual(ChapterNavigation.previousStart(in: chapters, at: 11), 10)
        XCTAssertEqual(ChapterNavigation.previousStart(in: chapters, at: 5), 0)
        XCTAssertNil(ChapterNavigation.previousStart(in: [], at: 5))

        XCTAssertEqual(ChapterNavigation.nextStart(in: chapters, at: 0), 10)
        XCTAssertEqual(ChapterNavigation.nextStart(in: chapters, at: 150), 300)
        XCTAssertNil(ChapterNavigation.nextStart(in: chapters, at: 350))
    }

    func testChaptersRequestUsesTheEpisodeChaptersRoute() async throws {
        let client = try makeClient()
        TestURLProtocol.requestHandler = { request in
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.url?.path, "/api/episodes/7/chapters")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-CastDock-Client"), "ios")
            let body = #"{"status":"fetched","source":"json","chapters":[{"startSeconds":0,"title":"Intro","hidden":false}]}"#
            return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil }

        let chapters = try await client.chapters(episodeID: 7)
        XCTAssertEqual(chapters.source, "json")
        XCTAssertEqual(chapters.listed.map(\.title), ["Intro"])
    }

    @MainActor
    func testSeekToChapterStartMovesThePlayhead() async throws {
        let engine = StubAVPlayer()
        let player = PlayerController(player: engine)
        player.cachedMediaURL = nil
        TestURLProtocol.requestHandler = { request in
            (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(#"{}"#.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil; player.stop() }
        await player.load(try makeEpisode(), client: try makeClient())

        player.seek(to: 42)
        XCTAssertEqual(player.currentTime, 42)
        XCTAssertEqual(engine.lastSeekTime?.seconds, 42)
        player.seek(to: .nan)
        XCTAssertEqual(player.currentTime, 42)
    }

    @MainActor
    func testNowPlayingShowsEpisodeArtworkAndStopClearsIt() async throws {
        let artworkFile = FileManager.default.temporaryDirectory.appending(path: "now-playing-\(UUID().uuidString).png")
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8), format: format).image { context in
            UIColor.orange.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
        }
        try XCTUnwrap(image.pngData()).write(to: artworkFile)
        defer { try? FileManager.default.removeItem(at: artworkFile) }
        let player = PlayerController(player: StubAVPlayer())
        player.cachedMediaURL = nil
        player.artworkURL = { _ in artworkFile }

        await player.load(try makeEpisode(), client: try makeClient())
        for _ in 0..<100 where MPNowPlayingInfoCenter.default().nowPlayingInfo?[MPMediaItemPropertyArtwork] == nil {
            try await Task.sleep(for: .milliseconds(20))
        }

        let info = try XCTUnwrap(MPNowPlayingInfoCenter.default().nowPlayingInfo)
        XCTAssertEqual(info[MPMediaItemPropertyTitle] as? String, "Episode")
        let artwork = try XCTUnwrap(info[MPMediaItemPropertyArtwork] as? MPMediaItemArtwork)
        XCTAssertEqual(artwork.bounds.size, CGSize(width: 8, height: 8))
        XCTAssertNotNil(artwork.image(at: CGSize(width: 8, height: 8)))

        player.stop()
        XCTAssertNil(MPNowPlayingInfoCenter.default().nowPlayingInfo)
    }

    private func makeClient() throws -> APIClient {
        let sessionConfiguration = URLSessionConfiguration.ephemeral
        sessionConfiguration.protocolClasses = [TestURLProtocol.self]
        let configuration = try ServerConfiguration.make(url: "https://castdock.example", username: "", password: "")
        return APIClient(configuration: configuration, session: URLSession(configuration: sessionConfiguration))
    }

    private func episodeJSON(id: Int64 = 1, completed: Bool = false, position: Double = 12, speed: Double = 1.5) -> String {
        #"{"id":\#(id),"feedId":2,"podcastTitle":"Show","title":"Episode","description":"","durationSeconds":60,"enclosureUrl":"https://example.com/episode.mp3","enclosureType":"audio/mpeg","state":"archived","positionSeconds":\#(position),"playedDuration":60,"completed":\#(completed),"playbackSpeed":\#(speed)}"#
    }

    private func makeEpisode() throws -> Episode {
        try JSONDecoder().decode(Episode.self, from: Data(episodeJSON().utf8))
    }

    func testTimeLeftSumsUnfinishedEpisodesIgnoringSpeed() throws {
        let decode = { (json: String) in try JSONDecoder().decode(Episode.self, from: Data(json.utf8)) }
        let episodes = try [
            decode(episodeJSON(id: 1, position: 12, speed: 2)),   // 48 s left; speed is ignored
            decode(episodeJSON(id: 2, completed: true, position: 0)), // completed: nothing left
            decode(episodeJSON(id: 3, position: 90)),              // past the end: never negative
        ]
        XCTAssertEqual(episodes.timeLeftSeconds, 48)
        XCTAssertEqual([Episode]().timeLeftSeconds, 0)
    }

    @MainActor
    func testShowNotesShareIncludesHeaderNotesAndLinkAddresses() async throws {
        let object: [String: Any] = [
            "id": 1, "feedId": 2, "podcastTitle": "Show", "title": "Episode 1", "description": "Plain",
            "descriptionHtml": #"<p>Intro</p><ul><li><a href="https://example.com/a">Article</a></li><li><a href="https://example.com/b">https://example.com/b</a></li></ul>"#,
            "durationSeconds": 3600, "enclosureUrl": "https://example.com/e.mp3", "enclosureType": "audio/mpeg",
            "state": "inbox", "positionSeconds": 0, "playedDuration": 0, "completed": false, "playbackSpeed": 1,
        ]
        let episode = try JSONDecoder().decode(Episode.self, from: JSONSerialization.data(withJSONObject: object))
        let item = ShowNotesShareItem(episode: episode)
        let controller = UIActivityViewController(activityItems: [], applicationActivities: nil)

        let plain = try XCTUnwrap(item.activityViewController(controller, itemForActivityType: .message) as? String)
        XCTAssertTrue(plain.hasPrefix("Episode 1\nShow · 1 hr"), plain)
        XCTAssertTrue(plain.contains("Intro"))
        XCTAssertTrue(plain.contains("Article (https://example.com/a)"), "Plain text must keep link addresses: \(plain)")
        XCTAssertFalse(plain.contains("https://example.com/b (https://example.com/b)"), "Bare URLs are not repeated")

        let rich = try XCTUnwrap(item.activityViewController(controller, itemForActivityType: .mail) as? NSAttributedString)
        XCTAssertTrue(rich.string.contains("Article"))
        var linked = false
        rich.enumerateAttribute(.link, in: NSRange(location: 0, length: rich.length)) { value, _, _ in if value != nil { linked = true } }
        XCTAssertTrue(linked, "Rich text keeps live links")
        XCTAssertEqual(item.activityViewController(controller, subjectForActivityType: .mail), "Episode 1")
    }

    func testServerConfigurationNormalizesURL() throws {
        let configuration = try ServerConfiguration.make(url: "castdock.local:8080/", username: "listener", password: "secret")
        XCTAssertEqual(configuration.serverURL.absoluteString, "http://castdock.local:8080")
        XCTAssertEqual(configuration.username, "listener")
        XCTAssertEqual(configuration.displayHostname, "castdock.local:8080")
    }

    func testServerConfigurationRejectsPath() {
        XCTAssertThrowsError(try ServerConfiguration.make(url: "https://example.com/castdock", username: "", password: ""))
    }

    func testAPIClientReauthenticatesAndRetriesAfterBackendRestart() async throws {
        let sessionConfiguration = URLSessionConfiguration.ephemeral
        sessionConfiguration.protocolClasses = [TestURLProtocol.self]
        let session = URLSession(configuration: sessionConfiguration)
        let configuration = try ServerConfiguration.make(
            url: "https://castdock.example",
            username: "listener",
            password: "secret"
        )
        let requests = OSAllocatedUnfairLock(initialState: [String]())
        TestURLProtocol.requestHandler = { request in
            XCTAssertEqual(request.cachePolicy, .reloadIgnoringLocalCacheData, "API refreshes must fetch current server data.")
            let requestDescription = "\(request.httpMethod ?? "GET") \(request.url?.path ?? "")"
            let homeRequestCount = requests.withLock {
                $0.append(requestDescription)
                return $0.filter { $0 == "GET /api/home" }.count
            }

            let statusCode: Int
            let data: Data
            switch requestDescription {
            case "GET /api/home" where homeRequestCount == 1:
                statusCode = 401
                data = Data()
            case "POST /api/session":
                statusCode = 204
                data = Data()
            case "GET /api/home":
                statusCode = 200
                data = Data(#"{"inbox":[],"upNext":[]}"#.utf8)
            default:
                statusCode = 500
                data = Data()
            }
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: statusCode,
                httpVersion: nil,
                headerFields: nil
            )!
            return (response, data)
        }
        defer { TestURLProtocol.requestHandler = nil }

        let client = APIClient(configuration: configuration, session: session)
        let home = try await client.home()
        XCTAssertTrue(home.inbox.isEmpty)
        XCTAssertTrue(home.upNext.isEmpty)
        let completedRequests = requests.withLock { $0 }
        XCTAssertEqual(completedRequests, ["GET /api/home", "POST /api/session", "GET /api/home"])
    }

    func testHomeResponseDecodesSharedAPIContract() throws {
        let json = #"{"inbox":[{"id":1,"feedId":2,"podcastTitle":"Show","title":"Episode","description":"Notes","durationSeconds":60,"enclosureUrl":"https://example.com/a.mp3","enclosureType":"audio/mpeg","state":"inbox","positionSeconds":0,"playedDuration":0,"completed":false,"playbackSpeed":1.5}],"upNext":[]}"#
        let response = try JSONDecoder().decode(HomeResponse.self, from: Data(json.utf8))
        XCTAssertEqual(response.inbox.first?.title, "Episode")
        XCTAssertEqual(response.inbox.first?.playbackSpeed, 1.5)
        XCTAssertNil(response.inbox.first?.descriptionHtml)
        XCTAssertEqual(response.inbox.first?.playTimeLeft, "1 minute")
    }

    func testAPIClientLoadsAPagedSubscriptionDetail() async throws {
        let sessionConfiguration = URLSessionConfiguration.ephemeral
        sessionConfiguration.protocolClasses = [TestURLProtocol.self]
        let session = URLSession(configuration: sessionConfiguration)
        let configuration = try ServerConfiguration.make(url: "https://castdock.example", username: "", password: "")
        let episode = episodeJSON().replacingOccurrences(of: #""description":"""#, with: #""publishedAt":"2026-12-01T08:30:00Z","description":"""#)
        let body = #"{"feed":{"id":2,"url":"https://example.com/feed.xml","title":"Show","description":"About","siteUrl":"https://example.com","episodeCount":31,"playbackSpeed":1.5,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"},"items":[\#(episode)],"page":2,"hasPrevious":true,"hasNext":false}"#
        let requestedURL = OSAllocatedUnfairLock<URL?>(initialState: nil)
        TestURLProtocol.requestHandler = { request in
            requestedURL.withLock { $0 = request.url }
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (response, Data(body.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil }

        let detail = try await APIClient(configuration: configuration, session: session).feed(id: 2, page: 2)
        let url = try XCTUnwrap(requestedURL.withLock { $0 })
        XCTAssertEqual(url.path, "/api/feeds/2")
        XCTAssertEqual(url.query, "page=2")
        XCTAssertEqual(detail.feed.title, "Show")
        XCTAssertEqual(detail.feed.episodeCount, 31)
        XCTAssertEqual(detail.feed.siteURL, URL(string: "https://example.com"))
        XCTAssertEqual(detail.items.map(\.id), [1])
        XCTAssertNotNil(detail.items.first?.publishedDate)
        XCTAssertFalse(detail.hasNext)
    }

    func testLibraryRequestsEncodeSearchesAndSurfaceServerMessages() async throws {
        let sessionConfiguration = URLSessionConfiguration.ephemeral
        sessionConfiguration.protocolClasses = [TestURLProtocol.self]
        let configuration = try ServerConfiguration.make(url: "https://castdock.example", username: "", password: "")
        let requests = OSAllocatedUnfairLock(initialState: [URLRequest]())
        TestURLProtocol.requestHandler = { request in
            requests.withLock { $0.append(request) }
            let path = request.url?.path ?? ""
            let (status, body): (Int, String) = switch path {
            case "/api/episodes/search", "/api/episodes/recent":
                (200, #"{"items":[],"page":1,"hasPrevious":false,"hasNext":false}"#)
            case "/api/library/import":
                (409, #"{"error":{"code":"import_in_progress","message":"Another OPML import is still running."}}"#)
            default:
                (500, "")
            }
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
            return (response, Data(body.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil }

        let client = APIClient(configuration: configuration, session: URLSession(configuration: sessionConfiguration))
        _ = try await client.searchEpisodes("C++ & more", page: 2)
        _ = try await client.recentEpisodes(page: 0)
        _ = try await client.recentEpisodes(search: "  C++ news ", page: 2)
        _ = try await client.recentEpisodes(search: "   ")
        do {
            _ = try await client.importOPML(Data("<opml/>".utf8), filename: "my \"subs\".opml")
            XCTFail("A conflicting import must fail")
        } catch {
            XCTAssertEqual(error.localizedDescription, "Another OPML import is still running.")
        }

        let sent = requests.withLock { $0 }
        XCTAssertEqual(sent[0].url?.query(percentEncoded: true), "page=2&q=C%2B%2B%20%26%20more")
        XCTAssertEqual(sent[1].url?.query(percentEncoded: true), "page=1", "Pages are clamped to the first page")
        XCTAssertEqual(sent[2].url?.query(percentEncoded: true), "page=2&q=C%2B%2B%20news", "Recent searches are trimmed and encoded")
        XCTAssertEqual(sent[3].url?.query(percentEncoded: true), "page=1", "A blank Recent search sends no q")
        let upload = sent[4]
        XCTAssertEqual(upload.value(forHTTPHeaderField: "X-CastDock-Client"), "ios")
        XCTAssertTrue(upload.value(forHTTPHeaderField: "Content-Type")?.hasPrefix("multipart/form-data; boundary=") == true)
    }

    // MARK: Discover

    private func directoryPodcastJSON(_ title: String, subscribed: Bool = false) -> String {
        let slug = title.lowercased().replacingOccurrences(of: " ", with: "-")
        return #"{"title":"\#(title)","author":"\#(title) Host","feedUrl":"https://\#(slug).example/feed","artworkUrl":"https://\#(slug).example/art.jpg","description":"About \#(title)","categories":["News"],"episodeCount":42,"lastUpdated":"2026-12-14T06:00:00Z","subscribed":\#(subscribed)}"#
    }

    func testDiscoveryRequestsSendOnlyGivenFiltersAndDecodeTheSharedContract() async throws {
        let requests = OSAllocatedUnfairLock(initialState: [URLRequest]())
        let podcast = directoryPodcastJSON("Deep Dive")
        TestURLProtocol.requestHandler = { request in
            requests.withLock { $0.append(request) }
            let (status, body): (Int, String) = switch request.url?.path ?? "" {
            case "/api/discover": (200, #"{"enabled":true,"provider":"Apple","capabilities":{"search":true,"trending":true,"categories":false,"countryFilter":true,"languageFilter":false}}"#)
            case "/api/discover/search", "/api/discover/trending": (200, #"{"items":[\#(podcast),{"title":"","author":"","feedUrl":"https://bare.example/rss","artworkUrl":"javascript:alert(1)","description":"","categories":[],"subscribed":true}]}"#)
            case "/api/discover/preview": (200, #"{"title":"Deep Dive","description":"Oceans.","siteUrl":"https://deep-dive.example","episodeCount":120,"lastPublished":"2026-12-14T06:00:00Z","latestEpisodes":[{"title":"Coral","publishedAt":"2026-12-14T06:00:00Z","durationSeconds":2700},{"title":"Bonus"}],"subscribed":false}"#)
            default: (503, #"{"error":{"code":"directory_unavailable","message":"The podcast directory is busy."}}"#)
            }
            return (HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil }

        let client = try makeClient()
        let info = try await client.discoveryInfo()
        XCTAssertEqual(info.provider, "Apple")
        XCTAssertTrue(info.capabilities.countryFilter)
        let results = try await client.searchDirectory("C++ & more", country: "nl")
        _ = try await client.trendingPodcasts(language: "en")
        _ = try await client.trendingPodcasts()
        let preview = try await client.previewPodcast(feedURL: "https://deep-dive.example/feed?a=1&b=2")

        let sent = requests.withLock { $0 }
        XCTAssertEqual(sent[1].url?.query(percentEncoded: true), "country=nl&q=C%2B%2B%20%26%20more")
        XCTAssertEqual(sent[2].url?.query(percentEncoded: true), "lang=en")
        XCTAssertNil(sent[3].url?.query(percentEncoded: true), "Empty filters are left out")
        XCTAssertEqual(sent[4].url?.query(percentEncoded: true), "url=https://deep-dive.example/feed?a%3D1%26b%3D2")
        XCTAssertEqual(sent[4].url?.path, "/api/discover/preview")

        XCTAssertEqual(results.count, 2)
        XCTAssertEqual(results[0].author, "Deep Dive Host")
        XCTAssertEqual(results[0].artworkURL?.absoluteString, "https://deep-dive.example/art.jpg")
        XCTAssertNotNil(results[0].lastUpdatedDate)
        XCTAssertEqual(results[1].displayTitle, "bare.example", "Untitled results fall back to the feed host")
        XCTAssertNil(results[1].artworkURL, "Only HTTP(S) artwork is loaded")
        XCTAssertNil(results[1].factsText)
        XCTAssertTrue(results[1].subscribed)

        XCTAssertEqual(preview.siteURL?.host(), "deep-dive.example")
        XCTAssertEqual(preview.latestEpisodes.count, 2)
        XCTAssertTrue(preview.latestEpisodes[0].detailText.hasSuffix("45 min"), preview.latestEpisodes[0].detailText)
        XCTAssertEqual(preview.latestEpisodes[1].detailText, "")

    }

    func testDirectoryFactsAndURLSafety() {
        XCTAssertEqual(DirectoryPodcast.facts(episodeCount: 1, latest: nil), "1 episode")
        XCTAssertEqual(DirectoryPodcast.facts(episodeCount: 42, latest: nil), "42 episodes")
        XCTAssertNil(DirectoryPodcast.facts(episodeCount: nil, latest: nil))
        let facts = DirectoryPodcast.facts(episodeCount: 3, latest: Date(timeIntervalSinceNow: -3 * 86_400))
        XCTAssertTrue(facts?.hasPrefix("3 episodes · latest ") == true, facts ?? "nil")
        XCTAssertNil(DirectoryPodcast.safeURL("ftp://example.com/a.jpg"))
        XCTAssertNil(DirectoryPodcast.safeURL("/relative.jpg"))
        XCTAssertNotNil(DirectoryPodcast.safeURL("HTTPS://example.com/a.jpg"))
    }

    @MainActor
    func testDiscoverHonorsOnlyTheDirectoryFilterRemembersItAndSubscribesInPlace() async throws {
        let defaults = UserDefaults(suiteName: "discover-\(UUID().uuidString)")!
        defaults.set("de", forKey: DiscoverModel.countryKey)
        defaults.set("nl", forKey: DiscoverModel.languageKey)
        let requests = OSAllocatedUnfairLock(initialState: [String]())
        let deepDive = directoryPodcastJSON("Deep Dive")
        let failSearch = OSAllocatedUnfairLock(initialState: true)
        TestURLProtocol.requestHandler = { request in
            let path = request.url?.path ?? ""
            requests.withLock { $0.append("\(request.httpMethod ?? "GET") \(path)\(request.url?.query.map { "?\($0)" } ?? "")") }
            let (status, body): (Int, String) = switch path {
            case "/api/discover": (200, #"{"enabled":true,"provider":"Apple","capabilities":{"search":true,"trending":true,"categories":false,"countryFilter":true,"languageFilter":false}}"#)
            case "/api/discover/trending": (200, #"{"items":[\#(deepDive)]}"#)
            case "/api/discover/search":
                failSearch.withLock { $0 }
                    ? (503, #"{"error":{"code":"directory_unavailable","message":"The podcast directory is busy."}}"#)
                    : (200, #"{"items":[\#(deepDive)]}"#)
            case "/api/feeds": (201, #"{"outcome":"created","feed":{"id":9,"url":"https://deep-dive.example/feed","title":"Deep Dive","description":"","episodeCount":3}}"#)
            default: (500, "")
            }
            return (HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil }

        let model = AppModel(configuration: try carPlayConfiguration(), client: try makeClient(), player: PlayerController(player: StubAVPlayer()))
        let discover = DiscoverModel(defaults: defaults)
        XCTAssertEqual(discover.country, "de", "The remembered country is restored")
        await discover.loadIfNeeded(using: model)
        XCTAssertEqual(discover.trending.value?.map(\.title), ["Deep Dive"])

        await discover.search("x")
        XCTAssertEqual(discover.results, .idle, "One character is too short to search")
        await discover.search("  deep   dive ")
        XCTAssertEqual(discover.term, "deep dive")
        XCTAssertEqual(discover.results, .failed("The podcast directory is busy."))
        failSearch.withLock { $0 = false }
        await discover.search("deep dive")
        let podcast = try XCTUnwrap(discover.results.value?.first)
        XCTAssertFalse(discover.isSubscribed(podcast))

        let banner = await discover.subscribe(podcast)
        XCTAssertEqual(banner, Banner(text: "Subscribed to Deep Dive.", style: .success))
        XCTAssertTrue(discover.isSubscribed(podcast))
        XCTAssertFalse(discover.isSubscribing(podcast))

        // A model that has not loaded yet only stores the choice; it starts no requests.
        let unloaded = DiscoverModel(defaults: defaults)
        unloaded.country = ""
        XCTAssertNil(defaults.string(forKey: DiscoverModel.countryKey), "Any country forgets the choice")

        let sent = requests.withLock { $0 }
        XCTAssertEqual(sent.first, "GET /api/discover")
        XCTAssertTrue(sent.contains("GET /api/discover/trending?country=de"), "\(sent)")
        XCTAssertTrue(sent.contains("GET /api/discover/search?country=de&q=deep%20dive"), "Apple gets the country but never the language: \(sent)")
        XCTAssertFalse(sent.contains { $0.contains("lang=") })
        XCTAssertTrue(sent.contains("POST /api/feeds"))
    }

    func testSystemAndHistoryDecodeTheSharedContract() throws {
        let system = #"{"runtime":{"applicationVersion":"1.2.3","goVersion":"go1.26","startedAt":"2026-12-11T08:00:00Z","uptime":"1h0m0s"},"statistics":{"feedCount":3,"episodeCount":10,"inboxCount":1,"queuedCount":2,"archivedCount":7,"completedCount":4,"inProgressCount":1,"databaseBytes":4096},"networkEvents":[{"occurredAt":"2026-12-11T08:30:00Z","client":"ios","description":"Home","method":"GET","path":"/api/home","status":200}],"configuration":{"listenAddress":"0.0.0.0:8080","databasePath":"/data/castdock.db","refreshInterval":"1h0m0s","refreshConcurrency":4,"httpTimeout":"20s","maxFeedBytes":1,"maxOPMLBytes":2,"maxOPMLFeeds":500,"allowPrivateFeeds":false,"logLevel":"info","accessLogEnabled":false,"authenticationEnabled":true,"sessionTTL":"720h0m0s"}}"#
        let decoded = try JSONDecoder().decode(SystemInfo.self, from: Data(system.utf8))
        XCTAssertEqual(decoded.statistics.feedCount, 3)
        XCTAssertNil(decoded.statistics.latestFeedScan)
        XCTAssertEqual(decoded.networkEvents.first?.path, "/api/home")
        XCTAssertNotNil(APIDate.parse(decoded.runtime.startedAt))

        let history = try JSONDecoder().decode(PlayHistory.self, from: Data(#"{"items":[\#(episodeJSON())]}"#.utf8))
        XCTAssertEqual(history.items.count, 1)
    }

    func testSystemDecodesStatisticsAndTraffic() throws {
        let system = #"{"runtime":{"applicationVersion":"1.2.3","goVersion":"go1.27","startedAt":"2026-12-11T08:00:00Z","uptime":"1h0m0s"},"statistics":{"feedCount":3,"episodeCount":10,"inboxCount":1,"queuedCount":2,"archivedCount":7,"completedCount":4,"inProgressCount":1,"databaseBytes":4096,"listening":{"listenedSeconds":7800,"librarySeconds":13200,"inboxRemainingSeconds":3000,"queueRemainingSeconds":1800,"averageEpisodeSeconds":3300,"longestEpisode":{"episodeId":3,"title":"Long","feedTitle":"Show","publishedAt":"2025-01-01T00:00:00Z","durationSeconds":7200}},"trivia":{"busiestFeed":{"feedId":1,"title":"Show","episodeCount":3},"episodesLast30Days":2,"staleFeedCount":1,"failingFeedCount":0,"averageEpisodesPerFeed":2},"chapters":{"podlove":1,"json":0,"id3":1,"pending":1,"none":1,"failed":0},"formats":[{"type":"audio/mpeg","count":2}]},"server":{"goroutines":9,"heapInUseBytes":100,"totalAllocBytes":200,"gcCycles":1,"cpus":4,"requestsServed":5,"clientErrors":1,"serverErrors":0,"sqliteVersion":"3.50.0","journalMode":"wal","databasePageSize":4096,"databasePages":10,"databaseFreePages":0},"networkEvents":[],"configuration":{"listenAddress":"0.0.0.0:8080","databasePath":"/data/castdock.db","refreshInterval":"1h0m0s","refreshConcurrency":4,"httpTimeout":"20s","maxFeedBytes":1,"maxOPMLBytes":2,"maxOPMLFeeds":500,"allowPrivateFeeds":false,"logLevel":"info","accessLogEnabled":false,"authenticationEnabled":true,"sessionTTL":"720h0m0s"}}"#
        let decoded = try JSONDecoder().decode(SystemInfo.self, from: Data(system.utf8))
        XCTAssertEqual(decoded.statistics.listening?.longestEpisode?.title, "Long")
        XCTAssertNil(decoded.statistics.trivia?.oldestEpisode)
        XCTAssertEqual(decoded.statistics.trivia?.busiestFeed?.episodeCount, 3)
        XCTAssertEqual(decoded.statistics.chapters?.id3, 1)
        XCTAssertEqual(decoded.statistics.formats?.first, SystemInfo.FormatCount(type: "audio/mpeg", count: 2))
        XCTAssertEqual(decoded.server?.journalMode, "wal")

        let traffic = #"{"range":"7d","bucketSeconds":21600,"since":"2026-12-08T12:00:00Z","client":{"requests":2,"errors":0,"bytesIn":10,"bytesOut":2000,"averageMillis":3},"upstream":{"requests":1,"errors":1,"bytesIn":5000,"bytesOut":0,"averageMillis":300},"series":[{"start":"2026-12-08T12:00:00Z","clientBytes":2010,"upstreamBytes":5000}],"categories":[{"direction":"upstream","category":"Feed refresh","requests":1,"errors":1,"bytesIn":5000,"bytesOut":0,"averageMillis":300}],"clients":[{"client":"ios","requests":2,"errors":0,"bytesIn":10,"bytesOut":2000,"averageMillis":3}]}"#
        let report = try JSONDecoder().decode(SystemTraffic.self, from: Data(traffic.utf8))
        XCTAssertEqual(report.client.bytes, 2010)
        XCTAssertTrue(report.categories.first?.isUpstream == true)
        XCTAssertEqual(report.clients.first?.bytes, 2010)
        XCTAssertEqual(StatisticFormat.span(7800), "2 h 10 min")
        XCTAssertEqual(StatisticFormat.span(360_000), "4 d 4 h")
        XCTAssertEqual(StatisticFormat.client("ios"), "iOS")
        XCTAssertEqual(StatisticFormat.duration(milliseconds: 340), "340 ms")
    }

    private func statusFeed(id: Int64, title: String, extra: String = #""lastChecked":"2026-12-15T10:00:00Z","lastSuccess":"2026-12-15T10:00:00Z","lastEpisodePublished":"2026-12-10T00:00:00Z""#) throws -> Feed {
        let json = #"{"id":\#(id),"url":"https://example.com/\#(id).xml","title":"\#(title)","description":"","episodeCount":10,"playbackSpeed":1.5,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-12-15T00:00:00Z",\#(extra)}"#
        return try JSONDecoder().decode(Feed.self, from: Data(json.utf8))
    }

    func testFeedStatusOrdersFailingFirstAndFiltersOutHealthyFeeds() throws {
        let now = try Date("2026-12-16T12:00:00Z", strategy: .iso8601)
        let healthy = try statusFeed(id: 1, title: "Zeta Healthy")
        let broken = try statusFeed(id: 2, title: "Beta Broken", extra: #""lastChecked":"2026-12-15T10:00:00Z","lastError":"unexpected HTTP status 404""#)
        let quiet = try statusFeed(id: 3, title: "Alpha Quiet", extra: #""lastChecked":"2026-12-15T10:00:00Z","lastSuccess":"2026-12-15T10:00:00Z","lastEpisodePublished":"2026-06-01T00:00:00Z""#)
        let new = try statusFeed(id: 4, title: "New Feed", extra: #""updatedAt":"2026-12-15T00:00:00Z""#)

        XCTAssertEqual(FeedHealth(broken), .failed)
        XCTAssertEqual(FeedHealth(new), .unchecked)
        XCTAssertEqual(FeedHealth(quiet), .healthy)
        XCTAssertTrue(FeedHealth.isQuiet(quiet, now: now))
        XCTAssertFalse(FeedHealth.isQuiet(healthy, now: now))
        XCTAssertEqual(FeedHealth.sorted([healthy, quiet, new, broken]).map(\.displayTitle), ["Beta Broken", "New Feed", "Alpha Quiet", "Zeta Healthy"])

        let all = [healthy, broken, quiet, new]
        XCTAssertEqual(all.filter { FeedStatusFilter.attention.matches($0, now: now) }.map(\.id), [2, 3, 4])
        XCTAssertEqual(all.filter { FeedStatusFilter.failed.matches($0, now: now) }.map(\.id), [2])
        XCTAssertEqual(all.filter { FeedStatusFilter.quiet.matches($0, now: now) }.map(\.id), [3])
        XCTAssertEqual(all.filter { FeedStatusFilter.unchecked.matches($0, now: now) }.map(\.id), [4])
        XCTAssertEqual(all.filter { FeedStatusFilter.all.matches($0, now: now) }.count, 4)
        XCTAssertEqual(healthy.playbackSpeed, 1.5)
    }

    func testFeedStatusSearchMatchesNameOrAddressWordByWord() throws {
        let feed = try statusFeed(id: 9, title: "Accidental Tech Podcast")
        XCTAssertTrue(FeedHealth.matches(feed, search: ""))
        XCTAssertTrue(FeedHealth.matches(feed, search: "accidental"))
        XCTAssertTrue(FeedHealth.matches(feed, search: "TECH  podcast"))
        XCTAssertTrue(FeedHealth.matches(feed, search: "example.com/9"), "The feed address is searched too.")
        XCTAssertFalse(FeedHealth.matches(feed, search: "tech daily"))
    }

    func testFeedStatusExplainsCommonRefreshErrors() {
        XCTAssertEqual(FeedHealth.hint(for: "unexpected HTTP status 404"), "The publisher’s server couldn’t find this feed (HTTP 404). It may have moved or been removed.")
        XCTAssertEqual(FeedHealth.hint(for: "unexpected HTTP status 503"), "The publisher’s server had a problem (HTTP 503). This is often temporary.")
        XCTAssertEqual(FeedHealth.hint(for: "dial tcp: lookup nope.invalid: no such host"), "The feed’s host name couldn’t be found. Check the address for typos.")
        XCTAssertEqual(FeedHealth.hint(for: "something odd"), "CastDock will try again on the next scheduled refresh, or you can refresh now.")
    }

    func testFeedDecodesWithoutStatusFieldsFromOlderServers() throws {
        let json = #"{"id":2,"url":"https://example.com/feed.xml","title":"Show","description":"","episodeCount":0}"#
        let feed = try JSONDecoder().decode(Feed.self, from: Data(json.utf8))
        XCTAssertNil(feed.lastChecked)
        XCTAssertNil(feed.playbackSpeed)
        XCTAssertNil(feed.createdAt)
    }

    func testRefreshFeedPostsAsTheNativeClientAndSurfacesPublisherErrors() async throws {
        let client = try makeClient()
        let requests = OSAllocatedUnfairLock(initialState: [String]())
        TestURLProtocol.requestHandler = { request in
            // The test host app may sync Home meanwhile; only the refresh requests matter here.
            guard request.url!.path.hasPrefix("/api/feeds/") else {
                return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(#"{"inbox":[],"upNext":[]}"#.utf8))
            }
            requests.withLock { $0.append("\(request.httpMethod ?? "") \(request.url!.path)") }
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-CastDock-Client"), "ios")
            if request.url!.path == "/api/feeds/7/refresh" {
                return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(#"{"refreshed":true}"#.utf8))
            }
            return (HTTPURLResponse(url: request.url!, statusCode: 502, httpVersion: nil, headerFields: nil)!, Data(#"{"error":{"code":"refresh_failed","message":"unexpected HTTP status 404"}}"#.utf8))
        }
        defer { TestURLProtocol.requestHandler = nil }

        try await client.refreshFeed(id: 7)
        do {
            try await client.refreshFeed(id: 8)
            XCTFail("A failed publisher refresh must throw.")
        } catch {
            XCTAssertEqual(error.localizedDescription, "unexpected HTTP status 404")
        }
        XCTAssertEqual(requests.withLock { $0 }, ["POST /api/feeds/7/refresh", "POST /api/feeds/8/refresh"])
    }

    func testFeedIgnoresNonWebPublisherLinks() throws {
        let json = #"{"id":2,"url":"https://example.com/feed.xml","title":"Show","description":"","siteUrl":"javascript:alert(1)","episodeCount":0,"playbackSpeed":1,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}"#
        let feed = try JSONDecoder().decode(Feed.self, from: Data(json.utf8))
        XCTAssertNil(feed.siteURL)
    }

    func testHomeResponseDecodesFormattedShowNotes() throws {
        let json = #"{"inbox":[{"id":1,"feedId":2,"podcastTitle":"Show","title":"Episode","description":"First Details","descriptionHtml":"<ul><li>First</li></ul><p><a href=\"https://example.com\">Details</a></p>","durationSeconds":60,"enclosureUrl":"https://example.com/a.mp3","enclosureType":"audio/mpeg","state":"inbox","positionSeconds":0,"playedDuration":0,"completed":false,"playbackSpeed":1.5}],"upNext":[]}"#
        let response = try JSONDecoder().decode(HomeResponse.self, from: Data(json.utf8))
        XCTAssertEqual(response.inbox.first?.descriptionHtml, #"<ul><li>First</li></ul><p><a href="https://example.com">Details</a></p>"#)
    }

    func testPlayTimeLeftUsesPositionAndPlaybackSpeed() {
        XCTAssertEqual(
            PlayTimeFormatter.timeLeft(duration: 5_440, position: 610, playbackRate: 1),
            "1 hour 21 minutes"
        )
        XCTAssertEqual(
            PlayTimeFormatter.timeLeft(duration: 5_400, position: 0, playbackRate: 1.5),
            "1 hour"
        )
        XCTAssertEqual(
            PlayTimeFormatter.timeLeft(duration: 60, position: 1, playbackRate: 1),
            "1 minute"
        )
    }

    func testPlayTimeLeftOmitsUnavailableOrCompletedEpisodes() {
        XCTAssertNil(PlayTimeFormatter.timeLeft(duration: 0, position: 0, playbackRate: 1))
        XCTAssertNil(PlayTimeFormatter.timeLeft(duration: 60, position: 0, playbackRate: 0))
        XCTAssertNil(PlayTimeFormatter.timeLeft(duration: 60, position: 0, playbackRate: 1, completed: true))
    }

    func testPlayerConnectivityRecoveryClearsOnlyTheNetworkError() {
        var errors = PlayerErrorState(
            media: "The episode cannot be played.",
            connectivity: "The network connection was lost."
        )
        XCTAssertEqual(errors.visibleMessage, "The network connection was lost.")

        errors.clearConnectivity()

        XCTAssertEqual(errors.visibleMessage, "The episode cannot be played.")
        XCTAssertNil(errors.connectivity)
    }

    func testMediaCacheRemovesFilesForInactiveAndArchivedEpisodes() async throws {
        let root = FileManager.default.temporaryDirectory
            .appending(path: "CastDockMediaCacheTests-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: root) }

        let artworkDirectory = root.appending(path: "artwork", directoryHint: .isDirectory)
        let audioDirectory = root.appending(path: "audio", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: artworkDirectory, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: audioDirectory, withIntermediateDirectories: true)
        let activeArtwork = artworkDirectory.appending(path: "1")
        let archivedArtwork = artworkDirectory.appending(path: "2")
        let activeAudio = audioDirectory.appending(path: "1.mp3")
        let archivedAudio = audioDirectory.appending(path: "2.m4a")
        for file in [activeArtwork, archivedArtwork, activeAudio, archivedAudio] {
            try Data("cached".utf8).write(to: file)
        }

        let cache = EpisodeMediaCache(directory: root)
        let json = #"{"inbox":[{"id":1,"feedId":2,"podcastTitle":"Show","title":"Episode","description":"","durationSeconds":60,"enclosureUrl":"https://example.com/episode.mp3","enclosureType":"audio/mpeg","imageUrl":"https://example.com/art.jpg","state":"queued","positionSeconds":0,"playedDuration":0,"completed":false,"playbackSpeed":1}],"upNext":[]}"#
        let episode = try JSONDecoder().decode(HomeResponse.self, from: Data(json.utf8)).inbox[0]
        let cachedAudioURL = await cache.cachedAudioURL(for: episode)
        XCTAssertEqual(cachedAudioURL, activeAudio)
        let snapshot = await cache.snapshot(for: [episode])
        XCTAssertEqual(snapshot.artworkURLs[episode.id], activeArtwork)
        XCTAssertEqual(snapshot.audioURLs[episode.id], activeAudio)
        let allCachedFiles = await cache.files()
        XCTAssertEqual(allCachedFiles.count, 4)
        XCTAssertEqual(allCachedFiles.reduce(0) { $0 + $1.byteCount }, 24)

        await cache.removeInactive(keeping: [1])
        XCTAssertTrue(FileManager.default.fileExists(atPath: activeArtwork.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: activeAudio.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: archivedArtwork.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: archivedAudio.path))
        let activeCachedFiles = await cache.files()
        XCTAssertEqual(Set(activeCachedFiles.map(\.episodeID)), [1])
        XCTAssertEqual(Set(activeCachedFiles.map(\.kind)), [.artwork, .audio])

        await cache.removeEpisode(1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: activeArtwork.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: activeAudio.path))
        let remainingCachedFiles = await cache.files()
        XCTAssertTrue(remainingCachedFiles.isEmpty)
    }

    func testMediaCacheUsesSafeAudioExtensions() {
        XCTAssertEqual(
            EpisodeMediaCache.audioExtension(
                sourceURL: URL(string: "https://example.com/episode")!,
                mimeType: "audio/mpeg"
            ),
            "mp3"
        )
        XCTAssertEqual(
            EpisodeMediaCache.audioExtension(
                sourceURL: URL(string: "https://example.com/episode.m4a")!,
                mimeType: nil
            ),
            "m4a"
        )
        XCTAssertEqual(
            EpisodeMediaCache.audioExtension(
                sourceURL: URL(string: "https://example.com/episode.not-safe-extension")!,
                mimeType: nil
            ),
            "media"
        )
    }
}

@MainActor
private final class StubCarPlayPresenter: CarPlayTemplatePresenting {
    var root: CPTemplate?
    var shown: [CPTemplate] = []
    var errors: [String] = []
    var onSetRoot: (() -> Void)?

    func setRoot(_ template: CPTemplate) async throws {
        root = template
        onSetRoot?()
    }

    func show(_ template: CPTemplate) async throws { shown.append(template) }
    func showError(_ message: String) async throws { errors.append(message) }
}

private final class StubAVPlayer: AVPlayer {
    private struct State: @unchecked Sendable {
        var item: AVPlayerItem?
        var playbackStatus: AVPlayer.TimeControlStatus = .paused
        var lastSeekTime: CMTime?
    }

    nonisolated private let state = OSAllocatedUnfairLock(initialState: State())
    nonisolated var lastSeekTime: CMTime? { state.withLock { $0.lastSeekTime } }

    override var currentItem: AVPlayerItem? { state.withLock { $0.item } }
    override var timeControlStatus: AVPlayer.TimeControlStatus { state.withLock { $0.playbackStatus } }

    override func replaceCurrentItem(with item: AVPlayerItem?) { state.withLock { $0.item = item } }
    override func seek(to time: CMTime, toleranceBefore: CMTime, toleranceAfter: CMTime) async -> Bool { true }
    override func seek(to time: CMTime) { state.withLock { $0.lastSeekTime = time } }
    override func playImmediately(atRate rate: Float) { simulateStatus(.playing) }
    override func pause() { simulateStatus(.paused) }

    nonisolated func simulateStatus(_ status: AVPlayer.TimeControlStatus) {
        willChangeValue(forKey: "timeControlStatus")
        state.withLock { $0.playbackStatus = status }
        didChangeValue(forKey: "timeControlStatus")
    }
}

private final class TestURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var requestHandler: (@Sendable (URLRequest) throws -> (HTTPURLResponse, Data))?
    nonisolated(unsafe) static var responseDelivery: (@Sendable (URLRequest, @escaping @Sendable () -> Void) -> Void)?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        if let deliver = Self.responseDelivery {
            deliver(request) { [self] in respond() }
        } else {
            respond()
        }
    }

    private func respond() {
        guard let handler = Self.requestHandler else {
            client?.urlProtocol(self, didFailWithError: APIError.invalidResponse)
            return
        }
        do {
            let (response, data) = try handler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
