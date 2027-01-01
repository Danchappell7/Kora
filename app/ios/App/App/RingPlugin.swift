import Capacitor
import UserNotifications

/// The end of a focus block, said by the phone when Kanbo isn't in front (src/lib/ring.ts). In front the page says it itself, and the phone
/// is silent. It never asks whether it may: somebody who hasn't allowed Kanbo's notices hears nothing. Android's is RingPlugin.java.
@objc(RingPlugin)
final class RingPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "RingPlugin"
    let jsName = "Ring"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(#selector(set(_:))), CAPPluginMethod(#selector(clear(_:)))]

    /// What ends from now on, instead of what was set before. Answers whether the phone will say so, and which end it told of last.
    @objc func set(_ call: CAPPluginCall) {
        let steps = (call.getArray("steps") ?? []).compactMap { $0 as? [String: Any] }.compactMap { one -> Ring.Step? in
            guard let at = one["at"] as? Double, let title = one["title"] as? String else { return nil }
            return Ring.Step(at: at, title: title, body: one["body"] as? String ?? "")
        }
        Notices.shared.state { now in
            let said = Ring.set(now == "on" ? steps : [])
            FocusCard.show(now == "on" ? FocusCard.read(call.getObject("card")) : nil)
            call.resolve(["on": now == "on", "said": said])
        }
    }

    /// Paused, stopped, done or signed out. (A paused one still stands on the Lock Screen, and says so)
    @objc func clear(_ call: CAPPluginCall) {
        let said = Ring.set([])
        FocusCard.show(FocusCard.read(call.getObject("card")))
        Notices.shared.state { now in call.resolve(["on": now == "on", "said": said]) }
    }
}

enum Ring {
    /// Times as the page counts them: thousandths of a second since 1970.
    struct Step { let at: Double, title: String, body: String }
    static let group = "focus"

    private static let names = ["focus-1", "focus-2"]
    private static let setKey = "focus-set", saidKey = "focus-said", quietKey = "focus-quiet"

    /// Returns the last end the phone has told of, for the page not to say it again. (Nobody tells Kanbo while it's shut that one was shown, but
    /// one that was set and whose time has come was shown, unless the page was in front then.)
    static func set(_ steps: [Step]) -> Double {
        let kept = UserDefaults.standard, now = Date().timeIntervalSince1970 * 1000, quiet = kept.double(forKey: quietKey)
        let over = (kept.array(forKey: setKey) as? [Double] ?? []).filter { $0 <= now && $0 != quiet }
        let said = max(kept.double(forKey: saidKey), over.max() ?? 0)
        kept.set(said, forKey: saidKey)
        let coming = Array(steps.filter { $0.at > now }.prefix(names.count)), center = UNUserNotificationCenter.current()
        kept.set(coming.map(\.at), forKey: setKey)
        // (one with the same name takes the place of the one before, so only the rest are taken away)
        center.removePendingNotificationRequests(withIdentifiers: Array(names.dropFirst(coming.count)))
        center.removeDeliveredNotifications(withIdentifiers: names)
        for (name, step) in zip(names, coming) {
            let notice = UNMutableNotificationContent()
            notice.title = step.title
            notice.body = step.body
            notice.sound = .default
            notice.categoryIdentifier = group
            notice.threadIdentifier = group
            notice.interruptionLevel = .timeSensitive   // (an ordinary one until Apple has given Kanbo that right: app/README.md)
            notice.userInfo = ["url": "/?focus=1", "at": step.at]
            center.add(UNNotificationRequest(identifier: name, content: notice, trigger: UNTimeIntervalNotificationTrigger(timeInterval: max(0.1, (step.at - now) / 1000), repeats: false)))
        }
        return said
    }

    /// Its time has come while Kanbo is open. Nil: it isn't one of these. The page says it, except in the CRM, which has no timer.
    static func shown(_ notice: UNNotification, over page: URL?) -> UNNotificationPresentationOptions? {
        guard names.contains(notice.request.identifier) else { return nil }
        FocusCard.tidy()
        if let path = page?.path, path == "/crm" || path.hasPrefix("/crm/") { return [.banner, .list, .sound] }
        UserDefaults.standard.set(notice.request.content.userInfo["at"] as? Double ?? 0, forKey: quietKey)
        return []
    }
}
