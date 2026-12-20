import SwiftUI

public struct HomeView: View {
    @EnvironmentObject private var model: AppModel
    @State private var expandedEpisodeID: Int64?
    @State private var notesEpisode: Episode?
    @State private var subscriptionRoute: SubscriptionRoute?
    @State private var routeAfterNotesDismissal: SubscriptionRoute?

    public init() {}

    public var body: some View {
        NavigationStack {
            Group {
                if model.hasLoadedHome { episodeLists } else { firstLoad }
            }
            .navigationTitle("Listen")
            .reorderEditButton(isShown: !model.upNext.isEmpty)
            .navigationDestination(item: $subscriptionRoute) { route in
                SubscriptionView(route: route)
            }
            .sheet(item: $notesEpisode, onDismiss: {
                // Navigate only once the sheet is gone so the push is not swallowed by the dismissal.
                if let route = routeAfterNotesDismissal {
                    routeAfterNotesDismissal = nil
                    subscriptionRoute = route
                }
            }) { episode in
                ShowNotesSheet(
                    episode: episode,
                    artworkURL: model.artworkURL(for: episode),
                    openSubscription: {
                        routeAfterNotesDismissal = SubscriptionRoute(feedID: episode.feedId, title: episode.podcastTitle)
                        notesEpisode = nil
                    }
                )
            }
        }
    }

    /// What Listen shows until the first home answer: loading, or why it failed. It is a `List` of
    /// its own on purpose, so the list of episodes is created with its rows in place. On macOS,
    /// AppKit's table view re-enters its own row-height cache (and logs that this will become an
    /// assertion) when one update adds rows to two sections of an existing list, which is what
    /// filling Inbox and Up Next after launch did. It also keeps "All caught up" from showing
    /// before the lists are known.
    private var firstLoad: some View {
        List {
            if let error = model.errorMessage {
                Section {
                    Text(error).foregroundStyle(.red)
                    Button("Try again") { Task { await model.refresh() } }
                        .disabled(model.isLoading)
                }
            } else {
                Section { LoadingRow() }
            }
        }
    }

    private var episodeLists: some View {
        List {
            if let error = model.errorMessage {
                Section { Text(error).foregroundStyle(.red) }
            }
            NowPlayingSection(
                player: model.player,
                artworkURL: model.player.episode.flatMap { model.artworkURL(for: $0) },
                showNotes: { notesEpisode = $0 },
                openSubscription: { openSubscription(for: $0) },
                markAsPlayed: { await model.markNowPlayingAsPlayed() },
                loadChapters: { try await model.chapters(for: $0) }
            )
            Section {
                if model.inbox.isEmpty { CompactEmptyRow(systemImage: "checkmark.circle", text: "All caught up") }
                ForEach(model.inbox) { episode in
                    ExpandableEpisodeRow(
                        episode: episode,
                        artworkURL: model.artworkURL(for: episode),
                        isExpanded: expansionBinding(for: episode.id),
                        actions: inboxActions(for: episode)
                    )
                    .swipeActions(edge: .leading) {
                        Button { Task { await model.queueAtTop(episode) } } label: {
                            Label("Play Next", systemImage: Self.playNextImage)
                        }
                        .tint(.indigo)
                        Button { Task { await model.queue(episode) } } label: {
                            Label("Play Last", systemImage: Self.playLastImage)
                        }
                        .tint(.teal)
                    }
                    .swipeActions(edge: .trailing) {
                        Button { Task { await model.archive(episode) } } label: {
                            Label("Archive", systemImage: "archivebox")
                        }
                        .tint(.gray)
                    }
                }
            } header: {
                EpisodeSectionHeader(title: "Inbox · \(model.inbox.count)", remainingSeconds: model.inbox.timeLeftSeconds)
            }
            Section {
                if model.upNext.isEmpty { CompactEmptyRow(systemImage: "text.line.first.and.arrowtriangle.forward", text: "Nothing queued") }
                ForEach(model.upNext) { episode in
                    ExpandableEpisodeRow(
                        episode: episode,
                        artworkURL: model.artworkURL(for: episode),
                        isExpanded: expansionBinding(for: episode.id),
                        actions: upNextActions(for: episode)
                    )
                    .swipeActions(edge: .trailing) {
                        Button { Task { await model.archive(episode) } } label: {
                            Label("Remove", systemImage: "text.badge.minus")
                        }
                        .tint(.gray)
                    }
                }
                .onMove(perform: model.moveQueue)
            } header: {
                EpisodeSectionHeader(title: "Up Next · \(model.upNext.count)", remainingSeconds: model.upNext.timeLeftSeconds)
            }
        }
        .refreshable { await model.refresh() }
        .overlay { if model.isLoading && model.inbox.isEmpty && model.upNext.isEmpty { ProgressView() } }
    }

    private static let playNextImage = "text.insert"
    private static let playLastImage = "text.append"

    /// Every action is a labelled button; the most common one is filled so it stands out.
    private func inboxActions(for episode: Episode) -> [EpisodeAction] {
        [
            EpisodeAction(title: "Play Next", systemImage: Self.playNextImage, isProminent: true) { Task { await model.queueAtTop(episode) } },
            EpisodeAction(title: "Play Last", systemImage: Self.playLastImage) { Task { await model.queue(episode) } },
            EpisodeAction(title: "Archive", systemImage: "archivebox") { Task { await model.archive(episode) } },
            EpisodeAction(title: "Notes", systemImage: "doc.text", accessibilityTitle: "Show Notes") { notesEpisode = episode },
            EpisodeAction(title: "Podcast", systemImage: "square.stack", accessibilityTitle: "Go to Podcast") { openSubscription(for: episode) },
        ]
    }

    private func upNextActions(for episode: Episode) -> [EpisodeAction] {
        [
            EpisodeAction(title: "Play", systemImage: "play.fill", isProminent: true) { Task { await model.playNow(episode) } },
            EpisodeAction(title: "Notes", systemImage: "doc.text", accessibilityTitle: "Show Notes") { notesEpisode = episode },
            EpisodeAction(title: "Podcast", systemImage: "square.stack", accessibilityTitle: "Go to Podcast") { openSubscription(for: episode) },
            EpisodeAction(title: "Remove", systemImage: "text.badge.minus", accessibilityTitle: "Remove from Up Next") { Task { await model.archive(episode) } },
        ]
    }

    private func openSubscription(for episode: Episode) {
        subscriptionRoute = SubscriptionRoute(feedID: episode.feedId, title: episode.podcastTitle)
    }

    private func expansionBinding(for episodeID: Int64) -> Binding<Bool> {
        Binding(
            get: { expandedEpisodeID == episodeID },
            set: { expandedEpisodeID = $0 ? episodeID : nil }
        )
    }
}

/// A Listen section title with a pill of the listening time still ahead, as on the web Listen page.
private struct EpisodeSectionHeader: View {
    let title: String
    let remainingSeconds: Double

    var body: some View {
        HStack(spacing: 8) {
            Text(title)
            if remainingSeconds > 0 {
                Label(StatisticFormat.span(remainingSeconds) + " left", systemImage: "clock")
                    .labelStyle(.titleAndIcon)
                    .font(.caption.weight(.semibold))
                    // A fixed color: `.secondary` would dim again on top of the header's own gray.
                    .foregroundStyle(Color.secondaryText)
                    .textCase(nil)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Capsule().fill(Color.tertiaryFill))
                    .accessibilityLabel("\(StatisticFormat.span(remainingSeconds)) left")
            }
        }
        .accessibilityElement(children: .combine)
    }
}

struct EpisodeAction: Identifiable {
    let title: String
    let systemImage: String
    var isProminent = false
    var accessibilityTitle: String?
    let action: () -> Void

    var id: String { title }
    var fullTitle: String { accessibilityTitle ?? title }
}

/// A row that opens one even strip of action tiles: an icon over a short caption, the main action
/// filled. The same actions are in the long-press menu, and the common ones are swipes.
struct ExpandableEpisodeRow: View {
    let episode: Episode
    let artworkURL: URL?
    @Binding var isExpanded: Bool
    let actions: [EpisodeAction]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                withAnimation(.snappy) { isExpanded.toggle() }
            } label: {
                HStack {
                    EpisodeRow(episode: episode, artworkURL: artworkURL, showsReleaseDate: true)
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.down")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.tertiary)
                        .rotationEffect(.degrees(isExpanded ? 180 : 0))
                        .accessibilityHidden(true)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(episode.title)
            .accessibilityHint(isExpanded ? "Hides actions" : "Shows actions")

            if isExpanded {
                HStack(spacing: 6) {
                    ForEach(actions) { item in
                        ActionTile(item: item)
                    }
                }
                .transition(.opacity)
            }
        }
        .padding(.vertical, 2)
        .contextMenu {
            ForEach(actions) { item in
                Button(action: item.action) { Label(item.fullTitle, systemImage: item.systemImage) }
            }
        }
    }

}

private struct ActionTile: View {
    let item: EpisodeAction
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Button(action: item.action) {
            VStack(spacing: 3) {
                Image(systemName: item.systemImage)
                    .font(.system(size: 15, weight: .medium))
                    .frame(height: 18)
                if !typeSize.isAccessibilitySize {
                    Text(item.title)
                        .font(.caption2.weight(.medium))
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 7)
            .foregroundStyle(item.isProminent ? AnyShapeStyle(.white) : AnyShapeStyle(.tint))
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(item.isProminent ? AnyShapeStyle(.tint) : AnyShapeStyle(.fill.tertiary))
            )
            .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(item.fullTitle)
    }
}
