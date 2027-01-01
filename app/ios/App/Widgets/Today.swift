import AppIntents
import Foundation
import WidgetKit

/// Today's tasks as the function `device` gives them (GET /today, supabase/functions/_shared/device.ts), with what's been ticked here since.
struct Today: Codable {
    struct Item: Codable, Identifiable, Equatable {
        let id: String, title: String
        let time: String?, place: String?
        let overdue: Bool
        var done: Bool
        let path: String
        /// what it was before it was ticked here; and whether that made the next one of a series
        var was: String?, again: Bool?
    }
    struct Day: Codable, Equatable {
        let date: String
        var left: Int
        var items: [Item]
    }
    var days: [Day]
    // ours
    var user: String?, got: Date?, ticked: Date?, failed: String?

    /// Kept for when nobody answers. It has people's own words in it, so it's shut until the phone has been unlocked once, and never in a backup.
    private static var file: URL? {
        let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        if let folder { try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
        return folder?.appendingPathComponent("today.json")
    }
    static func kept(for user: String) -> Today? {
        guard let file, let data = try? Data(contentsOf: file), let all = try? JSONDecoder().decode(Today.self, from: data), all.user == user else { return nil }
        return all
    }
    func keep() {
        guard var file = Today.file, let data = try? JSONEncoder().encode(self) else { return }
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        var out = URLResourceValues()
        out.isExcludedFromBackup = true
        try? file.setResourceValues(out)
    }
    static func forget() { if let file { try? FileManager.default.removeItem(at: file) } }

    /// As Kanbo has it now, or as it was last seen. nil: nobody is signed in here.
    static func now() async -> (Today?, signedIn: Bool) {
        guard let me = Me.kept else { forget(); return (nil, false) }
        let before = kept(for: me.user)
        // what was ticked a moment ago stays where it is, struck through, so that a slip can be taken back
        if let before, let ticked = before.ticked, Date().timeIntervalSince(ticked) < 60 { return (before, true) }
        let zone = TimeZone.current.identifier.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        switch await Door.ask(me, "/today?place=all&timezone=\(zone)", "GET") {
        case .done(let said):
            guard let data = try? JSONSerialization.data(withJSONObject: said), var all = try? JSONDecoder().decode(Today.self, from: data) else { return (before, true) }
            all.user = me.user
            all.got = Date()
            all.keep()
            return (all, true)
        case .out: forget(); return (nil, false)
        case .no, .nobody: return (before, true)
        }
    }

    /// Shown at once, then asked of Kanbo, and put back when it doesn't take it.
    static func tick(_ id: String) async {
        guard let me = Me.kept, var all = kept(for: me.user) else { return }
        func place(in all: Today) -> (Int, Int)? {
            for d in all.days.indices { if let i = all.days[d].items.firstIndex(where: { $0.id == id }) { return (d, i) } }
            return nil
        }
        guard let (d, i) = place(in: all) else { return }
        let item = all.days[d].items[i]
        all.days[d].items[i].done.toggle()
        all.days[d].left = max(0, all.days[d].left + (item.done ? 1 : -1))
        all.failed = nil
        all.ticked = Date()
        all.keep()
        WidgetCenter.shared.reloadAllTimelines()
        mark("a tick is shown")
        let answer = await Door.ask(me, "/task/\(id)/\(item.done ? "reopen" : "done")", "POST", item.done ? ["was": item.was ?? "todo"] : [:])
        mark("a tick was answered")
        // (read again: another one may have been ticked meanwhile)
        guard var now = kept(for: me.user), let (e, k) = place(in: now) else { return }
        func back(_ why: String) {
            now.days[e].items[k].done = item.done
            now.days[e].left = max(0, now.days[e].left + (item.done ? -1 : 1))
            now.failed = why
        }
        switch answer {
        case .done(let said):
            now.days[e].items[k].was = said["was"] as? String
            now.days[e].items[k].again = said["next"] != nil
        case .no(let why): back(why)
        case .out: back(Door.signIn)
        case .nobody: back("Not saved. You're offline.")
        }
        now.ticked = Date()
        now.keep()
    }
}

/// The ring in front of a task. (Never offered in Shortcuts: it means nothing without the widget.)
struct TickTask: AppIntent {
    static let title: LocalizedStringResource = "Tick Off a Task"
    static let isDiscoverable = false
    @Parameter(title: "Task") var task: String
    init() {}
    init(_ task: String) { self.task = task }
    func perform() async throws -> some IntentResult {
        await Today.tick(task)
        return .result()
    }
}

/// What a widget shows from this moment on.
struct Moment: TimelineEntry {
    let date: Date
    var signedIn = true
    /// nil: Kanbo hasn't been asked yet, or never answered
    var day: Today.Day?
    /// "Updated 14:05" when it's an old one, or why a tick didn't save
    var note: String?

    static let example = Moment(date: Date(), day: Today.Day(date: "", left: 4, items: [
        .init(id: "1", title: "Send the invoice", time: "15:00", place: "Website", overdue: false, done: false, path: "/today"),
        .init(id: "2", title: "Call the printer", time: nil, place: "Shop refit", overdue: false, done: false, path: "/today"),
        .init(id: "3", title: "Check the brief", time: nil, place: "Website", overdue: false, done: false, path: "/today"),
        .init(id: "4", title: "Order the new sign", time: nil, place: "Shop refit", overdue: false, done: false, path: "/today"),
    ]))
}

struct Moments: TimelineProvider {
    func placeholder(in context: Context) -> Moment { .example }

    func getSnapshot(in context: Context, completion: @escaping (Moment) -> Void) {
        if context.isPreview { return completion(.example) }
        Task { completion(await Moments.next().entries[0]) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Moment>) -> Void) {
        Task { completion(await Moments.next()) }
    }

    /// Now, and what changes at midnight. Asked again every half an hour, which is about as often as an iPhone lets a widget.
    static func next(_ now: Date = Date()) async -> Timeline<Moment> {
        let (all, signedIn) = await Today.now(), midnight = Calendar.current.startOfDay(for: now.addingTimeInterval(26 * 3600))
        guard signedIn else { return Timeline(entries: [Moment(date: now, signedIn: false)], policy: .after(now.addingTimeInterval(6 * 3600))) }
        func day(_ at: Date) -> Today.Day? { all?.days.first { $0.date == name(at) } }
        let old = all?.got.flatMap { now.timeIntervalSince($0) > 3 * 3600 ? "Updated \($0.formatted(date: .omitted, time: .shortened))" : nil }
        var entries = [Moment(date: now, day: day(now), note: all?.failed ?? old)]
        if let tomorrow = day(midnight) { entries.append(Moment(date: midnight, day: tomorrow)) }
        return Timeline(entries: entries, policy: .after(min(now.addingTimeInterval(30 * 60), midnight.addingTimeInterval(60))))
    }
    /// 2026-12-31, by this phone's clock
    private static func name(_ at: Date) -> String {
        let d = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: at)
        return String(format: "%04d-%02d-%02d", d.year ?? 0, d.month ?? 0, d.day ?? 0)
    }
}
