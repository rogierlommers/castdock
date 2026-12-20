import Combine
import SwiftUI

struct EpisodeBatch {
    let items: [Episode]
    let page: Int
    let hasNext: Bool
}

/// Loads server-paged episode lists. Every page shown so far is re-fetched after an action so that
/// server-owned lifecycle states replace stale rows in place; `reset` discards in-flight responses.
@MainActor
final class PagedEpisodes: ObservableObject {
    @Published private(set) var episodes: [Episode] = []
    @Published private(set) var hasNext = false
    @Published private(set) var isLoading = false
    @Published private(set) var hasLoaded = false
    @Published private(set) var pendingEpisodeIDs: Set<Int64> = []
    @Published var errorMessage: String?

    private var fetch: ((Int) async throws -> EpisodeBatch)?
    private var loadedPages = 0
    private var generation = 0
    /// A reload asked for while another request ran; it runs when that request ends, so the list
    /// shows the state after the action that asked for it.
    private var reloadRequested = false

    func reset(_ fetch: @escaping (Int) async throws -> EpisodeBatch) {
        generation += 1
        self.fetch = fetch
        episodes = []
        hasNext = false
        hasLoaded = false
        loadedPages = 0
        errorMessage = nil
        isLoading = false
        reloadRequested = false
    }

    func clear() {
        generation += 1
        fetch = nil
        episodes = []
        hasNext = false
        hasLoaded = false
        loadedPages = 0
        errorMessage = nil
        isLoading = false
        reloadRequested = false
    }

    func reload() async {
        guard fetch != nil else { return }
        guard !isLoading else {
            reloadRequested = true
            return
        }
        repeat {
            reloadRequested = false
            await reloadOnce()
        } while reloadRequested && !isLoading
    }

    private func reloadOnce() async {
        guard let fetch else { return }
        let generation = generation
        isLoading = true
        defer { if generation == self.generation { isLoading = false } }
        do {
            var items: [Episode] = []
            var last: EpisodeBatch?
            for page in 1...max(loadedPages, 1) {
                let batch = try await fetch(page)
                guard generation == self.generation else { return }
                items.append(contentsOf: batch.items)
                last = batch
                if !batch.hasNext { break }
            }
            guard let last else { return }
            episodes = Self.deduplicated(items)
            loadedPages = last.page
            hasNext = last.hasNext
            hasLoaded = true
            errorMessage = nil
        } catch is CancellationError {
            return
        } catch {
            guard generation == self.generation else { return }
            hasLoaded = true
            errorMessage = error.localizedDescription
        }
    }

    func loadNextPage() async {
        guard let fetch, hasNext, !isLoading, errorMessage == nil else { return }
        let generation = generation
        isLoading = true
        defer { if generation == self.generation { isLoading = false } }
        do {
            let batch = try await fetch(loadedPages + 1)
            guard generation == self.generation else { return }
            episodes = Self.deduplicated(episodes + batch.items)
            loadedPages = batch.page
            hasNext = batch.hasNext
        } catch is CancellationError {
            return
        } catch {
            guard generation == self.generation else { return }
            errorMessage = error.localizedDescription
        }
        if reloadRequested, generation == self.generation {
            isLoading = false
            await reload()
        }
    }

    /// Runs one episode action at a time per episode, then reloads on success.
    func perform(_ episode: Episode, failureMessage: @escaping () -> String?, _ operation: @escaping () async -> Bool) {
        guard !pendingEpisodeIDs.contains(episode.id) else { return }
        pendingEpisodeIDs.insert(episode.id)
        Task {
            if await operation() {
                await reload()
            } else {
                errorMessage = failureMessage() ?? "The action could not be completed."
            }
            pendingEpisodeIDs.remove(episode.id)
        }
    }

    private static func deduplicated(_ items: [Episode]) -> [Episode] {
        var seen = Set<Int64>()
        return items.filter { seen.insert($0.id).inserted }
    }
}

/// Observes only which episode is loaded in the player, not every playback tick.
struct NowPlayingEpisodeIDReader: ViewModifier {
    let player: PlayerController
    @Binding var episodeID: Int64?

    func body(content: Content) -> some View {
        content.onReceive(player.$episode.map { $0?.id }.removeDuplicates()) { episodeID = $0 }
    }
}

/// Rows, paging and error/empty states for a `PagedEpisodes` list inside a `List`.
struct PagedEpisodeRows: View {
    @EnvironmentObject private var model: AppModel
    @ObservedObject var list: PagedEpisodes
    var showsPodcastTitle = true
    var emptyText = "No episodes found"
    var supplement: (Episode) -> String? = { _ in nil }
    let showNotes: (Episode) -> Void
    let openSubscription: ((Episode) -> Void)?

    @State private var nowPlayingEpisodeID: Int64?

    var body: some View {
        Group {
            if let error = list.errorMessage {
                VStack(alignment: .leading, spacing: 8) {
                    Label(error, systemImage: "exclamationmark.triangle")
                        .foregroundStyle(.red)
                        .font(.callout)
                    Button("Try again") { Task { await list.reload() } }
                        .buttonStyle(.bordered)
                }
            }
            if list.hasLoaded && list.episodes.isEmpty && list.errorMessage == nil {
                CompactEmptyRow(systemImage: "tray", text: emptyText)
            }
            if !list.hasLoaded && list.isLoading {
                LoadingRow()
            }
            ForEach(list.episodes) { episode in
                ManagedEpisodeRow(
                    episode: episode,
                    showsPodcastTitle: showsPodcastTitle,
                    isNowPlaying: nowPlayingEpisodeID == episode.id,
                    isPending: list.pendingEpisodeIDs.contains(episode.id),
                    supplement: supplement(episode),
                    showNotes: showNotes,
                    openSubscription: openSubscription,
                    perform: { operation in
                        list.perform(episode, failureMessage: { model.errorMessage }, operation)
                    }
                )
                .onAppear {
                    if episode.id == list.episodes.last?.id { Task { await list.loadNextPage() } }
                }
            }
            if list.hasNext {
                LoadingRow().onAppear { Task { await list.loadNextPage() } }
            }
        }
        .modifier(NowPlayingEpisodeIDReader(player: model.player, episodeID: $nowPlayingEpisodeID))
    }
}

struct ManagedEpisodeRow: View {
    @EnvironmentObject private var model: AppModel
    let episode: Episode
    let showsPodcastTitle: Bool
    let isNowPlaying: Bool
    let isPending: Bool
    let supplement: String?
    let showNotes: (Episode) -> Void
    let openSubscription: ((Episode) -> Void)?
    let perform: (@escaping () async -> Bool) -> Void

    var body: some View {
        HStack(spacing: 12) {
            Button { showNotes(episode) } label: {
                HStack(spacing: 12) {
                    if showsPodcastTitle {
                        ArtworkView(url: model.artworkURL(for: episode), size: 48)
                    }
                    EpisodeSummary(
                        episode: episode,
                        showsPodcastTitle: showsPodcastTitle,
                        isNowPlaying: isNowPlaying,
                        supplement: supplement
                    )
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Shows the show notes")

            Menu { actions } label: {
                Image(systemName: "ellipsis.circle")
                    .font(.title3)
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(.borderless)
            .disabled(isPending)
            .accessibilityLabel("Actions for \(episode.title)")
        }
        .opacity(isPending ? 0.5 : 1)
        .contextMenu { actions }
        .swipeActions(edge: .leading) {
            if episode.state != .queued {
                Button { perform { await model.queue(episode) } } label: {
                    Label("Add to Up Next", systemImage: "text.badge.plus")
                }
                .tint(.indigo)
            }
        }
        .swipeActions(edge: .trailing) {
            if !episode.completed {
                Button { perform { await model.markPlayed(episode) } } label: {
                    Label("Played", systemImage: "checkmark.circle")
                }
                .tint(.green)
            }
        }
    }

    @ViewBuilder
    private var actions: some View {
        Button { Task { await model.playNow(episode) } } label: {
            Label("Play", systemImage: "play.fill")
        }
        if episode.state == .queued {
            Button { perform { await model.archive(episode) } } label: {
                Label("Remove from Up Next", systemImage: "text.badge.minus")
            }
        } else {
            Button { perform { await model.queue(episode) } } label: {
                Label("Add to Up Next", systemImage: "text.badge.plus")
            }
        }
        if episode.state == .inbox {
            Button { perform { await model.archive(episode) } } label: {
                Label("Archive", systemImage: "archivebox")
            }
        }
        if !episode.completed {
            Button { perform { await model.markPlayed(episode) } } label: {
                Label("Mark as Played", systemImage: "checkmark.circle")
            }
        }
        Divider()
        Button { showNotes(episode) } label: {
            Label("Show Notes", systemImage: "doc.text")
        }
        if let openSubscription {
            Button { openSubscription(episode) } label: {
                Label("Go to Podcast", systemImage: "square.stack")
            }
        }
    }
}

private struct EpisodeSummary: View {
    let episode: Episode
    let showsPodcastTitle: Bool
    let isNowPlaying: Bool
    let supplement: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            if showsPodcastTitle {
                Text(episode.podcastTitle)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            } else if let metadata = episode.metadataText {
                Text(metadata).font(.caption).foregroundStyle(.secondary)
            }
            Text(episode.title)
                .font(.headline)
                .lineLimit(2)
                .foregroundStyle(episode.completed ? .secondary : .primary)
            HStack(spacing: 6) {
                if isNowPlaying {
                    StatusBadge(text: "Now Playing", systemImage: "speaker.wave.2.fill", color: .orange)
                } else {
                    switch episode.state {
                    case .inbox: StatusBadge(text: "Inbox", systemImage: "tray", color: .blue)
                    case .queued: StatusBadge(text: "Up Next", systemImage: "text.line.first.and.arrowtriangle.forward", color: .indigo)
                    case .archived: EmptyView()
                    }
                }
                if episode.completed {
                    StatusBadge(text: "Played", systemImage: "checkmark", color: .green)
                } else if let playTimeLeft = episode.playTimeLeft, episode.positionSeconds > 0 {
                    Text("\(playTimeLeft) left").font(.caption).foregroundStyle(.secondary)
                } else if showsPodcastTitle, let metadata = episode.metadataText {
                    Text(metadata).font(.caption).foregroundStyle(.secondary)
                }
            }
            if let supplement {
                Text(supplement).font(.caption).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 2)
    }
}

struct StatusBadge: View {
    let text: String
    let systemImage: String
    let color: Color

    var body: some View {
        Label(text, systemImage: systemImage)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(color.opacity(0.12), in: Capsule())
    }
}

struct CompactEmptyRow: View {
    let systemImage: String
    let text: String

    var body: some View {
        Label(text, systemImage: systemImage)
            .font(.subheadline)
            .foregroundStyle(.secondary)
    }
}

struct LoadingRow: View {
    var body: some View {
        HStack {
            Spacer()
            ProgressView()
            Spacer()
        }
    }
}
