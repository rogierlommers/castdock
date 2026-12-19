import CarPlay
import CastDockKit
import UIKit

@MainActor
final class CastDockAppDelegate: NSObject, UIApplicationDelegate {
    // The phone and a CarPlay-only launch must share one player and library.
    static let sharedModel = AppModel()
}

@MainActor
final class CarPlaySceneDelegate: NSObject, CPTemplateApplicationSceneDelegate {
    private var controller: CarPlayController?
    private var connectionTask: Task<Void, Never>?

    func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didConnect interfaceController: CPInterfaceController
    ) {
        connectionTask?.cancel()
        controller?.disconnect()
        let controller = CarPlayController(
            model: CastDockAppDelegate.sharedModel,
            presenter: CarPlayPresenter(interfaceController: interfaceController)
        )
        self.controller = controller
        connectionTask = Task { await controller.connect() }
    }

    func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didDisconnectInterfaceController interfaceController: CPInterfaceController
    ) {
        connectionTask?.cancel()
        connectionTask = nil
        controller?.disconnect()
        controller = nil
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        controller?.requestRefresh()
    }
}
