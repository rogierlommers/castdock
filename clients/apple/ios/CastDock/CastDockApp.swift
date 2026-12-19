import CastDockKit
import SwiftUI

@main
struct CastDockApp: App {
    @UIApplicationDelegateAdaptor(CastDockAppDelegate.self) private var appDelegate
    @StateObject private var model = CastDockAppDelegate.sharedModel
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            Group {
                if model.configuration == nil {
                    SetupView()
                } else {
                    RootTabView()
                }
            }
            .environmentObject(model)
            .tint(.orange)
            .onChange(of: scenePhase, initial: true) { previousPhase, phase in
                Task { await model.handleScenePhaseChange(from: previousPhase, to: phase) }
            }
        }
    }
}
