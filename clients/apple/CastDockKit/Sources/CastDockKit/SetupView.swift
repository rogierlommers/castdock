import SwiftUI

public struct SetupView: View {
    @EnvironmentObject private var model: AppModel
    @State private var serverURL = ""
    @State private var username = ""
    @State private var password = ""

    public init() {}

    public var body: some View {
        NavigationStack {
            Form {
                Section("CastDock server") {
                    TextField("Server address", text: $serverURL, prompt: Text(verbatim: "http://castdock.local:8080"))
                        .literalTextEntry(isURL: true)
                    Text("Use HTTPS whenever the server is reachable outside a trusted private network.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Section("Optional login") {
                    TextField("Username", text: $username)
                        .literalTextEntry()
                    SecureField("Password", text: $password)
                }
                if let error = model.errorMessage {
                    Section { Text(error).foregroundStyle(.red) }
                }
                Section {
                    Button {
                        Task { await model.connect(serverURL: serverURL, username: username, password: password) }
                    } label: {
                        if model.isLoading { ProgressView().frame(maxWidth: .infinity) }
                        else { Text("Connect").frame(maxWidth: .infinity) }
                    }
                    .disabled(serverURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.isLoading)
                }
            }
            .formStyle(.grouped)
            .navigationTitle("Connect to CastDock")
        }
    }
}
