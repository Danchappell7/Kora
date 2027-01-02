import ActivityKit
import Foundation

/// A focus block on the Lock Screen and in the Dynamic Island: what Kanbo (App/FocusCard.swift) tells the widgets' program, which draws it
/// (Widgets/FocusView.swift). All of it goes by the clock, as Kanbo sleeps while it stands there.
struct FocusNow: Codable, Hashable {
    /// the task's. Empty: there's none, or its name isn't shown outside Kanbo
    var title: String
    var onBreak: Bool
    /// in seconds, all of what runs now
    var length: Double
    /// when it's over. Paused: when its name goes
    var until: Date
    /// the break that follows by itself, and when that's over
    var then: Date?
    /// paused, with so many seconds left
    var left: Double?

    /// From here on there's nothing true left to show, or (paused) no name.
    var gone: Date { then ?? until }

    /// The same block at another moment: a Pomodoro has gone into its break, a paused one is still paused but doesn't say any more in what, or (nil)
    /// it's over.
    func at(_ now: Date) -> FocusNow? {
        if now < until { return self }
        if left != nil { return FocusNow(title: "", onBreak: onBreak, length: length, until: until, left: left) }
        guard let then, now < then else { return nil }
        return FocusNow(title: title, onBreak: true, length: then.timeIntervalSince(until), until: then)
    }
}

struct FocusBlock: ActivityAttributes { typealias ContentState = FocusNow }
