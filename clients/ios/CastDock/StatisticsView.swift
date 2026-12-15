import Charts
import SwiftUI

// MARK: Library facts

/// Listening, library trivia, chapter and format statistics, and server internals from
/// `GET /api/system`. Each section is skipped when an older server leaves its data out.
struct StatisticsDetailSections: View {
    let statistics: SystemInfo.Statistics
    let server: SystemInfo.ServerInternals?

    var body: some View {
        if let listening = statistics.listening {
            Section("Listening") {
                LabeledContent("Time listened", value: StatisticFormat.span(listening.listenedSeconds))
                LabeledContent("Left in Inbox", value: StatisticFormat.span(listening.inboxRemainingSeconds))
                LabeledContent("Left in Up Next", value: StatisticFormat.span(listening.queueRemainingSeconds))
                LabeledContent("Whole library", value: StatisticFormat.span(listening.librarySeconds))
                LabeledContent("Average episode", value: StatisticFormat.span(listening.averageEpisodeSeconds))
                if let longest = listening.longestEpisode {
                    HighlightRow(label: "Longest episode", title: longest.title, detail: "\(longest.feedTitle) · \(StatisticFormat.span(Double(longest.durationSeconds)))")
                }
            }
        }
        if let trivia = statistics.trivia {
            Section("Library trivia") {
                if let oldest = trivia.oldestEpisode {
                    HighlightRow(label: "Oldest episode", title: oldest.title, detail: "\(oldest.feedTitle) · \(StatisticFormat.date(oldest.publishedAt))")
                }
                if let newest = trivia.newestEpisode {
                    HighlightRow(label: "Newest episode", title: newest.title, detail: "\(newest.feedTitle) · \(StatisticFormat.date(newest.publishedAt))")
                }
                if let busiest = trivia.busiestFeed {
                    HighlightRow(label: "Busiest show", title: busiest.title, detail: "\(busiest.episodeCount.formatted()) episodes")
                }
                LabeledContent("Published last 30 days") {
                    let perWeek = Double(trivia.episodesLast30Days) / (30.0 / 7.0)
                    Text("\(trivia.episodesLast30Days.formatted()) (\(perWeek.formatted(.number.precision(.fractionLength(0...1)))) a week)")
                }
                LabeledContent("Episodes per show", value: trivia.averageEpisodesPerFeed.formatted(.number.precision(.fractionLength(0...1))))
                LabeledContent("Quiet for 90 days", value: StatisticFormat.count(trivia.staleFeedCount, "show"))
                LabeledContent("Last refresh failed", value: StatisticFormat.count(trivia.failingFeedCount, "show"))
            }
        }
        if let chapters = statistics.chapters {
            Section("Chapters and formats") {
                let chapterRows: [(String, Int)] = [
                    ("Podlove (inline)", chapters.podlove), ("Podcasting 2.0 JSON", chapters.json), ("ID3 tags", chapters.id3),
                    ("No chapters", chapters.none), ("Pending lookup", chapters.pending), ("Lookup failed", chapters.failed),
                ]
                ProportionRows(rows: chapterRows)
                if let formats = statistics.formats, !formats.isEmpty {
                    ProportionRows(rows: formats.map { ($0.type, $0.count) })
                }
            }
        }
        if let server {
            Section("Server internals") {
                let failed = server.clientErrors + server.serverErrors
                let rate = server.requestsServed == 0 ? 0 : Double(failed) / Double(server.requestsServed)
                LabeledContent("Requests served", value: server.requestsServed.formatted())
                LabeledContent("Errors (4xx / 5xx)", value: "\(server.clientErrors.formatted()) / \(server.serverErrors.formatted()) (\(rate.formatted(.percent.precision(.fractionLength(0...1)))))")
                LabeledContent("Goroutines", value: server.goroutines.formatted())
                LabeledContent("Heap in use", value: StatisticFormat.bytes(server.heapInUseBytes))
                LabeledContent("Allocated since start", value: StatisticFormat.bytes(server.totalAllocBytes))
                LabeledContent("Garbage collections", value: server.gcCycles.formatted())
                LabeledContent("CPUs", value: server.cpus.formatted())
                LabeledContent("SQLite", value: [server.sqliteVersion, server.journalMode?.uppercased()].compactMap { $0 }.joined(separator: " · "))
                LabeledContent("Database pages", value: "\(server.databasePages.formatted()) × \(StatisticFormat.bytes(server.databasePageSize)) (\(server.databaseFreePages.formatted()) free)")
            }
        }
    }
}

private struct HighlightRow: View {
    let label: String
    let title: String
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption).foregroundStyle(.secondary)
            Text(title.isEmpty ? "Untitled" : title).lineLimit(2)
            Text(detail).font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Counts with a thin bar for each row's share of the group.
private struct ProportionRows: View {
    let rows: [(String, Int)]

    var body: some View {
        let total = rows.reduce(0) { $0 + $1.1 }
        ForEach(rows, id: \.0) { row in
            let share = total == 0 ? 0 : Double(row.1) / Double(total)
            VStack(spacing: 4) {
                LabeledContent(row.0, value: row.1.formatted())
                ProgressView(value: share).tint(.secondary).accessibilityHidden(true)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(row.0): \(row.1.formatted()), \(share.formatted(.percent.precision(.fractionLength(0))))")
        }
    }
}

// MARK: Network traffic

/// Traffic volume from `GET /api/system/traffic`, loaded whenever the range changes.
struct TrafficSection: View {
    @EnvironmentObject private var model: AppModel
    @State private var range: SystemTraffic.Range = .day
    @State private var traffic: SystemTraffic?
    @State private var loadError: String?
    /// Bumped by the System screen's pull to refresh.
    let reloadToken: Int

    var body: some View {
        Section {
            Picker("Range", selection: $range) {
                ForEach(SystemTraffic.Range.allCases) { option in Text(option.label).tag(option) }
            }
            .pickerStyle(.segmented)
            .listRowSeparator(.hidden)
            if let traffic {
                HStack(alignment: .firstTextBaseline, spacing: 24) {
                    TrafficTotal(title: "Clients", color: TrafficChart.clientColor, totals: traffic.client)
                    TrafficTotal(title: "Internet", color: TrafficChart.upstreamColor, totals: traffic.upstream)
                    Spacer(minLength: 0)
                }
                TrafficChart(traffic: traffic)
                if traffic.categories.isEmpty {
                    CompactEmptyRow(systemImage: "chart.bar", text: "No traffic recorded in this range.")
                } else {
                    // The largest few stay in view; the long tail of small requests folds away.
                    ForEach(traffic.categories.prefix(6)) { category in TrafficCategoryRow(category: category) }
                    if traffic.categories.count > 6 {
                        DisclosureGroup("\(traffic.categories.count - 6) more") {
                            ForEach(traffic.categories.dropFirst(6)) { category in TrafficCategoryRow(category: category) }
                        }
                    }
                }
                if !traffic.clients.isEmpty {
                    Text("By client: " + traffic.clients.map { "\(StatisticFormat.client($0.client)) \(StatisticFormat.bytes($0.bytes))" }.joined(separator: " · "))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            } else if let loadError {
                Label(loadError, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
            } else {
                LoadingRow()
            }
        } header: {
            Text("Network traffic")
        } footer: {
            Text("Message bodies sent and received by CastDock’s clients and by the server itself, kept for 30 days.")
        }
        .task(id: TrafficLoadKey(range: range, reloadToken: reloadToken)) { await load() }
    }

    private func load() async {
        do {
            traffic = try await model.withClient { try await $0.systemTraffic(range: range) }
            loadError = nil
        } catch is CancellationError {
            return
        } catch {
            loadError = error.localizedDescription
        }
    }
}

private struct TrafficLoadKey: Hashable {
    let range: SystemTraffic.Range
    let reloadToken: Int
}

private struct TrafficTotal: View {
    let title: String
    let color: Color
    let totals: SystemTraffic.Totals

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                RoundedRectangle(cornerRadius: 3).fill(color).frame(width: 10, height: 10)
                Text(title)
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            Text(StatisticFormat.bytes(totals.bytes)).font(.title3.weight(.semibold).monospacedDigit())
            Text(StatisticFormat.count(Int(totals.requests), "request")).font(.caption).foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Stacked bars per bucket: client volume at the baseline, internet volume above it.
struct TrafficChart: View {
    static let clientColor = Color.blue
    static let upstreamColor = Color.orange

    let traffic: SystemTraffic

    private struct Bar: Identifiable {
        let start: Date
        let source: String
        let bytes: Int64
        var id: String { "\(start.timeIntervalSince1970)|\(source)" }
    }

    private var bars: [Bar] {
        traffic.series.flatMap { point -> [Bar] in
            guard let start = APIDate.parse(point.start) else { return [] }
            return [Bar(start: start, source: "Clients", bytes: point.clientBytes), Bar(start: start, source: "Internet", bytes: point.upstreamBytes)]
        }
    }

    private var unit: Calendar.Component {
        traffic.bucketSeconds >= 86_400 ? .day : .hour
    }

    var body: some View {
        Chart(bars) { bar in
            BarMark(
                x: .value("Time", bar.start, unit: unit),
                y: .value("Bytes", bar.bytes)
            )
            .foregroundStyle(by: .value("Source", bar.source))
        }
        .chartForegroundStyleScale(["Clients": Self.clientColor, "Internet": Self.upstreamColor])
        .chartLegend(.hidden)
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { value in
                AxisGridLine()
                AxisValueLabel {
                    if let bytes = value.as(Int64.self) { Text(StatisticFormat.bytes(bytes)) }
                }
            }
        }
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 4)) { _ in
                AxisGridLine()
                AxisValueLabel(format: traffic.bucketSeconds >= 21_600 ? .dateTime.day().month(.abbreviated) : .dateTime.hour())
            }
        }
        .frame(height: 160)
        .padding(.vertical, 4)
        .accessibilityLabel("Traffic chart")
        .accessibilityValue("Clients \(StatisticFormat.bytes(traffic.client.bytes)), internet \(StatisticFormat.bytes(traffic.upstream.bytes))")
    }
}

private struct TrafficCategoryRow: View {
    let category: SystemTraffic.Category

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            RoundedRectangle(cornerRadius: 3)
                .fill(category.isUpstream ? TrafficChart.upstreamColor : TrafficChart.clientColor)
                .frame(width: 10, height: 10)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(category.category).lineLimit(2)
                Text("\(category.isUpstream ? "Internet" : "Client") · \(StatisticFormat.count(Int(category.requests), "request")) · \(StatisticFormat.duration(milliseconds: category.averageMillis))\(category.errors > 0 ? " · \(category.errors.formatted()) failed" : "")")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Text(StatisticFormat.bytes(category.bytes))
                .monospacedDigit()
                .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: Formatting

enum StatisticFormat {
    /// A long duration in words: "42 min", "5 h 12 min", "3 d 4 h".
    static func span(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds > 0 else { return "0 min" }
        let minutes = Int((seconds / 60).rounded())
        if minutes < 60 { return "\(minutes) min" }
        let hours = minutes / 60
        if hours < 48 { return minutes % 60 == 0 ? "\(hours) h" : "\(hours) h \(minutes % 60) min" }
        let days = hours / 24
        return hours % 24 == 0 ? "\(days.formatted()) d" : "\(days.formatted()) d \(hours % 24) h"
    }

    /// "340 ms" below a second, "52.6 s" from there on.
    static func duration(milliseconds: Int64) -> String {
        if milliseconds < 1_000 { return "\(milliseconds.formatted()) ms" }
        return "\((Double(milliseconds) / 1_000).formatted(.number.precision(.fractionLength(0...1)))) s"
    }

    static func bytes(_ byteCount: Int64) -> String {
        let formatter = ByteCountFormatter()
        formatter.countStyle = .file
        formatter.allowsNonnumericFormatting = false
        return formatter.string(fromByteCount: byteCount)
    }

    static func date(_ value: String?) -> String {
        APIDate.parse(value)?.formatted(date: .abbreviated, time: .omitted) ?? "undated"
    }

    static func count(_ count: Int, _ word: String) -> String {
        "\(count.formatted()) \(count == 1 ? word : word + "s")"
    }

    static func client(_ client: String) -> String {
        switch client.lowercased() {
        case "ios": "iOS"
        case "web": "Web"
        case "": "Unknown"
        default: client.prefix(1).uppercased() + client.dropFirst()
        }
    }
}
