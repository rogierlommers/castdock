import SwiftUI

/// The 20 most recently played episodes, as on the web client's Play History page.
public struct HistoryView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var list = PagedEpisodes()
    @State private var path: [SubscriptionRoute] = []
    @State private var notesEpisode: Episode?
    @State private var routeAfterNotesDismissal: SubscriptionRoute?

    public init() {}

    public var body: some View {
        NavigationStack(path: $path) {
            List {
                Section {
                    PagedEpisodeRows(
                        list: list,
                        emptyText: "Episodes appear here after playback progress is saved",
                        supplement: { episode in
                            episode.playbackUpdatedDate.map { "Played \($0.formatted(.relative(presentation: .named)))" }
                        },
                        showNotes: { notesEpisode = $0 },
                        openSubscription: { path.append(SubscriptionRoute(feedID: $0.feedId, title: $0.podcastTitle)) }
                    )
                } footer: {
                    Text("The 20 episodes you played most recently.")
                }
            }
            .navigationTitle("Play History")
            .refreshable { await list.reload() }
            .onAppear {
                if !list.hasLoaded {
                    list.reset { [model] _ in
                        let items = try await model.withClient { try await $0.history() }
                        return EpisodeBatch(items: items, page: 1, hasNext: false)
                    }
                }
                Task { await list.reload() }
            }
            .navigationDestination(for: SubscriptionRoute.self) { SubscriptionView(route: $0) }
            .sheet(item: $notesEpisode, onDismiss: {
                if let route = routeAfterNotesDismissal {
                    routeAfterNotesDismissal = nil
                    path.append(route)
                }
            }) { episode in
                ShowNotesSheet(episode: episode, artworkURL: model.artworkURL(for: episode)) {
                    routeAfterNotesDismissal = SubscriptionRoute(feedID: episode.feedId, title: episode.podcastTitle)
                    notesEpisode = nil
                }
            }
        }
    }
}
