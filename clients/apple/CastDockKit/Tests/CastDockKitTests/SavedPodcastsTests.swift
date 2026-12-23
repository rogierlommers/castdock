import os
import XCTest
@testable import CastDockKit

private let discoveryInfoJSON = #"{"enabled":true,"provider":"Apple","capabilities":{"search":true,"trending":true,"categories":false,"countryFilter":true,"languageFilter":false}}"#

private func directoryJSON(_ title: String, savedId: Int64? = nil, subscribed: Bool = false) -> String {
    let slug = title.lowercased().replacingOccurrences(of: " ", with: "-")
    let saved = savedId.map { #","savedId":\#($0)"# } ?? ""
    return #"{"title":"\#(title)","author":"\#(title) Host","feedUrl":"https://\#(slug).example/feed","artworkUrl":"https://\#(slug).example/art.jpg","description":"About \#(title)","categories":["News"],"episodeCount":42,"subscribed":\#(subscribed)\#(saved)}"#
}

private func savedJSON(_ id: Int64, _ title: String) -> String {
    let slug = title.lowercased().replacingOccurrences(of: " ", with: "-")
    return #"{"id":\#(id),"feedUrl":"https://\#(slug).example/feed","title":"\#(title)","author":"\#(title) Host","artworkUrl":"https://\#(slug).example/art.jpg","description":"About \#(title)","savedAt":"2026-12-20T18:00:00Z"}"#
}

private func response(_ request: URLRequest, _ status: Int, _ body: String) -> (HTTPURLResponse, Data) {
    (HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, Data(body.utf8))
}

/// The saved-for-later list: the API contract, and how Discover keeps its rows and the list in step.
final class SavedPodcastsTests: XCTestCase {
    func testSavedPodcastRequestsFollowTheSharedContract() async throws {
        let requests = OSAllocatedUnfairLock(initialState: [URLRequest]())
        let bodies = OSAllocatedUnfairLock(initialState: [Data]())
        let saved = savedJSON(7, "Deep Dive")
        TestURLProtocol.requestHandler = { request in
            requests.withLock { $0.append(request) }
            bodies.withLock { $0.append(requestBody(request)) }
            return switch (request.httpMethod ?? "GET", request.url?.path ?? "") {
            case ("GET", "/api/saved-podcasts"): response(request, 200, #"{"items":[\#(saved),{"id":3,"feedUrl":"https://bare.example/rss","title":"","author":"","description":"","savedAt":"not a date"}]}"#)
            case ("POST", "/api/saved-podcasts"): response(request, 201, saved)
            case ("DELETE", "/api/saved-podcasts/7"): response(request, 204, "")
            case ("DELETE", _): response(request, 404, #"{"error":{"code":"saved_podcast_not_found","message":"Saved podcast not found."}}"#)
            default: response(request, 500, "")
            }
        }
        defer { TestURLProtocol.requestHandler = nil }
        let client = try makeClient()

        let list = try await client.savedPodcasts()
        let items = try XCTUnwrap(list)
        XCTAssertEqual(items.map(\.id), [7, 3])
        XCTAssertEqual(items[0].savedText?.hasPrefix("Saved "), true)
        XCTAssertNil(items[1].savedText, "An unreadable date leaves the line out")
        let asDirectory = items[1].directoryPodcast
        XCTAssertEqual(asDirectory.displayTitle, "bare.example", "Untitled entries fall back to the feed host")
        XCTAssertEqual(asDirectory.savedId, 3)
        XCTAssertFalse(asDirectory.subscribed)

        let result = try JSONDecoder().decode(DirectoryPodcastList.self, from: Data(#"{"items":[\#(directoryJSON("Deep Dive")),{"title":"Odd","author":"","feedUrl":"https://odd.example/rss","artworkUrl":"javascript:alert(1)","description":"","categories":[],"subscribed":false,"savedId":4}]}"#.utf8)).items
        XCTAssertNil(result[0].savedId, "Servers from before the list, and unsaved shows, send no savedId")
        XCTAssertEqual(result[1].savedId, 4)

        let entry = try await client.savePodcast(result[0])
        XCTAssertEqual(entry.id, 7)
        _ = try await client.savePodcast(result[1])
        try await client.removeSavedPodcast(id: 7)
        try await client.removeSavedPodcast(id: 8)

        let sent = requests.withLock { $0 }
        XCTAssertEqual(sent.map { "\($0.httpMethod ?? "") \($0.url?.path ?? "")" }, [
            "GET /api/saved-podcasts", "POST /api/saved-podcasts", "POST /api/saved-podcasts",
            "DELETE /api/saved-podcasts/7", "DELETE /api/saved-podcasts/8",
        ])
        // Native writes carry no browser Origin, so the client header is what lets them through.
        XCTAssertTrue(sent.allSatisfy { $0.value(forHTTPHeaderField: "X-CastDock-Client") == APIClient.clientName })
        XCTAssertEqual(sent[1].value(forHTTPHeaderField: "Content-Type"), "application/json")
        let sentBodies = bodies.withLock { $0 }
        let first = try XCTUnwrap(JSONSerialization.jsonObject(with: sentBodies[1]) as? [String: String])
        XCTAssertEqual(first, [
            "feedUrl": "https://deep-dive.example/feed", "title": "Deep Dive", "author": "Deep Dive Host",
            "artworkUrl": "https://deep-dive.example/art.jpg", "description": "About Deep Dive",
        ])
        let second = try XCTUnwrap(JSONSerialization.jsonObject(with: sentBodies[2]) as? [String: String])
        XCTAssertNil(second["artworkUrl"], "Only HTTP(S) artwork is sent along")
        XCTAssertEqual(second["feedUrl"], "https://odd.example/rss")
    }

    func testSavedPodcastErrorsAndOlderServers() async throws {
        let status = OSAllocatedUnfairLock(initialState: 404)
        TestURLProtocol.requestHandler = { request in
            switch (request.httpMethod ?? "GET", status.withLock { $0 }) {
            case ("GET", 404): response(request, 404, "404 page not found\n")
            case ("POST", 409): response(request, 409, #"{"error":{"code":"already_subscribed","message":"This podcast is already in your library."}}"#)
            case ("POST", 410): response(request, 409, #"{"error":{"code":"saved_list_full","message":"The saved list has reached its limit of 500 podcasts. Remove one to save another."}}"#)
            default: response(request, 500, #"{"error":{"code":"internal_error","message":"The request could not be completed."}}"#)
            }
        }
        defer { TestURLProtocol.requestHandler = nil }
        let client = try makeClient()
        let podcast = SavedPodcast(id: 1, feedUrl: "https://show.example/feed", title: "Show", author: "", artworkUrl: nil, description: "", savedAt: nil).directoryPodcast

        let list = try await client.savedPodcasts()
        XCTAssertNil(list, "A server from before the saved list answers 404")

        status.withLock { $0 = 409 }
        do {
            _ = try await client.savePodcast(podcast)
            XCTFail("Saving a subscribed show should throw")
        } catch APIError.alreadySubscribed {
        } catch {
            XCTFail("Unexpected error \(error)")
        }

        status.withLock { $0 = 410 }
        do {
            _ = try await client.savePodcast(podcast)
            XCTFail("Saving to a full list should throw")
        } catch {
            XCTAssertEqual(error.localizedDescription, "The saved list has reached its limit of 500 podcasts. Remove one to save another.")
        }

        status.withLock { $0 = 500 }
        do {
            _ = try await client.savedPodcasts()
            XCTFail("A failing list should throw")
        } catch {
            XCTAssertEqual(error.localizedDescription, "The request could not be completed.")
        }
    }

    /// A small CastDock: the saved list decides each directory answer's `savedId`, and subscribing
    /// takes a show off the list, as the server does.
    private final class FakeServer: @unchecked Sendable {
        struct State {
            var saved: [(id: Int64, title: String)] = [(4, "Kept Earlier")]
            var nextID: Int64 = 9
            var subscribed: Set<String> = []
            var requests: [String] = []
            var listStatus = 200
        }
        let state = OSAllocatedUnfairLock(initialState: State())
    }

    @MainActor
    func testDiscoverSavesShowsForLaterAndKeepsRowsAndListInStep() async throws {
        let server = FakeServer()
        TestURLProtocol.requestHandler = { request in
            let method = request.httpMethod ?? "GET"
            let path = request.url?.path ?? ""
            return server.state.withLock { state in
                state.requests.append("\(method) \(path)")
                func savedID(_ title: String) -> Int64? { state.saved.first { $0.title == title }?.id }
                switch (method, path) {
                case ("GET", "/api/discover"): return response(request, 200, discoveryInfoJSON)
                case ("GET", "/api/discover/trending"):
                    let items = ["Maybe Later", "Kept Earlier", "Mine Already"].map { title in
                        directoryJSON(title, savedId: savedID(title), subscribed: title == "Mine Already" || state.subscribed.contains(title))
                    }
                    return response(request, 200, #"{"items":[\#(items.joined(separator: ","))]}"#)
                case ("GET", "/api/saved-podcasts"):
                    guard state.listStatus == 200 else { return response(request, state.listStatus, "") }
                    return response(request, 200, #"{"items":[\#(state.saved.map { savedJSON($0.id, $0.title) }.joined(separator: ","))]}"#)
                case ("POST", "/api/saved-podcasts"):
                    let body = (try? JSONSerialization.jsonObject(with: requestBody(request)) as? [String: String]) ?? [:]
                    let title = body["title"] ?? ""
                    if state.subscribed.contains(title) {
                        return response(request, 409, #"{"error":{"code":"already_subscribed","message":"This podcast is already in your library."}}"#)
                    }
                    if let id = savedID(title) { return response(request, 200, savedJSON(id, title)) }
                    let id = state.nextID
                    state.nextID += 1
                    state.saved.insert((id, title), at: 0)
                    return response(request, 201, savedJSON(id, title))
                case ("DELETE", _) where path.hasPrefix("/api/saved-podcasts/"):
                    let id = Int64(path.split(separator: "/").last ?? "") ?? 0
                    guard state.saved.contains(where: { $0.id == id }) else {
                        return response(request, 404, #"{"error":{"code":"saved_podcast_not_found","message":"Saved podcast not found."}}"#)
                    }
                    state.saved.removeAll { $0.id == id }
                    return response(request, 204, "")
                case ("POST", "/api/feeds"):
                    state.saved.removeAll { $0.title == "Kept Earlier" }
                    state.subscribed.insert("Kept Earlier")
                    return response(request, 201, #"{"outcome":"created","feed":{"id":9,"url":"https://kept-earlier.example/feed","title":"Kept Earlier","description":"","episodeCount":3}}"#)
                default: return response(request, 500, "")
                }
            }
        }
        defer { TestURLProtocol.requestHandler = nil }

        let model = AppModel.isolated(configuration: try carPlayConfiguration(), client: try makeClient(), player: PlayerController(player: StubAVPlayer()))
        let discover = DiscoverModel(defaults: UserDefaults(suiteName: "saved-\(UUID().uuidString)")!)
        await discover.loadIfNeeded(using: model)

        let shows = try XCTUnwrap(discover.trending.value)
        let (maybeLater, keptEarlier, mineAlready) = (shows[0], shows[1], shows[2])
        XCTAssertEqual(discover.saved.value?.map(\.title), ["Kept Earlier"])
        XCTAssertEqual(discover.savedState(of: maybeLater), .unsaved)
        XCTAssertEqual(discover.savedState(of: keptEarlier), .saved, "The server marks shows that are on the list")
        XCTAssertNil(discover.savedState(of: mineAlready), "A subscribed show gets no bookmark")

        // Saving stores the show on the server and subscribes to nothing.
        let savedBanner = await discover.toggleSaved(maybeLater)
        XCTAssertEqual(savedBanner, Banner(text: "Saved Maybe Later for later.", style: .success))
        XCTAssertEqual(discover.savedID(for: maybeLater), 9)
        XCTAssertEqual(discover.saved.value?.map(\.title), ["Maybe Later", "Kept Earlier"], "The new entry leads the list")
        XCTAssertFalse(discover.isSaving(maybeLater))
        XCTAssertFalse(server.state.withLock { $0.requests.contains("POST /api/feeds") })

        // The bookmark takes it off again, in the row and in the list.
        let removedBanner = await discover.toggleSaved(maybeLater)
        XCTAssertEqual(removedBanner, Banner(text: "Removed Maybe Later from Saved for later.", style: .info))
        XCTAssertEqual(discover.savedState(of: maybeLater), .unsaved)
        XCTAssertEqual(discover.saved.value?.map(\.title), ["Kept Earlier"])
        XCTAssertTrue(server.state.withLock { $0.requests.contains("DELETE /api/saved-podcasts/9") })

        // Removing from the saved list itself updates the directory row for the same show.
        let listEntry = try XCTUnwrap(discover.saved.value?.first).directoryPodcast
        _ = await discover.toggleSaved(listEntry)
        XCTAssertEqual(discover.saved.value, [])
        XCTAssertEqual(discover.savedState(of: keptEarlier), .unsaved, "The stale savedId of the loaded result no longer counts")

        // Saved again, then subscribed to from the list: the show leaves the list and turns into Subscribed.
        _ = await discover.toggleSaved(keptEarlier)
        XCTAssertEqual(discover.saved.value?.map(\.title), ["Kept Earlier"])
        let entry = try XCTUnwrap(discover.saved.value?.first).directoryPodcast
        let subscribedBanner = await discover.subscribe(entry)
        XCTAssertEqual(subscribedBanner, Banner(text: "Subscribed to Kept Earlier.", style: .success))
        XCTAssertEqual(discover.saved.value, [])
        XCTAssertTrue(discover.isSubscribed(keptEarlier))
        XCTAssertNil(discover.savedState(of: keptEarlier))
        XCTAssertEqual(server.state.withLock { $0.saved.count }, 0, "The server removed the entry itself; the app sent no DELETE for it")
        XCTAssertEqual(server.state.withLock { $0.requests.filter { $0.hasPrefix("DELETE") }.count }, 2)

        // A fresh directory answer replaces what this device remembered about its shows.
        server.state.withLock { $0.saved = [(21, "Maybe Later")] }
        await discover.loadTrending()
        let fresh = try XCTUnwrap(discover.trending.value?.first)
        XCTAssertEqual(discover.savedID(for: fresh), 21, "Saved from another device meanwhile")

        // A later list load that fails keeps the list that is shown.
        await discover.loadSaved()
        XCTAssertEqual(discover.saved.value?.map(\.id), [21])
        server.state.withLock { $0.listStatus = 500 }
        await discover.loadSaved()
        XCTAssertEqual(discover.saved.value?.map(\.id), [21])
        XCTAssertTrue(discover.savedSupported)
    }

    @MainActor
    func testDiscoverFollowsAShowSubscribedElsewhereAndReportsFailures() async throws {
        let mode = OSAllocatedUnfairLock(initialState: "subscribed")
        TestURLProtocol.requestHandler = { request in
            switch (request.httpMethod ?? "GET", request.url?.path ?? "") {
            case ("GET", "/api/discover"): response(request, 200, discoveryInfoJSON)
            case ("GET", "/api/discover/trending"): response(request, 200, #"{"items":[\#(directoryJSON("Deep Dive"))]}"#)
            case ("GET", "/api/saved-podcasts"): response(request, 200, #"{"items":[]}"#)
            case ("POST", "/api/saved-podcasts"):
                mode.withLock { $0 } == "subscribed"
                    ? response(request, 409, #"{"error":{"code":"already_subscribed","message":"This podcast is already in your library."}}"#)
                    : response(request, 409, #"{"error":{"code":"saved_list_full","message":"The saved list has reached its limit of 500 podcasts. Remove one to save another."}}"#)
            default: response(request, 500, "")
            }
        }
        defer { TestURLProtocol.requestHandler = nil }
        let model = AppModel.isolated(configuration: try carPlayConfiguration(), client: try makeClient(), player: PlayerController(player: StubAVPlayer()))
        let discover = DiscoverModel(defaults: UserDefaults(suiteName: "saved-\(UUID().uuidString)")!)
        await discover.loadIfNeeded(using: model)
        let podcast = try XCTUnwrap(discover.trending.value?.first)

        mode.withLock { $0 = "full" }
        let full = await discover.toggleSaved(podcast)
        XCTAssertEqual(full, Banner(text: "The saved list has reached its limit of 500 podcasts. Remove one to save another.", style: .warning))
        XCTAssertEqual(discover.savedState(of: podcast), .unsaved)

        mode.withLock { $0 = "subscribed" }
        let already = await discover.toggleSaved(podcast)
        XCTAssertEqual(already, Banner(text: "This podcast is already in your library.", style: .info))
        XCTAssertTrue(discover.isSubscribed(podcast))
        XCTAssertNil(discover.savedState(of: podcast))
    }

    @MainActor
    func testDiscoverLeavesSavingOutAgainstAServerWithoutTheList() async throws {
        let requests = OSAllocatedUnfairLock(initialState: [String]())
        TestURLProtocol.requestHandler = { request in
            let path = request.url?.path ?? ""
            requests.withLock { $0.append("\(request.httpMethod ?? "GET") \(path)") }
            return switch path {
            case "/api/discover": response(request, 200, discoveryInfoJSON)
            case "/api/discover/trending": response(request, 200, #"{"items":[\#(directoryJSON("Deep Dive"))]}"#)
            default: response(request, 404, "404 page not found\n")
            }
        }
        defer { TestURLProtocol.requestHandler = nil }
        let model = AppModel.isolated(configuration: try carPlayConfiguration(), client: try makeClient(), player: PlayerController(player: StubAVPlayer()))
        let discover = DiscoverModel(defaults: UserDefaults(suiteName: "saved-\(UUID().uuidString)")!)

        await discover.loadIfNeeded(using: model)

        let podcast = try XCTUnwrap(discover.trending.value?.first, "The directory still works")
        XCTAssertFalse(discover.savedSupported)
        XCTAssertEqual(discover.saved, .loaded([]))
        XCTAssertNil(discover.savedState(of: podcast), "No bookmark is offered")
        XCTAssertEqual(requests.withLock { $0 }, ["GET /api/discover", "GET /api/saved-podcasts", "GET /api/discover/trending"])
    }
}
