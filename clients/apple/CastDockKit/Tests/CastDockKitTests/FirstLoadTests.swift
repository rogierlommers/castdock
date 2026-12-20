import Foundation
import XCTest
@testable import CastDockKit

/// `AppModel.hasLoadedHome`: Listen shows its first-load state until the lists are known, and only
/// then creates the list of episodes.
@MainActor
final class FirstLoadTests: XCTestCase {
    private func answer(_ body: String) -> @Sendable (URLRequest) throws -> (HTTPURLResponse, Data) {
        { request in (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(body.utf8)) }
    }

    private func makeModel() throws -> AppModel {
        AppModel.isolated(configuration: try carPlayConfiguration(), client: try makeClient(), player: PlayerController(player: StubAVPlayer()))
    }

    func testTheListsAreUnknownUntilTheFirstHomeAnswer() async throws {
        let model = try makeModel()
        defer { TestURLProtocol.requestHandler = nil; model.player.stop() }
        XCTAssertFalse(model.hasLoadedHome, "Nothing has been asked yet.")

        TestURLProtocol.requestHandler = { _ in throw URLError(.cannotConnectToHost) }
        await model.refresh()
        XCTAssertFalse(model.hasLoadedHome, "A failed first load leaves the lists unknown, not empty.")
        XCTAssertNotNil(model.errorMessage)

        TestURLProtocol.requestHandler = answer(#"{"inbox":[\#(episodeJSON(id: 1))],"upNext":[\#(episodeJSON(id: 2))]}"#)
        await model.refresh()
        XCTAssertTrue(model.hasLoadedHome)
        XCTAssertEqual(model.inbox.map(\.id), [1])
        XCTAssertEqual(model.upNext.map(\.id), [2])
        XCTAssertNil(model.errorMessage)
    }

    func testAnEmptyLibraryCountsAsLoaded() async throws {
        let model = try makeModel()
        defer { TestURLProtocol.requestHandler = nil; model.player.stop() }

        TestURLProtocol.requestHandler = answer(#"{"inbox":[],"upNext":[]}"#)
        await model.refresh()

        XCTAssertTrue(model.hasLoadedHome, "Empty lists that the server reported are known: Listen may say \"All caught up\".")
        XCTAssertTrue(model.inbox.isEmpty)
    }

    func testALaterFailedRefreshKeepsTheLoadedLists() async throws {
        let model = try makeModel()
        defer { TestURLProtocol.requestHandler = nil; model.player.stop() }
        TestURLProtocol.requestHandler = answer(#"{"inbox":[\#(episodeJSON(id: 1))],"upNext":[]}"#)
        await model.refresh()

        TestURLProtocol.requestHandler = { _ in throw URLError(.timedOut) }
        await model.refresh()

        XCTAssertTrue(model.hasLoadedHome, "Losing the server later must not put Listen back into its first-load state.")
        XCTAssertEqual(model.inbox.map(\.id), [1])
        XCTAssertNotNil(model.errorMessage)
    }

    func testDisconnectingForgetsThatTheListsWereLoaded() async throws {
        let model = try makeModel()
        defer { TestURLProtocol.requestHandler = nil; model.player.stop() }
        TestURLProtocol.requestHandler = answer(#"{"inbox":[\#(episodeJSON(id: 1))],"upNext":[]}"#)
        await model.refresh()
        XCTAssertTrue(model.hasLoadedHome)

        await model.disconnect()

        XCTAssertFalse(model.hasLoadedHome, "The next server's lists are not known yet.")
        XCTAssertTrue(model.inbox.isEmpty)
    }
}
