import SwiftUI

/// State for Library → Discover: the server's directory, its trending chart and searches.
///
/// Discovery runs on the server (directory keys never reach the app); results are untrusted
/// suggestions. Only the filter the directory honors is offered, and the choice is remembered.
/// Subscribing goes through `POST /api/feeds` like any other subscription.
///
/// It also holds the server's saved-for-later list: shows the listener may subscribe to later.
/// Saving stores a row on the server and fetches nothing; the server takes a show off the list
/// when it is subscribed to, from any client.
@MainActor
final class DiscoverModel: ObservableObject {
    static let minimumSearchLength = 2
    static let countryCodes = ["ar", "at", "au", "be", "br", "ca", "ch", "cl", "co", "cz", "de", "dk", "es", "fi", "fr", "gb", "ie", "in", "it", "jp", "kr", "mx", "nl", "no", "nz", "pl", "pt", "se", "tr", "us", "za"]
    static let languageCodes = ["ar", "cs", "da", "de", "en", "es", "fi", "fr", "hi", "it", "ja", "ko", "nl", "no", "pl", "pt", "ru", "sv", "tr", "uk", "zh"]
    static let countryKey = "discover.country"
    static let languageKey = "discover.language"

    enum Phase<Value: Equatable>: Equatable {
        case idle
        case loading
        case loaded(Value)
        case failed(String)

        var value: Value? { if case .loaded(let value) = self { value } else { nil } }
    }

    @Published private(set) var info: Phase<DiscoveryInfo> = .idle
    @Published private(set) var trending: Phase<[DirectoryPodcast]> = .idle
    @Published private(set) var results: Phase<[DirectoryPodcast]> = .idle
    @Published private(set) var term = ""
    @Published private(set) var subscribedFeeds: Set<String> = []
    @Published private(set) var subscribingFeeds: Set<String> = []
    /// The saved-for-later list, most recently saved first.
    @Published private(set) var saved: Phase<[SavedPodcast]> = .idle
    /// False once the server turned out to be from before the saved list; the app then leaves the feature out.
    @Published private(set) var savedSupported = true
    @Published private(set) var savingFeeds: Set<String> = []
    /// What is known about a show that is newer than its directory result, by feed URL: what this
    /// device did to it, or what a saved list loaded since then says. A result carries the server's
    /// `savedId` from when it was fetched; a fresh result replaces the mark, and a fresh saved list
    /// corrects it (`reconcileSavedMarks`).
    @Published private var savedMarks: [String: SavedMark] = [:]
    @Published var country: String { didSet { filterChanged(Self.countryKey, country) } }
    @Published var language: String { didSet { filterChanged(Self.languageKey, language) } }

    private let defaults: UserDefaults
    private weak var appModel: AppModel?
    private var trendingRequest = 0
    private var searchRequest = 0
    private var savedRequest = 0
    /// Counts the saves, removals and subscriptions this device applied to the saved list, so a
    /// list answer that was requested before one of them is not taken for the newer state.
    private var savedChanges = 0

    private enum SavedMark: Equatable {
        case saved(Int64)
        case removed
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        let region = Locale.current.region?.identifier.lowercased() ?? ""
        country = defaults.string(forKey: Self.countryKey) ?? (Self.countryCodes.contains(region) ? region : "")
        language = defaults.string(forKey: Self.languageKey) ?? ""
    }

    var capabilities: DiscoveryInfo.Capabilities? { info.value?.capabilities }
    var isSearching: Bool { term.count >= Self.minimumSearchLength }

    func isSubscribed(_ podcast: DirectoryPodcast) -> Bool { podcast.subscribed || subscribedFeeds.contains(podcast.feedUrl) }
    func isSubscribing(_ podcast: DirectoryPodcast) -> Bool { subscribingFeeds.contains(podcast.feedUrl) }
    func isSaving(_ podcast: DirectoryPodcast) -> Bool { savingFeeds.contains(podcast.feedUrl) }
    func isSaved(_ podcast: DirectoryPodcast) -> Bool { savedID(for: podcast) != nil }

    /// The show's entry in the saved list, or nil when it is not saved.
    func savedID(for podcast: DirectoryPodcast) -> Int64? {
        switch savedMarks[podcast.feedUrl] {
        case .saved(let id): id
        case .removed: nil
        case nil: podcast.savedId
        }
    }

    /// Loads the directory description once, then the trending chart.
    func loadIfNeeded(using appModel: AppModel) async {
        self.appModel = appModel
        switch info {
        case .idle, .failed: await reload()
        case .loading: break
        case .loaded:
            await loadSaved()
            if trending == .idle { await loadTrending() }
        }
    }

    func reload() async {
        guard let appModel else { return }
        info = .loading
        do {
            info = .loaded(try await appModel.withClient { try await $0.discoveryInfo() })
        } catch is CancellationError {
            info = .idle
            return
        } catch {
            info = .failed(error.localizedDescription)
            // The saved list is the server's own and needs no directory.
            await loadSaved()
            return
        }
        await loadSaved()
        await loadTrending()
        if isSearching { await runSearch() }
    }

    /// Loads the saved-for-later list. A list that is already shown stays when a later load fails.
    ///
    /// Only the latest load is applied, and never an answer that may be older than a change made
    /// here: when a show was saved, removed or subscribed to while the request ran, the answer can
    /// predate that change, so the list is asked for again.
    func loadSaved() async {
        guard let appModel else { return }
        savedRequest += 1
        let request = savedRequest
        if saved.value == nil { saved = .loading }
        while true {
            let changes = savedChanges
            do {
                let items = try await appModel.withClient { try await $0.savedPodcasts() }
                guard request == savedRequest else { return }
                if changes != savedChanges { continue }
                if let items {
                    savedSupported = true
                    reconcileSavedMarks(with: items)
                    saved = .loaded(items)
                } else {
                    savedSupported = false
                    saved = .loaded([])
                }
            } catch is CancellationError {
                if request == savedRequest, saved == .loading { saved = .idle }
            } catch {
                if request == savedRequest, saved.value == nil { saved = .failed(error.localizedDescription) }
            }
            return
        }
    }

    /// Brings what is remembered per show in line with a saved list the server just sent. That list
    /// is newer than every mark and than the `savedId` of the directory results on screen, so it
    /// wins: a show it names is saved under the list's id, and an id it no longer has is gone
    /// (removed or subscribed to on another device, or saved again there under a new id).
    private func reconcileSavedMarks(with items: [SavedPodcast]) {
        let ids = Set(items.map(\.id))
        var idByFeed: [String: Int64] = [:]
        for item in items { idByFeed[item.feedUrl] = item.id }
        for (feedUrl, mark) in savedMarks {
            if let id = idByFeed[feedUrl] {
                savedMarks[feedUrl] = .saved(id)
            } else if case .saved(let id) = mark, !ids.contains(id) {
                savedMarks[feedUrl] = .removed
            }
        }
        for podcast in (trending.value ?? []) + (results.value ?? []) where savedMarks[podcast.feedUrl] == nil {
            if let id = idByFeed[podcast.feedUrl] {
                if id != podcast.savedId { savedMarks[podcast.feedUrl] = .saved(id) }
            } else if let id = podcast.savedId, !ids.contains(id) {
                savedMarks[podcast.feedUrl] = .removed
            }
        }
    }

    func loadTrending() async {
        guard let appModel, let capabilities, info.value?.enabled == true, capabilities.trending else { return }
        trendingRequest += 1
        let request = trendingRequest
        let (country, language) = honoredFilters()
        trending = .loading
        do {
            let items = try await appModel.withClient { try await $0.trendingPodcasts(country: country, language: language) }
            if request == trendingRequest {
                forgetSavedMarks(for: items)
                trending = .loaded(items)
            }
        } catch is CancellationError {
            if request == trendingRequest { trending = .idle }
        } catch {
            if request == trendingRequest { trending = .failed(error.localizedDescription) }
        }
    }

    /// Runs a directory search for `newTerm`, or clears the results when it is too short.
    func search(_ newTerm: String) async {
        term = newTerm.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        await runSearch()
    }

    private func runSearch() async {
        searchRequest += 1
        let request = searchRequest
        guard isSearching, let appModel, info.value?.enabled == true, capabilities?.search == true else {
            results = .idle
            return
        }
        let (term, country, language) = (self.term, honoredFilters().country, honoredFilters().language)
        results = .loading
        do {
            let items = try await appModel.withClient { try await $0.searchDirectory(term, country: country, language: language) }
            if request == searchRequest {
                forgetSavedMarks(for: items)
                results = .loaded(items)
            }
        } catch is CancellationError {
            if request == searchRequest { results = .idle }
        } catch {
            if request == searchRequest { results = .failed(error.localizedDescription) }
        }
    }

    /// Subscribes through the normal feed endpoint and returns the banner to show.
    func subscribe(_ podcast: DirectoryPodcast) async -> Banner {
        guard let appModel else { return Banner(text: APIError.unauthorized.localizedDescription, style: .warning) }
        subscribingFeeds.insert(podcast.feedUrl)
        defer { subscribingFeeds.remove(podcast.feedUrl) }
        do {
            let result = try await appModel.withClient { try await $0.subscribe(url: podcast.feedUrl) }
            subscribedFeeds.insert(podcast.feedUrl)
            // The server takes a subscribed show off the saved list.
            forgetSaved(podcast)
            let title = result.feed.displayTitle
            return switch result.outcome {
            case .created: Banner(text: "Subscribed to \(title).", style: .success)
            case .existing: Banner(text: "\(title) is already in your library.", style: .info)
            case .createdWithRefreshError: Banner(text: result.refreshError ?? "Subscribed, but the first refresh failed.", style: .warning)
            }
        } catch {
            return Banner(text: error.localizedDescription, style: .warning)
        }
    }

    /// Saves the show for later, or takes it off the saved list when it is on it, and returns the
    /// banner to show; nil when a change for this show is already on its way.
    func toggleSaved(_ podcast: DirectoryPodcast) async -> Banner? {
        guard let appModel else { return Banner(text: APIError.unauthorized.localizedDescription, style: .warning) }
        guard savingFeeds.insert(podcast.feedUrl).inserted else { return nil }
        defer { savingFeeds.remove(podcast.feedUrl) }
        do {
            if let id = savedID(for: podcast) {
                try await appModel.withClient { try await $0.removeSavedPodcast(id: id) }
                forgetSaved(podcast)
                return Banner(text: "Removed \(podcast.displayTitle) from Saved for later.", style: .info)
            }
            let entry = try await appModel.withClient { try await $0.savePodcast(podcast) }
            savedChanges += 1
            savedMarks[podcast.feedUrl] = .saved(entry.id)
            if let items = saved.value, !items.contains(where: { $0.id == entry.id }) {
                saved = .loaded([entry] + items)
            }
            return Banner(text: "Saved \(podcast.displayTitle) for later.", style: .success)
        } catch APIError.alreadySubscribed {
            // Subscribed to from another device since this result was loaded.
            subscribedFeeds.insert(podcast.feedUrl)
            forgetSaved(podcast)
            return Banner(text: APIError.alreadySubscribed.localizedDescription, style: .info)
        } catch {
            return Banner(text: error.localizedDescription, style: .warning)
        }
    }

    /// Marks a show as no longer saved here: in its directory rows and in the list.
    private func forgetSaved(_ podcast: DirectoryPodcast) {
        let id = savedID(for: podcast)
        savedChanges += 1
        // The entry may also be remembered under another address for the same show.
        if let id {
            for (feedUrl, mark) in savedMarks where mark == .saved(id) { savedMarks[feedUrl] = .removed }
        }
        savedMarks[podcast.feedUrl] = .removed
        if let items = saved.value {
            saved = .loaded(items.filter { $0.id != id && $0.feedUrl != podcast.feedUrl })
        }
    }

    /// A fresh directory answer carries the server's own saved state for its shows.
    private func forgetSavedMarks(for podcasts: [DirectoryPodcast]) {
        for podcast in podcasts { savedMarks[podcast.feedUrl] = nil }
    }

    func preview(_ podcast: DirectoryPodcast) async throws -> DirectoryPreview {
        guard let appModel else { throw APIError.unauthorized }
        return try await appModel.withClient { try await $0.previewPodcast(feedURL: podcast.feedUrl) }
    }

    /// Only the filter the directory honors is sent; the other is ignored by the server anyway.
    private func honoredFilters() -> (country: String, language: String) {
        (capabilities?.countryFilter == true ? country : "", capabilities?.languageFilter == true ? language : "")
    }

    private func filterChanged(_ key: String, _ value: String) {
        if value.isEmpty { defaults.removeObject(forKey: key) } else { defaults.set(value, forKey: key) }
        guard info.value != nil else { return }
        Task {
            await loadTrending()
            if isSearching { await runSearch() }
        }
    }

    static func countryName(_ code: String) -> String {
        Locale.current.localizedString(forRegionCode: code.uppercased()) ?? code.uppercased()
    }

    static func languageName(_ code: String) -> String {
        Locale.current.localizedString(forLanguageCode: code)?.localizedCapitalized ?? code
    }

    static func sortedByName(_ codes: [String], name: (String) -> String) -> [String] {
        codes.sorted { name($0).localizedStandardCompare(name($1)) == .orderedAscending }
    }
}

/// The Discover segment's list sections, shown inside the Library list.
struct DiscoverSections: View {
    @ObservedObject var discover: DiscoverModel
    let showDetails: (DirectoryPodcast) -> Void
    let subscribe: (DirectoryPodcast) -> Void
    let toggleSaved: (DirectoryPodcast) -> Void

    var body: some View {
        switch discover.info {
        case .idle, .loading:
            Section { LoadingRow() }
        case .failed(let message):
            errorSection(message) { Task { await discover.reload() } }
        case .loaded(let info) where !info.enabled:
            Section {
                CompactEmptyRow(systemImage: "magnifyingglass", text: "Podcast discovery is turned off on this server.")
            } footer: {
                Text("Set CASTDOCK_DISCOVERY_PROVIDER on the server to search Apple Podcasts or Podcast Index.")
            }
        case .loaded(let info):
            filterSection(info.capabilities)
            if discover.isSearching {
                podcastSection(discover.results, title: { "Results · \($0)" }, empty: "No shows match “\(discover.term)”") {
                    Task { await discover.search(discover.term) }
                }
            } else if info.capabilities.trending {
                podcastSection(discover.trending, title: { _ in trendingTitle(info.capabilities) }, empty: "The directory has no trending shows right now.") {
                    Task { await discover.loadTrending() }
                }
            }
            Section {} footer: {
                Text("Suggestions from \(info.provider ?? "the podcast directory"). Subscribing adds the show to your library\(discover.savedSupported ? "; the bookmark saves it for later" : "").")
            }
        }
    }

    @ViewBuilder
    private func filterSection(_ capabilities: DiscoveryInfo.Capabilities) -> some View {
        if capabilities.countryFilter {
            Section {
                Picker("Country", selection: $discover.country) {
                    Text("Any country").tag("")
                    ForEach(DiscoverModel.sortedByName(DiscoverModel.countryCodes, name: DiscoverModel.countryName), id: \.self) {
                        Text(DiscoverModel.countryName($0)).tag($0)
                    }
                }
            }
        } else if capabilities.languageFilter {
            Section {
                Picker("Language", selection: $discover.language) {
                    Text("Any language").tag("")
                    ForEach(DiscoverModel.sortedByName(DiscoverModel.languageCodes, name: DiscoverModel.languageName), id: \.self) {
                        Text(DiscoverModel.languageName($0)).tag($0)
                    }
                }
            }
        }
    }

    private func trendingTitle(_ capabilities: DiscoveryInfo.Capabilities) -> String {
        if capabilities.countryFilter, !discover.country.isEmpty { return "Trending in \(DiscoverModel.countryName(discover.country))" }
        if capabilities.languageFilter, !discover.language.isEmpty { return "Trending in \(DiscoverModel.languageName(discover.language))" }
        return "Trending"
    }

    @ViewBuilder
    private func podcastSection(_ phase: DiscoverModel.Phase<[DirectoryPodcast]>, title: (Int) -> String, empty: String, retry: @escaping () -> Void) -> some View {
        switch phase {
        case .idle, .loading:
            Section { LoadingRow() }
        case .failed(let message):
            errorSection(message, retry: retry)
        case .loaded(let podcasts):
            Section(title(podcasts.count)) {
                if podcasts.isEmpty { CompactEmptyRow(systemImage: "magnifyingglass", text: empty) }
                ForEach(podcasts) { podcast in
                    DirectoryPodcastRow(
                        podcast: podcast,
                        subscribed: discover.isSubscribed(podcast),
                        subscribing: discover.isSubscribing(podcast),
                        saved: discover.savedState(of: podcast),
                        showDetails: { showDetails(podcast) },
                        subscribe: { subscribe(podcast) },
                        toggleSaved: { toggleSaved(podcast) }
                    )
                }
            }
        }
    }

    private func errorSection(_ message: String, retry: @escaping () -> Void) -> some View {
        Section {
            Label(message, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
            Button("Try again", action: retry)
        }
    }
}

struct DirectoryPodcastRow: View {
    let podcast: DirectoryPodcast
    let subscribed: Bool
    let subscribing: Bool
    /// Nil leaves the bookmark out: the show is subscribed, or the server has no saved list.
    let saved: SaveState?
    /// Replaces the directory's "42 episodes · latest 3 days ago" line, as the saved list does.
    var facts: String? = nil
    let showDetails: () -> Void
    let subscribe: () -> Void
    let toggleSaved: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Button(action: showDetails) {
                HStack(alignment: .top, spacing: 12) {
                    ArtworkView(url: podcast.artworkURL, size: 60)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(podcast.displayTitle).font(.headline).lineLimit(2).foregroundStyle(.primary)
                        if !podcast.author.isEmpty {
                            Text(podcast.author).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        if let facts = facts ?? podcast.factsText {
                            Text(facts).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        if !podcast.description.isEmpty {
                            Text(podcast.description).font(.caption).foregroundStyle(.secondary).lineLimit(2).padding(.top, 2)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Shows details")

            // Stacked, so a second control does not take width from the title.
            VStack(spacing: 0) {
                SubscribeIconButton(title: podcast.displayTitle, subscribed: subscribed, subscribing: subscribing, action: subscribe)
                if let saved {
                    SaveIconButton(title: podcast.displayTitle, state: saved, action: toggleSaved)
                }
            }
        }
        .padding(.vertical, 2)
    }
}

/// Whether a show is on the saved-for-later list, as its bookmark shows it.
enum SaveState: Equatable {
    case unsaved
    case saved
    /// A save or removal is on its way to the server.
    case changing
}

extension DiscoverModel {
    /// The bookmark to show for a directory result, or nil when it gets none.
    func savedState(of podcast: DirectoryPodcast) -> SaveState? {
        guard savedSupported, !isSubscribed(podcast) else { return nil }
        if isSaving(podcast) { return .changing }
        return isSaved(podcast) ? .saved : .unsaved
    }
}

/// A compact bookmark toggle with a 44-point touch target: saves a show for later, or takes it
/// off the saved list again.
struct SaveIconButton: View {
    let title: String
    let state: SaveState
    let action: () -> Void

    var body: some View {
        Group {
            if state == .changing {
                ProgressView().accessibilityLabel("Updating Saved for later for \(title)")
            } else {
                Button(action: action) {
                    Image(systemName: state == .saved ? "bookmark.fill" : "bookmark")
                        .font(.title3)
                        .foregroundStyle(state == .saved ? Color.orange : Color.secondary)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Save \(title) for later")
                .accessibilityValue(state == .saved ? "Saved" : "Not saved")
                .accessibilityAddTraits(state == .saved ? .isSelected : [])
            }
        }
        .frame(width: 44, height: 44)
    }
}

/// A compact round subscribe control with a 44-point touch target.
struct SubscribeIconButton: View {
    let title: String
    let subscribed: Bool
    let subscribing: Bool
    let action: () -> Void

    var body: some View {
        Group {
            if subscribed {
                Image(systemName: "checkmark.circle.fill")
                    .font(.title2)
                    .foregroundStyle(.green)
                    .accessibilityLabel("Subscribed to \(title)")
            } else if subscribing {
                ProgressView().accessibilityLabel("Subscribing to \(title)")
            } else {
                Button(action: action) {
                    Image(systemName: "plus.circle").font(.title2).foregroundStyle(.orange)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Subscribe to \(title)")
            }
        }
        .frame(width: 44, height: 44)
    }
}

/// Details for one directory result: its summary at once, then the show's own feed.
struct DirectoryDetailSheet: View {
    @ObservedObject var discover: DiscoverModel
    let podcast: DirectoryPodcast
    let subscribe: () -> Void
    let toggleSaved: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var preview: DiscoverModel.Phase<DirectoryPreview> = .idle
    @State private var showsFullDescription = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    header
                        .listRowInsets(EdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 16))
                }
                if let description = descriptionText {
                    Section("About") {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(description)
                                .font(.callout)
                                .lineLimit(showsFullDescription ? nil : 6)
                            if !showsFullDescription, description.count > 280 {
                                Button("More") { withAnimation { showsFullDescription = true } }
                                    .font(.callout.weight(.semibold))
                                    .buttonStyle(.borderless)
                            }
                        }
                    }
                }
                previewSections
            }
            .navigationTitle(podcast.displayTitle)
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .task { await loadPreview() }
        }
        .sheetSize()
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 16) {
            ArtworkView(url: podcast.artworkURL, size: 104)
            VStack(alignment: .leading, spacing: 4) {
                Text(podcast.displayTitle).font(.title3.bold()).lineLimit(3)
                if !podcast.author.isEmpty { Text(podcast.author).font(.subheadline).foregroundStyle(.secondary) }
                if let facts = factsText { Text(facts).font(.caption).foregroundStyle(.secondary) }
                HStack(spacing: 8) {
                    subscribeButton
                    saveButton
                }
                .padding(.top, 6)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder
    private var subscribeButton: some View {
        if discover.isSubscribed(podcast) {
            Label("Subscribed", systemImage: "checkmark.circle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.green)
        } else {
            Button(action: subscribe) {
                if discover.isSubscribing(podcast) {
                    ProgressView().controlSize(.small)
                } else {
                    HStack(spacing: 4) {
                        Image(systemName: "plus").fontWeight(.bold)
                        Text("Subscribe")
                    }
                }
            }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.capsule)
            .controlSize(.small)
            .tint(.orange)
            .disabled(discover.isSubscribing(podcast))
            .accessibilityLabel("Subscribe to \(podcast.displayTitle)")
        }
    }

    @ViewBuilder
    private var saveButton: some View {
        if let state = discover.savedState(of: podcast) {
            Button(action: toggleSaved) {
                if state == .changing {
                    ProgressView().controlSize(.small)
                } else {
                    HStack(spacing: 4) {
                        Image(systemName: state == .saved ? "bookmark.fill" : "bookmark")
                        Text(state == .saved ? "Saved" : "Save for later")
                    }
                }
            }
            .buttonStyle(.bordered)
            .buttonBorderShape(.capsule)
            .controlSize(.small)
            .tint(.orange)
            .disabled(state == .changing)
            .accessibilityLabel("Save \(podcast.displayTitle) for later")
            .accessibilityValue(state == .saved ? "Saved" : "Not saved")
        }
    }

    private var descriptionText: String? {
        let text = preview.value.map(\.description).flatMap { $0.isEmpty ? nil : $0 } ?? podcast.description
        return text.isEmpty ? nil : text
    }

    private var factsText: String? {
        DirectoryPodcast.facts(
            episodeCount: preview.value.flatMap { $0.episodeCount > 0 ? $0.episodeCount : nil } ?? podcast.episodeCount,
            latest: preview.value?.lastPublishedDate ?? podcast.lastUpdatedDate
        )
    }

    @ViewBuilder
    private var previewSections: some View {
        switch preview {
        case .idle, .loading:
            Section { LoadingRow() }
        case .failed(let message):
            Section {
                Label(message, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                Button("Try again") { Task { await loadPreview() } }
            }
        case .loaded(let summary):
            if !summary.latestEpisodes.isEmpty {
                Section("Recent episodes") {
                    ForEach(Array(summary.latestEpisodes.enumerated()), id: \.offset) { _, episode in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(episode.title).font(.subheadline)
                            if !episode.detailText.isEmpty {
                                Text(episode.detailText).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
            if !podcast.categories.isEmpty || summary.siteURL != nil {
                Section {
                    if !podcast.categories.isEmpty {
                        LabeledContent("Categories", value: podcast.categories.prefix(4).joined(separator: ", "))
                    }
                    if let site = summary.siteURL {
                        Link(destination: site) { Label("Visit website", systemImage: "safari") }
                    }
                }
            }
        }
    }

    private func loadPreview() async {
        preview = .loading
        do {
            preview = .loaded(try await discover.preview(podcast))
        } catch is CancellationError {
            return
        } catch {
            preview = .failed(error.localizedDescription)
        }
    }
}

/// The saved-for-later list: shows found in the directory that are not subscribed to yet. The list
/// lives on the server, so the iPhone, the Mac and the web show the same one.
struct SavedPodcastsView: View {
    @ObservedObject var discover: DiscoverModel
    @State private var detail: DirectoryPodcast?
    @State private var banner: Banner?

    var body: some View {
        Group {
            // A list of its own until the first answer, so the list of shows is created with its
            // rows in place (see `HomeView.firstLoad` for why that matters on the Mac).
            if let items = discover.saved.value { list(items) } else { firstLoad }
        }
        .navigationTitle("Saved for later")
        .inlineNavigationTitle()
        .refreshable { await discover.loadSaved() }
        .task { await discover.loadSaved() }
        .sheet(item: $detail) { podcast in
            DirectoryDetailSheet(discover: discover, podcast: podcast, subscribe: { subscribe(podcast) }, toggleSaved: { toggleSaved(podcast) })
        }
    }

    private var firstLoad: some View {
        List {
            if case .failed(let message) = discover.saved {
                Section {
                    Label(message, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                    Button("Try again") { Task { await discover.loadSaved() } }
                }
            } else {
                Section { LoadingRow() }
            }
        }
    }

    private func list(_ items: [SavedPodcast]) -> some View {
        List {
            if let banner {
                Section { BannerRow(banner: banner) { self.banner = nil } }
            }
            Section {
                if !discover.savedSupported {
                    CompactEmptyRow(systemImage: "bookmark.slash", text: "This CastDock server has no saved list yet. Update the server to save shows for later.")
                } else if items.isEmpty {
                    CompactEmptyRow(systemImage: "bookmark", text: "Nothing saved yet. Tap the bookmark on a show in Discover to keep it here until you decide to subscribe.")
                }
                ForEach(items) { item in
                    let podcast = item.directoryPodcast
                    DirectoryPodcastRow(
                        podcast: podcast,
                        subscribed: discover.isSubscribed(podcast),
                        subscribing: discover.isSubscribing(podcast),
                        saved: discover.savedState(of: podcast),
                        facts: item.savedText,
                        showDetails: { detail = podcast },
                        subscribe: { subscribe(podcast) },
                        toggleSaved: { toggleSaved(podcast) }
                    )
                }
            } footer: {
                if discover.savedSupported, !items.isEmpty {
                    Text("Subscribing adds the show to your library and takes it off this list. The bookmark removes it.")
                }
            }
        }
    }

    private func subscribe(_ podcast: DirectoryPodcast) {
        Task {
            banner = Banner(text: "Subscribing to \(podcast.displayTitle)…", style: .progress)
            banner = await discover.subscribe(podcast)
        }
    }

    private func toggleSaved(_ podcast: DirectoryPodcast) {
        Task {
            if let result = await discover.toggleSaved(podcast) { banner = result }
        }
    }
}
