import SwiftUI
import UniformTypeIdentifiers

#if canImport(UIKit)
import UIKit
typealias PlatformImage = UIImage
typealias PlatformFont = UIFont
typealias PlatformColor = UIColor
#elseif canImport(AppKit)
import AppKit
typealias PlatformImage = NSImage
typealias PlatformFont = NSFont
typealias PlatformColor = NSColor
#endif

// The shared screens are written once for iOS and macOS. Everything that differs between UIKit
// and AppKit goes through this file, so the views themselves need no `#if os(...)`.

extension PlatformColor {
    static var primaryText: PlatformColor {
        #if canImport(UIKit)
        .label
        #else
        .labelColor
        #endif
    }

    static var linkText: PlatformColor {
        #if canImport(UIKit)
        .link
        #else
        .linkColor
        #endif
    }
}

extension Color {
    /// The fill behind small controls such as the action bar and count badges.
    static var tertiaryFill: Color {
        #if canImport(UIKit)
        Color(.tertiarySystemFill)
        #else
        Color(nsColor: .quaternaryLabelColor)
        #endif
    }

    /// A fixed secondary text color for places where `.secondary` would dim twice.
    static var secondaryText: Color {
        #if canImport(UIKit)
        Color(.secondaryLabel)
        #else
        Color(nsColor: .secondaryLabelColor)
        #endif
    }

    /// The background of a row in a grouped list.
    static var groupedRowBackground: Color {
        #if canImport(UIKit)
        Color(.secondarySystemGroupedBackground)
        #else
        Color(nsColor: .controlBackgroundColor)
        #endif
    }
}

extension ToolbarItemPlacement {
    /// The trailing end of the navigation bar on iOS; the window toolbar's primary actions on macOS.
    static var trailingAction: ToolbarItemPlacement {
        #if os(iOS)
        .topBarTrailing
        #else
        .primaryAction
        #endif
    }
}

extension View {
    /// A compact navigation title on iOS. macOS shows titles in the window toolbar already.
    func inlineNavigationTitle() -> some View {
        #if os(iOS)
        navigationBarTitleDisplayMode(.inline)
        #else
        self
        #endif
    }

    /// A text field for addresses and account names: no capitalization or autocorrection.
    func literalTextEntry(isURL: Bool = false) -> some View {
        #if os(iOS)
        textInputAutocapitalization(.never)
            .keyboardType(isURL ? .URL : .default)
            .autocorrectionDisabled()
        #else
        autocorrectionDisabled()
        #endif
    }

    /// A search field that is always visible: under the navigation bar on iOS, in the toolbar on macOS.
    func persistentSearch(text: Binding<String>, prompt: String) -> some View {
        #if os(iOS)
        searchable(text: text, placement: .navigationBarDrawer(displayMode: .always), prompt: prompt)
        #else
        searchable(text: text, prompt: prompt)
        #endif
    }

    /// Covers the whole screen on iOS. A macOS window has no full-screen cover, so it gets a large sheet.
    func immersiveCover<Content: View>(
        isPresented: Binding<Bool>,
        @ViewBuilder content: @escaping () -> Content
    ) -> some View {
        #if os(iOS)
        fullScreenCover(isPresented: isPresented, content: content)
        #else
        sheet(isPresented: isPresented) {
            content().frame(minWidth: 520, idealWidth: 640, minHeight: 520, idealHeight: 640)
        }
        #endif
    }

    func hiddenStatusBar() -> some View {
        #if os(iOS)
        statusBarHidden()
        #else
        self
        #endif
    }

    /// Sheets size themselves to their content on macOS; lists and scroll views then collapse
    /// unless the sheet states a size. iOS uses detents and ignores this.
    func sheetSize(width: CGFloat = 520, height: CGFloat = 560) -> some View {
        #if os(macOS)
        frame(minWidth: width, idealWidth: width, minHeight: height, idealHeight: height)
        #else
        self
        #endif
    }

    /// iOS lists reorder in edit mode, entered with this button. macOS lists reorder by dragging.
    func reorderEditButton(isShown: Bool) -> some View {
        #if os(iOS)
        toolbar {
            if isShown {
                ToolbarItem(placement: .topBarTrailing) { EditButton() }
            }
        }
        #else
        self
        #endif
    }

    /// The system share sheet on iOS, the sharing-service menu on macOS.
    func shareSheet(_ request: Binding<ShareRequest?>) -> some View {
        #if os(iOS)
        sheet(item: request) { request in
            ActivityView(items: request.items)
                .presentationDetents([.medium, .large])
                .ignoresSafeArea()
        }
        #else
        background(SharingServicePicker(request: request))
        #endif
    }
}

/// Items to hand to the system share UI. Not `Sendable`: it stays on the main actor.
struct ShareRequest: Identifiable {
    let id = UUID()
    let items: [Any]
}

@MainActor
enum FileExport {
    /// Hands a file the app produced to the user. A Mac saves it where the user chooses, and nil
    /// comes back (also when they cancel); iOS gets a temporary file to pass to the share sheet.
    static func deliver(_ contents: Data, filename: String, type: UTType) async throws -> ShareRequest? {
        #if os(macOS)
        let panel = NSSavePanel()
        panel.nameFieldStringValue = filename
        panel.allowedContentTypes = [type]
        guard await panel.begin() == .OK, let url = panel.url else { return nil }
        try contents.write(to: url, options: .atomic)
        return nil
        #else
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(filename)
        try contents.write(to: url, options: .atomic)
        return ShareRequest(items: [url])
        #endif
    }
}

@MainActor
enum Feedback {
    /// A success or failure haptic on iPhone; Macs have no equivalent for these actions.
    static func notify(success: Bool) {
        #if os(iOS)
        UINotificationFeedbackGenerator().notificationOccurred(success ? .success : .error)
        #endif
    }
}

@MainActor
enum Pasteboard {
    static func copy(_ string: String) {
        #if os(iOS)
        UIPasteboard.general.string = string
        #else
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(string, forType: .string)
        #endif
    }
}

#if os(iOS)
struct ActivityView: UIViewControllerRepresentable {
    let items: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
#else
/// Shows `NSSharingServicePicker` next to the view it is attached to whenever a request is set.
private struct SharingServicePicker: NSViewRepresentable {
    @Binding var request: ShareRequest?

    func makeNSView(context: Context) -> NSView { NSView() }

    func updateNSView(_ view: NSView, context: Context) {
        guard let request, context.coordinator.shownRequestID != request.id else { return }
        context.coordinator.shownRequestID = request.id
        // Presenting during a view update is not allowed; show on the next main-actor turn.
        Task { @MainActor in
            NSSharingServicePicker(items: request.items).show(relativeTo: .zero, of: view, preferredEdge: .minY)
            self.request = nil
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator {
        var shownRequestID: UUID?
    }
}
#endif

extension ShowNotesShareItem {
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

/// Shows attributed text with selectable text and web links that open in the browser.
#if canImport(UIKit)
struct RichTextView: UIViewRepresentable {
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
struct RichTextView: NSViewRepresentable {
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
