import SwiftUI
import UIKit

struct NowPlayingSection: View {
    @ObservedObject var player: PlayerController
    let artworkURL: URL?
    let showNotes: (Episode) -> Void
    let openSubscription: (Episode) -> Void
    let markAsPlayed: () async -> Bool

    @State private var scrubPosition: Double?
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
                .onChange(of: episode.id) { _, _ in scrubPosition = nil }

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
            Button { openSubscription(episode) } label: {
                ArtworkView(url: artworkURL, size: 76)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Open \(episode.podcastTitle)")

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
        }
        .buttonStyle(.borderless)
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
                        UINotificationFeedbackGenerator().notificationOccurred(succeeded ? .success : .error)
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
        .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 12))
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
