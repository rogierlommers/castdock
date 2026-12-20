import AppKit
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

/// The Playback menu's shortcuts are keys that text editing uses too: Space types a space, and
/// Shift-Command with an arrow extends the selection, but a menu's key equivalent is tried before
/// the text view sees a Command key. While the insertion point is in an editable text view (a
/// search field, the server address), these keys are handed to the text and never reach the menu.
@MainActor
enum TextEntryShortcutGuard {
    private static var monitor: Any?

    static func install() {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            guard isPlaybackShortcut(event),
                  let editor = (event.window ?? NSApp.keyWindow)?.firstResponder as? NSTextView,
                  editor.isEditable else { return event }
            editor.keyDown(with: event)
            return nil
        }
    }

    private static func isPlaybackShortcut(_ event: NSEvent) -> Bool {
        let modifiers = event.modifierFlags.intersection([.command, .shift, .option, .control])
        if modifiers.isEmpty { return event.charactersIgnoringModifiers == " " }
        let arrowKeyCodes: Set<UInt16> = [123, 124, 125, 126]
        return modifiers == [.command, .shift] && arrowKeyCodes.contains(event.keyCode)
    }
}
