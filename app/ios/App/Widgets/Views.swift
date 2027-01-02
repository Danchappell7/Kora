import AppIntents
import SwiftUI
import WidgetKit

/// How the widgets look: Kanbo's white and greys, purple the one colour, the phone's own letters.
enum Look {
    static let purple = Color(red: 0x76 / 255, green: 0x55 / 255, blue: 0xF8 / 255)
    /// for words and signs: on the dark page the same purple would be hard to read when it's small
    static func purple(_ dark: Bool) -> Color { dark ? Color(red: 0xA6 / 255, green: 0x92 / 255, blue: 1) : purple }
    static func paper(_ dark: Bool) -> Color { dark ? Color(red: 0x18 / 255, green: 0x19 / 255, blue: 0x1B / 255) : .white }
    static func ink(_ dark: Bool) -> Color { dark ? Color(white: 0.94) : Color(red: 0x23 / 255, green: 0x25 / 255, blue: 0x29 / 255) }
    static func quiet(_ dark: Bool) -> Color { dark ? Color(white: 0.66) : Color(red: 0x5C / 255, green: 0x5E / 255, blue: 0x63 / 255) }
    static func late(_ dark: Bool) -> Color { dark ? Color(red: 1, green: 0.55, blue: 0.5) : Color(red: 0.74, green: 0.16, blue: 0.14) }
    /// A page of Kanbo, which gets there as any link does (arrive, in src/lib/native.ts)
    static func page(_ path: String) -> URL { URL(string: "https://www.kanbo.co.uk" + path) ?? URL(string: "https://www.kanbo.co.uk/today")! }
}

/// (extra: an iPad's only, as wide as two large ones)
enum Size { case small, medium, large, extra }

/// On the Home Screen.
struct TodayView: View {
    let now: Moment, size: Size
    @Environment(\.colorScheme) private var scheme
    private var dark: Bool { scheme == .dark }
    private var items: [Today.Item] { now.day?.items ?? [] }
    private var left: Int { now.day?.left ?? 0 }

    var body: some View {
        Group {
            if !now.signedIn { said("Sign in to see your day", "Open Kanbo") } else if now.day == nil { said("Today isn't here yet", "Open Kanbo") } else if size == .small { small } else { list }
        }
        .foregroundStyle(Look.ink(dark))
        .widgetURL(Look.page("/today"))
        // a tick is there at once: without this the phone fades slowly from one list to the next. (Words have a fade of their own, the last line: on the test
        // phone it stood still half-way, a full ring beside words that weren't struck through yet)
        .animation(nil, value: now.day)
        .animation(nil, value: now.note)
        .contentTransition(.identity)
    }

    // MARK: Small: how many, and what's next

    private var small: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Today").font(.system(size: 13, weight: .medium)).foregroundStyle(Look.quiet(dark))
            if left == 0 { Spacer(minLength: 0); Text(clear).font(.system(size: 16, weight: .medium)); Spacer(minLength: 0) } else {
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Text("\(left)").font(.system(size: 34, weight: .semibold)).monospacedDigit().foregroundStyle(Look.purple(dark)).widgetAccentable()
                    Text("left").font(.system(size: 15)).foregroundStyle(Look.quiet(dark))
                }
                Spacer(minLength: 4)
                if let next = items.first(where: { !$0.done }) {
                    Text(next.title).font(.system(size: 14, weight: .medium)).lineLimit(2).privacySensitive()
                    if let when = when(next) { Text(when).font(.system(size: 12)).monospacedDigit().foregroundStyle(next.overdue ? Look.late(dark) : Look.quiet(dark)).padding(.top, 1) }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .combine)
    }

    // MARK: The others: a list to tick off

    /// As many as there's room for, never half of one: a medium one is 141 high on a small iPad and 170 on a large iPhone.
    private var list: some View {
        GeometryReader { room in
            let under: CGFloat = size == .medium ? 2 : 8, columns = size == .extra ? 2 : 1
            let low: CGFloat = size == .medium ? 28.5 : 35, high: CGFloat = size == .medium ? 32 : 37
            let free = { (spare: CGFloat) in room.size.height - 28 - under - spare }, fit = { (spare: CGFloat) in max(1, Int(free(spare) / low)) }
            // (a medium one says at its top how many there are, and has no line for the rest)
            let spare: CGFloat = size != .medium && left > items.prefix(fit(0) * columns).filter { !$0.done }.count ? 22 : 0
            let rows = fit(spare), tall = min(high, free(spare) / CGFloat(rows)), shown = Array(items.prefix(rows * columns)), more = left - shown.filter { !$0.done }.count
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 6) {
                    Text("Today").font(.system(size: 15, weight: .semibold))
                    Text(now.note ?? (left == 0 ? "" : "\(left) left")).font(.system(size: now.note == nil ? 13 : 12)).monospacedDigit().foregroundStyle(Look.quiet(dark)).lineLimit(2).minimumScaleFactor(0.8)
                    Spacer(minLength: 0)
                    Link(destination: Look.page("/?new=1")) {
                        Image(systemName: "plus").font(.system(size: 14, weight: .semibold)).foregroundStyle(Look.purple(dark)).widgetAccentable()
                            .frame(width: 28, height: 28).background(Look.purple.opacity(dark ? 0.24 : 0.1), in: Circle())
                    }
                    .accessibilityLabel("Add a task")
                }
                .frame(height: 28)
                .padding(.bottom, under)
                if shown.isEmpty { Spacer(minLength: 0); Text(clear).font(.system(size: 15)).foregroundStyle(Look.quiet(dark)).frame(maxWidth: .infinity); Spacer(minLength: 0) }
                // (down the first column, then down the second, as they're read)
                HStack(alignment: .top, spacing: 24) {
                    ForEach(0..<columns, id: \.self) { c in
                        let part = Array(shown.dropFirst(c * rows).prefix(rows))
                        if c == 0 || !part.isEmpty { VStack(spacing: 0) { ForEach(part) { row($0, tall) } }.frame(maxWidth: .infinity) }
                    }
                }
                if spare > 0, more > 0 { Text("+\(more) more").font(.system(size: 13)).foregroundStyle(Look.quiet(dark)).padding(.leading, 32).padding(.top, 6) }
                Spacer(minLength: 0)
            }
            .frame(width: room.size.width, height: room.size.height, alignment: .topLeading)
        }
    }

    private func row(_ item: Today.Item, _ tall: CGFloat) -> some View {
        HStack(spacing: 0) {
            // (the next one of a series is there already, so its tick isn't taken back here)
            if item.again == true { Ring.drawn(true, dark) } else {
                Toggle(isOn: item.done, intent: TickTask(item.id)) {}.toggleStyle(Ring(dark: dark)).accessibilityLabel(item.done ? "Reopen \(item.title)" : "Mark \(item.title) as done")
            }
            Link(destination: Look.page(item.path)) {
                HStack(spacing: 8) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(item.title).font(.system(size: 14)).strikethrough(item.done).lineLimit(1).foregroundStyle(item.done ? Look.quiet(dark) : Look.ink(dark)).privacySensitive()
                        if size != .medium, let place = item.place { Text(place).font(.system(size: 11)).lineLimit(1).foregroundStyle(Look.quiet(dark)).privacySensitive() }
                    }
                    Spacer(minLength: 0)
                    if !item.done, let when = when(item) { Text(when).font(.system(size: 12)).monospacedDigit().foregroundStyle(item.overdue ? Look.late(dark) : Look.quiet(dark)) }
                }
                .frame(maxHeight: .infinity)
                .contentShape(Rectangle())
            }
        }
        .frame(height: tall)
    }

    // MARK: Words

    private var clear: String { items.contains { $0.done } ? "All done for today" : "Nothing due today" }
    private func when(_ item: Today.Item) -> String? { item.overdue ? "Overdue" : Door.clock(item.time) }
    private func said(_ words: String, _ then: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(words).font(.system(size: 15, weight: .medium))
            Text(then).font(.system(size: 13)).foregroundStyle(Look.purple(dark))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: size == .small ? .bottomLeading : .center)
    }
}

/// The ring in front of a task, as in Kanbo.
struct Ring: ToggleStyle {
    let dark: Bool
    func makeBody(configuration: Configuration) -> some View { Ring.drawn(configuration.isOn, dark) }
    static func drawn(_ on: Bool, _ dark: Bool) -> some View {
        ZStack {
            Circle().strokeBorder(on ? Look.purple : Look.quiet(dark).opacity(0.7), lineWidth: 1.5)
            if on {
                Circle().fill(Look.purple)
                Image(systemName: "checkmark").font(.system(size: 9, weight: .bold)).foregroundStyle(.white)
            }
        }
        .widgetAccentable()
        .frame(width: 19, height: 19)
        .frame(width: 32, alignment: .leading)
        .frame(maxHeight: .infinity)
        .contentShape(Rectangle())
    }
}
