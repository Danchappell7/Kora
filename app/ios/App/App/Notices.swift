import Capacitor
import Security
import UIKit
import UserNotifications

/// Kanbo's notices on an iPhone, and what the buttons under them do while Kanbo is closed.
/// What comes in is written by supabase/functions/_shared/phonepush.ts. What a button asks for is done by the function `device`
/// (supabase/functions/_shared/device.ts), with a key of this phone's own that the page keeps here (src/lib/phoneNotices.ts).
final class Notices: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Notices()
    private let center = UNUserNotificationCenter.current()

    /// Before the phone has finished starting Kanbo: it can be a press on one of these that starts it.
    func start() {
        let done = UNNotificationAction(identifier: "done", title: "Done")
        let hour = UNNotificationAction(identifier: "hour", title: "In 1 Hour")
        let move = UNNotificationAction(identifier: "move", title: "Move to Tomorrow", options: .authenticationRequired)
        let reply = UNTextInputNotificationAction(identifier: "reply", title: "Reply", options: .authenticationRequired, textInputButtonTitle: "Send", textInputPlaceholder: "Write a reply")
        // (only an app that's in front may open another, so this one brings Kanbo there first)
        let join = UNNotificationAction(identifier: Meeting.join, title: "Join", options: .foreground)
        let today = UNNotificationAction(identifier: "today", title: "Add to Today")
        // (it can't be taken back. "destructive", so that a double tap of the fingers on an Apple Watch doesn't press it: that takes the first button that isn't)
        let approve = UNNotificationAction(identifier: "approve", title: "Approve", options: [.authenticationRequired, .destructive])
        func kind(_ name: String, _ buttons: [UNNotificationAction], hidden: String = "Something new in your Inbox") -> UNNotificationCategory {
            // (when somebody clears the end of a focus block, Kanbo is woken and takes the block off the Lock Screen as well)
            UNNotificationCategory(identifier: name, actions: buttons, intentIdentifiers: [], hiddenPreviewsBodyPlaceholder: hidden, options: name == Ring.group ? .customDismissAction : [])
        }
        center.delegate = self
        center.setNotificationCategories([kind("due", [done, hour, move], hidden: "A task is due"), kind("talk", [reply, hour]), kind("given", [hour]),
            // (the server sends these to an app that says it knows them: src/lib/phoneNotices.ts)
            kind("today", [today, hour]), kind("approve", [approve]), kind("answer", [reply], hidden: "Something new in your CRM"), kind(Ring.group, [], hidden: "The time is up"),
            kind(Meeting.joined, [join], hidden: "A meeting is coming up"), kind(Meeting.plain, [], hidden: "A meeting is coming up")])
    }

    // MARK: May Kanbo show any?

    /// "on", "off" (the person said no: only the phone's own settings change that) or "ask"
    func state(_ tell: @escaping (String) -> Void) {
        center.getNotificationSettings { now in
            switch now.authorizationStatus {
            case .notDetermined: tell("ask")
            case .denied: tell("off")
            default: tell("on")
            }
        }
    }

    func ask(_ tell: @escaping (String) -> Void) {
        center.requestAuthorization(options: [.alert, .sound, .badge]) { yes, _ in tell(yes ? "on" : "off") }
    }

    // MARK: This phone's address at Apple

    private var waitingForAddress: [(String?, String?) -> Void] = []

    /// Apple may give a new one at any time, so it's asked for each time Kanbo is opened.
    func address(_ tell: @escaping (String?, String?) -> Void) {
        DispatchQueue.main.async {
            self.waitingForAddress.append(tell)
            UIApplication.shared.registerForRemoteNotifications()
            #if targetEnvironment(simulator)
            self.got(address: Data(count: 32))   // (Apple brings a test phone nothing: app/ci/pretend.mjs does)
            #endif
        }
    }

    func got(address: Data) { answer(address.map { String(format: "%02x", $0) }.joined(), nil) }
    func noAddress(_ why: Error) { answer(nil, why.localizedDescription) }
    private func answer(_ address: String?, _ why: String?) {
        let all = waitingForAddress
        waitingForAddress = []
        all.forEach { $0(address, why) }
    }

    // MARK: One comes in while Kanbo is open

    /// Seen, not heard; and not at all when that task is on the screen.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notice: UNNotification, withCompletionHandler show: @escaping (UNNotificationPresentationOptions) -> Void) {
        if let how = Ring.shown(notice, over: page?()) { return show(how) }
        // (one that's in the list already and has only lost its name: Meeting.nameless)
        if notice.request.content.interruptionLevel == .passive { return show(.list) }
        let task = notice.request.content.userInfo["task"] as? String ?? ""
        show(!task.isEmpty && (page?()?.absoluteString.contains("task=\(task)") ?? false) ? [] : [.banner, .list, .badge])
    }

    /// The number on Kanbo's icon. With nothing unread any more, what was about the Inbox goes from the phone's list; what's due stays.
    func unread(_ count: Int) {
        center.setBadgeCount(count)
        guard count == 0 else { return }
        center.getDeliveredNotifications { all in
            let read = all.map(\.request).filter {
                guard let kind = $0.content.userInfo["kind"] as? String else { return false }
                return kind != "due" && kind != "test"
            }
            self.center.removeDeliveredNotifications(withIdentifiers: read.map(\.identifier))
        }
    }

    /// what the page shows now
    var page: (() -> URL?)?

    // MARK: Somebody presses

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive press: UNNotificationResponse, withCompletionHandler ended: @escaping () -> Void) {
        let notice = press.notification.request, said = notice.content.userInfo
        mark("a notice was pressed")
        let tidied = FocusCard.tidy()
        if press.actionIdentifier == UNNotificationDismissActionIdentifier {
            Task { @MainActor in await tidied.value; ended() }
            return
        }
        if press.actionIdentifier == UNNotificationDefaultActionIdentifier {
            open(said["url"] as? String ?? "/inbox")
            return ended()
        }
        if press.actionIdentifier == Meeting.join {
            Meeting.open(said["join"] as? String)
            return ended()
        }
        // for whoever is signed in here, and nobody before them
        guard let me = Me.kept, me.user == said["user"] as? String else { return ended() }
        func id(_ of: String) -> String? { (said[of] as? String).flatMap { UUID(uuidString: $0) == nil ? nil : $0 } }
        // what the button is about: the request itself, a comment in the CRM, or the task
        guard let way = press.actionIdentifier == "approve" ? id("approval").map({ "/approval/\($0)/" }) : id("crm").map({ "/crm/\($0)/" }) ?? id("task").map({ "/task/\($0)/" }) else { return ended() }
        var wish = Wish(path: way, body: [:], title: notice.content.title, page: said["url"] as? String ?? "/", user: me.user)
        var again: UNNotificationRequest?
        switch press.actionIdentifier {
        case "done": wish.path += "done"
        case "hour":
            wish.path += "again"
            again = notice
        case "move":
            wish.path += "move"
            wish.body = ["date": day(1)]
        case "today":
            // (the day it's pressed: one that gets through tomorrow is told so, and isn't put on tomorrow)
            wish.path += "today"
            wish.body = ["date": day(0), "timezone": TimeZone.current.identifier]
        case "approve":
            // (as it was when the notice was written: once that has changed Kanbo says so, and approves nothing)
            guard let asked = said["asked"] as? String else { return ended() }
            wish.path += "approve"
            wish.body = ["asked": asked]
        case "reply":
            let words = ((press as? UNTextInputNotificationResponse)?.userText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if words.isEmpty { return ended() }
            wish.path += "reply"
            wish.body = ["body": words]
            if let to = said["comment"] as? String, id("crm") == nil { wish.body["to"] = to }
        default: return ended()
        }
        let more = UIApplication.shared.beginBackgroundTask(withName: "A button on a notice")
        send(wish, me) { end in
            func over() {
                ended()
                UIApplication.shared.endBackgroundTask(more)
            }
            if end == .over { return over() }
            // without a connection the phone does "In 1 Hour" itself; anything else waits for Kanbo to be opened
            if let again { return self.center.add(UNNotificationRequest(identifier: again.identifier, content: again.content, trigger: UNTimeIntervalNotificationTrigger(timeInterval: 3600, repeats: false))) { _ in DispatchQueue.main.async(execute: over) } }
            // (a phone that's full can't keep it: then it's said, a reply word for word)
            if !Waiting.add(wish) { return self.say("no", wish, wish.body["body"].map { "Your reply wasn't sent: “\($0)”" } ?? "That didn't work. Open Kanbo to try again.", over) }
            self.say("wait", wish, end == .out ? "Open Kanbo and sign in again. This is sent then." : "Kanbo can't be reached. This is sent when you next open it.", over)
        }
    }

    /// The same way a link takes (App.swift). Capacitor holds it until the page can hear it.
    private func open(_ path: String) {
        guard path.hasPrefix("/"), !path.hasPrefix("//"), let page = URL(string: "https://www.kanbo.co.uk" + path) else { return }
        SceneDelegateProxy.shared.handle(openURL: page)
    }

    /// 0: today, 1: tomorrow
    private func day(_ ahead: Int) -> String {
        let day = DateFormatter()
        day.calendar = Calendar(identifier: .gregorian)
        day.locale = Locale(identifier: "en_US_POSIX")
        day.dateFormat = "yyyy-MM-dd"
        return day.string(from: Calendar.current.date(byAdding: .day, value: ahead, to: Date()) ?? Date())
    }

    // MARK: Asking Kanbo for it

    /// over: Kanbo has answered (and if it was a no, the person has been told). later: not now. nobody: nobody's there. out: Kanbo doesn't know
    /// this phone's key any more.
    private enum End { case over, later, nobody, out }
    private func send(_ wish: Wish, _ me: Me, _ ended: @escaping (End) -> Void) {
        guard let url = URL(string: me.api + wish.path) else { return ended(.later) }
        var ask = URLRequest(url: url, timeoutInterval: 20)
        ask.httpMethod = "POST"
        ask.setValue("Bearer " + me.key, forHTTPHeaderField: "Authorization")
        ask.setValue("application/json", forHTTPHeaderField: "Content-Type")
        ask.setValue(wish.id, forHTTPHeaderField: "Idempotency-Key")   // sent twice, done once
        ask.httpBody = try? JSONSerialization.data(withJSONObject: wish.body)
        mark("asking for a notice")
        URLSession.shared.dataTask(with: ask) { data, answer, _ in
            DispatchQueue.main.async {
                let status = (answer as? HTTPURLResponse)?.statusCode ?? 0
                mark("answered: \(status)")
                if status == 0 { return ended(.nobody) }
                if status == 401 {
                    // (the page may have been given a new key a moment ago)
                    if let now = Me.kept, now.key != me.key {
                        // (somebody else is signed in by now: nothing of theirs goes)
                        return now.user == me.user ? self.send(wish, now, ended) : ended(.out)
                    }
                    self.shut = me.key
                    self.signedOut()
                    return ended(.out)
                }
                let said = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any] ?? [:], task = said["id"] as? String
                if (200..<300).contains(status) {
                    // (its pictures wait for this. An answer without the task's id leaves it open. And it may not have gone where it was to)
                    if wish.path == "/task" { if let task { Brought.answered(wish.id, task); Told.heard(wish, said) } else { self.unsure.insert(wish.id) } }
                    return ended(.over)
                }
                guard Door.isNo(status, said) else { return ended(.later) }
                // (a task or a reply is kept until Kanbo's page has shown it: a notice shows only the beginning of a long one. Without room for that, or when they've just signed out, it stays as it is and is asked again)
                if wish.path == "/task" || wish.path.hasSuffix("/reply") {
                    let why = said["message"] as? String ?? "That didn't work."
                    guard Me.kept?.user == wish.user, Brought.refused(wish, why) else { return ended(.later) }
                    return self.say("no", wish, why + " Open Kanbo to copy what you wrote.") { ended(.over) }
                }
                self.say("no", wish, said["message"] as? String ?? "That didn't work. Open Kanbo to try again.") { ended(.over) }
            }
        }.resume()
    }

    /// Written on this phone, for this phone: nothing of it goes anywhere.
    private func say(_ what: String, _ wish: Wish, _ words: String, _ ended: @escaping () -> Void) {
        let notice = UNMutableNotificationContent()
        notice.title = wish.title
        notice.body = words
        notice.userInfo = ["url": wish.page, "user": wish.user]
        center.add(UNNotificationRequest(identifier: "\(what)-\(wish.id)", content: notice, trigger: nil)) { _ in DispatchQueue.main.async(execute: ended) }
    }

    /// Kanbo is open again: what's waiting goes, in the order it was pressed. Each stays kept until Kanbo has answered.
    func sendWaiting() {
        Left.hand(to: Waiting.add)   // (and what was shared into it meanwhile)
        // (a key that Kanbo doesn't know isn't tried again: what waits goes with the next one, when they've signed in again)
        guard !sending, let me = Me.kept, me.key != shut else { return }
        Waiting.adopt(me.user, but: unsure)
        sending = true
        var asked: Set<String> = []   // (each once: a phone that's full may not be able to take it off the list)
        func next() {
            // (what couldn't be handed over, for want of room, is asked for from where it is)
            guard let wish = (Waiting.all + Left.all).first(where: { $0.user == me.user && !asked.contains($0.id) }) else { return sending = false }
            send(wish, me) { [self] end in
                asked.insert(wish.id)
                if end == .over {
                    Waiting.remove(wish)
                    Left.drop(wish.id)
                    center.removeDeliveredNotifications(withIdentifiers: ["wait-\(wish.id)"])
                    if wish.path == "/task" { NotificationCenter.default.post(name: Brought.ready, object: nil) }   // (one fewer waits: the page may be asking about that)
                } else if end != .later || wish.path != "/task" { return sending = false }   // (one task that can't be added just now doesn't hold up what's behind it)
                next()
            }
        }
        next()
    }
    private var sending = false
    private var shut: String?
    /// Tasks that are in Kanbo, which didn't say under what id: their pictures ask again the next time it starts.
    private var unsure: Set<String> = []

    /// Kanbo doesn't know this phone's key any more: they've signed out on another device, because this one is lost perhaps. What would go on saying
    /// what they work on and whom they meet goes at once; the rest goes with Kanbo's page, when it's next open (leave).
    func signedOut() {
        Places.forget()
        Meeting.set([])
        _ = Ring.set([])
        FocusCard.show(nil)
    }

    /// Signed out: nothing here is for the next person. (A task or a reply they've written stays theirs, as pictures do: it goes once they're signed in here again)
    func leave() {
        Waiting.keep(Waiting.all.filter { $0.path == "/task" || $0.body["body"] != nil })
        Places.forget()
        Told.forget()
        FocusCard.show(nil)
        center.removeAllDeliveredNotifications()
        center.removeAllPendingNotificationRequests()
        Meeting.set([])   // (nor one that's being planned at this very moment)
        center.setBadgeCount(0)
        DispatchQueue.main.async { UIApplication.shared.unregisterForRemoteNotifications() }
    }
}

/// What was pressed without a connection. It can hold a reply, so it's a file that's shut until the phone has been unlocked once, and never in a backup.
enum Waiting {
    private static var file: URL? {
        let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        if let folder { try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
        return folder?.appendingPathComponent("waiting.json")
    }
    static var all: [Wish] { file.flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode([Wish].self, from: $0) } ?? [] }

    /// False: there was no room to write it down.
    static func add(_ wish: Wish) -> Bool {
        let here = all
        return here.contains { $0.id == wish.id } || keep(here + [wish])
    }
    /// A task with pictures whose answer never came: the window that asked was put away, or its wish went with a sign-out. Asked again under
    /// the same id it's added once. (A minute later: that window may still be waiting for its answer)
    static func adopt(_ user: String, but unsure: Set<String>) {
        let here = Set(all.map(\.id))
        for it in Brought.waiting(user) where it.task == nil && !it.no && it.made < Date(timeIntervalSinceNow: -60) && !here.contains(it.wish.id) && !unsure.contains(it.wish.id) { _ = add(it.wish) }
    }
    static func remove(_ wish: Wish) { keep(all.filter { $0.id != wish.id }) }
    /// Their account is gone.
    static func forget(_ user: String) { keep(all.filter { $0.user != user }) }
    @discardableResult static func keep(_ wishes: [Wish]) -> Bool {
        guard var file else { return false }
        if wishes.isEmpty { try? FileManager.default.removeItem(at: file); return true }
        guard let data = try? JSONEncoder().encode(wishes), (try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil else { return false }
        var out = URLResourceValues()
        out.isExcludedFromBackup = true
        try? file.setResourceValues(out)
        return true
    }
}
