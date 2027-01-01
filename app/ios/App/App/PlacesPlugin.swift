import Capacitor
import Foundation

/// Where a shared task can go (Shared/Places.swift), asked afresh when Kanbo is open; and what's to be said about one that couldn't go where it was
/// to. Its page is src/lib/places.ts. Android's is PlacesPlugin.java.
@objc(PlacesPlugin)
final class PlacesPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PlacesPlugin"
    let jsName = "Places"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(#selector(renew(_:))), CAPPluginMethod(#selector(said(_:)))]

    override func load() {
        NotificationCenter.default.addObserver(forName: Told.ready, object: nil, queue: .main) { [weak self] _ in self?.notifyListeners("said", data: [:]) }
    }

    /// The phone asks for itself, with its own key. `first`: the workspace they're in, or "personal".
    @objc func renew(_ call: CAPPluginCall) {
        // (signed out, or another person by now: what was known isn't theirs)
        guard let me = Me.kept, me.user == call.getString("user") else {
            Places.forget()
            return call.resolve(["kept": false])
        }
        Places.only(me.user)
        let first = (call.getString("first") ?? "").filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
        Task {
            switch await Door.ask(me, "/places?first=\(first)", "GET") {
            case .done(let said):
                let all = (said["projects"] as? [[String: Any]] ?? []).compactMap { one -> Places.One? in
                    guard let id = one["id"] as? String, UUID(uuidString: id) != nil, let name = one["name"] as? String, !name.isEmpty else { return nil }
                    return Places.One(id: id, name: name, team: one["team"] as? String)
                }
                Places.keep(Array(all.prefix(200)), for: me)
                call.resolve(["kept": true])
            // a function that doesn't know the question yet, or a key that has ended: nothing to choose from
            case .no, .out:
                Places.keep([], for: me)
                call.resolve(["kept": false])
            // nobody there: what was known stays
            case .nobody: call.resolve(["kept": true])
            }
        }
    }

    /// This person's, each told once.
    @objc func said(_ call: CAPPluginCall) {
        call.resolve(["all": Told.take(call.getString("user") ?? "").map { ["words": $0.words, "title": $0.title, "task": $0.task] }])
    }
}

/// A task that waited for a connection went in, but not where it was to go ("“Shop refit” is archived, so the task is in Personal."). Kept until the
/// page has said it: Kanbo's answer can come before the page is there.
struct Told: Codable {
    let user: String, words: String, title: String, task: String
    static let ready = Notification.Name("kanbo-told")

    private static let lock = NSLock()
    private static var file: URL? {
        let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        if let folder { try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
        return folder?.appendingPathComponent("told.json")
    }
    private static func read() -> [Told] { file.flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode([Told].self, from: $0) } ?? [] }
    private static func write(_ all: [Told]) {
        guard var file else { return }
        if all.isEmpty { return (try? FileManager.default.removeItem(at: file)) ?? () }
        guard let data = try? JSONEncoder().encode(all), (try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil else { return }
        var out = URLResourceValues()
        out.isExcludedFromBackup = true
        try? file.setResourceValues(out)
    }

    /// What Kanbo answered to a wish that was kept (Notices.swift), if there's anything in it to say.
    static func heard(_ wish: Wish, _ answer: [String: Any]?) {
        guard wish.path == "/task", let words = answer?["instead"] as? String, !words.isEmpty else { return }
        lock.lock()
        write(Array((read() + [Told(user: wish.user, words: words, title: answer?["title"] as? String ?? wish.title, task: answer?["id"] as? String ?? "")]).suffix(20)))
        lock.unlock()
        NotificationCenter.default.post(name: ready, object: nil)
    }

    static func take(_ user: String) -> [Told] {
        lock.lock()
        defer { lock.unlock() }
        let all = read(), mine = all.filter { $0.user == user }
        if !mine.isEmpty { write(all.filter { $0.user != user }) }
        return mine
    }

    /// Signed out: nothing here is for the next person.
    static func forget() {
        lock.lock()
        defer { lock.unlock() }
        write([])
    }
}
