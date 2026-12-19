import SwiftUI
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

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

    /// What to hand to the share UI: iOS asks this object per target, macOS services take rich text.
    var shareItems: [Any] {
        #if os(iOS)
        [self]
        #else
        [rich]
        #endif
    }
}

#if os(iOS)
extension ShowNotesShareItem: UIActivityItemSource {
    private static let richTextActivities: Set<UIActivity.ActivityType> = [
        .mail, .copyToPasteboard, UIActivity.ActivityType("com.apple.mobilenotes.SharingExtension"),
    ]

    func activityViewControllerPlaceholderItem(_ controller: UIActivityViewController) -> Any { plain }

    func activityViewController(_ controller: UIActivityViewController, itemForActivityType activityType: UIActivity.ActivityType?) -> Any? {
        if let activityType, Self.richTextActivities.contains(activityType) { return rich }
        return plain
    }

    func activityViewController(_ controller: UIActivityViewController, subjectForActivityType activityType: UIActivity.ActivityType?) -> String {
        subject
    }
}
#endif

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
        let showNotes = html.replacingOccurrences(
            of: #"<img\b[^>]*>"#,
            with: "",
            options: [.regularExpression, .caseInsensitive]
        )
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

#if canImport(UIKit)
private struct RichTextView: UIViewRepresentable {
    let text: NSAttributedString

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UITextView {
        let textView = UITextView()
        textView.backgroundColor = .clear
        textView.isEditable = false
        textView.isSelectable = true
        textView.isScrollEnabled = false
        textView.textContainerInset = .zero
        textView.textContainer.lineFragmentPadding = 0
        // Colour alone marks links: an underline also spans a list item's leading tab indent.
        textView.linkTextAttributes = [.foregroundColor: UIColor.link]
        textView.delegate = context.coordinator
        textView.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return textView
    }

    func updateUIView(_ textView: UITextView, context: Context) {
        guard context.coordinator.text !== text else { return }
        context.coordinator.text = text
        textView.attributedText = text
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        // Always answer with a concrete size: SwiftUI also asks with no width (ideal size).
        let width = proposal.width.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? 320
        let size = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: ceil(size.height))
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var text: NSAttributedString?

        func textView(
            _ textView: UITextView,
            primaryActionFor textItem: UITextItem,
            defaultAction: UIAction
        ) -> UIAction? {
            guard case .link(let url) = textItem.content else { return defaultAction }
            guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return nil }
            return UIAction { _ in UIApplication.shared.open(url) }
        }
    }
}
#else
private struct RichTextView: NSViewRepresentable {
    let text: NSAttributedString

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> NSTextView {
        // TextKit 1, so the layout manager below can measure the text for a given width.
        let textView = NSTextView(usingTextLayoutManager: false)
        textView.drawsBackground = false
        textView.isEditable = false
        textView.isSelectable = true
        textView.textContainerInset = .zero
        textView.textContainer?.lineFragmentPadding = 0
        textView.textContainer?.widthTracksTextView = true
        textView.isVerticallyResizable = false
        // Colour alone marks links: an underline also spans a list item's leading tab indent.
        textView.linkTextAttributes = [.foregroundColor: PlatformColor.linkText, .cursor: NSCursor.pointingHand]
        textView.delegate = context.coordinator
        textView.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return textView
    }

    func updateNSView(_ textView: NSTextView, context: Context) {
        guard context.coordinator.text !== text else { return }
        context.coordinator.text = text
        textView.textStorage?.setAttributedString(text)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSTextView, context: Context) -> CGSize? {
        // Always answer with a concrete size: SwiftUI also asks with no width (ideal size).
        let width = proposal.width.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? 320
        guard let container = nsView.textContainer, let layoutManager = nsView.layoutManager else { return nil }
        // Measure at the proposed width, then hand the container back: it tracks the view's own
        // width, and a later ideal-size question (no width) must not leave it narrower than the view.
        let laidOutSize = container.containerSize
        container.containerSize = CGSize(width: width, height: .greatestFiniteMagnitude)
        layoutManager.ensureLayout(for: container)
        let height = ceil(layoutManager.usedRect(for: container).height)
        container.containerSize = laidOutSize
        return CGSize(width: width, height: height)
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var text: NSAttributedString?

        func textView(_ textView: NSTextView, clickedOnLink link: Any, at charIndex: Int) -> Bool {
            let url = (link as? URL) ?? (link as? String).flatMap(URL.init(string:))
            // Returning true marks the click handled, so anything but a web link does nothing.
            guard let url, let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return true }
            NSWorkspace.shared.open(url)
            return true
        }
    }
}
#endif
