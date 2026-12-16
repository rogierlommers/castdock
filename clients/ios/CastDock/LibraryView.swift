import SwiftUI

enum LibrarySection: String, CaseIterable, Identifiable {
    case subscriptions
    case recent
    case discover
    case status

    var id: String { rawValue }
    var title: String {
        switch self {
        case .subscriptions: "Podcasts"
        case .recent: "Recent"
        case .discover: "Discover"
        case .status: "Status"
        }
    }
}

enum LibraryRoute: Hashable {
    case subscription(SubscriptionRoute)
    case importExport
}

/// Library mirrors the web client: subscriptions with search across podcasts, episode titles and
/// show notes (archived episodes included), recently published episodes with their own search,
/// Discover (the server's podcast directory), Status (per-feed refresh health), and OPML import/export. All lists are server-owned
/// and re-fetched on return.
struct LibraryView: View {
    @EnvironmentObject private var model: AppModel
    @SceneStorage("library.section") private var section: LibrarySection = .subscriptions

    @State private var path: [LibraryRoute] = []
    @State private var searchText = ""
    @State private var committedSearch = ""
    @State private var feeds: [Feed] = []
    @State private var feedsLoaded = false
    @State private var feedsError: String?
    @StateObject private var recent = PagedEpisodes()
    /// The search `recent` was last loaded for, so returning to Recent never shows a stale filter.
    @State private var recentSearch: String?
    @StateObject private var episodeSearch = PagedEpisodes()
    @StateObject private var discover = DiscoverModel()
    @State private var discoverDetail: DirectoryPodcast?
    @SceneStorage("library.feedStatusFilter") private var feedStatusFilter: FeedStatusFilter = .all
    @State private var refreshingFeedID: Int64?

    @State private var notesEpisode: Episode?
    @State private var routeAfterNotesDismissal: LibraryRoute?
    @State private var showsAddPodcast = false
    @State private var newFeedURL = ""
    @State private var isWorking = false
    @State private var banner: Banner?
    @State private var unsubscribeTarget: UnsubscribeTarget?

    private static let minimumEpisodeSearchLength = 2

    var body: some View {
        NavigationStack(path: $path) {
            List {
                Section {
                    Picker("Library section", selection: $section) {
                        ForEach(LibrarySection.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))

                if let banner {
                    Section { BannerRow(banner: banner) { self.banner = nil } }
                }

                switch section {
                case .subscriptions:
                    subscriptionsContent
                case .recent:
                    Section {
                        PagedEpisodeRows(
                            list: recent,
                            emptyText: committedSearch.isEmpty ? "No recent episodes" : "No recent episodes match “\(committedSearch)”",
                            showNotes: showNotes,
                            openSubscription: openSubscription
                        )
                    } footer: {
                        Text(committedSearch.isEmpty
                            ? "Newest episodes across all subscriptions."
                            : "Newest episodes whose title, show notes or podcast match “\(committedSearch)”.")
                    }
                case .discover:
                    DiscoverSections(discover: discover, showDetails: { discoverDetail = $0 }, subscribe: subscribeFromDirectory)
                case .status:
                    feedStatusContent
                }
            }
            .navigationTitle("Library")
            .modifier(LibrarySearch(section: section, text: $searchText))
            .toolbar { toolbar }
            .refreshable { await reloadVisibleSection() }
            .task(id: searchText) {
                // Debounce typing; Return in the search field commits immediately.
                try? await Task.sleep(for: .milliseconds(300))
                guard !Task.isCancelled else { return }
                commitSearch()
            }
            .onSubmit(of: .search) { commitSearch() }
            .onChange(of: committedSearch) { _, _ in Task { await searchChanged() } }
            .onChange(of: section) { _, _ in
                searchText = ""
                committedSearch = ""
                Task { await loadVisibleSectionIfNeeded() }
            }
            .onAppear {
                Task { await reloadVisibleSection() }
            }
            .navigationDestination(for: LibraryRoute.self) { route in
                switch route {
                case .subscription(let subscription): SubscriptionView(route: subscription)
                case .importExport: ImportExportView()
                }
            }
            .sheet(item: $notesEpisode, onDismiss: {
                if let route = routeAfterNotesDismissal {
                    routeAfterNotesDismissal = nil
                    path.append(route)
                }
            }) { episode in
                ShowNotesSheet(episode: episode, artworkURL: model.artworkURL(for: episode)) {
                    routeAfterNotesDismissal = .subscription(SubscriptionRoute(feedID: episode.feedId, title: episode.podcastTitle))
                    notesEpisode = nil
                }
            }
            .sheet(item: $discoverDetail) { podcast in
                DirectoryDetailSheet(discover: discover, podcast: podcast) { subscribeFromDirectory(podcast) }
            }
            .alert("Add Podcast", isPresented: $showsAddPodcast) {
                TextField("https://example.com/feed.xml", text: $newFeedURL)
                    .keyboardType(.URL)
                    .textContentType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button("Cancel", role: .cancel) { newFeedURL = "" }
                Button("Subscribe") { Task { await subscribe() } }
            } message: {
                Text("Enter the podcast’s RSS feed URL.")
            }
        }
    }

    // MARK: Subscriptions

    @ViewBuilder
    private var subscriptionsContent: some View {
        if let feedsError {
            Section {
                Label(feedsError, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                Button("Try again") { Task { await loadFeeds() } }
            }
        } else if !feedsLoaded {
            Section { LoadingRow() }
        } else if feeds.isEmpty {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    Text("No subscriptions yet").font(.headline)
                    Text("Add a podcast by its feed URL, or import an OPML file from another app.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                    HStack {
                        Button("Add Podcast", systemImage: "plus") { showsAddPodcast = true }
                            .buttonStyle(.borderedProminent)
                        Button("Import OPML", systemImage: "square.and.arrow.down") { path.append(.importExport) }
                            .buttonStyle(.bordered)
                    }
                }
                .padding(.vertical, 6)
            }
        } else if committedSearch.isEmpty {
            Section("\(feeds.count) \(feeds.count == 1 ? "subscription" : "subscriptions")") {
                ForEach(feeds) { feed in feedRow(feed) }
            }
        } else {
            let needle = committedSearch.lowercased()
            let matches = feeds.filter { $0.displayTitle.lowercased().contains(needle) }
            Section("Podcasts · \(matches.count)") {
                if matches.isEmpty {
                    CompactEmptyRow(systemImage: "magnifyingglass", text: "No podcasts match “\(committedSearch)”")
                }
                ForEach(matches) { feed in feedRow(feed) }
            }
            Section("Episodes") {
                if committedSearch.count < Self.minimumEpisodeSearchLength {
                    CompactEmptyRow(systemImage: "character.cursor.ibeam", text: "Type at least \(Self.minimumEpisodeSearchLength) characters to search episodes")
                } else {
                    PagedEpisodeRows(
                        list: episodeSearch,
                        emptyText: "No episodes match “\(committedSearch)”",
                        showNotes: showNotes,
                        openSubscription: openSubscription
                    )
                }
            }
        }
    }

    // MARK: Feed status

    @ViewBuilder
    private var feedStatusContent: some View {
        if let feedsError {
            Section {
                Label(feedsError, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                Button("Try again") { Task { await loadFeeds() } }
            }
        } else if !feedsLoaded {
            Section { LoadingRow() }
        } else if feeds.isEmpty {
            Section {
                CompactEmptyRow(systemImage: "dot.radiowaves.left.and.right", text: "No subscriptions yet. Add a podcast to see its feed status here.")
            }
        } else {
            FeedStatusSections(feeds: feeds, search: committedSearch, filter: $feedStatusFilter, refreshingFeedID: refreshingFeedID) { feed in
                Task { await refreshFeed(feed) }
            }
        }
    }

    private func feedRow(_ feed: Feed) -> some View {
        NavigationLink(value: LibraryRoute.subscription(SubscriptionRoute(feedID: feed.id, title: feed.displayTitle))) {
            HStack(spacing: 12) {
                ArtworkView(url: feed.imageURL, size: 52)
                VStack(alignment: .leading, spacing: 3) {
                    Text(feed.displayTitle).font(.headline).lineLimit(2)
                    if feed.hasBeenFetched {
                        Text(feedDetailText(feed)).font(.caption).foregroundStyle(.secondary)
                    } else if let error = feed.lastError, !error.isEmpty {
                        Label("First fetch failed", systemImage: "exclamationmark.triangle")
                            .font(.caption)
                            .foregroundStyle(.orange)
                    } else {
                        Text("Waiting for first refresh").font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .contextMenu {
            SubscriptionMenuItems(feed: feed) { unsubscribeTarget = UnsubscribeTarget(feed: feed) }
        }
        // Not a destructive-role button: that would remove the row before the person confirms.
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button { unsubscribeTarget = UnsubscribeTarget(feed: feed) } label: {
                Label("Unsubscribe", systemImage: "trash")
            }
            .tint(.red)
        }
        // Attached per row so the confirmation popover points at the podcast being removed.
        .unsubscribeConfirmation(for: Binding(
            get: { unsubscribeTarget?.feedID == feed.id ? unsubscribeTarget : nil },
            set: { unsubscribeTarget = $0 }
        )) { target in
            Task { await unsubscribe(target) }
        }
    }

    private func feedDetailText(_ feed: Feed) -> String {
        var parts = ["\(feed.episodeCount) \(feed.episodeCount == 1 ? "episode" : "episodes")"]
        if let latest = feed.latestEpisodeDate {
            parts.append("latest \(latest.formatted(.relative(presentation: .named)))")
        }
        return parts.joined(separator: " · ")
    }

    // MARK: Toolbar

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Button { showsAddPodcast = true } label: { Image(systemName: "plus") }
                .accessibilityLabel("Add podcast")
        }
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                Button("Refresh All Feeds", systemImage: "arrow.clockwise") { Task { await refreshAllFeeds() } }
                    .disabled(isWorking)
                NavigationLink(value: LibraryRoute.importExport) {
                    Label("Import/Export OPML", systemImage: "arrow.up.arrow.down.square")
                }
            } label: {
                Image(systemName: "ellipsis.circle")
            }
            .accessibilityLabel("More library actions")
        }
    }

    // MARK: Actions

    private func showNotes(_ episode: Episode) { notesEpisode = episode }

    private func openSubscription(_ episode: Episode) {
        path.append(.subscription(SubscriptionRoute(feedID: episode.feedId, title: episode.podcastTitle)))
    }

    private func commitSearch() {
        let trimmed = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed != committedSearch { committedSearch = trimmed }
    }

    private func searchChanged() async {
        switch section {
        case .subscriptions:
            let term = committedSearch
            guard term.count >= Self.minimumEpisodeSearchLength else {
                episodeSearch.clear()
                return
            }
            episodeSearch.reset { [model] page in
                let result = try await model.withClient { try await $0.searchEpisodes(term, page: page) }
                return EpisodeBatch(items: result.items, page: result.page, hasNext: result.hasNext)
            }
            await episodeSearch.reload()
        case .recent:
            await loadRecentIfNeeded()
        case .discover:
            await discover.search(committedSearch)
        case .status:
            break
        }
    }

    private func loadVisibleSectionIfNeeded() async {
        switch section {
        case .subscriptions:
            if !feedsLoaded { await loadFeeds() }
        case .recent:
            await loadRecentIfNeeded()
        case .discover:
            await discover.loadIfNeeded(using: model)
        case .status:
            if !feedsLoaded { await loadFeeds() }
        }
    }

    private func reloadVisibleSection() async {
        switch section {
        case .subscriptions:
            await loadFeeds()
            if episodeSearch.hasLoaded { await episodeSearch.reload() }
        case .recent:
            if recent.hasLoaded { await recent.reload() } else { await loadVisibleSectionIfNeeded() }
        case .discover:
            await discover.loadIfNeeded(using: model)
        case .status:
            await loadFeeds()
        }
    }

    /// Loads Recent for the committed search unless it is already loaded for it. Switching to Recent
    /// clears the search and reaches here twice (section and search change); the second call is a no-op.
    private func loadRecentIfNeeded() async {
        let term = committedSearch
        guard recentSearch != term || (!recent.hasLoaded && !recent.isLoading) else { return }
        recentSearch = term
        recent.reset { [model] page in
            let result = try await model.withClient { try await $0.recentEpisodes(search: term, page: page) }
            return EpisodeBatch(items: result.items, page: result.page, hasNext: result.hasNext)
        }
        await recent.reload()
    }

    private func loadFeeds() async {
        do {
            feeds = try await model.withClient { try await $0.feeds() }
            feedsError = nil
        } catch is CancellationError {
            return
        } catch {
            feedsError = error.localizedDescription
        }
        feedsLoaded = true
    }

    private func subscribe() async {
        let url = newFeedURL.trimmingCharacters(in: .whitespacesAndNewlines)
        newFeedURL = ""
        guard !url.isEmpty else { return }
        isWorking = true
        defer { isWorking = false }
        banner = Banner(text: "Subscribing…", style: .progress)
        do {
            let result = try await model.withClient { try await $0.subscribe(url: url) }
            let title = result.feed.displayTitle
            switch result.outcome {
            case .created: banner = Banner(text: "Subscribed to \(title).", style: .success)
            case .existing: banner = Banner(text: "\(title) is already in your library.", style: .info)
            case .createdWithRefreshError:
                banner = Banner(text: result.refreshError ?? "Subscribed, but the first refresh failed.", style: .warning)
            }
            await loadFeeds()
            await model.refresh()
            path.append(.subscription(SubscriptionRoute(feedID: result.feed.id, title: title)))
        } catch {
            banner = Banner(text: error.localizedDescription, style: .warning)
        }
    }

    /// Subscribes to a directory result in place: the row turns into a checkmark and Subscriptions reloads.
    private func subscribeFromDirectory(_ podcast: DirectoryPodcast) {
        Task {
            banner = Banner(text: "Subscribing to \(podcast.displayTitle)…", style: .progress)
            banner = await discover.subscribe(podcast)
            await loadFeeds()
        }
    }

    private func unsubscribe(_ target: UnsubscribeTarget) async {
        isWorking = true
        defer { isWorking = false }
        banner = Banner(text: "Unsubscribing from \(target.title)…", style: .progress)
        guard await model.unsubscribe(feedID: target.feedID) else {
            banner = Banner(text: model.errorMessage ?? "The subscription could not be removed.", style: .warning)
            model.errorMessage = nil
            return
        }
        withAnimation { feeds.removeAll { $0.id == target.feedID } }
        banner = Banner(text: "Unsubscribed from \(target.title).", style: .success)
        await loadFeeds()
        if episodeSearch.hasLoaded { await episodeSearch.reload() }
    }

    /// Refreshes one feed from Status; its row shows the stored result (success or the new error).
    private func refreshFeed(_ feed: Feed) async {
        refreshingFeedID = feed.id
        defer { refreshingFeedID = nil }
        banner = Banner(text: "Refreshing \(feed.displayTitle)…", style: .progress)
        do {
            try await model.withClient { try await $0.refreshFeed(id: feed.id) }
            banner = Banner(text: "\(feed.displayTitle) refreshed.", style: .success)
        } catch is CancellationError {
            banner = nil
        } catch {
            // Name the feed: the server's message is generic, and the reloaded row shows the stored error.
            banner = Banner(text: "\(feed.displayTitle): \(error.localizedDescription)", style: .warning)
        }
        await loadFeeds()
    }

    private func refreshAllFeeds() async {
        isWorking = true
        defer { isWorking = false }
        do {
            let started = try await model.withClient { try await $0.refreshAllFeeds() }
            banner = Banner(
                text: started ? "Library refresh started in the background." : "A library refresh is already in progress.",
                style: .info
            )
        } catch {
            banner = Banner(text: error.localizedDescription, style: .warning)
        }
    }
}

/// Search applies to Podcasts (podcast names, episode titles and show notes), Recent (filters the
/// newest-first list by episode title, show notes or podcast), Discover (the podcast directory) and
/// Status (podcast name or feed address, filtered on the device).
private struct LibrarySearch: ViewModifier {
    let section: LibrarySection
    @Binding var text: String

    func body(content: Content) -> some View {
        switch section {
        case .subscriptions:
            content.searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always), prompt: "Podcasts, episode titles and show notes")
        case .discover:
            content.searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search podcasts by name or host")
        case .recent:
            content.searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always), prompt: "Episodes, show notes and podcasts")
        case .status:
            content.searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always), prompt: "Podcast name or feed address")
        }
    }
}

struct Banner: Equatable {
    enum Style { case progress, success, info, warning }
    let text: String
    let style: Style
}

struct BannerRow: View {
    let banner: Banner
    let dismiss: () -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            switch banner.style {
            case .progress: ProgressView().controlSize(.small)
            case .success: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
            case .info: Image(systemName: "info.circle.fill").foregroundStyle(.blue)
            case .warning: Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
            }
            Text(banner.text).font(.callout).frame(maxWidth: .infinity, alignment: .leading)
            if banner.style != .progress {
                Button(action: dismiss) {
                    Image(systemName: "xmark").font(.caption.weight(.bold)).foregroundStyle(.secondary)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Dismiss")
            }
        }
        .accessibilityElement(children: .combine)
    }
}
