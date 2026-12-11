import SwiftUI
import UIKit

/// System combines this device's connection, sync and offline cache with the server's read-only
/// runtime diagnostics, matching the web client's System page. Only the server's explicit
/// configuration allow-list is shown.
struct SystemView: View {
    @EnvironmentObject private var model: AppModel

    @State private var system: SystemInfo?
    @State private var loadError: String?
    @State private var isSyncing = false
    @State private var confirmsDisconnect = false

    var body: some View {
        NavigationStack {
            List {
                connectionSection
                if let system {
                    statisticsSection(system.statistics)
                    runtimeSection(system)
                    configurationSection(system.configuration)
                    networkEventsSection(system.networkEvents)
                } else if let loadError {
                    Section("Server") {
                        Label(loadError, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                        Button("Try again") { Task { await loadSystem() } }
                    }
                } else {
                    Section("Server") { LoadingRow() }
                }
                cacheSection
            }
            .navigationTitle("System")
            .refreshable {
                await loadSystem()
                await model.refreshCachedFiles()
            }
            .onAppear {
                Task {
                    await loadSystem()
                    await model.refreshCachedFiles()
                }
            }
            .confirmationDialog("Disconnect from this server?", isPresented: $confirmsDisconnect, titleVisibility: .visible) {
                Button("Disconnect", role: .destructive) { Task { await model.disconnect() } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Playback stops, cached audio and artwork are removed, and you’ll need to sign in again.")
            }
        }
    }

    // MARK: This device

    private var connectionSection: some View {
        Section {
            LabeledContent("Server", value: model.configuration?.displayHostname ?? "Not connected")
            LabeledContent("Last sync") {
                if let error = model.lastSyncError {
                    Text(error).foregroundStyle(.red).multilineTextAlignment(.trailing)
                } else if let date = model.lastSyncAt {
                    Text(date, format: .relative(presentation: .named))
                } else {
                    Text("Not synced yet")
                }
            }
            Button {
                Task {
                    isSyncing = true
                    let succeeded = await model.syncNow()
                    isSyncing = false
                    UINotificationFeedbackGenerator().notificationOccurred(succeeded ? .success : .error)
                }
            } label: {
                HStack {
                    Label("Sync Now", systemImage: "arrow.triangle.2.circlepath")
                    if isSyncing {
                        Spacer()
                        ProgressView()
                    }
                }
            }
            .disabled(isSyncing)
            Button("Disconnect", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                confirmsDisconnect = true
            }
        } header: {
            Text("This device")
        }
    }

    // MARK: Server

    private func statisticsSection(_ statistics: SystemInfo.Statistics) -> some View {
        Section("Library statistics") {
            // Rows of 2, 3 and 2 keep the seven tiles balanced instead of leaving one orphaned.
            VStack(spacing: 10) {
                HStack(spacing: 10) {
                    StatisticTile(value: statistics.feedCount, label: "Subscriptions", systemImage: "square.stack", color: .orange)
                    StatisticTile(value: statistics.episodeCount, label: "Episodes", systemImage: "waveform", color: .purple)
                }
                HStack(spacing: 10) {
                    StatisticTile(value: statistics.inboxCount, label: "Inbox", systemImage: "tray", color: .blue)
                    StatisticTile(value: statistics.queuedCount, label: "Up Next", systemImage: "text.line.first.and.arrowtriangle.forward", color: .indigo)
                    StatisticTile(value: statistics.inProgressCount, label: "In progress", systemImage: "play.circle", color: .teal)
                }
                HStack(spacing: 10) {
                    StatisticTile(value: statistics.archivedCount, label: "Archived", systemImage: "archivebox", color: .brown)
                    StatisticTile(value: statistics.completedCount, label: "Completed", systemImage: "checkmark.circle", color: .green)
                }
            }
            .padding(.vertical, 6)
        }
    }

    private func runtimeSection(_ system: SystemInfo) -> some View {
        Section("Server") {
            LabeledContent("CastDock version", value: system.runtime.applicationVersion)
            LabeledContent("Go version", value: system.runtime.goVersion)
            LabeledContent("Started", value: APIDate.parse(system.runtime.startedAt)?.formatted(date: .abbreviated, time: .shortened) ?? "Unknown")
            LabeledContent("Uptime", value: system.runtime.uptime)
            LabeledContent("Database size", value: formatBytes(system.statistics.databaseBytes))
            LabeledContent(
                "Latest feed scan",
                value: APIDate.parse(system.statistics.latestFeedScan)?.formatted(.relative(presentation: .named)) ?? "Never"
            )
        }
    }

    private func configurationSection(_ configuration: SystemInfo.Configuration) -> some View {
        Section {
            DisclosureGroup("Effective configuration") {
                LabeledContent("Listen address", value: configuration.listenAddress)
                LabeledContent("Database path", value: configuration.databasePath)
                LabeledContent("Refresh interval", value: configuration.refreshInterval)
                LabeledContent("Refresh concurrency", value: configuration.refreshConcurrency.formatted())
                LabeledContent("Feed HTTP timeout", value: configuration.httpTimeout)
                LabeledContent("Maximum feed size", value: formatBytes(configuration.maxFeedBytes))
                LabeledContent("Maximum OPML size", value: formatBytes(configuration.maxOPMLBytes))
                LabeledContent("Maximum OPML feeds", value: configuration.maxOPMLFeeds.formatted())
                LabeledContent("Allow private feeds", value: yesNo(configuration.allowPrivateFeeds))
                LabeledContent("Log level", value: configuration.logLevel)
                LabeledContent("Access log enabled", value: yesNo(configuration.accessLogEnabled))
                LabeledContent("Authentication enabled", value: yesNo(configuration.authenticationEnabled))
                LabeledContent("Session lifetime", value: configuration.sessionTTL)
            }
        } footer: {
            Text("Read only. Change settings through the server’s environment variables.")
        }
    }

    private func networkEventsSection(_ events: [SystemInfo.NetworkEvent]) -> some View {
        Section {
            if events.isEmpty {
                CompactEmptyRow(systemImage: "network", text: "No requests since the server started")
            } else {
                DisclosureGroup("Last network events · \(events.count)") {
                    ForEach(Array(events.enumerated()), id: \.offset) { _, event in
                        NetworkEventRow(event: event)
                    }
                }
            }
        } footer: {
            Text("Most recent client requests, newest first. Cleared when CastDock restarts.")
        }
    }

    // MARK: Offline cache

    private var cacheSection: some View {
        let audioFiles = model.cachedFiles.filter { $0.kind == .audio }
        let artworkFiles = model.cachedFiles.filter { $0.kind == .artwork }
        let totalBytes = model.cachedFiles.reduce(0) { $0 + $1.byteCount }
        return Section {
            LabeledContent("Files", value: model.cachedFiles.count.formatted())
            LabeledContent("Storage used", value: formatBytes(totalBytes))
            if model.cachedFiles.isEmpty {
                CompactEmptyRow(systemImage: "externaldrive", text: "No cached files")
            } else {
                cachedFileGroup(title: "Audio", files: audioFiles, icon: "waveform")
                cachedFileGroup(title: "Artwork", files: artworkFiles, icon: "photo")
            }
        } header: {
            Text("Offline cache")
        } footer: {
            VStack(spacing: 24) {
                Text("Artwork is cached for active episodes. Up Next audio downloads over Wi-Fi or cellular and is removed when its episode is archived.")
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(appVersion)
            }
        }
    }

    @ViewBuilder
    private func cachedFileGroup(title: String, files: [CachedMediaFile], icon: String) -> some View {
        if !files.isEmpty {
            DisclosureGroup("\(title) · \(files.count)") {
                ForEach(files) { file in
                    HStack(spacing: 12) {
                        Image(systemName: icon)
                            .frame(width: 24)
                            .foregroundStyle(.orange)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(model.title(forCachedEpisodeID: file.episodeID))
                                .lineLimit(2)
                            Text(file.url.lastPathComponent)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 8)
                        Text(formatBytes(file.byteCount))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .monospacedDigit()
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    // MARK: Helpers

    private func loadSystem() async {
        do {
            system = try await model.withClient { try await $0.system() }
            loadError = nil
        } catch is CancellationError {
            return
        } catch {
            loadError = error.localizedDescription
        }
    }

    private var appVersion: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "CastDock for iOS \(version) (\(build))"
    }

    private func formatBytes(_ byteCount: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: byteCount, countStyle: .file)
    }

    private func yesNo(_ value: Bool) -> String { value ? "Yes" : "No" }
}

private struct StatisticTile: View {
    let value: Int
    let label: String
    let systemImage: String
    let color: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Image(systemName: systemImage)
                .font(.callout)
                .foregroundStyle(color)
            Text(value.formatted())
                .font(.title3.weight(.semibold).monospacedDigit())
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            Text(label)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(color.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label): \(value.formatted())")
    }
}

private struct NetworkEventRow: View {
    let event: SystemInfo.NetworkEvent

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Text(event.method)
                    .font(.caption2.weight(.bold).monospaced())
                    .padding(.horizontal, 5)
                    .padding(.vertical, 1)
                    .background(Color.secondary.opacity(0.15), in: RoundedRectangle(cornerRadius: 4))
                Text(event.path)
                    .font(.caption.monospaced())
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 4)
                Text("\(event.status)")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(statusColor)
            }
            HStack(spacing: 4) {
                Text(event.client.isEmpty ? "Unknown client" : event.client)
                if let date = APIDate.parse(event.occurredAt) {
                    Text("·")
                    Text(date, format: .relative(presentation: .named))
                }
            }
            .font(.caption2)
            .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }

    private var statusColor: Color {
        switch event.status {
        case 200..<300: .green
        case 300..<400: .blue
        case 400..<500: .orange
        default: .red
        }
    }
}
