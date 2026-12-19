import CarPlay
import CastDockKit
import Combine
import os
import UIKit

@MainActor
protocol CarPlayTemplatePresenting: AnyObject {
    func setRoot(_ template: CPTemplate) async throws
    func show(_ template: CPTemplate) async throws
    func showError(_ message: String) async throws
}

@MainActor
final class CarPlayPresenter: CarPlayTemplatePresenting {
    private let interfaceController: CPInterfaceController

    init(interfaceController: CPInterfaceController) {
        self.interfaceController = interfaceController
    }

    func setRoot(_ template: CPTemplate) async throws {
        guard try await interfaceController.setRootTemplate(template, animated: false) else {
            throw PresentationError.failed
        }
    }

    func show(_ template: CPTemplate) async throws {
        if interfaceController.topTemplate === template { return }
        let succeeded: Bool
        if interfaceController.templates.contains(where: { $0 === template }) {
            succeeded = try await interfaceController.pop(to: template, animated: true)
        } else {
            succeeded = try await interfaceController.pushTemplate(template, animated: true)
        }
        guard succeeded else { throw PresentationError.failed }
    }

    func showError(_ message: String) async throws {
        guard interfaceController.presentedTemplate == nil else { return }
        let dismiss = CPAlertAction(title: "OK", style: .default) { [weak self] _ in
            Task { try? await self?.interfaceController.dismissTemplate(animated: true) }
        }
        let alert = CPAlertTemplate(titleVariants: [message], actions: [dismiss])
        guard try await interfaceController.presentTemplate(alert, animated: true) else {
            throw PresentationError.failed
        }
    }

    private enum PresentationError: Error { case failed }
}

@MainActor
final class CarPlayController: NSObject, @preconcurrency CPNowPlayingTemplateObserver {
    enum Collection: CaseIterable {
        case upNext, inbox

        var title: String { self == .upNext ? "Up Next" : "Inbox" }
        var symbol: String { self == .upNext ? "text.line.first.and.arrowtriangle.forward" : "tray" }
        var emptyTitle: String { self == .upNext ? "Nothing queued" : "Inbox zero" }
    }

    let rootTemplate: CPTabBarTemplate
    let upNextTemplate = CPListTemplate(title: "Up Next", sections: [])
    let inboxTemplate = CPListTemplate(title: "Inbox", sections: [])
    private let nowPlayingQueueTemplate = CPListTemplate(title: "Up Next", sections: [])
    private let model: AppModel
    private let presenter: any CarPlayTemplatePresenting
    private let itemLimit: Int
    private var observation: AnyCancellable?
    private var refreshTask: Task<Void, Never>?
    private var selectionTask: Task<Void, Never>?
    private var pages: [Collection: Int] = [:]
    private var lastSnapshot: Snapshot?
    private var isConnected = false
    private var isRefreshing = false
    private let logger = Logger(subsystem: "org.rogierlommers.castdock", category: "carplay")

    init(model: AppModel, presenter: any CarPlayTemplatePresenting, itemLimit: Int = CPListTemplate.maximumItemCount) {
        self.model = model
        self.presenter = presenter
        self.itemLimit = max(2, itemLimit)
        rootTemplate = CPTabBarTemplate(templates: [upNextTemplate, inboxTemplate])
        super.init()
        upNextTemplate.tabTitle = Collection.upNext.title
        upNextTemplate.tabImage = UIImage(systemName: Collection.upNext.symbol)
        inboxTemplate.tabTitle = Collection.inbox.title
        inboxTemplate.tabImage = UIImage(systemName: Collection.inbox.symbol)
    }

    func connect() async {
        isConnected = true
        observation = model.objectWillChange.merge(with: model.player.objectWillChange).sink { [weak self] _ in
            // Published values change after objectWillChange; render on the next actor turn.
            Task { @MainActor [weak self] in
                guard let self, self.isConnected else { return }
                self.updateTemplates()
            }
        }
        CPNowPlayingTemplate.shared.add(self)
        CPNowPlayingTemplate.shared.isUpNextButtonEnabled = true
        CPNowPlayingTemplate.shared.upNextTitle = "Up Next"
        updateTemplates()
        do {
            try await presenter.setRoot(rootTemplate)
            guard !Task.isCancelled, isConnected else { return }
            await refresh()
        } catch {
            logger.error("Could not install the CarPlay root template.")
        }
    }

    func disconnect() {
        isConnected = false
        observation?.cancel()
        observation = nil
        refreshTask?.cancel()
        refreshTask = nil
        selectionTask?.cancel()
        selectionTask = nil
        CPNowPlayingTemplate.shared.remove(self)
        // CarPlay disconnection must not stop the phone's shared audio player.
    }

    func requestRefresh() {
        guard isConnected, refreshTask == nil, !isRefreshing else { return }
        refreshTask = Task { [weak self] in
            guard let self else { return }
            defer { self.refreshTask = nil }
            await self.refresh()
        }
    }

    private func refresh() async {
        guard isConnected, !isRefreshing, model.configuration != nil else { return }
        isRefreshing = true
        defer {
            isRefreshing = false
            if isConnected { updateTemplates() }
        }
        await model.refresh()
    }

    func updateTemplates() {
        let snapshot = Snapshot(
            configured: model.configuration != nil,
            loading: model.isLoading,
            error: model.errorMessage ?? model.lastSyncError,
            inbox: model.inbox,
            upNext: model.upNext,
            currentEpisodeID: model.player.episode?.id,
            playing: model.player.isPlaying
        )
        // The player publishes elapsed time every second; don't rebuild lists for those ticks.
        guard snapshot != lastSnapshot else { return }
        lastSnapshot = snapshot
        update(upNextTemplate, collection: .upNext, snapshot: snapshot)
        update(inboxTemplate, collection: .inbox, snapshot: snapshot)
        update(nowPlayingQueueTemplate, collection: .upNext, snapshot: snapshot)
    }

    private func update(_ template: CPListTemplate, collection: Collection, snapshot: Snapshot) {
        let episodes = snapshot.configured ? (collection == .upNext ? snapshot.upNext : snapshot.inbox) : []
        let pageSize = episodes.count > itemLimit ? itemLimit - 1 : itemLimit
        let page = min(pages[collection, default: 0], max(0, (episodes.count - 1) / pageSize))
        pages[collection] = page
        let start = page * pageSize
        let visible = episodes.dropFirst(start).prefix(pageSize)
        var items: [CPListItem] = visible.map { episode in
            let details = [episode.podcastTitle, episode.playTimeLeft.map { "\($0) left" }].compactMap { $0 }.joined(separator: " · ")
            let item = CPListItem(text: episode.title, detailText: details)
            item.isPlaying = snapshot.currentEpisodeID == episode.id && snapshot.playing
            item.userInfo = episode.id
            item.handler = { [weak self] _, completion in
                guard let self else { completion(); return }
                self.select(episode, completion: completion)
            }
            return item
        }
        if start + visible.count < episodes.count {
            let more = CPListItem(text: "More episodes", detailText: "Continue browsing \(collection.title)")
            more.handler = { [weak self] _, completion in
                defer { completion() }
                self?.changePage(collection, to: page + 1)
            }
            items.append(more)
        }
        let header = snapshot.error != nil && !episodes.isEmpty ? "Sync failed · Showing previously loaded episodes" : nil
        template.updateSections(items.isEmpty ? [] : [CPListSection(items: items, header: header, sectionIndexTitle: nil)])
        if !snapshot.configured {
            template.emptyViewTitleVariants = ["Set up on iPhone"]
            template.emptyViewSubtitleVariants = ["Connect to your CastDock server in the iPhone app while parked."]
        } else if snapshot.loading {
            template.emptyViewTitleVariants = ["Syncing…"]
            template.emptyViewSubtitleVariants = ["Loading your podcasts from CastDock."]
        } else if let error = snapshot.error {
            template.emptyViewTitleVariants = ["Unable to sync"]
            template.emptyViewSubtitleVariants = [error, "Check your connection and tap Sync."]
        } else {
            template.emptyViewTitleVariants = [collection.emptyTitle]
            template.emptyViewSubtitleVariants = ["Manage your podcasts in the iPhone app while parked."]
        }
        template.leadingNavigationBarButtons = page == 0 ? [] : [CPBarButton(title: "Previous") { [weak self] _ in
            self?.changePage(collection, to: page - 1)
        }]
        let sync = CPBarButton(title: "Sync") { [weak self] _ in self?.requestRefresh() }
        sync.isEnabled = snapshot.configured && !snapshot.loading
        let nowPlaying = CPBarButton(title: "Now Playing") { [weak self] _ in
            self?.show(CPNowPlayingTemplate.shared)
        }
        nowPlaying.isEnabled = snapshot.currentEpisodeID != nil
        template.trailingNavigationBarButtons = [sync, nowPlaying]
    }

    private func changePage(_ collection: Collection, to page: Int) {
        pages[collection] = page
        lastSnapshot = nil
        updateTemplates()
    }

    private func select(_ episode: Episode, completion: @escaping () -> Void) {
        selectionTask?.cancel()
        selectionTask = Task { [weak self] in
            defer { completion() }
            guard let self, self.isConnected, !Task.isCancelled else { return }
            let succeeded = await self.model.playNow(episode)
            guard self.isConnected, !Task.isCancelled else { return }
            if !succeeded, self.model.errorMessage == nil,
               self.model.player.isPlaying, self.model.player.episode?.id != episode.id {
                return // A newer selection on the phone superseded this display's request.
            }
            do {
                if succeeded {
                    try await self.presenter.show(CPNowPlayingTemplate.shared)
                } else {
                    try await self.presenter.showError(self.model.errorMessage ?? self.model.player.errorMessage ?? "Unable to play this episode. Try again while connected.")
                }
            } catch {
                self.logger.error("Could not present the CarPlay playback result.")
            }
        }
    }

    private func show(_ template: CPTemplate) {
        guard isConnected else { return }
        Task { [weak self] in
            guard let self, self.isConnected else { return }
            do { try await self.presenter.show(template) }
            catch { self.logger.error("Could not present a CarPlay template.") }
        }
    }

    func nowPlayingTemplateUpNextButtonTapped(_ nowPlayingTemplate: CPNowPlayingTemplate) {
        show(nowPlayingQueueTemplate)
    }

    private struct Snapshot: Equatable {
        let configured: Bool
        let loading: Bool
        let error: String?
        let inbox: [Episode]
        let upNext: [Episode]
        let currentEpisodeID: Int64?
        let playing: Bool
    }
}
