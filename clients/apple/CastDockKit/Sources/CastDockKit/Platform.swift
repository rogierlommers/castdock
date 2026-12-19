import SwiftUI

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
