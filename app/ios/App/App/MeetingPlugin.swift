import Capacitor
import UIKit
import UserNotifications

/// Before a meeting the phone says so, with a button to join it (src/lib/beforeMeeting.ts plans them). It never asks whether it may: somebody who
/// hasn't allowed Kanbo's notices hears nothing. Android's is MeetingPlugin.java.
@objc(MeetingPlugin)
final class MeetingPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "MeetingPlugin"
    let jsName = "Meeting"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(#selector(set(_:))), CAPPluginMethod(#selector(clear(_:)))]

    /// The ones to tell of from now on, instead of what was set before. Answers whether the phone will.
    @objc func set(_ call: CAPPluginCall) {
        let steps = (call.getArray("steps") ?? []).compactMap { $0 as? [String: Any] }.compactMap { one -> Meeting.Step? in
            guard let id = one["id"] as? String, let at = one["at"] as? Double, let starts = one["starts"] as? Double else { return nil }
            return Meeting.Step(id: id, at: at, starts: starts, title: one["title"] as? String ?? "", join: one["join"] as? String)
        }
        Meeting.set(steps) { on in call.resolve(["on": on]) }
    }

    /// Nobody wants it, the calendar has gone, or they've signed out.
    @objc func clear(_ call: CAPPluginCall) { Meeting.set([]) { _ in call.resolve() } }
}

enum Meeting {
    /// Times as the page counts them: thousandths of a second since 1970. A moment is the same one in every time zone, and whatever the clocks do.
    struct Step { let id: String, at: Double, starts: Double, title: String, join: String? }
    /// The two kinds: with a link, and without one.
    static let joined = "meeting-join", plain = "meeting"
    static let join = "join"
    /// An iPhone keeps 64 that are to come, and there are others.
    private static let most = 40
    private static let front = "meeting-"
    private static let unnamed = "A meeting"
    private static var turn = 0

    /// What's shown already stays while its meeting lasts: the button in it is still of use. It loses its name once names aren't to be shown. Only the
    /// newest of these calls counts.
    static func set(_ steps: [Step], _ told: @escaping (Bool) -> Void = { _ in }) {
        DispatchQueue.main.async {
            turn += 1
            let mine = turn, center = UNUserNotificationCenter.current()
            Notices.shared.state { state in
                center.getPendingNotificationRequests { waiting in
                    center.getDeliveredNotifications { shown in
                        DispatchQueue.main.async {
                            guard mine == turn else { return told(false) }
                            let now = Date().timeIntervalSince1970 * 1000, wanted = state == "on" ? steps : [], waited = Set(waiting.map(\.identifier))
                            // (one that was to come, and is wanted earlier now than there's time for, is said at once)
                            let coming = wanted.filter { $0.at > now || ($0.starts > now && waited.contains(front + $0.id)) }.sorted { $0.at < $1.at }.prefix(most), names = Set(coming.map { front + $0.id }), all = Set(wanted.map { front + $0.id }), bare = Set(wanted.filter { $0.title.isEmpty }.map { front + $0.id })
                            center.removePendingNotificationRequests(withIdentifiers: waited.filter { $0.hasPrefix(front) && !names.contains($0) })
                            center.removeDeliveredNotifications(withIdentifiers: shown.map(\.request.identifier).filter { $0.hasPrefix(front) && !all.contains($0) })
                            // (one with the same name takes the place of the one before)
                            for it in shown.map(\.request) where bare.contains(it.identifier) && it.content.title != unnamed { if let it = nameless(it) { center.add(it) } }
                            for step in coming { center.add(request(step, now)) }
                            told(state == "on")
                        }
                    }
                }
            }
        }
    }

    /// The same notice, without its name. It's there already, so nothing is heard or lights up for it.
    private static func nameless(_ shown: UNNotificationRequest) -> UNNotificationRequest? {
        guard let notice = shown.content.mutableCopy() as? UNMutableNotificationContent else { return nil }
        notice.title = unnamed
        notice.sound = nil
        notice.interruptionLevel = .passive
        return UNNotificationRequest(identifier: shown.identifier, content: notice, trigger: nil)
    }

    private static func request(_ step: Step, _ now: Double) -> UNNotificationRequest {
        let notice = UNMutableNotificationContent(), link = address(step.join), at = max(step.at, now), left = Int(((step.starts - at) / 60_000).rounded())
        notice.title = step.title.isEmpty ? unnamed : step.title
        // (as the phone writes the time, where it is now: Kanbo writes it again when it's next opened)
        let time = DateFormatter.localizedString(from: Date(timeIntervalSince1970: step.starts / 1000), dateStyle: .none, timeStyle: .short)
        notice.body = left < 1 ? "Starting now, at \(time)" : "In \(left) minute\(left == 1 ? "" : "s"), at \(time)"
        notice.sound = .default
        notice.categoryIdentifier = link == nil ? plain : joined
        notice.threadIdentifier = plain
        notice.interruptionLevel = .timeSensitive   // (an ordinary one until Apple has given Kanbo that right: app/README.md)
        notice.userInfo = ["url": "/today"]
        if let link { notice.userInfo["join"] = link.absoluteString }
        return UNNotificationRequest(identifier: front + step.id, content: notice, trigger: UNTimeIntervalNotificationTrigger(timeInterval: max(0.1, (at - now) / 1000), repeats: false))
    }

    /// Only the web's own kind of address, and a safe one.
    private static func address(_ link: String?) -> URL? {
        guard let link, let url = URL(string: link), url.scheme?.lowercased() == "https", let host = url.host, !host.isEmpty, url.user == nil else { return nil }
        return url
    }

    private static var waiting: NSObjectProtocol?
    /// "Join" was pressed. The phone hands the link to the app it belongs to (Meet, Zoom, Teams), or to the browser. It lets only an app that's in
    /// front do that, which is what the button brings Kanbo there for.
    static func open(_ link: String?) {
        guard let url = address(link) else { return }
        if let waiting { NotificationCenter.default.removeObserver(waiting) }
        waiting = nil
        if UIApplication.shared.applicationState == .active { UIApplication.shared.open(url); return }
        waiting = NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            if let waiting { NotificationCenter.default.removeObserver(waiting) }
            waiting = nil
            UIApplication.shared.open(url)
        }
    }
}
