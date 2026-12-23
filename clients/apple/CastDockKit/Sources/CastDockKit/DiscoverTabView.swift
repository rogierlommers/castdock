import SwiftUI

/// Discover as its own tab, like the web client's Discover area: the server's podcast directory with
/// search, the one filter the directory honors, and results that subscribe in place or are saved
/// for later. The saved list opens from the first row.
public struct DiscoverTabView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var discover = DiscoverModel()

    @State private var searchText = ""
    @State private var committedSearch = ""
    @State private var detail: DirectoryPodcast?
    @State private var banner: Banner?

    public init() {}

    public var body: some View {
        NavigationStack {
            List {
                if let banner {
                    Section { BannerRow(banner: banner) { self.banner = nil } }
                }
                // Always there, so the list keeps its shape while the directory loads below it.
                Section {
                    NavigationLink {
                        SavedPodcastsView(discover: discover)
                    } label: {
                        Label("Saved for later", systemImage: "bookmark")
                    }
                    .badge(discover.saved.value?.count ?? 0)
                }
                DiscoverSections(discover: discover, showDetails: { detail = $0 }, subscribe: subscribe, toggleSaved: toggleSaved)
            }
            .navigationTitle("Discover")
            .persistentSearch(text: $searchText, prompt: "Search podcasts by name or host")
            .task(id: searchText) {
                // Debounce typing; Return in the search field commits immediately.
                try? await Task.sleep(for: .milliseconds(300))
                guard !Task.isCancelled else { return }
                commitSearch()
            }
            .onSubmit(of: .search) { commitSearch() }
            .onChange(of: committedSearch) { _, term in Task { await discover.search(term) } }
            .refreshable { await discover.loadIfNeeded(using: model) }
            .task { await discover.loadIfNeeded(using: model) }
            .sheet(item: $detail) { podcast in
                DirectoryDetailSheet(discover: discover, podcast: podcast, subscribe: { subscribe(podcast) }, toggleSaved: { toggleSaved(podcast) })
            }
        }
    }

    private func commitSearch() {
        let trimmed = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed != committedSearch { committedSearch = trimmed }
    }

    /// Subscribes to a directory result in place: the row turns into a checkmark; Library reloads its
    /// feeds whenever it appears.
    private func subscribe(_ podcast: DirectoryPodcast) {
        Task {
            banner = Banner(text: "Subscribing to \(podcast.displayTitle)…", style: .progress)
            banner = await discover.subscribe(podcast)
        }
    }

    /// Saves a directory result for later, or takes it off the saved list again. The server stores
    /// a row and fetches nothing; subscribing stays a separate step.
    private func toggleSaved(_ podcast: DirectoryPodcast) {
        Task {
            if let result = await discover.toggleSaved(podcast) { banner = result }
        }
    }
}
