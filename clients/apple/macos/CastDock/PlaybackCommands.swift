import CastDockKit
import SwiftUI

/// The Playback menu and its keyboard shortcuts. The items are not disabled or retitled while
/// nothing is loaded: observing the player here would rebuild the menu bar on every playback tick,
/// and each action already does nothing without an episode.
struct PlaybackCommands: Commands {
    let model: AppModel

    var body: some Commands {
        CommandMenu("Playback") {
            Button("Play/Pause") { model.player.togglePlayback() }
                .keyboardShortcut(.space, modifiers: [])

            Divider()

            Button("Skip Forward 15 Seconds") { model.player.seek(by: 15) }
                .keyboardShortcut(.rightArrow, modifiers: [.command, .shift])
            Button("Skip Back 15 Seconds") { model.player.seek(by: -15) }
                .keyboardShortcut(.leftArrow, modifiers: [.command, .shift])

            Divider()

            Button("Faster") { stepPlaybackRate(by: 1) }
                .keyboardShortcut(.upArrow, modifiers: [.command, .shift])
            Button("Slower") { stepPlaybackRate(by: -1) }
                .keyboardShortcut(.downArrow, modifiers: [.command, .shift])

            Divider()

            Button("Sync Now") { Task { await model.syncNow() } }
                .keyboardShortcut("r", modifiers: .command)
        }
    }

    /// Moves to the next or previous speed the server accepts; the player saves it for the podcast.
    private func stepPlaybackRate(by step: Int) {
        let player = model.player
        guard player.episode != nil else { return }
        let rates = PlayerController.availablePlaybackRates
        let current = rates.enumerated().min { abs($0.element - player.playbackRate) < abs($1.element - player.playbackRate) }?.offset ?? 0
        player.setPlaybackRate(rates[min(max(current + step, 0), rates.count - 1)])
    }
}
