import XCTest
import AVFoundation
import Combine
import CarPlay
import UIKit
import os
@testable import CastDock
@testable import CastDockKit

/// The iOS app's own parts: CarPlay and its scene configuration. Everything shared with the Mac app
/// is tested in `clients/apple/CastDockKit`, which also provides the helpers used here.
final class CastDockTests: XCTestCase {
    @MainActor
    func testCarPlayInstallsRootBeforeFetchingAndLeavesUnchangedPlaybackUnwritten() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel.isolated(configuration: try carPlayConfiguration(), client: client, player: player)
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
        let model = AppModel.isolated(configuration: nil, player: PlayerController(player: StubAVPlayer()))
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
        let model = AppModel.isolated(configuration: try carPlayConfiguration(), player: PlayerController(player: StubAVPlayer()))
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
        let model = AppModel.isolated(configuration: try carPlayConfiguration(), player: PlayerController(player: StubAVPlayer()))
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
        let model = AppModel.isolated(configuration: try carPlayConfiguration(), client: client, player: player)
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
        let model = AppModel.isolated(configuration: try carPlayConfiguration(), client: client, player: player)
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
        let model = AppModel.isolated(configuration: try carPlayConfiguration(), client: client, player: player)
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
        let model = AppModel.isolated(configuration: try carPlayConfiguration(), client: try makeClient(), player: player)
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

    @MainActor
    func testCarPlayObservesPhoneLibraryChangesAndStopsObservingAfterDisconnect() async throws {
        let model = AppModel.isolated(configuration: try carPlayConfiguration(), client: try makeClient(), player: PlayerController(player: StubAVPlayer()))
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
