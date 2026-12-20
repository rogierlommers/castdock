import CastDockKit
import SwiftUI

@main
struct CastDockApp: App {
    @NSApplicationDelegateAdaptor(CastDockAppDelegate.self) private var appDelegate
    @StateObject private var model = AppModel()

    var body: some Scene {
        // One window: the app has a single library and a single player, as on iPhone.
        Window("CastDock", id: "main") {
            MainWindow()
                .environmentObject(model)
                .tint(.orange)
        }
        .defaultSize(width: 980, height: 700)
        .commands {
            PlaybackCommands(model: model)
        }

        Settings {
            SettingsView()
                .environmentObject(model)
                .tint(.orange)
        }
    }
}

final class CastDockAppDelegate: NSObject, NSApplicationDelegate {
    /// An app whose only scene is a single `Window` quits with it by default. A podcast should keep
    /// playing with the window closed; the Dock icon and the Window menu bring it back.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationDidFinishLaunching(_ notification: Notification) {
        TextEntryShortcutGuard.install()
    }
}

private struct MainWindow: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if model.configuration == nil {
                SetupView()
                    .frame(maxWidth: 520)
            } else {
                RootSidebarView()
            }
        }
        .frame(minWidth: 720, minHeight: 480)
        .onChange(of: scenePhase, initial: true) { previousPhase, phase in
            Task { await model.handleScenePhaseChange(from: previousPhase, to: phase) }
        }
    }
}
