import AVFoundation
import os
import XCTest
@testable import CastDockKit

final class CacheListAndNotesTests: XCTestCase {
    override func tearDown() {
        TestURLProtocol.requestHandler = nil
        TestURLProtocol.responseDelivery = nil
        super.tearDown()
    }

    // MARK: - App model

    @MainActor
    func testMarkingPlayedDoesNotStopAnEpisodeStartedWhileTheRequestRan() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel.isolated(configuration: nil, client: client, player: player)
        player.cachedMediaURL = nil
        await player.load(try makeEpisode(), client: client)
        let answer = OSAllocatedUnfairLock<(@Sendable () -> Void)?>(initialState: nil)
        TestURLProtocol.requestHandler = { request in
            if request.url?.path == "/api/episodes/1/played" { return ok(request, "", status: 204) }
            return ok(request, #"{"inbox":[],"upNext":[]}"#)
        }
        TestURLProtocol.responseDelivery = { request, deliver in
            if request.url?.path == "/api/episodes/1/played" { answer.withLock { $0 = deliver } } else { deliver() }
        }
        defer { player.stop() }

        let marking = Task { await model.markNowPlayingAsPlayed() }
        try await waitUntil { answer.withLock { $0 != nil } }
        let other = try JSONDecoder().decode(Episode.self, from: Data(episodeJSON(id: 2).utf8))
        await player.load(other, client: client, autoplay: true)
        answer.withLock { $0 }?()
        let succeeded = await marking.value

        XCTAssertTrue(succeeded)
        XCTAssertEqual(player.episode?.id, 2, "The episode the listener started meanwhile keeps playing.")
        XCTAssertTrue(player.isPlaying)
    }

    @MainActor
    func testUnsubscribingKeepsAnotherPodcastsEpisodeStartedWhileTheRequestRan() async throws {
        let client = try makeClient()
        let player = PlayerController(player: StubAVPlayer())
        let model = AppModel.isolated(configuration: nil, client: client, player: player)
        player.cachedMediaURL = nil
        await player.load(try makeEpisode(), client: client)
        let answer = OSAllocatedUnfairLock<(@Sendable () -> Void)?>(initialState: nil)
        TestURLProtocol.requestHandler = { request in
            if request.httpMethod == "DELETE" { return ok(request, "", status: 204) }
            return ok(request, #"{"inbox":[],"upNext":[]}"#)
        }
        TestURLProtocol.responseDelivery = { request, deliver in
            if request.httpMethod == "DELETE" { answer.withLock { $0 = deliver } } else { deliver() }
        }
        defer { player.stop() }

        let unsubscribing = Task { await model.unsubscribe(feedID: 2) }
        try await waitUntil { answer.withLock { $0 != nil } }
        let other = try JSONDecoder().decode(Episode.self, from: Data(episodeJSON(id: 9, feedId: 3).utf8))
        await player.load(other, client: client, autoplay: true)
        answer.withLock { $0 }?()
        let succeeded = await unsubscribing.value

        XCTAssertTrue(succeeded)
        XCTAssertEqual(player.episode?.id, 9)
        XCTAssertTrue(player.isPlaying)
    }

    @MainActor
    func testAnOlderHomeAnswerDoesNotReplaceANewerOne() async throws {
        let model = AppModel.isolated(configuration: nil, client: try makeClient(), player: PlayerController(player: StubAVPlayer()))
        let requests = OSAllocatedUnfairLock(initialState: 0)
        let answered = OSAllocatedUnfairLock(initialState: 0)
        let olderAnswer = OSAllocatedUnfairLock<(@Sendable () -> Void)?>(initialState: nil)
        // Answers are produced when they are delivered: the newer state first, then the older one.
        TestURLProtocol.requestHandler = { request in
            let id = answered.withLock { $0 += 1; return $0 } == 1 ? 2 : 1
            return ok(request, #"{"inbox":[\#(episodeJSON(id: Int64(id)))],"upNext":[]}"#)
        }
        TestURLProtocol.responseDelivery = { _, deliver in
            if requests.withLock({ $0 += 1; return $0 }) == 1 { olderAnswer.withLock { $0 = deliver } } else { deliver() }
        }

        let older = Task { await model.refresh() }
        try await waitUntil { olderAnswer.withLock { $0 != nil } }
        await model.refresh()
        XCTAssertEqual(model.inbox.map(\.id), [2])
        XCTAssertTrue(model.isLoading, "The first refresh is still running.")
        olderAnswer.withLock { $0 }?()
        await older.value

        XCTAssertEqual(model.inbox.map(\.id), [2], "The answer to the earlier request describes an older state.")
        XCTAssertFalse(model.isLoading)
    }

    @MainActor
    func testDisconnectEndsTheSessionOnTheServer() async throws {
        let model = AppModel.isolated(configuration: try carPlayConfiguration(), client: try makeClient(), player: PlayerController(player: StubAVPlayer()))
        let requests = OSAllocatedUnfairLock(initialState: [String]())
        TestURLProtocol.requestHandler = { request in
            requests.withLock { $0.append("\(request.httpMethod ?? "") \(request.url!.path) \(request.value(forHTTPHeaderField: "X-CastDock-Client") ?? "")") }
            return ok(request, "", status: 204)
        }

        await model.disconnect()

        XCTAssertEqual(requests.withLock { $0 }, ["DELETE /api/session \(APIClient.clientName)"])
        XCTAssertNil(model.configuration)
    }

    @MainActor
    func testDisconnectWorksWhenTheServerIsGone() async throws {
        let model = AppModel.isolated(configuration: try carPlayConfiguration(), client: try makeClient(), player: PlayerController(player: StubAVPlayer()))
        TestURLProtocol.requestHandler = { _ in throw URLError(.cannotConnectToHost) }

        await model.disconnect()

        XCTAssertNil(model.configuration)
    }

    // MARK: - Paged lists

    @MainActor
    func testAReloadAskedForDuringALoadRunsWhenThatLoadEnds() async throws {
        let list = PagedEpisodes()
        let firstFetch = Gate()
        let fetches = OSAllocatedUnfairLock(initialState: 0)
        list.reset { page in
            let fetch = fetches.withLock { $0 += 1; return $0 }
            // The first request reads the list before an action changed it.
            if fetch == 1 { await firstFetch.wait() }
            let episode = try JSONDecoder().decode(Episode.self, from: Data(episodeJSON(id: Int64(fetch)).utf8))
            return EpisodeBatch(items: [episode], page: page, hasNext: false)
        }

        let loading = Task { await list.reload() }
        try await waitUntil { fetches.withLock { $0 } == 1 }
        await list.reload()
        firstFetch.open()
        await loading.value

        XCTAssertEqual(fetches.withLock { $0 }, 2, "The reload asked for after the action must not be dropped.")
        XCTAssertEqual(list.episodes.map(\.id), [2])
        XCTAssertFalse(list.isLoading)
    }

    // MARK: - Media cache

    private func makeCache() -> (EpisodeMediaCache, URL) {
        let root = FileManager.default.temporaryDirectory
            .appending(path: "CastDockMediaCacheTests-\(UUID().uuidString)", directoryHint: .isDirectory)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TestURLProtocol.self]
        return (EpisodeMediaCache(directory: root, session: URLSession(configuration: configuration)), root)
    }

    func testARefreshJoinsADownloadInProgressInsteadOfRestartingIt() async throws {
        let (cache, root) = makeCache()
        defer { try? FileManager.default.removeItem(at: root) }
        let episode = try makeEpisode()
        let requests = OSAllocatedUnfairLock(initialState: 0)
        let answer = OSAllocatedUnfairLock<(@Sendable () -> Void)?>(initialState: nil)
        TestURLProtocol.requestHandler = { request in
            (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "audio/mpeg"])!, Data("audio".utf8))
        }
        TestURLProtocol.responseDelivery = { _, deliver in
            requests.withLock { $0 += 1 }
            answer.withLock { $0 = deliver }
        }

        let firstPass = Task { await cache.synchronize(episodes: [episode], audioEpisodeIDs: [episode.id]) }
        try await waitUntil { requests.withLock { $0 } == 1 }
        // The next refresh replaces the pass; the episode is still wanted.
        firstPass.cancel()
        let secondPass = Task { await cache.synchronize(episodes: [episode], audioEpisodeIDs: [episode.id]) }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(requests.withLock { $0 }, 1, "The episode must not be requested from its first byte again.")
        answer.withLock { $0 }?()
        let snapshot = await secondPass.value

        let cached = try XCTUnwrap(snapshot.audioURLs[episode.id])
        XCTAssertEqual(try Data(contentsOf: cached), Data("audio".utf8))
        XCTAssertEqual(requests.withLock { $0 }, 1)
    }

    func testADownloadForAnEpisodeThatIsNoLongerWantedIsCancelled() async throws {
        let (cache, root) = makeCache()
        defer { try? FileManager.default.removeItem(at: root) }
        let episode = try makeEpisode()
        let requested = OSAllocatedUnfairLock(initialState: false)
        TestURLProtocol.requestHandler = { request in ok(request, "audio", headers: ["Content-Type": "audio/mpeg"]) }
        TestURLProtocol.responseDelivery = { _, _ in requested.withLock { $0 = true } }

        let pass = Task { await cache.synchronize(episodes: [episode], audioEpisodeIDs: [episode.id]) }
        try await waitUntil { requested.withLock { $0 } }
        let removedAt = ContinuousClock.now
        await cache.removeEpisode(episode.id)
        let snapshot = await pass.value

        // Without the cancellation the transfer runs on until the request times out.
        XCTAssertLessThan(ContinuousClock.now - removedAt, .seconds(5))
        XCTAssertNil(snapshot.audioURLs[episode.id])
        let files = await cache.files()
        XCTAssertTrue(files.isEmpty)
    }

    func testAWebPageAnsweredInPlaceOfAudioIsNotCachedOrRequestedAgain() async throws {
        let (cache, root) = makeCache()
        defer { try? FileManager.default.removeItem(at: root) }
        let episode = try makeEpisode()
        let requests = OSAllocatedUnfairLock(initialState: 0)
        TestURLProtocol.requestHandler = { request in
            requests.withLock { $0 += 1 }
            return ok(request, "<html>Sign in to this network</html>", headers: ["Content-Type": "text/html; charset=utf-8"])
        }

        let first = await cache.synchronize(episodes: [episode], audioEpisodeIDs: [episode.id])
        let second = await cache.synchronize(episodes: [episode], audioEpisodeIDs: [episode.id])

        XCTAssertNil(first.audioURLs[episode.id])
        XCTAssertNil(second.audioURLs[episode.id])
        let cachedAudioURL = await cache.cachedAudioURL(for: episode)
        XCTAssertNil(cachedAudioURL)
        XCTAssertEqual(requests.withLock { $0 }, 1, "A whole body is downloaded before it can be judged; once is enough.")
    }

    func testAudioWithALooselyLabelledTypeIsStillCached() async throws {
        let (cache, root) = makeCache()
        defer { try? FileManager.default.removeItem(at: root) }
        let episode = try makeEpisode()
        TestURLProtocol.requestHandler = { request in ok(request, "audio", headers: ["Content-Type": "application/octet-stream"]) }

        let snapshot = await cache.synchronize(episodes: [episode], audioEpisodeIDs: [episode.id])

        XCTAssertNotNil(snapshot.audioURLs[episode.id])
    }

    func testCachedAudioThatWouldNotPlayIsDeletedAndNotDownloadedAgain() async throws {
        let (cache, root) = makeCache()
        defer { try? FileManager.default.removeItem(at: root) }
        let episode = try makeEpisode()
        let requests = OSAllocatedUnfairLock(initialState: 0)
        TestURLProtocol.requestHandler = { request in
            requests.withLock { $0 += 1 }
            return ok(request, "not really audio", headers: ["Content-Type": "audio/mpeg"])
        }
        let first = await cache.synchronize(episodes: [episode], audioEpisodeIDs: [episode.id])
        let cached = try XCTUnwrap(first.audioURLs[episode.id])

        await cache.discardAudio(for: episode)
        let second = await cache.synchronize(episodes: [episode], audioEpisodeIDs: [episode.id])

        XCTAssertFalse(FileManager.default.fileExists(atPath: cached.path))
        XCTAssertNil(second.audioURLs[episode.id])
        XCTAssertEqual(requests.withLock { $0 }, 1)
    }

    func testOversizedArtworkIsNotCached() async throws {
        let (cache, root) = makeCache()
        defer { try? FileManager.default.removeItem(at: root) }
        let json = episodeJSON().dropLast() + #","imageUrl":"https://example.com/art.jpg"}"#
        let episode = try JSONDecoder().decode(Episode.self, from: Data(json.utf8))
        let oversized = Data(count: Int(EpisodeMediaCache.maxArtworkBytes) + 1)
        TestURLProtocol.requestHandler = { request in
            (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "image/jpeg"])!, oversized)
        }

        let snapshot = await cache.synchronize(episodes: [episode], audioEpisodeIDs: [])

        XCTAssertNil(snapshot.artworkURLs[episode.id])
        let files = await cache.files()
        XCTAssertTrue(files.isEmpty)
    }

    // MARK: - Show notes

    func testShowNotesKeepOnlyFormattingAndWebLinks() {
        let html = """
        <p onclick="steal()" style="color:red">Hi <a href="https://example.com/a?b=1&amp;c=2" target="_blank">link</a> \
        <a href="javascript:alert(1)">script link</a> <a href="&#106;avascript:alert(1)">encoded</a>\
        <img src="https://tracker.example/pixel.gif"><script>alert("x")</script><style>p { background: url(https://tracker.example/bg) }</style>\
        <iframe src="https://tracker.example/frame"></iframe><link rel="stylesheet" href="https://tracker.example/style.css">\
        <!-- a comment --><ol start="3" onmouseover="x()"><li>one</li></ol><br/> 1 < 2</p>
        """

        XCTAssertEqual(
            ShowNotesHTML.sanitized(html),
            #"<p>Hi <a href="https://example.com/a?b=1&amp;c=2">link</a> <a>script link</a> <a>encoded</a><ol start="3"><li>one</li></ol><br> 1 &lt; 2</p>"#
        )
    }

    func testShowNotesDropWhatFollowsAnUnclosedScript() {
        XCTAssertEqual(ShowNotesHTML.sanitized(#"<p>Notes</p><script src="https://x.example/a.js">alert(1)"#), "<p>Notes</p>")
        XCTAssertEqual(ShowNotesHTML.sanitized("<p>Notes</p><SCRIPT/>alert(1)</ScRiPt >after"), "<p>Notes</p>after")
        XCTAssertEqual(ShowNotesHTML.sanitized("<p>Notes <a href='https://example.com/\"x'>quoted</a> <b"), #"<p>Notes <a href="https://example.com/&quot;x">quoted</a> &lt;b"#)
    }

    @MainActor
    func testRenderedShowNotesCarryNoAttachmentsAndOnlyWebLinks() {
        let html = #"<p>See <a href="https://example.com/">the site</a> or <a href="file:///etc/passwd">a file</a><img src="https://tracker.example/pixel.gif"></p>"#

        let rendered = HTMLShowNotesView.render(html)

        var links: [String] = []
        rendered.enumerateAttributes(in: NSRange(location: 0, length: rendered.length)) { attributes, _, _ in
            XCTAssertNil(attributes[.attachment])
            if let link = attributes[.link] { links.append((link as? URL)?.absoluteString ?? "\(link)") }
        }
        XCTAssertEqual(links, ["https://example.com/"])
        XCTAssertTrue(rendered.string.contains("the site"))
    }
}
