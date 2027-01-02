import ActivityKit
import SwiftUI
import WidgetKit

/// A focus block while it runs (App/FocusCard.swift puts it there). A press on it, wherever it is, opens the focus page. There are no buttons on it: the
/// block lives in Kanbo's page, which sleeps or is shut, and would count minutes that somebody had paused out here.
struct FocusLive: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: FocusBlock.self) { card in
            FocusOnLock(now: card.isStale ? card.state.at(.distantFuture) : card.state).widgetURL(FocusLook.page)
        } dynamicIsland: { card in
            let now = card.isStale ? card.state.at(.distantFuture) : card.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { FocusKind(now: now, dark: true).padding(.leading, 4) }
                DynamicIslandExpandedRegion(.trailing) { if let now { FocusTime(now: now, size: 22).foregroundStyle(.white).padding(.trailing, 4) } }
                DynamicIslandExpandedRegion(.bottom) { FocusRest(now: now, dark: true).padding(.horizontal, 4) }
            } compactLeading: {
                FocusSign(now: now, dark: true)
            } compactTrailing: {
                if let now { FocusTime(now: now, size: 14).foregroundStyle(Look.purple(true)) }
            } minimal: {
                FocusSmall(now: now)
            }
            .widgetURL(FocusLook.page)
            .keylineTint(Look.purple)
        }
    }
}

enum FocusLook {
    static let page = Look.page("/?focus=1")
    /// When its time is over and Kanbo hasn't run since: true at any hour, and no name in it. (That the time is up, the notice says.)
    static let over = "No focus block is running"
    static func kind(_ now: FocusNow) -> String { now.left != nil ? "Paused" : now.onBreak ? "Break" : "Focus" }
    /// 24:59, or 1:05:00
    static func clock(_ seconds: Double) -> String {
        let all = max(0, Int(seconds.rounded())), rest = String(format: "%02d:%02d", all / 60 % 60, all % 60)
        return all >= 3600 ? "\(all / 3600):\(rest)" : all < 600 ? String(rest.dropFirst()) : rest
    }
}

/// The card on the Lock Screen, and in front of everything else on a phone without a Dynamic Island. Nil: it's over.
struct FocusOnLock: View {
    let now: FocusNow?
    @Environment(\.colorScheme) private var scheme
    private var dark: Bool { scheme == .dark }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                FocusKind(now: now, dark: dark)
                Spacer(minLength: 0)
                if let now { FocusTime(now: now, size: 28).foregroundStyle(Look.ink(dark)) }
            }
            FocusRest(now: now, dark: dark)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .activityBackgroundTint(Look.paper(dark))
        .activitySystemActionForegroundColor(Look.ink(dark))
    }
}

/// The little clock, or the sign for a pause.
struct FocusSign: View {
    let now: FocusNow?, dark: Bool
    var body: some View {
        Image(systemName: now?.left != nil ? "pause.fill" : "timer").font(.system(size: 14, weight: .semibold)).foregroundStyle(now == nil ? Look.quiet(dark) : Look.purple(dark))
            .accessibilityLabel(now.map(FocusLook.kind) ?? FocusLook.over)
    }
}

struct FocusKind: View {
    let now: FocusNow?, dark: Bool
    var body: some View {
        HStack(spacing: 6) {
            FocusSign(now: now, dark: dark).accessibilityHidden(true)
            Text(now.map(FocusLook.kind) ?? "Kanbo").font(.system(size: 15, weight: .medium)).foregroundStyle(Look.quiet(dark)).lineLimit(1)
        }
    }
}

/// Counts down by itself. (Such a text takes all the room there is, so one that stands still, as wide as it can get, says how much it needs.)
struct FocusTime: View {
    let now: FocusNow, size: CGFloat
    var body: some View {
        Group {
            if let left = now.left { Text(FocusLook.clock(left)) } else {
                Text(now.length >= 3600 ? "0:00:00" : "00:00").hidden().overlay(alignment: .trailing) {
                    Text(timerInterval: now.until.addingTimeInterval(-now.length)...now.until, countsDown: true).multilineTextAlignment(.trailing)
                }
            }
        }
        .font(.system(size: size, weight: .semibold)).monospacedDigit().lineLimit(1)
    }
}

/// The task, how far it is, and what comes after.
struct FocusRest: View {
    let now: FocusNow?, dark: Bool
    var body: some View {
        if let now {
            VStack(alignment: .leading, spacing: 8) {
                if !now.title.isEmpty { Text(now.title).font(.system(size: 16, weight: .semibold)).foregroundStyle(Look.ink(dark)).lineLimit(2).truncationMode(.tail).privacySensitive() }
                bar(now).tint(Look.purple(dark))
                if let then = now.then {
                    HStack(spacing: 4) {
                        Text("Then a break")
                        Text(timerInterval: now.until...then, countsDown: true).monospacedDigit()
                    }
                    .font(.system(size: 13)).foregroundStyle(Look.quiet(dark)).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            Text(FocusLook.over).font(.system(size: 15)).foregroundStyle(Look.ink(dark)).lineLimit(2)
        }
    }
    @ViewBuilder private func bar(_ now: FocusNow) -> some View {
        if let left = now.left { ProgressView(value: min(1, max(0, 1 - left / now.length))).accessibilityHidden(true) } else {
            ProgressView(timerInterval: now.until.addingTimeInterval(-now.length)...now.until, countsDown: false, label: {}, currentValueLabel: {}).accessibilityHidden(true)
        }
    }
}

/// Where another app's shares the Dynamic Island with it: a ring that fills.
struct FocusSmall: View {
    let now: FocusNow?
    var body: some View {
        if let now, now.left == nil {
            ProgressView(timerInterval: now.until.addingTimeInterval(-now.length)...now.until, countsDown: false, label: {}, currentValueLabel: {})
                .progressViewStyle(.circular).tint(Look.purple(true)).accessibilityLabel(FocusLook.kind(now))
        } else { FocusSign(now: now, dark: true) }
    }
}
