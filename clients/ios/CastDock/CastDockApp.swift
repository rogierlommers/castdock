import SwiftUI

@main
struct CastDockApp: App {
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            Group {
                if model.configuration == nil {
                    SetupView()
                } else {
                    HomeView()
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
