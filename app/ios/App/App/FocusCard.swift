import ActivityKit
import BackgroundTasks
import Foundation

/// Puts a focus block on the Lock Screen and in the Dynamic Island, changes it and takes it away, as the page says (src/lib/ring.ts, through RingPlugin).
/// It comes when the end of the block would be told (the same yes), and never when somebody has switched Live Activities off for Kanbo.
///
/// An iPhone lets an app take one away only while the app runs, or say in advance when it goes, and then it leaves the Dynamic Island at once. So it's
/// taken away whenever Kanbo runs for any reason, and the phone is asked to wake Kanbo at the end. Until then it says by itself that nothing runs
/// any more, or that it's still paused (its stale date), without the task's name.
enum FocusCard {
    /// as Info.plist lists it
    static let wake = "uk.co.kanbo.app.focus"
    /// how long a paused one has the task's name on it. (That it's paused stays true)
    private static let pause: TimeInterval = 30 * 60
    private static let upKey = "focus-card"

    /// What the page says: {title, onBreak, length, until, then}, or {title, onBreak, length, left} when it's paused. Times as the page counts them: thousandths of a second.
    static func read(_ said: [String: Any]?, _ now: Date = Date()) -> FocusNow? {
        guard let said, let length = said["length"] as? Double, length > 0 else { return nil }
        func time(_ name: String) -> Date? { (said[name] as? Double).map { Date(timeIntervalSince1970: $0 / 1000) } }
        let left = (said["left"] as? Double).map { $0 / 1000 }
        guard let until = left == nil ? time("until") : now.addingTimeInterval(pause) else { return nil }
        return FocusNow(title: short(said["title"] as? String ?? ""), onBreak: said["onBreak"] as? Bool ?? false, length: length / 1000, until: until, then: left == nil ? time("then") : nil, left: left)
    }

    /// Two lines of it are shown. The phone refuses a card with more than 4 KB in it, and one letter can be thirty bytes.
    static func short(_ title: String) -> String {
        var cut = String(title.prefix(160))
        while cut.utf8.count > 1000 { cut.removeLast() }
        return cut.count < title.count ? cut + "…" : cut
    }

    /// What stands there from now on. Nil: nothing.
    static func show(_ block: FocusNow?) {
        inLine {
            let kept = UserDefaults.standard
            guard let now = block?.at(Date()) else {
                kept.removeObject(forKey: upKey)
                return await end(cards)
            }
            await end(cards.filter { $0.content.state.at(Date()) == nil })
            let gone = now.gone.timeIntervalSince1970, here = cards
            if let card = here.first {
                await end(Array(here.dropFirst()))
                if !same(card.content.state, now) { await card.update(content(now)) }
                if now.left == nil { kept.set(gone, forKey: upKey) }
            } else {
                // somebody who swiped this one away doesn't get it back, and a paused one doesn't come by itself
                guard now.left == nil, kept.double(forKey: upKey) != gone, ActivityAuthorizationInfo().areActivitiesEnabled,
                      (try? Activity.request(attributes: FocusBlock(), content: content(now))) != nil else { return }
                kept.set(gone, forKey: upKey)
            }
            ask(at: cards.first?.content.state.until ?? now.until)   // (a pause that's only said again ends when it would have)
        }
    }

    /// Kanbo runs for a moment, or is open again: what's over goes, and a break that has begun is shown as one.
    @discardableResult static func tidy() -> Task<Void, Never> {
        inLine {
            // (the notice of its end can come a breath before its time)
            for card in cards {
                guard let now = card.content.state.at(Date(timeIntervalSinceNow: 1)) else { await end([card]); continue }
                if now != card.content.state { await card.update(content(now)) }
                ask(at: now.until)
            }
        }
    }

    /// Before Kanbo has finished starting, as Apple wants it.
    static func start() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: wake, using: nil) { woken in
            Task { await tidy().value; woken.setTaskCompleted(success: true) }
        }
        tidy()
    }

    // MARK: How

    private typealias Card = Activity<FocusBlock>
    private static var cards: [Card] { Card.activities.filter { $0.activityState == .active || $0.activityState == .stale } }
    private static func content(_ now: FocusNow) -> ActivityContent<FocusNow> { ActivityContent(state: now, staleDate: now.gone) }

    private static func end(_ all: [Card]) async {
        for card in all { await card.end(nil, dismissalPolicy: .immediate) }
        if cards.isEmpty { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: wake) }
    }

    /// The page says it again each time it comes to the front, and a pause goes on from when it began.
    private static func same(_ was: FocusNow, _ now: FocusNow) -> Bool {
        var again = now
        if was.left != nil, now.left != nil { again.until = was.until }
        return was == again
    }

    /// The phone wakes Kanbo when it suits it, never before this. (Not at all when somebody has switched that off, or has shut Kanbo themselves)
    private static func ask(at: Date) {
        guard at > Date() else { return }   // (a pause that has lost its name already: there's nothing more to do to it)
        let request = BGAppRefreshTaskRequest(identifier: wake)
        request.earliestBeginDate = at
        try? BGTaskScheduler.shared.submit(request)
    }

    /// One after the other: what was said last is what stands there.
    private static let gate = NSLock()
    private static var line = Task<Void, Never> {}
    @discardableResult private static func inLine(_ go: @escaping () async -> Void) -> Task<Void, Never> {
        gate.withLock {
            let before = line, next = Task { await before.value; await go() }
            line = next
            return next
        }
    }
}
