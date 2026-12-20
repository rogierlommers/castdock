import Foundation
import os
import XCTest
@testable import CastDockKit

/// "Mark as played" carries this device's clock, which the server compares later saves with.
final class PlayedTimestampTests: XCTestCase {
    private struct Recorded {
        var method: String?
        var path: String?
        var contentType: String?
        var body = Data()
    }

    override func tearDown() {
        TestURLProtocol.requestHandler = nil
        super.tearDown()
    }

    /// Answers every request with `status` and returns what the last one sent.
    private func record(status: Int = 204) -> OSAllocatedUnfairLock<Recorded?> {
        let recorded = OSAllocatedUnfairLock<Recorded?>(initialState: nil)
        TestURLProtocol.requestHandler = { request in
            let seen = Recorded(
                method: request.httpMethod,
                path: request.url?.path,
                contentType: request.value(forHTTPHeaderField: "Content-Type"),
                body: requestBody(request)
            )
            recorded.withLock { $0 = seen }
            return (HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, Data())
        }
        return recorded
    }

    private func timestamp(in body: Data) throws -> String {
        // The server rejects unknown fields, so the object must hold the timestamp and nothing else.
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(Array(object.keys), ["clientUpdatedAt"])
        return try XCTUnwrap(object["clientUpdatedAt"])
    }

    func testMarkPlayedSendsTheGivenMomentWithMilliseconds() async throws {
        let recorded = record()
        // Half a second past a whole second: exact in binary, so the expected text is too.
        let pressed = Date(timeIntervalSince1970: 1_797_768_000.5)

        try await makeClient().markPlayed(id: 42, at: pressed)

        let request = try XCTUnwrap(recorded.withLock { $0 })
        XCTAssertEqual(request.method, "POST")
        XCTAssertEqual(request.path, "/api/episodes/42/played")
        XCTAssertEqual(request.contentType, "application/json")
        let sent = try timestamp(in: request.body)
        XCTAssertTrue(sent.hasSuffix(".500Z"), "\(sent) must keep milliseconds")
        let parsed = try Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(sent)
        XCTAssertEqual(parsed.timeIntervalSince1970, pressed.timeIntervalSince1970, accuracy: 0.001)
    }

    func testMarkPlayedSendsTheCurrentTimeByDefault() async throws {
        let recorded = record()
        let before = Date()

        try await makeClient().markPlayed(id: 7)

        let after = Date()
        let sent = try timestamp(in: try XCTUnwrap(recorded.withLock { $0 }).body)
        let parsed = try Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(sent)
        // The text is cut to milliseconds, so allow that much below `before`.
        XCTAssertGreaterThanOrEqual(parsed.timeIntervalSince1970, before.timeIntervalSince1970 - 0.002)
        XCTAssertLessThanOrEqual(parsed.timeIntervalSince1970, after.timeIntervalSince1970 + 0.002)
    }

    /// The server compares timestamps as text of a fixed width, and a save and "mark as played"
    /// often fall within one second.
    func testTimestampsWithinOneSecondKeepTheirOrder() {
        let save = PlayedUpdate(Date(timeIntervalSince1970: 1_797_768_000.25)).clientUpdatedAt
        let played = PlayedUpdate(Date(timeIntervalSince1970: 1_797_768_000.75)).clientUpdatedAt
        XCTAssertEqual(save.count, played.count)
        XCTAssertLessThan(save, played)
    }

    func testMarkPlayedStillReportsAServerRefusal() async throws {
        _ = record(status: 404)
        do {
            try await makeClient().markPlayed(id: 9)
            XCTFail("A 404 must not count as marked")
        } catch APIError.server(let status) {
            XCTAssertEqual(status, 404)
        }
    }
}
