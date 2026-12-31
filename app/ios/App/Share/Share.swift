import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// "Share" in another app, and Kanbo in its list: a page or some words become a task, without leaving that app. A program of its own beside
/// Kanbo. It asks the function `device` (supabase/functions/_shared/device.ts) with this phone's own key. Android's is Capture.java.
final class ShareController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        mark("the window for sharing opens")
        let page = UIHostingController(rootView: ShareView(read: { [weak self] in await self?.taken() ?? Taken() }, leave: { [weak self] added in
            if added { self?.extensionContext?.completeRequest(returningItems: nil) } else { self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled)) }
        }))
        addChild(page)
        page.view.frame = view.bounds
        page.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(page.view)
        page.didMove(toParent: self)
    }

    private func taken() async -> Taken {
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        var link: URL?, text = ""
        for one in items.flatMap({ $0.attachments ?? [] }) {
            if link == nil, one.hasItemConformingToTypeIdentifier(UTType.url.identifier), let found = try? await one.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
                if !found.isFileURL { link = found }
            } else if text.isEmpty, one.hasItemConformingToTypeIdentifier(UTType.plainText.identifier), let found = try? await one.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                text = found
            }
        }
        // (Safari gives the page's name here; an app that shares words may give the same words once more)
        let name = (items.first?.attributedTitle ?? items.first?.attributedContentText)?.string ?? ""
        return Taken(name: name == text ? "" : name, text: text, link: link?.absoluteString ?? "")
    }
}

/// What came from the other app: what it's called above, the rest and the address in the notes.
struct Taken {
    var title = "", note = ""

    init() {}
    init(name: String, text: String, link: String) {
        var name = name.trimmingCharacters(in: .whitespacesAndNewlines), rest = text.trimmingCharacters(in: .whitespacesAndNewlines), link = link
        if link.isEmpty, let found = rest.range(of: "https?://\\S+", options: .regularExpression) { link = String(rest[found]) }
        if !link.isEmpty { rest = rest.replacingOccurrences(of: link, with: "").trimmingCharacters(in: .whitespacesAndNewlines) }
        if name.isEmpty {
            name = rest.split(separator: "\n", maxSplits: 1).first.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
            if name.count <= 200 { rest = String(rest.dropFirst(name.count)).trimmingCharacters(in: .whitespacesAndNewlines) }
        }
        if name.isEmpty, !link.isEmpty { name = URL(string: link)?.host()?.replacingOccurrences(of: "^www\\.", with: "", options: .regularExpression) ?? link }
        name = Taken.inOneLine(name)
        title = name.count > 200 ? name.prefix(199).trimmingCharacters(in: .whitespaces) + "…" : name
        note = [rest == title ? "" : rest, link].filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    static func inOneLine(_ words: String) -> String {
        words.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ")
    }
}

struct ShareView: View {
    let read: () async -> Taken
    /// true: it became a task
    let leave: (Bool) -> Void

    @Environment(\.colorScheme) private var scheme
    @State private var words = ""
    @State private var note = ""
    @State private var shared = ""
    @State private var why: String?
    @State private var busy = false
    @State private var done: String?
    @State private var id = UUID().uuidString   // (the same however often Add is pressed: sent twice, added once)
    private let me = Me.kept
    @FocusState private var typing: Bool

    init(read: @escaping () async -> Taken, leave: @escaping (Bool) -> Void) { (self.read, self.leave) = (read, leave) }

    private var said: String { Taken.inOneLine(words) }

    var body: some View {
        NavigationStack {
            Group {
                if let done {
                    ContentUnavailableView { Label(done, systemImage: "checkmark.circle") }
                } else if me == nil {
                    ContentUnavailableView("Not signed in", systemImage: "person.crop.circle", description: Text("Open Kanbo and sign in. Then share it again."))
                } else {
                    form
                }
            }
            .navigationTitle("Add a Task").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if done == nil { ToolbarItem(placement: .cancellationAction) { Button(me == nil ? "Close" : "Cancel") { leave(false) } } }
                if done == nil, me != nil {
                    ToolbarItem(placement: .confirmationAction) {
                        if busy { ProgressView() } else { Button("Add") { Task { await add() } }.disabled(said.isEmpty) }
                    }
                }
            }
        }
        .tint(scheme == .dark ? Color(red: 0xA6 / 255, green: 0x92 / 255, blue: 1) : Color(red: 0x76 / 255, green: 0x55 / 255, blue: 0xF8 / 255))
        .sensoryFeedback(.success, trigger: done) { _, now in now != nil }
        .task {
            let came = await read()
            (words, shared, note) = (came.title, came.title, came.note)
            mark("the window has what was shared")
            typing = true
        }
    }

    private var form: some View {
        Form {
            Section {
                TextField("What needs doing?", text: $words, axis: .vertical).lineLimit(1...5).focused($typing).submitLabel(.done).disabled(busy)
                    .onChange(of: words) { was, now in
                        guard now.contains(where: \.isNewline) else { return }
                        words = Taken.inOneLine(now)
                        // (Return adds it, as in Kanbo; lines that were pasted only become one)
                        if now.filter({ !$0.isNewline }) == was { Task { await add() } }
                    }
            } footer: {
                if let why { Text(why).foregroundStyle(.red) } else { Text("Write “tomorrow at 10” after it to set a date.") }
            }
            Section { TextField("Notes", text: $note, axis: .vertical).lineLimit(3...10).disabled(busy) }
        }
    }

    private func add() async {
        guard let me, !busy, !said.isEmpty else { return }
        busy = true; why = nil
        // what was left as it came is a name, and isn't read for a date
        let body = [said == shared ? "title" : "text": said, "note": note.trimmingCharacters(in: .whitespacesAndNewlines), "timezone": TimeZone.current.identifier, "at": ISO8601DateFormatter().string(from: Date())]
        let wish = Wish(id: id, path: "/task", body: body, title: said, page: "/today", user: me.user)
        switch await Door.ask(me, wish.path, "POST", wish.body, wish.id) {
        case .done(let task):
            let when = Door.when(task["date"] as? String, task["time"] as? String)
            await end("Added: \(task["title"] as? String ?? said)" + (when.map { ", \($0)" } ?? ""))
        case .no(let no): (why, busy) = (no, false)
        case .nobody:
            if Left.leave(wish) { await end("You're offline. It's kept on this phone, and added when you next open Kanbo.") } else { (why, busy) = ("You're offline. Try again when you have a connection.", false) }
        }
    }

    private func end(_ words: String) async {
        done = words
        AccessibilityNotification.Announcement(words).post()
        try? await Task.sleep(for: .seconds(words.count > 60 ? 2.4 : 1.4))
        leave(true)
    }
}
