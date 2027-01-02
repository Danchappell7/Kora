import Capacitor
import UIKit
import WidgetKit

/// SwiftUI owns the window. This has only what SwiftUI doesn't hand on: a long press on Kanbo's icon (what it offers is in Info.plist, and "Scan a card" in KanboPlugin.swift).
/// Never scene(_:openURLContexts:) here: it would take links away from App.swift's .onOpenURL.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    /// Kanbo wasn't running…
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        if let asked = connectionOptions.shortcutItem { open(asked) }
    }

    /// What was pressed on a notice while there was no connection. And a focus block that's over goes from the Lock Screen.
    func sceneDidBecomeActive(_ scene: UIScene) {
        Notices.shared.sendWaiting()
        FocusCard.tidy()
    }

    /// What was changed here is in the widgets as soon as somebody sees them.
    func sceneDidEnterBackground(_ scene: UIScene) { WidgetCenter.shared.reloadAllTimelines() }

    /// …or it was.
    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void) {
        completionHandler(open(shortcutItem))
    }

    /// Its type is a page of Kanbo, which gets there as a link does (arrive, in src/lib/native.ts). Capacitor holds it until the page can hear it.
    @discardableResult
    private func open(_ asked: UIApplicationShortcutItem) -> Bool {
        guard let page = URL(string: "https://www.kanbo.co.uk" + asked.type) else { return false }
        SceneDelegateProxy.shared.handle(openURL: page)
        return true
    }
}
