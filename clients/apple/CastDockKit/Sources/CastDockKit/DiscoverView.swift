import SwiftUI

/// State for Library → Discover: the server's directory, its trending chart and searches.
///
/// Discovery runs on the server (directory keys never reach the app); results are untrusted
/// suggestions. Only the filter the directory honors is offered, and the choice is remembered.
/// Subscribing goes through `POST /api/feeds` like any other subscription.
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
    @Published var country: String { didSet { filterChanged(Self.countryKey, country) } }
    @Published var language: String { didSet { filterChanged(Self.languageKey, language) } }

    private let defaults: UserDefaults
    private weak var appModel: AppModel?
    private var trendingRequest = 0
    private var searchRequest = 0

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

    /// Loads the directory description once, then the trending chart.
    func loadIfNeeded(using appModel: AppModel) async {
        self.appModel = appModel
        switch info {
        case .idle, .failed: await reload()
        case .loading: break
        case .loaded: if trending == .idle { await loadTrending() }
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
            return
        }
        await loadTrending()
        if isSearching { await runSearch() }
    }

    func loadTrending() async {
        guard let appModel, let capabilities, info.value?.enabled == true, capabilities.trending else { return }
        trendingRequest += 1
        let request = trendingRequest
        let (country, language) = honoredFilters()
        trending = .loading
        do {
            let items = try await appModel.withClient { try await $0.trendingPodcasts(country: country, language: language) }
            if request == trendingRequest { trending = .loaded(items) }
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
            if request == searchRequest { results = .loaded(items) }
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
                Text("Suggestions from \(info.provider ?? "the podcast directory"). Subscribing adds the show to your library.")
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
                        showDetails: { showDetails(podcast) },
                        subscribe: { subscribe(podcast) }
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
    let showDetails: () -> Void
    let subscribe: () -> Void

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
                        if let facts = podcast.factsText {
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

            SubscribeIconButton(title: podcast.displayTitle, subscribed: subscribed, subscribing: subscribing, action: subscribe)
        }
        .padding(.vertical, 2)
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
                subscribeButton.padding(.top, 6)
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
