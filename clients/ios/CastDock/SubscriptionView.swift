import SwiftUI
import UIKit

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
    @State private var unsubscribeTarget: UnsubscribeTarget?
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
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if isUnsubscribing {
                    ProgressView().accessibilityLabel("Unsubscribing")
                } else if let feed {
                    Menu {
                        SubscriptionMenuItems(feed: feed) { unsubscribeTarget = UnsubscribeTarget(feed: feed) }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                    }
                    .accessibilityLabel("Podcast actions")
                    .unsubscribeConfirmation(for: $unsubscribeTarget) { _ in
                        Task { await unsubscribe() }
                    }
                }
            }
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

/// The podcast chosen for unsubscribing, kept while its confirmation is shown.
struct UnsubscribeTarget: Identifiable, Equatable {
    let feedID: Int64
    let title: String
    var id: Int64 { feedID }

    init(feed: Feed) {
        feedID = feed.id
        title = feed.displayTitle
    }
}

/// Per-podcast actions shared by the Library row's context menu and the podcast page's toolbar menu.
struct SubscriptionMenuItems: View {
    let feed: Feed
    let unsubscribe: () -> Void

    var body: some View {
        Button("Copy Feed URL", systemImage: "doc.on.doc") {
            UIPasteboard.general.string = feed.url
        }
        if let siteURL = feed.siteURL {
            Link(destination: siteURL) {
                Label("Publisher Site", systemImage: "safari")
            }
        }
        Divider()
        Button("Unsubscribe", systemImage: "trash", role: .destructive, action: unsubscribe)
    }
}

extension View {
    /// The one confirmation every Unsubscribe entry point goes through; `perform` runs only after
    /// the person confirms.
    func unsubscribeConfirmation(
        for target: Binding<UnsubscribeTarget?>,
        perform: @escaping (UnsubscribeTarget) -> Void
    ) -> some View {
        confirmationDialog(
            "Unsubscribe from \(target.wrappedValue?.title ?? "this podcast")?",
            isPresented: Binding(
                get: { target.wrappedValue != nil },
                set: { if !$0 { target.wrappedValue = nil } }
            ),
            titleVisibility: .visible,
            presenting: target.wrappedValue
        ) { chosen in
            Button("Unsubscribe", role: .destructive) { perform(chosen) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("All episodes, playback progress, chapters, and downloaded files for this podcast will be deleted. This can’t be undone.")
        }
    }
}
