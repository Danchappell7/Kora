import AppIntents
import SwiftUI
import WidgetKit

@main
struct KanboWidgets: WidgetBundle {
    var body: some Widget {
        TodayWidget()
        AddControl()
        FocusLive()
    }
}

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "today", provider: Moments()) { Fitted(now: $0) }
            .configurationDisplayName("Today")
            .description("See what's due today and tick it off.")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .systemExtraLarge, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

/// "Add a Task" in Control Center, on the Lock Screen and on the Action button.
struct AddControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "add") {
            ControlWidgetButton(action: OpenKanbo()) { Label("Add a Task", systemImage: "plus") }
        }
        .displayName("Add a Task")
        .description("Add a task in one tap.")
    }
}

/// The one that belongs where the person has put it.
struct Fitted: View {
    let now: Moment
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme
    private var left: Int { now.day?.left ?? 0 }
    private var next: Today.Item? { now.day?.items.first { !$0.done } }

    var body: some View {
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: -1) {
                    Text(now.signedIn ? "\(left)" : "–").font(.system(size: 22, weight: .semibold)).monospacedDigit().widgetAccentable()
                    Text("left").font(.system(size: 11))
                }
            }
            .accessibilityElement().accessibilityLabel(now.signedIn ? "\(left) left today" : "Sign in to see your day")
            .widgetURL(Look.page("/today")).containerBackground(.clear, for: .widget)
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                if let next {
                    Text(next.title).font(.system(size: 15, weight: .semibold)).lineLimit(left > 1 ? 1 : 2).privacySensitive().widgetAccentable()
                    Text(next.overdue ? "Overdue" : Door.clock(next.time) ?? "Today").font(.system(size: 13)).monospacedDigit()
                    if left > 1 { Text("\(left - 1) more today").font(.system(size: 13)).foregroundStyle(.secondary) }
                } else { Text(now.signedIn ? "Nothing due today" : "Sign in to see your day").font(.system(size: 14, weight: .medium)) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .widgetURL(Look.page(next?.path ?? "/today")).containerBackground(.clear, for: .widget)
        case .accessoryInline:
            Text(!now.signedIn ? "Sign in to Kanbo" : left > 0 ? "\(left) left today" : "Nothing due today").widgetURL(Look.page("/today")).containerBackground(.clear, for: .widget)
        default:
            TodayView(now: now, size: family == .systemSmall ? .small : family == .systemMedium ? .medium : family == .systemExtraLarge ? .extra : .large).containerBackground(Look.paper(scheme == .dark), for: .widget)
        }
    }
}
