import AppIntents
import Foundation
import os
import Security
import UIKit
import UserNotifications
import WidgetKit
#if !WIDGETS && !SHARE
import Capacitor
#endif

/// When something happened, for the test phone's log only, and never what it was about. (Nothing at all in the build for the store.)
func mark(_ what: String) {
    #if DEBUG
    Logger(subsystem: "uk.co.kanbo.app", category: "marks").notice("Kanbo: \(what, privacy: .public)")
    #endif
}

#if !WIDGETS
/// What to call what somebody holds: "kept on this phone". (The same words as inHand, in src/lib/native.ts.)
@MainActor var inHand: String { UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "phone" }
#endif

/// What Kanbo, its widgets and its window for sharing have in common: who's signed in here, and one question to Kanbo.

/// Who's signed in on this phone, and its own key: {"key":"kanbo_dk_…","user":"<id>","api":"https://…/functions/v1/device"}, kept by the page.
struct Me: Decodable {
    let key: String, user: String, api: String

    /// Kanbo has it among its own things. The widgets, and the window for sharing, are programs of their own, and can reach only the copy in this group.
    private static func place(_ shared: Bool) -> [CFString: Any] {
        let own: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "uk.co.kanbo.app.kept", kSecAttrAccount: shared ? "kanbo-phone-widgets" : "kanbo-phone"]
        return shared ? own.merging([kSecAttrAccessGroup: "group.uk.co.kanbo.app"]) { $1 } : own
    }

    static var kept: Me? {
        for shared in [false, true] {
            var found: CFTypeRef?
            if SecItemCopyMatching(place(shared).merging([kSecReturnData: true]) { $1 } as CFDictionary, &found) == errSecSuccess, let data = found as? Data, let me = try? JSONDecoder().decode(Me.self, from: data) { return me }
        }
        return nil
    }

    /// For those: who's signed in from now on, or nobody.
    static func share(_ kept: Data?) {
        SecItemDelete(place(true) as CFDictionary)
        if let kept { SecItemAdd(place(true).merging([kSecValueData: kept, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 } as CFDictionary, nil) }
        WidgetCenter.shared.reloadAllTimelines()
    }
}

#if !SHARE
/// "Add a Task" in Control Center, on the Lock Screen and on the Action button: Kanbo comes to the front with its window open.
struct OpenKanbo: OpenIntent {
    static let title: LocalizedStringResource = "New Task"
    @Parameter(title: "Page") var target: Page
    init() { target = .new }

    enum Page: String, AppEnum {
        case new
        static let typeDisplayRepresentation: TypeDisplayRepresentation = "Page"
        static let caseDisplayRepresentations: [Page: DisplayRepresentation] = [.new: "New Task"]
    }

    @MainActor func perform() async throws -> some IntentResult {
        #if !WIDGETS
        if let page = URL(string: "https://www.kanbo.co.uk/?new=1") { SceneDelegateProxy.shared.handle(openURL: page) }
        #endif
        return .result()
    }
}

#endif

#if WIDGETS || SHARE
/// What Kanbo has planned for the phone to say (MeetingPlugin.swift, RingPlugin.swift). When it's the widget or the window for sharing that hears
/// that the key has ended, Kanbo itself isn't running: they're programs of its own family, and take that away for it.
enum Ahead {
    private static let fronts = ["meeting-", "focus-"]
    private static func ours(_ all: [UNNotificationRequest]) -> [String] { all.map(\.identifier).filter { name in fronts.contains { name.hasPrefix($0) } } }
    static func forget() {
        let center = UNUserNotificationCenter.current()
        center.getPendingNotificationRequests { center.removePendingNotificationRequests(withIdentifiers: ours($0)) }
        center.getDeliveredNotifications { center.removeDeliveredNotifications(withIdentifiers: ours($0.map(\.request))) }
    }
}
#endif

/// One question to Kanbo, and its answer.
enum Door {
    /// `out`: Kanbo doesn't know this phone's key (any more). `nobody`: nobody there, or not now.
    enum Answer { case done([String: Any]), no(String), out, nobody }
    static let signIn = "Open Kanbo and sign in first."

    /// The answers that are a no for good: Kanbo has read it, and won't have it. After any other one it's asked again later, and nothing is told or
    /// thrown away: 409 on a task is "Still on it", when the first answer was lost on its way. (On a tick it's another task that comes first: that's
    /// a no.) Only Kanbo's own count, which say what's wrong under "error": where it runs, 404 is also the answer while this part of Kanbo isn't in, or
    /// for a moment after it was renewed. Android's are in Press.java.
    static let noForGood: Set<Int> = [400, 403, 404, 405, 410, 413, 422]
    static func isNo(_ status: Int, _ said: [String: Any]) -> Bool {
        guard let error = said["error"] as? String, !error.isEmpty else { return false }
        return noForGood.contains(status) || (status == 409 && error == "blocked")
    }

    /// (Siri gives up after half a minute, so it's told well before that that nobody answers)
    static func ask(_ me: Me, _ path: String, _ method: String, _ body: [String: String]? = nil, _ id: String? = nil) async -> Answer {
        guard let url = URL(string: me.api + path) else { return .nobody }
        var ask = URLRequest(url: url, timeoutInterval: 12)
        ask.httpMethod = method
        ask.setValue("Bearer " + me.key, forHTTPHeaderField: "Authorization")
        if let body { ask.httpBody = try? JSONSerialization.data(withJSONObject: body); ask.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if method == "POST" { ask.setValue(id ?? UUID().uuidString, forHTTPHeaderField: "Idempotency-Key") }   // sent twice, done once: also a tick in the widget
        guard let (data, answer) = try? await URLSession.shared.data(for: ask) else { return .nobody }
        let status = (answer as? HTTPURLResponse)?.statusCode ?? 0, said = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        if (200..<300).contains(status) { return .done(said) }
        if status == 401 {
            // (the page may have been given a new key a moment ago)
            if let now = Me.kept, now.key != me.key { return now.user == me.user ? await Door.ask(now, path, method, body, id) : .out }
            // (signed out on another device: what names their projects and their meetings isn't shown here any more)
            #if !WIDGETS && !SHARE
            Notices.shared.signedOut()
            #else
            Ahead.forget()
            #endif
            #if SHARE
            Places.forget()
            #endif
            return .out
        }
        return isNo(status, said) ? .no(said["message"] as? String ?? "That didn't work. Open Kanbo to try again.") : .nobody
    }

    /// "today at 15:00", "tomorrow", "Friday at 10:00", "3 February". The clock as this phone shows it.
    static func when(_ date: String?, _ time: String?) -> String? {
        let read = DateFormatter(), write = DateFormatter(), calendar = Calendar(identifier: .gregorian)
        read.locale = Locale(identifier: "en_US_POSIX"); read.calendar = calendar; read.dateFormat = "yyyy-MM-dd"
        guard let date, let day = read.date(from: date) else { return nil }
        let away = calendar.dateComponents([.day], from: calendar.startOfDay(for: Date()), to: day).day ?? 0
        write.locale = Locale(identifier: "en_GB"); write.calendar = calendar
        write.dateFormat = (2...6).contains(away) ? "EEEE" : "d MMMM"
        let words = away == 0 ? "today" : away == 1 ? "tomorrow" : write.string(from: day)
        return words + (clock(time).map { " at \($0)" } ?? "")
    }
    static func clock(_ time: String?) -> String? {
        let parts = (time ?? "").split(separator: ":").compactMap { Int($0) }
        guard parts.count >= 2, let at = Calendar.current.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: Date()) else { return nil }
        return at.formatted(date: .omitted, time: .shortened)
    }
}
