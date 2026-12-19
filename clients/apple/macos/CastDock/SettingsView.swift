import CastDockKit
import SwiftUI

/// The Settings window (⌘,): which server the app is connected to, and a way to leave it.
struct SettingsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var confirmsDisconnect = false

    var body: some View {
        Form {
            if let configuration = model.configuration {
                Section("CastDock server") {
                    LabeledContent("Address", value: configuration.displayHostname)
                    LabeledContent("Last synced") {
                        if let lastSyncAt = model.lastSyncAt {
                            Text(lastSyncAt, format: .relative(presentation: .named))
                        } else {
                            Text("Not synced yet")
                        }
                    }
                    if let error = model.lastSyncError {
                        Text(error).foregroundStyle(.red)
                    }
                }
                Section {
                    Button("Disconnect…", role: .destructive) { confirmsDisconnect = true }
                    Text("Disconnecting removes the saved server address, login and downloaded episodes from this Mac. Nothing changes on the server.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
            } else {
                Section {
                    Text("Not connected. Enter your server's address in the main window.")
                        .foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
        .frame(width: 460)
        .fixedSize(horizontal: false, vertical: true)
        .confirmationDialog("Disconnect from this server?", isPresented: $confirmsDisconnect) {
            Button("Disconnect", role: .destructive) { Task { await model.disconnect() } }
            Button("Cancel", role: .cancel) {}
        }
    }
}
