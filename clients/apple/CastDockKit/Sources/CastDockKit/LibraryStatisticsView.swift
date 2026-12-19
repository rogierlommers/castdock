import SwiftUI

/// Library → Statistics: the library counts as tiles and the library trivia from `GET /api/system`,
/// matching the web Library Statistics tab. System keeps listening, chapters, traffic and internals.
struct LibraryStatisticsSections: View {
    let statistics: SystemInfo.Statistics

    var body: some View {
        Section("Library") {
            // Rows of 2, 3 and 2 keep the seven tiles balanced instead of leaving one orphaned.
            VStack(spacing: 10) {
                HStack(spacing: 10) {
                    StatisticTile(value: statistics.feedCount, label: "Subscriptions", systemImage: "square.stack", color: .orange)
                    StatisticTile(value: statistics.episodeCount, label: "Episodes", systemImage: "waveform", color: .purple)
                }
                HStack(spacing: 10) {
                    StatisticTile(value: statistics.inboxCount, label: "Inbox", systemImage: "tray", color: .blue)
                    StatisticTile(value: statistics.queuedCount, label: "Up Next", systemImage: "text.line.first.and.arrowtriangle.forward", color: .indigo)
                    StatisticTile(value: statistics.inProgressCount, label: "In progress", systemImage: "play.circle", color: .teal)
                }
                HStack(spacing: 10) {
                    StatisticTile(value: statistics.archivedCount, label: "Archived", systemImage: "archivebox", color: .brown)
                    StatisticTile(value: statistics.completedCount, label: "Completed", systemImage: "checkmark.circle", color: .green)
                }
            }
            .padding(.vertical, 6)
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
    }
}

struct StatisticTile: View {
    let value: Int
    let label: String
    let systemImage: String
    let color: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Image(systemName: systemImage)
                .font(.callout)
                .foregroundStyle(color)
            Text(value.formatted())
                .font(.title3.weight(.semibold).monospacedDigit())
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            Text(label)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(color.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label): \(value.formatted())")
    }
}

