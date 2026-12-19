import SwiftUI

struct NowPlayingSection: View {
    @ObservedObject var player: PlayerController
    let artworkURL: URL?
    let showNotes: (Episode) -> Void
    let openSubscription: (Episode) -> Void
    let markAsPlayed: () async -> Bool
    /// Loads an episode's chapters; nil or a thrown error shows none.
    var loadChapters: (Int64) async throws -> EpisodeChapters? = { _ in nil }

    @State private var scrubPosition: Double?
    @State private var chapters: [Chapter] = []
    @State private var showsChapters = false
    @State private var showsArtwork = false

    /// Poll a pending lookup every few seconds, for about a minute.
    private static let chapterPollInterval: Duration = .seconds(5)
    private static let chapterPollLimit = 12
    @State private var confirmsMarkPlayed = false
    @State private var isMarkingPlayed = false

    var body: some View {
        if let episode = player.episode {
            Section("Now Playing") {
                VStack(spacing: 16) {
                    header(for: episode)
                    scrubber
                    transportControls
                    actionBar(for: episode)
                }
                .padding(.vertical, 6)
                // Wide Mac windows would otherwise push the transport controls to the window's edges.
                .frame(maxWidth: 640)
                .frame(maxWidth: .infinity)
                .onChange(of: episode.id) { _, _ in scrubPosition = nil }
                .task(id: episode.id) { await refreshChapters(for: episode.id) }
                .immersiveCover(isPresented: $showsArtwork) {
                    ArtworkViewer(url: artworkURL, title: episode.title)
                }
                .sheet(isPresented: $showsChapters) {
                    ChapterListSheet(
                        chapters: chapters,
                        currentIndex: currentChapterIndex,
                        select: { start in
                            player.seek(to: start)
                            showsChapters = false
                        }
                    )
                }

                if let error = player.errorMessage {
                    Text(error).foregroundStyle(.red).font(.callout)
                }
                if let error = player.playbackRateError {
                    Text("Playback speed could not be saved: \(error)").foregroundStyle(.red).font(.callout)
                }
            }
        }
    }

    // MARK: Header

    private func header(for episode: Episode) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Button { showsArtwork = true } label: {
                ArtworkView(url: artworkURL, size: 76)
            }
            .buttonStyle(.borderless)
            .disabled(artworkURL == nil)
            .accessibilityLabel("Show artwork full screen")

            VStack(alignment: .leading, spacing: 4) {
                Button { openSubscription(episode) } label: {
                    HStack(spacing: 3) {
                        Text(episode.podcastTitle).lineLimit(1)
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.bold))
                            .accessibilityHidden(true)
                    }
                    .font(.subheadline.weight(.semibold))
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Open \(episode.podcastTitle)")
                .accessibilityHint("Shows all episodes of this podcast")

                Text(episode.title)
                    .font(.headline)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)

                if let index = currentChapterIndex {
                    Button { showsChapters = true } label: {
                        (Text("Chapter \(index + 1) of \(chapters.count)  ").foregroundStyle(.secondary)
                            + Text(Self.chapterTitle(chapters[index], index: index)))
                            .font(.subheadline)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }
                    .buttonStyle(.borderless)
                    .tint(.primary)
                    .accessibilityLabel("Chapter \(index + 1) of \(chapters.count): \(Self.chapterTitle(chapters[index], index: index))")
                    .accessibilityHint("Shows all chapters")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    // MARK: Scrubber

    private var scrubber: some View {
        let duration = player.duration.isFinite && player.duration > 0 ? player.duration : 0
        let current = player.currentTime.isFinite ? min(max(player.currentTime, 0), max(duration, 0)) : 0
        let shown = scrubPosition ?? current
        let rate = player.playbackRate.isFinite && player.playbackRate > 0 ? player.playbackRate : 1

        return VStack(spacing: 2) {
            Slider(
                value: Binding(get: { shown }, set: { scrubPosition = $0 }),
                in: 0...max(duration, 1)
            ) { editing in
                guard !editing, let target = scrubPosition else { return }
                player.seek(by: target - player.currentTime)
                scrubPosition = nil
            }
            .disabled(duration == 0)
            .accessibilityLabel("Playback position")
            .accessibilityValue("\(Self.clock(shown)) of \(Self.clock(duration))")

            HStack {
                Text(Self.clock(shown))
                Spacer()
                if duration > 0 {
                    // Remaining time follows the playback speed, like the "time left" shown elsewhere.
                    Text("−" + Self.clock((duration - shown) / rate))
                }
            }
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
        }
    }

    // MARK: Transport

    private var transportControls: some View {
        HStack {
            if !chapters.isEmpty {
                let previous = ChapterNavigation.previousStart(in: chapters, at: player.currentTime)
                Button { if let previous { player.seek(to: previous) } } label: {
                    Image(systemName: "backward.end.fill").font(.title2)
                }
                .disabled(previous == nil)
                .accessibilityLabel("Previous chapter")
            }
            Spacer()
            Button { player.seek(by: -15) } label: {
                Image(systemName: "gobackward.15").font(.title)
            }
            .accessibilityLabel("Rewind 15 seconds")
            Spacer()
            Button { player.togglePlayback() } label: {
                Image(systemName: player.isPlaying ? "pause.circle.fill" : "play.circle.fill")
                    .font(.system(size: 60))
                    .contentTransition(.symbolEffect(.replace))
            }
            .accessibilityLabel(player.isPlaying ? "Pause" : "Play")
            Spacer()
            Button { player.seek(by: 15) } label: {
                Image(systemName: "goforward.15").font(.title)
            }
            .accessibilityLabel("Forward 15 seconds")
            Spacer()
            if !chapters.isEmpty {
                let next = ChapterNavigation.nextStart(in: chapters, at: player.currentTime)
                Button { if let next { player.seek(to: next) } } label: {
                    Image(systemName: "forward.end.fill").font(.title2)
                }
                .disabled(next == nil)
                .accessibilityLabel("Next chapter")
            }
        }
        .buttonStyle(.borderless)
    }

    // MARK: Chapters

    private var currentChapterIndex: Int? {
        ChapterNavigation.currentIndex(in: chapters, at: scrubPosition ?? player.currentTime)
    }

    /// Loads chapters for the shown episode, polling briefly while the server is still looking them up.
    private func refreshChapters(for episodeID: Int64) async {
        chapters = []
        for attempt in 0..<Self.chapterPollLimit {
            if attempt > 0 {
                do { try await Task.sleep(for: Self.chapterPollInterval) } catch { return }
            }
            guard let result = try? await loadChapters(episodeID), !Task.isCancelled else { return }
            chapters = result.listed
            if !result.isPending { return }
        }
    }

    static func chapterTitle(_ chapter: Chapter, index: Int) -> String {
        chapter.title.isEmpty ? "Chapter \(index + 1)" : chapter.title
    }

    // MARK: Secondary actions

    private func actionBar(for episode: Episode) -> some View {
        HStack(spacing: 0) {
            Menu {
                Picker("Playback speed", selection: Binding(
                    get: { player.playbackRate },
                    set: { player.setPlaybackRate($0) }
                )) {
                    ForEach(PlayerController.availablePlaybackRates, id: \.self) { rate in
                        Text(Self.rateText(rate)).tag(rate)
                    }
                }
            } label: {
                ActionBarLabel(title: "Speed") {
                    Text(Self.rateText(player.playbackRate))
                        .font(.body.weight(.semibold).monospacedDigit())
                }
            }
            .accessibilityLabel("Playback speed, \(Self.rateText(player.playbackRate))")

            Button { showNotes(episode) } label: {
                ActionBarLabel(title: "Notes") { Image(systemName: "doc.text") }
            }
            .accessibilityLabel("Show notes")

            if !chapters.isEmpty {
                Button { showsChapters = true } label: {
                    ActionBarLabel(title: "Chapters") { Image(systemName: "list.bullet") }
                }
                .accessibilityLabel("Chapters, \(chapters.count)")
            }

            Button { openSubscription(episode) } label: {
                ActionBarLabel(title: "Podcast") { Image(systemName: "square.stack") }
            }
            .accessibilityLabel("All episodes of \(episode.podcastTitle)")

            Button { confirmsMarkPlayed = true } label: {
                ActionBarLabel(title: "Played") {
                    if isMarkingPlayed {
                        ProgressView()
                    } else {
                        Image(systemName: "checkmark.circle")
                    }
                }
            }
            .disabled(isMarkingPlayed)
            .accessibilityLabel("Mark as played")
            .confirmationDialog(
                "Mark as played?",
                isPresented: $confirmsMarkPlayed,
                titleVisibility: .visible
            ) {
                Button("Mark as Played") {
                    Task {
                        isMarkingPlayed = true
                        let succeeded = await markAsPlayed()
                        isMarkingPlayed = false
                        Feedback.notify(success: succeeded)
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("“\(episode.title)” stops playing and moves to your archive.")
            }
        }
        .buttonStyle(.borderless)
        .tint(.primary)
        .padding(.vertical, 8)
        .background(Color.tertiaryFill, in: RoundedRectangle(cornerRadius: 12))
    }

    static func rateText(_ rate: Double) -> String {
        rate.formatted(.number.precision(.fractionLength(0...2))) + "×"
    }

    static func clock(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds > 0 else { return "0:00" }
        let pattern: Duration.TimeFormatStyle.Pattern = seconds >= 3600 ? .hourMinuteSecond : .minuteSecond
        return Duration.seconds(seconds.rounded(.down)).formatted(.time(pattern: pattern))
    }
}

private struct ActionBarLabel<Icon: View>: View {
    let title: String
    @ViewBuilder let icon: Icon

    var body: some View {
        VStack(spacing: 4) {
            icon
                .font(.title3)
                .frame(height: 24)
            Text(title)
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, minHeight: 44)
        .contentShape(Rectangle())
    }
}

/// The episode artwork as large as the screen allows; a tap anywhere or the close button dismisses it.
struct ArtworkViewer: View {
    let url: URL?
    let title: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Color.black.ignoresSafeArea()
            AsyncImage(url: url) { image in
                image.resizable().scaledToFit()
            } placeholder: {
                ProgressView().tint(.white)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityLabel("Artwork for \(title)")
            .accessibilityAddTraits(.isImage)

            Button { dismiss() } label: {
                Image(systemName: "xmark")
                    .font(.headline)
                    .foregroundStyle(.white)
                    .frame(width: 44, height: 44)
                    .background(.white.opacity(0.18), in: Circle())
            }
            .padding()
            .accessibilityLabel("Close artwork")
        }
        .contentShape(Rectangle())
        .onTapGesture { dismiss() }
        .hiddenStatusBar()
        .accessibilityAction(.escape) { dismiss() }
    }
}

private struct ChapterListSheet: View {
    let chapters: [Chapter]
    let currentIndex: Int?
    let select: (Double) -> Void

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                List(Array(chapters.enumerated()), id: \.offset) { index, chapter in
                    let title = NowPlayingSection.chapterTitle(chapter, index: index)
                    let isCurrent = index == currentIndex
                    HStack(spacing: 12) {
                        Button { select(chapter.startSeconds) } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 12) {
                                Text(NowPlayingSection.clock(chapter.startSeconds))
                                    .font(.subheadline.monospacedDigit())
                                    .foregroundStyle(.secondary)
                                    .frame(minWidth: 56, alignment: .leading)
                                Text(title)
                                    .fontWeight(isCurrent ? .semibold : .regular)
                                    .foregroundStyle(isCurrent ? Color.accentColor : Color.primary)
                                    .multilineTextAlignment(.leading)
                                Spacer(minLength: 0)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("Play from \(NowPlayingSection.clock(chapter.startSeconds)): \(title)")
                        .accessibilityAddTraits(isCurrent ? .isSelected : [])

                        if let link = chapter.linkURL {
                            Link(destination: link) {
                                Image(systemName: "arrow.up.right.square")
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Open link for \(title)")
                        }
                    }
                    .id(index)
                }
                .listStyle(.plain)
                .onAppear { if let currentIndex { proxy.scrollTo(currentIndex, anchor: .center) } }
            }
            .navigationTitle("Chapters")
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
        .sheetSize()
        .presentationDetents([.medium, .large])
    }
}
