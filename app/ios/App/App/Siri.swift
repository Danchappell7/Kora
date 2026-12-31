import AppIntents
import Foundation

/// What Siri, Shortcuts, Spotlight and the Action button can ask of Kanbo without opening it. The function `device` does it
/// (supabase/functions/_shared/device.ts), with this phone's own key, and reads the words as Kanbo does everywhere: "tomorrow at 10".

/// "Add a task in Kanbo". It only adds, so a locked phone does it too.
struct AddTask: AppIntent {
    static let title: LocalizedStringResource = "Add a Task"
    static let description = IntentDescription("Adds a task to Kanbo. Say it the way you'd write it, like “Call the printer tomorrow at 10”.")
    static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

    @Parameter(title: "Task", requestValueDialog: "What needs doing?")
    var words: String

    static var parameterSummary: some ParameterSummary { Summary("Add \(\.$words) to Kanbo") }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        .result(dialog: IntentDialog(stringLiteral: await add()))
    }

    private func add() async -> String {
        let said = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !said.isEmpty else { return "There was nothing to add." }
        guard let me = Me.kept else { return Door.signIn }
        let wish = Wish(path: "/task", body: ["text": said, "timezone": TimeZone.current.identifier, "at": ISO8601DateFormatter().string(from: Date())], title: said, page: "/today", user: me.user)
        switch await Door.ask(me, wish.path, "POST", wish.body, wish.id) {
        case .done(let task):
            let when = Door.when(task["date"] as? String, task["time"] as? String)
            return "Added: \(task["title"] as? String ?? said)" + (when.map { ", \($0)." } ?? ". No date set.")
        case .no(let why): return why
        case .nobody:
            Waiting.add(wish)
            return "You're offline. It's kept on this phone, and added when you next open Kanbo."
        }
    }
}

/// "What's on today in Kanbo". It reads titles out, so the phone has to be unlocked.
struct TodaysTasks: AppIntent {
    static let title: LocalizedStringResource = "What's on Today"
    static let description = IntentDescription("Tells you what's due today in Kanbo, and what's overdue.")
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    func perform() async throws -> some IntentResult & ProvidesDialog {
        .result(dialog: IntentDialog(stringLiteral: await today()))
    }

    private func today() async -> String {
        guard let me = Me.kept else { return Door.signIn }
        let zone = TimeZone.current.identifier.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        switch await Door.ask(me, "/today?place=all&timezone=\(zone)", "GET") {
        case .done(let all):
            guard let day = (all["days"] as? [[String: Any]])?.first, let left = day["left"] as? Int, left > 0 else { return "Nothing is due today." }
            let late = day["overdue"] as? Int ?? 0, first = (day["items"] as? [[String: Any]])?.first
            var words = left == 1 ? "You have 1 task today." : "You have \(left) tasks today."
            if let title = first?["title"] as? String { words += " First: \(title)" + (Door.clock(first?["time"] as? String).map { ", at \($0)." } ?? ".") }
            if late > 0 { words += late == 1 ? " 1 is overdue." : " \(late) are overdue." }
            return words
        case .no(let why): return why
        case .nobody: return "You're offline. Try again when you have a connection."
        }
    }
}

/// There as soon as Kanbo is installed. (Each phrase has to hold the app's name, and can't hold the task: Siri asks for that.)
struct KanboShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: AddTask(), phrases: ["Add a task in \(.applicationName)", "Add a task to \(.applicationName)", "New task in \(.applicationName)"], shortTitle: "Add a Task", systemImageName: "plus")
        AppShortcut(intent: TodaysTasks(), phrases: ["What's on today in \(.applicationName)", "What's due today in \(.applicationName)"], shortTitle: "What's on Today", systemImageName: "sun.max")
    }
    static let shortcutTileColor: ShortcutTileColor = .purple
}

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
