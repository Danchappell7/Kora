import Foundation

/// "When", in the window for a new task (Share/Share.swift). Android's is in Places.java.
enum When: String, CaseIterable, Identifiable {
    case none = "No date", today = "Today", tomorrow = "Tomorrow", week = "Next week"
    var id: String { rawValue }

    /// Its day as Kanbo writes one, as this phone has it at that moment: a window that's still open after midnight means the new day. "Next week"
    /// is a week from today, as in Kanbo's own quick dates (presetDate, in src/data/data.ts). Counted in days, not in hours: one of them has 23
    /// or 25 when the clocks change.
    func day(_ now: Date = Date(), _ zone: TimeZone = .current) -> String? {
        guard let away = [When.today: 0, .tomorrow: 1, .week: 7][self] else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        guard let day = calendar.date(byAdding: .day, value: away, to: calendar.startOfDay(for: now)) else { return nil }
        let on = calendar.dateComponents([.year, .month, .day], from: day)
        return String(format: "%04d-%02d-%02d", on.year ?? 0, on.month ?? 0, on.day ?? 0)
    }
}

/// "Where": the projects that the person who's signed in may add tasks to, as Kanbo last said (App/PlacesPlugin.swift asks). Kept in the group, so
/// that the window has them without a connection; never in a backup; gone with the sign-out, and never shown to somebody else.
struct Places: Codable {
    struct One: Codable, Identifiable {
        let id: String, name: String
        var team: String?   // the workspace's name, for somebody who has more than one
    }

    let user: String
    let all: [One]

    private static let lock = NSLock()
    private static var file: URL? { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.uk.co.kanbo.app")?.appendingPathComponent("places.json") }

    /// None: Kanbo hasn't said, or there are none. The window doesn't ask where, then.
    static func kept(_ user: String) -> [One] {
        guard let file, let data = try? Data(contentsOf: file), let here = try? JSONDecoder().decode(Places.self, from: data), here.user == user else { return [] }
        return here.all
    }

    /// Instead of what was here. Not when that person has signed out since Kanbo was asked: what comes too late isn't written down.
    static func keep(_ all: [One], for me: Me) {
        lock.lock()
        defer { lock.unlock() }
        guard var file, Me.kept?.key == me.key, let data = try? JSONEncoder().encode(Places(user: me.user, all: all)) else { return }
        guard (try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil else { return }
        var out = URLResourceValues()
        out.isExcludedFromBackup = true
        try? file.setResourceValues(out)
    }

    /// Somebody else is signed in now: what was theirs before goes, whether Kanbo can be asked or not.
    static func only(_ user: String) { if let file, FileManager.default.fileExists(atPath: file.path), kept(user).isEmpty { forget() } }

    static func forget() {
        lock.lock()
        defer { lock.unlock() }
        if let file { try? FileManager.default.removeItem(at: file) }
    }
}
