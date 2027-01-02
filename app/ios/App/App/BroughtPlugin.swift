import Capacitor
import Foundation

/// The pictures and files that wait on this phone for their tasks (Shared/Brought.swift), for Kanbo's page, which puts them there
/// (src/lib/brought.ts). Android's is BroughtPlugin.java.
@objc(BroughtPlugin)
final class BroughtPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "BroughtPlugin"
    let jsName = "Brought"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(#selector(list(_:))), CAPPluginMethod(#selector(piece(_:))), CAPPluginMethod(#selector(done(_:))),
        CAPPluginMethod(#selector(out(_:))), CAPPluginMethod(#selector(drop(_:))), CAPPluginMethod(#selector(forget(_:)))
    ]

    override func load() {
        NotificationCenter.default.addObserver(forName: Brought.ready, object: nil, queue: .main) { [weak self] _ in self?.notifyListeners("ready", data: [:]) }
    }

    /// All of this person's: what goes on a task, and what Kanbo wouldn't have, with the words. `tasks`: how many tasks aren't in Kanbo yet and
    /// still can be, with pictures or without. Those are sent on their way first.
    @objc func list(_ call: CAPPluginCall) {
        let user = call.getString("user") ?? "", here = Brought.waiting(user)
        let tasks = Set((Waiting.all + Left.all).filter { $0.user == user && $0.path == "/task" }.map(\.id)).union(here.map(\.wish.id)).subtracting(here.filter { $0.task != nil || $0.no }.map(\.wish.id))
        if !tasks.isEmpty { DispatchQueue.main.async { Notices.shared.sendWaiting() } }
        call.resolve(["tasks": tasks.count, "items": here.filter { $0.no || !$0.files.isEmpty }.map { it in
            var said: [String: Any] = ["id": it.wish.id, "title": it.wish.title, "no": it.no, "sent": it.sent, "files": it.files.map { ["id": $0.id, "name": $0.name, "mime": $0.mime, "size": $0.size] as [String: Any] }]
            said["task"] = it.task
            if it.no { (said["words"], said["note"], said["why"]) = (it.wish.body["text"] ?? it.wish.body["title"] ?? it.wish.body["body"], it.wish.body["note"], it.why) }
            said["reply"] = it.wish.path.hasSuffix("/reply")
            return said
        }])
    }

    /// A piece of one, as text: a large one in one go would be in memory several times over.
    @objc func piece(_ call: CAPPluginCall) {
        guard let at = Brought.file(call.getString("item") ?? "", call.getString("file") ?? ""), let file = try? FileHandle(forReadingFrom: at) else { return call.reject("It isn't there") }
        defer { try? file.close() }
        do {
            try file.seek(toOffset: UInt64(max(0, call.getInt("at") ?? 0)))
            call.resolve(["data": (try file.read(upToCount: max(1, call.getInt("size") ?? 0)) ?? Data()).base64EncodedString()])
        } catch { call.reject(error.localizedDescription) }
    }

    /// Kanbo's server has it.
    @objc func done(_ call: CAPPluginCall) {
        Brought.done(call.getString("item") ?? "", call.getString("file") ?? "")
        call.resolve([:])
    }

    /// Their addresses for the phone's own Share sheet, under their own names. They're copies: an app that's given one may still be reading it
    /// after the sheet has gone.
    @objc func out(_ call: CAPPluginCall) {
        let disk = FileManager.default
        guard let it = Brought.read(call.getString("item") ?? ""), let cache = disk.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent("brought", isDirectory: true) else { return call.reject("It isn't there") }
        try? disk.removeItem(at: cache)
        var all: [String] = []
        for (i, one) in it.files.enumerated() {
            guard let from = Brought.file(it.wish.id, one.id) else { continue }
            let place = cache.appendingPathComponent("\(i + 1)", isDirectory: true), to = place.appendingPathComponent(one.name)
            do {
                try disk.createDirectory(at: place, withIntermediateDirectories: true)
                try disk.copyItem(at: from, to: to)
                all.append(to.absoluteString)
            } catch { return call.reject(error.localizedDescription) }
        }
        call.resolve(["files": all])
    }

    /// The person has it somewhere else now, or doesn't want it.
    @objc func drop(_ call: CAPPluginCall) {
        Brought.drop(call.getString("item") ?? "")
        call.resolve([:])
    }

    /// Somebody signs out, and has said that the pictures and files that wait may go: what they wrote stays for them. `all`: their account is gone,
    /// and everything of theirs goes, a reply that waits as well.
    @objc func forget(_ call: CAPPluginCall) {
        let user = call.getString("user") ?? "", all = call.getBool("all") == true
        DispatchQueue.main.async {   // (where the waiting ones are read and written)
            for it in Brought.waiting(user) { if all { Brought.drop(it.wish.id) } else { it.letGo() } }
            if all { Left.forget(user); Waiting.forget(user) }
            if let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first { try? FileManager.default.removeItem(at: cache.appendingPathComponent("brought")) }
            call.resolve([:])
        }
    }
}
