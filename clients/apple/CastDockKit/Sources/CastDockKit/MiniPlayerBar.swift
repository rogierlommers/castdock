import SwiftUI

public extension View {
    /// Keeps playback in reach outside Listen: a floating bar above the bottom edge that leads back to it.
    func miniPlayer(model: AppModel, openListen: @escaping () -> Void) -> some View {
        safeAreaInset(edge: .bottom, spacing: 0) {
            MiniPlayerBar(player: model.player, artworkURL: { model.artworkURL(for: $0) }, open: openListen)
        }
    }
}

public struct MiniPlayerBar: View {
    @ObservedObject var player: PlayerController
    let artworkURL: (Episode) -> URL?
    let open: () -> Void

    public init(player: PlayerController, artworkURL: @escaping (Episode) -> URL?, open: @escaping () -> Void) {
        self.player = player
        self.artworkURL = artworkURL
        self.open = open
    }

    public var body: some View {
        if let episode = player.episode {
            HStack(spacing: 4) {
                Button(action: open) {
                    HStack(spacing: 10) {
                        ArtworkView(url: artworkURL(episode), size: 40)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(episode.title)
                                .font(.subheadline.weight(.semibold))
                                .lineLimit(1)
                            Text(episode.podcastTitle)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Now playing: \(episode.title)")
                .accessibilityHint("Opens Listen with the full player")

                Button { player.togglePlayback() } label: {
                    Image(systemName: player.isPlaying ? "pause.fill" : "play.fill")
                        .font(.title2)
                        .contentTransition(.symbolEffect(.replace))
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel(player.isPlaying ? "Pause" : "Play")

                Button { player.seek(by: 15) } label: {
                    Image(systemName: "goforward.15")
                        .font(.title3)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("Forward 15 seconds")
            }
            .buttonStyle(.borderless)
            .tint(.primary)
            .padding(.leading, 8)
            .padding(.trailing, 4)
            .padding(.vertical, 6)
            .overlay(alignment: .bottom) { progress.padding(.horizontal, 14) }
            .modifier(FloatingBarBackground())
            .padding(.horizontal, 12)
            .padding(.bottom, 8)
        }
    }

    private var progress: some View {
        let duration = player.duration.isFinite && player.duration > 0 ? player.duration : 0
        let fraction = duration > 0 && player.currentTime.isFinite ? min(max(player.currentTime / duration, 0), 1) : 0
        return GeometryReader { proxy in
            Capsule()
                .fill(.orange)
                .frame(width: proxy.size.width * fraction, height: 2)
        }
        .frame(height: 2)
        .accessibilityHidden(true)
    }
}

private struct FloatingBarBackground: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, macOS 26.0, *) {
            content.glassEffect(.regular.interactive(), in: .rect(cornerRadius: 22))
        } else {
            content
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22))
                .shadow(color: .black.opacity(0.15), radius: 12, y: 4)
        }
    }
}
