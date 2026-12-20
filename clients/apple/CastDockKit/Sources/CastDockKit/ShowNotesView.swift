import SwiftUI

/// Show notes presented as a resizable sheet. Keeping the rich-text view out of `List` rows avoids
/// animated layout of dynamically sized UIKit or AppKit content (see docs/solutions/ui-bugs).
struct ShowNotesSheet: View {
    let episode: Episode
    let artworkURL: URL?
    var openSubscription: (() -> Void)?

    @Environment(\.dismiss) private var dismiss
    @State private var share: ShareRequest?
    @State private var showsArtwork = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    HStack(alignment: .top, spacing: 12) {
                        Button { showsArtwork = true } label: {
                            ArtworkView(url: artworkURL, size: 64)
                        }
                        .buttonStyle(.borderless)
                        .disabled(artworkURL == nil)
                        .accessibilityLabel("Show artwork full screen")
                        VStack(alignment: .leading, spacing: 4) {
                            Text(episode.title)
                                .font(.headline)
                                .fixedSize(horizontal: false, vertical: true)
                            Text(episode.podcastTitle)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                            if let metadata = episode.metadataText {
                                Text(metadata)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }

                    if let openSubscription {
                        Button {
                            openSubscription()
                        } label: {
                            Label("All episodes of \(episode.podcastTitle)", systemImage: "square.stack")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)
                    }

                    Divider()

                    ShowNotesContent(episode: episode)
                }
                .padding()
            }
            .navigationTitle("Show Notes")
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Share") { share = ShareRequest(items: ShowNotesShareItem(episode: episode).shareItems) }
                        .accessibilityHint("Shares the episode's show notes")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .shareSheet($share)
            .immersiveCover(isPresented: $showsArtwork) {
                ArtworkViewer(url: artworkURL, title: episode.title)
            }
        }
        .sheetSize()
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationContentInteraction(.scrolls)
    }
}

/// The share sheet payload: the episode header plus the complete show notes. Rich-text targets
/// (Mail, Notes, Copy) get formatting and live links; everything else gets plain text with each
/// link's address written out, so no link is lost.
final class ShowNotesShareItem: NSObject, Identifiable {
    let subject: String
    let rich: NSAttributedString
    let plain: String

    @MainActor init(episode: Episode) {
        subject = episode.title
        let notes: NSAttributedString
        if let html = episode.descriptionHtml, !html.isEmpty {
            notes = HTMLShowNotesView.render(html)
        } else {
            notes = NSAttributedString(string: episode.description, attributes: [.font: PlatformFont.preferredFont(forTextStyle: .body)])
        }

        var header = [episode.podcastTitle]
        if let metadata = episode.metadataText { header.append(metadata) }
        let headerText = header.joined(separator: " · ")

        let rich = NSMutableAttributedString(string: episode.title + "\n", attributes: [.font: PlatformFont.preferredFont(forTextStyle: .headline)])
        rich.append(NSAttributedString(string: headerText + "\n\n", attributes: [.font: PlatformFont.preferredFont(forTextStyle: .subheadline)]))
        rich.append(notes)
        // Drop the on-screen colour so the recipient's app picks its own (and dark mode does not leak).
        rich.removeAttribute(.foregroundColor, range: NSRange(location: 0, length: rich.length))
        self.rich = rich

        var plainNotes = ""
        notes.enumerateAttributes(in: NSRange(location: 0, length: notes.length)) { attributes, range, _ in
            let text = (notes.string as NSString).substring(with: range)
            plainNotes += text
            let url = (attributes[.link] as? URL) ?? (attributes[.link] as? String).flatMap(URL.init(string:))
            if let url, ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
               text.trimmingCharacters(in: .whitespacesAndNewlines) != url.absoluteString {
                plainNotes += " (\(url.absoluteString))"
            }
        }
        plain = [episode.title, headerText, "", plainNotes.trimmingCharacters(in: .whitespacesAndNewlines)].joined(separator: "\n")
    }
}

struct ShowNotesContent: View {
    let episode: Episode

    var body: some View {
        if let html = episode.descriptionHtml, !html.isEmpty {
            HTMLShowNotesView(html: html)
        } else {
            Text(episode.description.isEmpty ? "No show notes available." : episode.description)
                .font(.callout)
                .foregroundStyle(episode.description.isEmpty ? .secondary : .primary)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// Converts the HTML once, in a task, and only then shows it. HTML import runs WebKit synchronously,
/// so doing it inside `updateUIView` (a layout pass) collapsed the whole sheet to an empty frame.
struct HTMLShowNotesView: View {
    let html: String

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var rendered: (key: String, text: NSAttributedString)?

    private var renderKey: String { "\(dynamicTypeSize)-\(html)" }

    var body: some View {
        Group {
            if let rendered, rendered.key == renderKey {
                RichTextView(text: rendered.text)
            } else {
                ProgressView().frame(maxWidth: .infinity, minHeight: 80)
            }
        }
        .task(id: renderKey) {
            let key = renderKey
            await Task.yield()
            rendered = (key, Self.render(html))
        }
    }

    static func render(_ html: String) -> NSAttributedString {
        // Stored notes were sanitized by the server; they are sanitized again here because the
        // HTML importer below runs WebKit, which would fetch images, frames and style sheets.
        let showNotes = ShowNotesHTML.sanitized(html)
        let fontSize = PlatformFont.preferredFont(forTextStyle: .callout).pointSize
        let document = """
        <style>
        body { font-family: -apple-system; font-size: \(fontSize)px; line-height: 1.35; }
        ul, ol { padding-left: 1.4em; }
        </style>
        \(showNotes)
        """
        guard let attributed = try? NSMutableAttributedString(
            data: Data(document.utf8),
            options: [
                .documentType: NSAttributedString.DocumentType.html,
                .characterEncoding: String.Encoding.utf8.rawValue,
            ],
            documentAttributes: nil
        ) else {
            return NSAttributedString(string: showNotes, attributes: [
                .font: PlatformFont.preferredFont(forTextStyle: .callout),
                .foregroundColor: PlatformColor.primaryText,
            ])
        }
        let fullRange = NSRange(location: 0, length: attributed.length)
        attributed.addAttribute(.foregroundColor, value: PlatformColor.primaryText, range: fullRange)
        attributed.removeAttribute(.underlineStyle, range: fullRange)
        return attributed
    }
}
