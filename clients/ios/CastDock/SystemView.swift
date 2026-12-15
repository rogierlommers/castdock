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
    @StateObject private var networkEvents = NetworkEventFeed()
    @State private var networkEventStreamAttempt = 0
    @State private var trafficReload = 0
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        NavigationStack {
            List {
                connectionSection
                if let system {
                    statisticsSection(system.statistics)
                    TrafficSection(reloadToken: trafficReload)
                    StatisticsDetailSections(statistics: system.statistics, server: system.server)
                    runtimeSection(system)
                    configurationSection(system.configuration)
                } else if let loadError {
                    Section("Server") {
                        Label(loadError, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                        Button("Try again") { Task { await loadSystem() } }
                    }
                } else {
                    Section("Server") { LoadingRow() }
                }
                cacheSection
                if system != nil { networkEventsSection }
                Section {} footer: {
                    Text(appVersion).frame(maxWidth: .infinity)
                }
            }
            .navigationTitle("System")
            // Streams only while System is on screen and the app is active, like the web page.
            .task(id: NetworkEventStreamKey(active: scenePhase == .active, attempt: networkEventStreamAttempt)) {
                guard scenePhase == .active else { return }
                await networkEvents.run { model.networkEventSnapshots() }
            }
            .refreshable {
                if networkEvents.connection == .disconnected { networkEventStreamAttempt += 1 }
                trafficReload += 1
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
        Section("Statistics") {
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

    private var networkEventsSection: some View {
        Section {
            if networkEvents.rows.isEmpty {
                CompactEmptyRow(systemImage: "network", text: "No client network events recorded since startup.")
            } else {
                ForEach(networkEvents.rows) { row in
                    let isNew = networkEvents.freshIDs.contains(row.id)
                    NetworkEventRow(event: row.event, isNew: isNew)
                        .listRowBackground(NetworkEventRowBackground(isNew: isNew))
                }
                .animation(reduceMotion ? nil : .easeOut(duration: 0.32), value: networkEvents.rows.map(\.id))
            }
        } header: {
            HStack {
                Text("Last network events")
                Spacer()
                NetworkEventConnectionBadge(connection: networkEvents.connection)
            }
        } footer: {
            Text("Most recent client requests, newest first. Events are cleared when CastDock restarts.")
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
            Text("Artwork is cached for active episodes. Up Next audio downloads over Wi-Fi or cellular and is removed when its episode is archived.")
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
            let loaded = try await model.withClient { try await $0.system() }
            system = loaded
            networkEvents.seed(loaded.networkEvents)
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

private struct NetworkEventStreamKey: Hashable {
    let active: Bool
    let attempt: Int
}

/// One event, laid out like the web page on a narrow screen: what happened and which client on
/// the first line; when, the request and its status on the second.
private struct NetworkEventRow: View {
    let event: SystemInfo.NetworkEvent
    let isNew: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Text(event.description.isEmpty ? "Client request" : event.description)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                if isNew { NewEventBadge() }
                Spacer(minLength: 6)
                NetworkClientBadge(client: event.client)
            }
            HStack(spacing: 4) {
                if let date = APIDate.parse(event.occurredAt) {
                    Text(date, format: .relative(presentation: .named))
                        .fixedSize()
                    Text("·")
                }
                Text("\(event.method) \(event.path)")
                    .font(.caption.monospaced())
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 6)
                Text("\(event.status)")
                    .monospacedDigit()
                    .fontWeight(isError ? .bold : .regular)
                    .foregroundStyle(isError ? Color.red : Color.secondary)
                    .accessibilityLabel("HTTP \(event.status)")
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
        .padding(.vertical, 1)
        .accessibilityElement(children: .combine)
    }

    private var isError: Bool { event.status >= 400 }
}

/// The client that made a request, in that client's colour: blue for Web and purple for iOS, as on
/// the web System page. Other or future clients are neutral.
private struct NetworkClientBadge: View {
    let client: String

    var body: some View {
        Text(label)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(color.opacity(0.18), in: Capsule())
    }

    private var label: String {
        switch client.lowercased() {
        case "ios": "iOS"
        case "web": "Web"
        case "": "Unknown"
        default: client.capitalized
        }
    }

    private var color: Color {
        switch client.lowercased() {
        case "ios": .purple
        case "web": .blue
        default: .secondary
        }
    }
}

/// The highlight for a newly arrived event: an orange tint and a leading bar that appear at once
/// and fade out when the highlight ends, as on the web page.
private struct NetworkEventRowBackground: View {
    let isNew: Bool

    var body: some View {
        ZStack(alignment: .leading) {
            Color(.secondarySystemGroupedBackground)
            Color.orange.opacity(isNew ? 0.18 : 0)
            Rectangle().fill(Color.orange).frame(width: 3).opacity(isNew ? 1 : 0)
        }
        .animation(isNew ? nil : .easeOut(duration: 1.2), value: isNew)
    }
}

private struct NewEventBadge: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dimmed = false

    var body: some View {
        Text("NEW")
            .font(.system(size: 10, weight: .heavy))
            .kerning(0.4)
            .foregroundStyle(.white)
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .background(Color.orange, in: Capsule())
            .opacity(dimmed ? 0.45 : 1)
            .accessibilityLabel("New")
            .task {
                guard !reduceMotion else { return }
                for _ in 0..<2 {
                    withAnimation(.easeInOut(duration: 0.5)) { dimmed = true }
                    try? await Task.sleep(for: .milliseconds(500))
                    withAnimation(.easeInOut(duration: 0.5)) { dimmed = false }
                    try? await Task.sleep(for: .milliseconds(500))
                }
            }
    }
}

private struct NetworkEventConnectionBadge: View {
    let connection: NetworkEventFeed.Connection

    var body: some View {
        Text(label)
            .font(.caption.weight(.bold))
            .textCase(nil)
            .foregroundStyle(connection == .live ? Color.orange : Color.secondary)
            .padding(.horizontal, 10)
            .padding(.vertical, 3)
            .background(Color.secondary.opacity(0.15), in: Capsule())
            .accessibilityLabel("Network events: \(label)")
    }

    private var label: String {
        switch connection {
        case .connecting: "Connecting"
        case .live: "Live"
        case .disconnected: "Disconnected"
        }
    }
}

/// Live network events for the System page: the server's snapshots, with keys that stay stable as
/// newer events are prepended and a timed highlight for events that arrive while it is shown.
@MainActor
final class NetworkEventFeed: ObservableObject {
    enum Connection: Equatable { case connecting, live, disconnected }

    struct Row: Identifiable, Equatable {
        let id: String
        let event: SystemInfo.NetworkEvent
    }

    @Published private(set) var rows: [Row] = []
    @Published private(set) var connection: Connection = .connecting
    @Published private(set) var freshIDs: Set<String> = []

    private let highlightDuration: Duration
    private let retryDelays: [Duration]
    private var seen: Set<String>?
    private var receivedStreamSnapshot = false
    private var expiries: [String: ContinuousClock.Instant] = [:]
    private var expiryTask: Task<Void, Never>?

    init(
        highlightDuration: Duration = .seconds(4),
        retryDelays: [Duration] = [.seconds(1), .seconds(2), .seconds(4), .seconds(8), .seconds(16)]
    ) {
        self.highlightDuration = highlightDuration
        self.retryDelays = retryDelays
    }

    /// Shows the snapshot from `GET /api/system` until the live stream delivers its own.
    func seed(_ events: [SystemInfo.NetworkEvent]) {
        guard !receivedStreamSnapshot else { return }
        apply(events)
    }

    /// Follows the live stream until cancelled, reconnecting with backoff after failures.
    func run(_ open: () -> AsyncThrowingStream<[SystemInfo.NetworkEvent], Error>) async {
        var retries = 0
        while !Task.isCancelled {
            connection = .connecting
            do {
                for try await snapshot in open() {
                    retries = 0
                    receivedStreamSnapshot = true
                    connection = .live
                    apply(snapshot)
                }
            } catch {}
            guard !Task.isCancelled else { return }
            connection = .disconnected
            guard retries < retryDelays.count else { return }
            try? await Task.sleep(for: retryDelays[retries])
            retries += 1
        }
    }

    private func apply(_ events: [SystemInfo.NetworkEvent]) {
        let newestFirst = events.enumerated().sorted { left, right in
            let leftDate = APIDate.parse(left.element.occurredAt) ?? .distantPast
            let rightDate = APIDate.parse(right.element.occurredAt) ?? .distantPast
            return leftDate == rightDate ? left.offset < right.offset : leftDate > rightDate
        }.map(\.element)
        rows = Self.withStableIDs(newestFirst)

        let ids = rows.map(\.id)
        defer { seen = Set(ids) }
        // The first snapshot is the baseline: opening System highlights nothing.
        guard let previous = seen else { return }
        let added = ids.filter { !previous.contains($0) }
        guard !added.isEmpty else { return }
        let expiresAt = ContinuousClock.now + highlightDuration
        for id in added { expiries[id] = expiresAt }
        freshIDs = Set(expiries.keys)
        scheduleExpiry()
    }

    private func scheduleExpiry() {
        expiryTask?.cancel()
        guard let next = expiries.values.min() else { return }
        expiryTask = Task { [weak self] in
            try? await Task.sleep(until: next, clock: .continuous)
            guard !Task.isCancelled, let self else { return }
            let now = ContinuousClock.now
            self.expiries = self.expiries.filter { $0.value > now }
            self.freshIDs = Set(self.expiries.keys)
            self.scheduleExpiry()
        }
    }

    /// Identical events are numbered from the oldest, so prepending newer events never renumbers them.
    nonisolated static func withStableIDs(_ events: [SystemInfo.NetworkEvent]) -> [Row] {
        var occurrences: [String: Int] = [:]
        var rows: [Row] = []
        rows.reserveCapacity(events.count)
        for event in events.reversed() {
            let base = "\(event.occurredAt)|\(event.client)|\(event.method)|\(event.path)|\(event.status)"
            let occurrence = occurrences[base, default: 0]
            occurrences[base] = occurrence + 1
            rows.append(Row(id: "\(base)|\(occurrence)", event: event))
        }
        return rows.reversed()
    }
}
