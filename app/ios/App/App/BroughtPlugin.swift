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

    /// All of this person's. What Kanbo hasn't heard of yet (shared without a connection) is sent on its way first.
    @objc func list(_ call: CAPPluginCall) {
        let here = Brought.waiting(call.getString("user") ?? "")
        if here.contains(where: { $0.task == nil && !$0.no }) { DispatchQueue.main.async { Notices.shared.sendWaiting() } }
        call.resolve(["items": here.map { it in
            var said: [String: Any] = ["id": it.wish.id, "title": it.wish.title, "no": it.no, "sent": it.sent, "files": it.files.map { ["id": $0.id, "name": $0.name, "mime": $0.mime, "size": $0.size] as [String: Any] }]
            said["task"] = it.task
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

    /// The person has them somewhere else now, or doesn't want them.
    @objc func drop(_ call: CAPPluginCall) {
        Brought.drop(call.getString("item") ?? "")
        call.resolve([:])
    }

    /// Somebody signs out, and has said that what waits may go.
    @objc func forget(_ call: CAPPluginCall) {
        Brought.waiting(call.getString("user") ?? "").forEach { Brought.drop($0.wish.id) }
        if let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first { try? FileManager.default.removeItem(at: cache.appendingPathComponent("brought")) }
        call.resolve([:])
    }
}
