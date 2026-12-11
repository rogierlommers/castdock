import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// OPML import and export, mirroring the web client's Import/export section. Imports run as
/// server-owned background work; this view only uploads the file and polls the shared progress.
struct ImportExportView: View {
    @EnvironmentObject private var model: AppModel
    @AppStorage("castdock.dismissedImportId") private var dismissedImportID = ""

    @State private var job: OPMLImport?
    @State private var isUploading = false
    @State private var isExporting = false
    @State private var message: String?
    @State private var showsImporter = false
    @State private var exportedFile: ExportedFile?
    @State private var pollGeneration = 0

    private static let maximumUploadBytes = 50 * 1024 * 1024
    private static let opmlType = UTType(filenameExtension: "opml", conformingTo: .xml) ?? .xml

    private var importRunning: Bool { job?.state == .running }

    var body: some View {
        List {
            Section {
                Text("Podcast apps use OPML files to move subscriptions between each other.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }

            Section {
                Text("Choose an OPML file exported from your previous podcast app. Podcasts you already follow are skipped.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                Button {
                    showsImporter = true
                } label: {
                    Label(
                        isUploading ? "Uploading…" : importRunning ? "Import in Progress…" : "Choose OPML File…",
                        systemImage: "square.and.arrow.down"
                    )
                }
                .disabled(isUploading || importRunning)
                if let message {
                    Label(message, systemImage: "exclamationmark.triangle")
                        .font(.callout)
                        .foregroundStyle(.red)
                }
                if let job, job.state == .running || job.id != dismissedImportID {
                    ImportProgressView(job: job) { dismissedImportID = job.id }
                }
            } header: {
                Text("Import from another app")
            }

            Section {
                Text("Download every subscription as an OPML file to keep as a backup or open in another app.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                Button {
                    Task { await export() }
                } label: {
                    HStack {
                        Label(isExporting ? "Preparing…" : "Export OPML…", systemImage: "square.and.arrow.up")
                        if isExporting {
                            Spacer()
                            ProgressView()
                        }
                    }
                }
                .disabled(isExporting)
            } header: {
                Text("Back up your subscriptions")
            }
        }
        .navigationTitle("Import/Export")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: pollGeneration) { await pollImport() }
        .fileImporter(isPresented: $showsImporter, allowedContentTypes: [Self.opmlType, .xml]) { result in
            switch result {
            case .success(let url): Task { await upload(url) }
            case .failure(let error): message = error.localizedDescription
            }
        }
        .sheet(item: $exportedFile) { file in
            ActivityView(items: [file.url])
                .presentationDetents([.medium, .large])
                .ignoresSafeArea()
        }
    }

    private func pollImport() async {
        while !Task.isCancelled {
            do {
                let latest = try await model.withClient { try await $0.importStatus() }
                let wasRunning = job?.state == .running
                job = latest
                if wasRunning && latest?.state != .running {
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                    await model.refresh()
                }
            } catch is CancellationError {
                return
            } catch {
                message = error.localizedDescription
                return
            }
            guard job?.state == .running else { return }
            try? await Task.sleep(for: .seconds(1))
        }
    }

    private func upload(_ url: URL) async {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        isUploading = true
        message = nil
        defer { isUploading = false }
        do {
            let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
            guard size <= Self.maximumUploadBytes else {
                message = "That file is too large to be an OPML subscription list."
                return
            }
            let contents = try Data(contentsOf: url)
            let accepted = try await model.withClient { try await $0.importOPML(contents, filename: url.lastPathComponent) }
            job = accepted
            pollGeneration += 1
        } catch {
            message = error.localizedDescription
        }
    }

    private func export() async {
        isExporting = true
        message = nil
        defer { isExporting = false }
        do {
            let contents = try await model.withClient { try await $0.exportOPML() }
            let date = Date().formatted(.iso8601.year().month().day())
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("castdock-subscriptions-\(date).opml")
            try contents.write(to: url, options: .atomic)
            exportedFile = ExportedFile(url: url)
        } catch {
            message = error.localizedDescription
        }
    }
}

private struct ExportedFile: Identifiable {
    let url: URL
    var id: URL { url }
}

private struct ImportProgressView: View {
    let job: OPMLImport
    let dismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if job.state == .running {
                HStack {
                    Text("Importing subscriptions").font(.headline)
                    Spacer()
                    Text("\(job.processed) of \(job.total)")
                        .font(.callout.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                ProgressView(value: Double(job.processed), total: Double(max(job.total, 1)))
                    .accessibilityLabel("OPML import progress")
                Text("You can keep using CastDock. New podcasts appear in Library as they’re fetched.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                Label(
                    job.state == .canceled ? "Import stopped before it finished" : "Import finished",
                    systemImage: job.state == .canceled ? "pause.circle" : "checkmark.circle.fill"
                )
                .font(.headline)
                .foregroundStyle(job.state == .canceled ? Color.orange : Color.green)
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(job.imported) new \(job.imported == 1 ? "subscription" : "subscriptions")" + (job.imported > 0 ? " (\(job.refreshed) loaded)" : ""))
                    Text("\(job.skipped) already in your library")
                    if job.failed > 0 { Text("\(job.failed) failed").foregroundStyle(.red) }
                    if job.canceled > 0 { Text("\(job.canceled) not fetched yet; they load on the next scheduled refresh") }
                }
                .font(.callout)
                if !job.failures.isEmpty {
                    DisclosureGroup("Show failed feeds") {
                        ForEach(job.failures, id: \.self) { failure in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(failure.url).font(.caption).textSelection(.enabled)
                                Text(failure.message).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        if job.failuresOmitted > 0 {
                            Text("…and \(job.failuresOmitted) more.").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .font(.callout)
                }
                Button("Dismiss", action: dismiss)
                    .buttonStyle(.bordered)
            }
        }
        .padding(.vertical, 4)
    }
}

struct ActivityView: UIViewControllerRepresentable {
    let items: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
