import Foundation

/// Something pressed: which way it goes, and what to say if it can't.
struct Wish: Codable {
    var id = UUID().uuidString
    var path: String, body: [String: String]
    let title: String, page: String, user: String
}

/// What was shared into Kanbo and has no answer yet. The window that takes it is a program of its own (Share/), so it leaves it here, and
/// Kanbo sends it when it's next opened (Waiting, in Notices.swift).
enum Left {
    private static var folder: URL? {
        let at = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.uk.co.kanbo.app")?.appendingPathComponent("left", isDirectory: true)
        if let at { try? FileManager.default.createDirectory(at: at, withIntermediateDirectories: true) }
        return at
    }

    /// False: it couldn't be kept.
    static func leave(_ wish: Wish) -> Bool {
        guard var file = folder?.appendingPathComponent(wish.id + ".json"), let data = try? JSONEncoder().encode(wish) else { return false }
        guard (try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil else { return false }
        var out = URLResourceValues()
        out.isExcludedFromBackup = true
        try? file.setResourceValues(out)
        return true
    }

    /// Kanbo has answered.
    static func drop(_ id: String) { if let file = folder?.appendingPathComponent(id + ".json") { try? FileManager.default.removeItem(at: file) } }

    static var all: [Wish] {
        guard let folder, let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) else { return [] }
        return files.compactMap { (try? Data(contentsOf: $0)).flatMap { try? JSONDecoder().decode(Wish.self, from: $0) } }
    }

    /// Each is gone from here once it has been handed over. `keep` says whether it was: on a phone that's full this may be the only copy.
    static func hand(to keep: (Wish) -> Bool) { for wish in all where keep(wish) { drop(wish.id) } }

    /// Their account is gone.
    static func forget(_ user: String) { for wish in all where wish.user == user { drop(wish.id) } }
}
