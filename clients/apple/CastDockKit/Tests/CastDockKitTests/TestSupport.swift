import AVFoundation
import Foundation
import os
import XCTest
@testable import CastDockKit

// Shared by the package tests and the iOS app's CarPlay tests, which compile this file too.

/// Keeps tests away from the Keychain: on a Mac that is the developer's own login keychain.
final class InMemoryConfigurationStore: ConfigurationStore {
    private let stored = OSAllocatedUnfairLock<ServerConfiguration?>(initialState: nil)

    func load() -> ServerConfiguration? { stored.withLock { $0 } }
    func save(_ configuration: ServerConfiguration) throws { stored.withLock { $0 = configuration } }
    func clear() { stored.withLock { $0 = nil } }
}

extension AppModel {
    /// A model that touches neither the Keychain nor the app's media cache directory.
    @MainActor
    static func isolated(
        configuration: ServerConfiguration?,
        client: APIClient? = nil,
        player: PlayerController = PlayerController()
    ) -> AppModel {
        let cacheDirectory = FileManager.default.temporaryDirectory
            .appending(path: "CastDockTests-\(UUID().uuidString)", directoryHint: .isDirectory)
        return AppModel(
            configuration: configuration,
            client: client,
            player: player,
            store: InMemoryConfigurationStore(),
            mediaCache: EpisodeMediaCache(directory: cacheDirectory)
        )
    }
}

func carPlayConfiguration() throws -> ServerConfiguration {
    try ServerConfiguration.make(url: "https://castdock.example", username: "", password: "")
}

@MainActor
func waitUntil(timeout: Duration = .seconds(2), _ condition: () -> Bool) async throws {
    let deadline = ContinuousClock.now + timeout
    while !condition() {
        guard ContinuousClock.now < deadline else { return XCTFail("Timed out waiting for condition") }
        try await Task.sleep(for: .milliseconds(10))
    }
}

func makeClient() throws -> APIClient {
    let sessionConfiguration = URLSessionConfiguration.ephemeral
    sessionConfiguration.protocolClasses = [TestURLProtocol.self]
    let configuration = try ServerConfiguration.make(url: "https://castdock.example", username: "", password: "")
    return APIClient(configuration: configuration, session: URLSession(configuration: sessionConfiguration))
}

func episodeJSON(
    id: Int64 = 1,
    feedId: Int64 = 2,
    completed: Bool = false,
    position: Double = 12,
    speed: Double = 1.5,
    enclosureUrl: String = "https://example.com/episode.mp3",
    playbackUpdatedAt: String? = nil
) -> String {
    let updated = playbackUpdatedAt.map { #","playbackUpdatedAt":"\#($0)""# } ?? ""
    return #"{"id":\#(id),"feedId":\#(feedId),"podcastTitle":"Show","title":"Episode","description":"","durationSeconds":60,"enclosureUrl":"\#(enclosureUrl)","enclosureType":"audio/mpeg","state":"archived","positionSeconds":\#(position),"playedDuration":60,"completed":\#(completed),"playbackSpeed":\#(speed)\#(updated)}"#
}

/// The body of a request as a `URLProtocol` sees it, where uploads arrive as a stream.
func requestBody(_ request: URLRequest) -> Data {
    if let body = request.httpBody { return body }
    guard let stream = request.httpBodyStream else { return Data() }
    stream.open()
    defer { stream.close() }
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while stream.hasBytesAvailable {
        let count = stream.read(&buffer, maxLength: buffer.count)
        guard count > 0 else { break }
        data.append(buffer, count: count)
    }
    return data
}

func makeEpisode() throws -> Episode {
    try JSONDecoder().decode(Episode.self, from: Data(episodeJSON().utf8))
}

final class StubAVPlayer: AVPlayer {
    private struct State: @unchecked Sendable {
        var item: AVPlayerItem?
        var playbackStatus: AVPlayer.TimeControlStatus = .paused
        var lastSeekTime: CMTime?
        var lastResumeSeekTime: CMTime?
        var resumeSeekGate: (@Sendable () async -> Void)?
    }

    nonisolated private let state = OSAllocatedUnfairLock(initialState: State())
    nonisolated var lastSeekTime: CMTime? { state.withLock { $0.lastSeekTime } }
    /// The exact seek a load makes to its resume position.
    nonisolated var lastResumeSeekTime: CMTime? { state.withLock { $0.lastResumeSeekTime } }

    override var currentItem: AVPlayerItem? { state.withLock { $0.item } }
    override var timeControlStatus: AVPlayer.TimeControlStatus { state.withLock { $0.playbackStatus } }

    override func replaceCurrentItem(with item: AVPlayerItem?) { state.withLock { $0.item = item } }
    override func seek(to time: CMTime, toleranceBefore: CMTime, toleranceAfter: CMTime) async -> Bool {
        let gate = state.withLock { state in
            state.lastResumeSeekTime = time
            return state.resumeSeekGate
        }
        await gate?()
        return true
    }

    /// Makes every later resume seek wait for `gate`, as a real player does while media loads.
    nonisolated func holdResumeSeeks(until gate: (@Sendable () async -> Void)?) {
        state.withLock { $0.resumeSeekGate = gate }
    }
    override func seek(to time: CMTime) { state.withLock { $0.lastSeekTime = time } }
    override func playImmediately(atRate rate: Float) { simulateStatus(.playing) }
    override func pause() { simulateStatus(.paused) }

    nonisolated func simulateStatus(_ status: AVPlayer.TimeControlStatus) {
        willChangeValue(forKey: "timeControlStatus")
        state.withLock { $0.playbackStatus = status }
        didChangeValue(forKey: "timeControlStatus")
    }
}

final class TestURLProtocol: URLProtocol, @unchecked Sendable {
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
