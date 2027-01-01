import Foundation

/// The pictures and files of a task that was shared into Kanbo from another app. The window that takes them (Share/) is a program of its own
/// and can't stay until they're all sent, so they wait here, each in the folder of its task's wish, until Kanbo is open and its page puts them
/// on the task (src/lib/brought.ts). Android's is Brought.java.
struct Brought: Codable {
    struct One: Codable { let id: String, name: String, mime: String, size: Int }

    let wish: Wish
    var files: [One]
    var task: String?   // the task's own id. None yet: nobody has answered
    var no = false      // Kanbo wouldn't have the task: there's nothing to put them on
    var sent = 0        // how many are on the task by now
    var made = Date()

    init(wish: Wish, files: [One]) { (self.wish, self.files) = (wish, files) }

    static let most = 5, biggest = 25 * 1024 * 1024   // (what Kanbo itself takes: onPickFiles, in TaskDetail.tsx)
    /// Something can go on its task now: Kanbo's page is told (BroughtPlugin.swift).
    static let ready = Notification.Name("kanbo-brought")

    private static var all: URL? {
        guard var at = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.uk.co.kanbo.app")?.appendingPathComponent("brought", isDirectory: true) else { return nil }
        try? FileManager.default.createDirectory(at: at, withIntermediateDirectories: true)
        var out = URLResourceValues()
        out.isExcludedFromBackup = true
        try? at.setResourceValues(out)
        return at
    }

    /// (named by ids only: whatever is asked, nothing outside is reached)
    static func folder(_ id: String) -> URL? { UUID(uuidString: id) == nil ? nil : all?.appendingPathComponent(id, isDirectory: true) }
    /// A folder for what has just been shared. (Written in it when that was: Apple wants a reason from an app that asks the phone for a file's own date)
    static func begin(_ id: String) -> URL? {
        guard let at = folder(id), (try? FileManager.default.createDirectory(at: at, withIntermediateDirectories: true)) != nil else { return nil }
        try? String(Date().timeIntervalSince1970).write(to: at.appendingPathComponent("begun"), atomically: true, encoding: .utf8)
        return at
    }
    static func file(_ id: String, _ one: String) -> URL? { UUID(uuidString: one) == nil ? nil : folder(id)?.appendingPathComponent(one) }

    static func read(_ id: String) -> Brought? {
        (folder(id)?.appendingPathComponent("about.json")).flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode(Brought.self, from: $0) }
    }

    /// From here on they're Kanbo's to look after. False: it couldn't be written down.
    func keep() -> Bool {
        guard let at = Brought.folder(wish.id)?.appendingPathComponent("about.json"), let data = try? JSONEncoder().encode(self) else { return false }
        return (try? data.write(to: at, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil
    }

    /// The window is still open and can try again: until then they're nobody's.
    func unkeep() { if let about = Brought.folder(wish.id)?.appendingPathComponent("about.json") { try? FileManager.default.removeItem(at: about) } }

    /// What this person's waits here, the oldest first. Nobody else's is ever told of.
    static func waiting(_ user: String) -> [Brought] {
        guard let all, let folders = try? FileManager.default.contentsOfDirectory(at: all, includingPropertiesForKeys: nil) else { return [] }
        var here: [Brought] = []
        for one in folders {
            if let it = read(one.lastPathComponent) { if it.wish.user == user { here.append(it) }; continue }
            // a window that was put away before its Add left them. (One that's written about but can't be read just now isn't that)
            if !FileManager.default.fileExists(atPath: one.appendingPathComponent("about.json").path), let words = try? String(contentsOf: one.appendingPathComponent("begun"), encoding: .utf8), let begun = Double(words), begun < Date().timeIntervalSince1970 - 86_400 { try? FileManager.default.removeItem(at: one) }
        }
        return here.sorted { $0.made < $1.made }
    }

    /// Kanbo has answered about the task: its id, or none when it won't have it. (Never for an answer that leaves it open: Door.isNo)
    static func answered(_ id: String, _ task: String?) {
        guard var it = read(id), it.task == nil else { return }
        if let task { it.task = task } else { it.no = true }
        _ = it.keep()
        NotificationCenter.default.post(name: ready, object: nil)
    }

    /// One is on the task: it goes from the phone, and the folder with the last.
    static func done(_ id: String, _ one: String) {
        guard var it = read(id), it.files.contains(where: { $0.id == one }) else { return }
        it.files.removeAll { $0.id == one }
        it.sent += 1
        if it.files.isEmpty { return drop(id) }
        if it.keep(), let gone = file(id, one) { try? FileManager.default.removeItem(at: gone) }
    }

    static func drop(_ id: String) { if let gone = folder(id) { try? FileManager.default.removeItem(at: gone) } }
}
