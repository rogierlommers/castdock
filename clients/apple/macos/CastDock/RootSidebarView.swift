import CastDockKit
import SwiftUI

enum AppArea: String {
    case listen
    case library
    case history
    case discover
    case system
}

/// The five areas of the web client — Listen, Library, Play History, Discover and System — in a
/// sidebar. Outside Listen, a mini player keeps playback in reach and leads back to it.
struct RootSidebarView: View {
    @EnvironmentObject private var model: AppModel
    @SceneStorage("selectedArea") private var selection: AppArea = .listen

    var body: some View {
        TabView(selection: $selection) {
            Tab("Listen", systemImage: "headphones", value: AppArea.listen) {
                HomeView()
            }
            .badge(model.inbox.count)

            Tab("Library", systemImage: "square.stack.fill", value: AppArea.library) {
                LibraryView()
                    .miniPlayer(model: model) { selection = .listen }
            }

            Tab("Play History", systemImage: "clock.arrow.circlepath", value: AppArea.history) {
                HistoryView()
                    .miniPlayer(model: model) { selection = .listen }
            }

            Tab("Discover", systemImage: "magnifyingglass", value: AppArea.discover) {
                DiscoverTabView()
                    .miniPlayer(model: model) { selection = .listen }
            }

            Tab("System", systemImage: "gearshape.fill", value: AppArea.system) {
                SystemView()
                    .miniPlayer(model: model) { selection = .listen }
            }
        }
        .tabViewStyle(.sidebarAdaptable)
    }
}
