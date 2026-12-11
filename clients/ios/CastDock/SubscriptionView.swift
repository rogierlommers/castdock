import SwiftUI

struct SubscriptionRoute: Hashable {
    let feedID: Int64
    let title: String
}

/// One subscription with its server-paged episode history. Episode states and actions remain
/// server-owned: every mutation goes through `AppModel` and the loaded pages are re-fetched.
struct SubscriptionView: View {
    @EnvironmentObject private var model: AppModel
    let route: SubscriptionRoute

    @StateObject private var list = PagedEpisodes()
    @State private var feed: Feed?
    @State private var showsFullDescription = false
    @State private var notesEpisode: Episode?

    var body: some View {
        List {
            if let feed {
                Section { header(for: feed) }
            }
            Section(feed.map { "\($0.episodeCount) \($0.episodeCount == 1 ? "episode" : "episodes")" } ?? "Episodes") {
                PagedEpisodeRows(
                    list: list,
                    showsPodcastTitle: false,
                    showNotes: { notesEpisode = $0 },
                    openSubscription: nil
                )
            }
        }
        .navigationTitle(feed?.title ?? route.title)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await list.reload() }
        .task {
            guard !list.hasLoaded else { return }
            let feedID = route.feedID
            list.reset { [model] page in
                let detail = try await model.feedDetail(id: feedID, page: page)
                feed = detail.feed
                return EpisodeBatch(items: detail.items, page: detail.page, hasNext: detail.hasNext)
            }
            await list.reload()
        }
        .sheet(item: $notesEpisode) { episode in
            ShowNotesSheet(episode: episode, artworkURL: model.artworkURL(for: episode) ?? feed?.imageURL)
        }
    }

    private func header(for feed: Feed) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 14) {
                ArtworkView(url: feed.imageURL, size: 88)
                VStack(alignment: .leading, spacing: 6) {
                    Text(feed.title).font(.title3.bold())
                    if let siteURL = feed.siteURL {
                        Link(destination: siteURL) {
                            Label("Publisher site", systemImage: "safari")
                                .font(.subheadline)
                        }
                        .buttonStyle(.borderless)
                    }
                }
            }
            if !feed.description.isEmpty {
                Button {
                    showsFullDescription.toggle()
                } label: {
                    Text(feed.description)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .lineLimit(showsFullDescription ? nil : 3)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
                .accessibilityHint(showsFullDescription ? "Collapses the description" : "Shows the full description")
            }
            if let lastError = feed.lastError, !lastError.isEmpty {
                Label("Last refresh failed: \(lastError)", systemImage: "exclamationmark.triangle")
                    .font(.caption)
                    .foregroundStyle(.orange)
            }
        }
        .padding(.vertical, 4)
    }
}
