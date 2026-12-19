import CastDockKit
import SwiftUI

enum AppTab: String {
    case listen
    case library
    case history
    case discover
    case system
}

/// The five areas of the web client — Listen, Library, Play History, Discover and System — as an always
/// visible tab bar. Outside Listen, a mini player keeps playback in reach and leads back to it.
struct RootTabView: View {
    @EnvironmentObject private var model: AppModel
    @SceneStorage("selectedTab") private var selection: AppTab = .listen

    var body: some View {
        TabView(selection: $selection) {
            HomeView()
                .tabItem { Label("Listen", systemImage: "headphones") }
                .tag(AppTab.listen)
                .badge(model.inbox.count)

            LibraryView()
                .miniPlayer(model: model) { selection = .listen }
                .tabItem { Label("Library", systemImage: "square.stack.fill") }
                .tag(AppTab.library)

            HistoryView()
                .miniPlayer(model: model) { selection = .listen }
                .tabItem { Label("Play History", systemImage: "clock.arrow.circlepath") }
                .tag(AppTab.history)

            DiscoverTabView()
                .miniPlayer(model: model) { selection = .listen }
                .tabItem { Label("Discover", systemImage: "magnifyingglass") }
                .tag(AppTab.discover)

            SystemView()
                .miniPlayer(model: model) { selection = .listen }
                .tabItem { Label("System", systemImage: "gearshape.fill") }
                .tag(AppTab.system)
        }
    }
}
