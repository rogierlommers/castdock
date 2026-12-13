import SwiftUI

struct SubscriptionRoute: Hashable {
    let feedID: Int64
    let title: String
}

/// One subscription with its server-paged episode history. Episode states and actions remain
/// server-owned: every mutation goes through `AppModel` and the loaded pages are re-fetched.
struct SubscriptionView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let route: SubscriptionRoute

    @StateObject private var list = PagedEpisodes()
    @State private var feed: Feed?
    @State private var showsFullDescription = false
    @State private var notesEpisode: Episode?
    @State private var confirmsUnsubscribe = false
    @State private var isUnsubscribing = false
    @State private var unsubscribeError: String?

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
            if feed != nil {
                Section {
                    Button(role: .destructive) {
                        confirmsUnsubscribe = true
                    } label: {
                        if isUnsubscribing {
                            HStack { ProgressView(); Text("Unsubscribing…") }
                        } else {
                            Label("Unsubscribe", systemImage: "trash")
                        }
                    }
                    .disabled(isUnsubscribing)
                } footer: {
                    Text("Removes this podcast with all of its episodes, playback progress, chapters, and downloaded files.")
                }
            }
        }
        .confirmationDialog(
            "Unsubscribe from \(feed?.title ?? route.title)?",
            isPresented: $confirmsUnsubscribe,
            titleVisibility: .visible
        ) {
            Button("Yes, Unsubscribe", role: .destructive) {
                Task { await unsubscribe() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("All episodes, playback progress, chapters, and downloaded files for this podcast will be deleted. This can’t be undone.")
        }
        .alert("Couldn’t Unsubscribe", isPresented: Binding(
            get: { unsubscribeError != nil },
            set: { if !$0 { unsubscribeError = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(unsubscribeError ?? "")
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

    private func unsubscribe() async {
        isUnsubscribing = true
        defer { isUnsubscribing = false }
        if await model.unsubscribe(feedID: route.feedID) {
            dismiss()
        } else {
            unsubscribeError = model.errorMessage ?? "The subscription could not be removed."
            model.errorMessage = nil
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
