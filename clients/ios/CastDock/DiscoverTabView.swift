import SwiftUI

/// Discover as its own tab, like the web client's Discover area: the server's podcast directory with
/// search, the one filter the directory honors, and results that subscribe in place.
struct DiscoverTabView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var discover = DiscoverModel()

    @State private var searchText = ""
    @State private var committedSearch = ""
    @State private var detail: DirectoryPodcast?
    @State private var banner: Banner?

    var body: some View {
        NavigationStack {
            List {
                if let banner {
                    Section { BannerRow(banner: banner) { self.banner = nil } }
                }
                DiscoverSections(discover: discover, showDetails: { detail = $0 }, subscribe: subscribe)
            }
            .navigationTitle("Discover")
            .searchable(text: $searchText, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search podcasts by name or host")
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
                DirectoryDetailSheet(discover: discover, podcast: podcast) { subscribe(podcast) }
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
}
