import AppIntents
import Foundation
import os
import Security
import UIKit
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

/// One question to Kanbo, and its answer.
enum Door {
    enum Answer { case done([String: Any]), no(String), nobody }
    static let signIn = "Open Kanbo and sign in first."

    /// (Siri gives up after half a minute, so it's told well before that that nobody answers)
    static func ask(_ me: Me, _ path: String, _ method: String, _ body: [String: String]? = nil, _ id: String? = nil) async -> Answer {
        guard let url = URL(string: me.api + path) else { return .nobody }
        var ask = URLRequest(url: url, timeoutInterval: 12)
        ask.httpMethod = method
        ask.setValue("Bearer " + me.key, forHTTPHeaderField: "Authorization")
        if let body { ask.httpBody = try? JSONSerialization.data(withJSONObject: body); ask.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let id { ask.setValue(id, forHTTPHeaderField: "Idempotency-Key") }   // sent twice, done once
        guard let (data, answer) = try? await URLSession.shared.data(for: ask) else { return .nobody }
        let status = (answer as? HTTPURLResponse)?.statusCode ?? 0, said = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        if (200..<300).contains(status) { return .done(said) }
        if status == 401 { return .no(signIn) }
        if status == 0 || status == 429 || status >= 500 { return .nobody }
        return .no(said["message"] as? String ?? "That didn't work. Open Kanbo to try again.")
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
