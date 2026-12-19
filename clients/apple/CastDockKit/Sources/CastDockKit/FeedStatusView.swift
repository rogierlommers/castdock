import SwiftUI

/// Per-feed refresh health, matching the web Library → Feed status page. Pure rules live here so
/// they can be tested without SwiftUI; the feed list itself is the one Subscriptions loads.
enum FeedHealth: Equatable {
    case failed
    case unchecked
    case healthy

    /// Matches the server's "quiet for 90 days" trivia count.
    static let quietDays = 90

    init(_ feed: Feed) {
        if let error = feed.lastError, !error.isEmpty {
            self = .failed
        } else if feed.lastChecked == nil {
            self = .unchecked
        } else {
            self = .healthy
        }
    }

    var title: String {
        switch self {
        case .failed: "Refresh failed"
        case .unchecked: "Not checked yet"
        case .healthy: "Healthy"
        }
    }

    fileprivate var order: Int {
        switch self {
        case .failed: 0
        case .unchecked: 1
        case .healthy: 2
        }
    }

    static func isQuiet(_ feed: Feed, now: Date = .now) -> Bool {
        guard let latest = feed.latestEpisodeDate else { return false }
        return now.timeIntervalSince(latest) > Double(quietDays) * 86_400
    }

    /// Case-insensitive match on the podcast title or the feed address, like the web Feed status search;
    /// every word must appear. An empty search matches everything.
    static func matches(_ feed: Feed, search: String) -> Bool {
        let words = search.lowercased().split(whereSeparator: \.isWhitespace)
        guard !words.isEmpty else { return true }
        let haystack = "\(feed.title) \(feed.url)".lowercased()
        return words.allSatisfy { haystack.contains($0) }
    }

    /// Failing feeds first, then feeds never checked, then the rest; each group by name.
    static func sorted(_ feeds: [Feed]) -> [Feed] {
        feeds.sorted { a, b in
            let left = FeedHealth(a).order, right = FeedHealth(b).order
            if left != right { return left < right }
            let byName = a.displayTitle.localizedStandardCompare(b.displayTitle)
            return byName == .orderedSame ? a.id < b.id : byName == .orderedAscending
        }
    }

    /// A plain-language summary of a stored refresh error; the raw message stays available separately.
    static func hint(for error: String) -> String {
        let message = error.lowercased()
        if message.contains("html document") {
            return "This address points to a web page, not a podcast feed. Subscribe with the podcast’s RSS address instead."
        }
        if let range = message.range(of: #"unexpected http status (\d{3})"#, options: .regularExpression) {
            let status = String(message[range].suffix(3))
            switch status {
            case "404", "410": return "The publisher’s server couldn’t find this feed (HTTP \(status)). It may have moved or been removed."
            case "401", "403": return "The publisher’s server refused access to this feed (HTTP \(status))."
            case let code where code.hasPrefix("5"): return "The publisher’s server had a problem (HTTP \(code)). This is often temporary."
            default: return "The publisher’s server answered with an unexpected response (HTTP \(status))."
            }
        }
        if message.contains("exceeds configured size limit") || message.contains("exceeds configured limit") {
            return "The feed is larger than this server allows. Raise CASTDOCK_MAX_FEED_BYTES to accept it."
        }
        if message.contains("redirects") { return "The feed address redirected too many times." }
        if message.contains("no such host") { return "The feed’s host name couldn’t be found. Check the address for typos." }
        if message.contains("timeout") || message.contains("timed out") || message.contains("deadline exceeded") {
            return "The publisher’s server didn’t respond in time. This is often temporary."
        }
        if message.contains("parse feed") { return "The feed couldn’t be read. It may be malformed or not a podcast feed." }
        return "CastDock will try again on the next scheduled refresh, or you can refresh now."
    }
}

enum FeedStatusFilter: String, CaseIterable, Identifiable {
    case all
    case attention
    case failed
    case quiet
    case unchecked

    var id: String { rawValue }
    var title: String {
        switch self {
        case .all: "All feeds"
        case .attention: "Needs attention"
        case .failed: "Refresh failed"
        case .quiet: "Quiet for \(FeedHealth.quietDays) days"
        case .unchecked: "Not checked yet"
        }
    }

    /// "Needs attention" hides feeds whose last refresh succeeded and that still publish.
    func matches(_ feed: Feed, now: Date = .now) -> Bool {
        let health = FeedHealth(feed)
        switch self {
        case .all: return true
        case .attention: return health != .healthy || FeedHealth.isQuiet(feed, now: now)
        case .failed: return health == .failed
        case .quiet: return FeedHealth.isQuiet(feed, now: now)
        case .unchecked: return health == .unchecked
        }
    }
}

/// The Status segment of Library: a summary, a filter, and one row per subscription.
struct FeedStatusSections: View {
    let feeds: [Feed]
    /// The committed Library search; Status filters on the client because every feed is already loaded.
    let search: String
    @Binding var filter: FeedStatusFilter
    let refreshingFeedID: Int64?
    let refresh: (Feed) -> Void

    var body: some View {
        let now = Date.now
        let sorted = FeedHealth.sorted(feeds)
        let searched = sorted.filter { FeedHealth.matches($0, search: search) }
        let visible = searched.filter { filter.matches($0, now: now) }
        Section {
            Picker("Show", selection: $filter) {
                // Counts follow the search, like the web filter chips.
                ForEach(FeedStatusFilter.allCases) { option in
                    Text("\(option.title) (\(searched.filter { option.matches($0, now: now) }.count))").tag(option)
                }
            }
            .pickerStyle(.menu)
        } footer: {
            Text(search.isEmpty ? summary(sorted, now: now) : "Showing \(visible.count) of \(sorted.count) \(sorted.count == 1 ? "feed" : "feeds")")
        }
        if visible.isEmpty {
            Section {
                if !search.isEmpty {
                    CompactEmptyRow(systemImage: "magnifyingglass", text: "No feeds match “\(search)”\(filter == .all ? "" : " with this filter")")
                } else {
                    CompactEmptyRow(
                        systemImage: filter == .attention ? "checkmark.circle" : "line.3.horizontal.decrease.circle",
                        text: filter == .attention ? "Every feed refreshed successfully and is still publishing." : "No feeds match this filter."
                    )
                }
            }
        }
        // One section per feed, so its link, facts, error and refresh button are separate rows.
        ForEach(visible) { feed in
            FeedStatusRows(
                feed: feed,
                now: now,
                isRefreshing: refreshingFeedID == feed.id,
                refreshDisabled: refreshingFeedID != nil
            ) { refresh(feed) }
        }
    }

    private func summary(_ feeds: [Feed], now: Date) -> String {
        let failing = feeds.filter { FeedHealth($0) == .failed }.count
        let unchecked = feeds.filter { FeedHealth($0) == .unchecked }.count
        let quiet = feeds.filter { FeedHealth.isQuiet($0, now: now) }.count
        var parts = ["\(feeds.count) \(feeds.count == 1 ? "feed" : "feeds")", "\(failing) failing", "\(quiet) quiet for \(FeedHealth.quietDays) days"]
        if unchecked > 0 { parts.append("\(unchecked) not checked yet") }
        return parts.joined(separator: " · ")
    }
}

private struct FeedStatusRows: View {
    let feed: Feed
    let now: Date
    let isRefreshing: Bool
    let refreshDisabled: Bool
    let refresh: () -> Void

    var body: some View {
        let health = FeedHealth(feed)
        Section {
            NavigationLink(value: LibraryRoute.subscription(SubscriptionRoute(feedID: feed.id, title: feed.displayTitle))) {
                HStack(spacing: 12) {
                    ArtworkView(url: feed.imageURL, size: 44)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(feed.displayTitle).font(.headline).lineLimit(2)
                        HStack(spacing: 6) {
                            FeedStatusBadge(text: health.title, tint: health.tint)
                            if FeedHealth.isQuiet(feed, now: now) { FeedStatusBadge(text: "Quiet", tint: .secondary) }
                        }
                    }
                }
            }

            VStack(spacing: 6) {
                fact("Last checked", date(feed.lastChecked, fallback: "Never"))
                fact("Last successful refresh", date(feed.lastSuccess, fallback: "Never"))
                fact("Newest episode", date(feed.lastEpisodePublished, fallback: "No dated episodes"))
                fact("Episodes", feed.episodeCount.formatted())
                if let speed = feed.playbackSpeed { fact("Playback speed", "\(speed.formatted())×") }
                if let created = APIDate.parse(feed.createdAt) { fact("Subscribed", created.formatted(date: .abbreviated, time: .omitted)) }
            }
            .font(.subheadline)
            .padding(.vertical, 2)

            if let error = feed.lastError, !error.isEmpty {
                Label(FeedHealth.hint(for: error), systemImage: "exclamationmark.triangle.fill")
                    .font(.callout)
                    .foregroundStyle(.red)
                DisclosureGroup("Technical details") {
                    Text(error)
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(.subheadline)
            }

            refreshButton
        }
    }

    private var refreshButton: some View {
        Button(action: refresh) {
            if isRefreshing {
                HStack(spacing: 6) { ProgressView().controlSize(.small); Text("Refreshing…") }
            } else {
                Label("Refresh Now", systemImage: "arrow.clockwise")
            }
        }
        .disabled(refreshDisabled)
    }

    private func fact(_ label: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(.secondary)
            Spacer(minLength: 12)
            Text(value).multilineTextAlignment(.trailing)
        }
        .accessibilityElement(children: .combine)
    }

    private func date(_ value: String?, fallback: String) -> String {
        guard let date = APIDate.parse(value) else { return fallback }
        return "\(date.formatted(date: .abbreviated, time: .omitted)) (\(date.formatted(.relative(presentation: .named))))"
    }
}

private struct FeedStatusBadge: View {
    let text: String
    let tint: Color

    var body: some View {
        Text(text)
            .font(.caption2.weight(.bold))
            .foregroundStyle(tint)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(tint.opacity(0.14), in: Capsule())
    }
}

private extension FeedHealth {
    var tint: Color {
        switch self {
        case .failed: .red
        case .unchecked: .secondary
        case .healthy: .green
        }
    }
}
