import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// "Share" in another app, and Kanbo in its list: a page or some words become a task, without leaving that app. A program of its own beside
/// Kanbo. It asks the function `device` (supabase/functions/_shared/device.ts) with this phone's own key. Android's is Capture.java.
final class ShareController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        mark("the window for sharing opens")
        let id = UUID().uuidString, all = attachments
        let page = UIHostingController(rootView: ShareView(id: id, files: all.contains { $0.isFile }, read: { [weak self] in await self?.taken(id) ?? Taken() }, leave: { [weak self] added in
            if !added { Brought.drop(id) }
            if added { self?.extensionContext?.completeRequest(returningItems: nil) } else { self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled)) }
        }))
        addChild(page)
        page.view.frame = view.bounds
        page.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(page.view)
        page.didMove(toParent: self)
    }

    private var items: [NSExtensionItem] { extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? [] }
    private var attachments: [NSItemProvider] { items.flatMap { $0.attachments ?? [] } }

    private func taken(_ id: String) async -> Taken {
        var link: URL?, text = "", files: [NSItemProvider] = [], page: Page?
        for one in attachments {
            if let found = await Page(one) {
                page = found
            } else if one.isFile {
                files.append(one)
            } else if link == nil, one.hasItemConformingToTypeIdentifier(UTType.url.identifier), let found = try? await one.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
                if !found.isFileURL { link = found }
            } else if text.isEmpty, one.hasItemConformingToTypeIdentifier(UTType.plainText.identifier), let found = try? await one.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                text = found
            }
        }
        if let page, files.isEmpty { return Taken(name: page.title, text: page.words, link: page.address.isEmpty ? link?.absoluteString ?? "" : page.address) }
        // (Safari gives the page's name here; an app that shares words may give the same words once more)
        let name = (items.first?.attributedTitle ?? items.first?.attributedContentText)?.string ?? ""
        if files.isEmpty { return Taken(name: name == text ? "" : name, text: text, link: link?.absoluteString ?? "") }
        return Taken(files: await Taking.take(files, for: id), text: text, link: link?.absoluteString ?? "")
    }
}

/// What Safari says of a page itself (Page.js, beside this): its name, its address, and the words that were selected on it.
struct Page {
    let title: String, address: String, words: String
    static let most = 2000

    init?(_ one: NSItemProvider) async {
        guard one.hasItemConformingToTypeIdentifier(UTType.propertyList.identifier), let all = try? await one.loadItem(forTypeIdentifier: UTType.propertyList.identifier) as? [String: Any],
              let said = all[NSExtensionJavaScriptPreprocessingResultsKey] as? [String: Any] else { return nil }
        self.init(said)
    }
    init(_ said: [String: Any]) {
        let words = (said["words"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines), at = said["address"] as? String ?? ""
        title = said["title"] as? String ?? ""
        address = at.range(of: "^https?://", options: [.regularExpression, .caseInsensitive]) == nil ? "" : at
        self.words = words.count > Page.most ? words.prefix(Page.most - 1).trimmingCharacters(in: .whitespacesAndNewlines) + "…" : words
    }
}

/// What came from the other app: what it's called above, the rest and the address in the notes.
struct Taken {
    var title = "", note = "", files = Taking()

    init() {}
    /// A picture's name says nothing ("IMG_0231"): what's to be done with it is asked. A file's says what it's about.
    init(files: Taking, text: String, link: String) {
        self.init(name: "", text: text, link: link, site: false)
        if title.isEmpty { title = files.all.first { $0.look == nil }?.file.name ?? "" }
        self.files = files
    }
    /// `site`: with nothing else to go by it's called after the page's site
    init(name: String, text: String, link: String, site: Bool = true) {
        var name = name.trimmingCharacters(in: .whitespacesAndNewlines), rest = text.trimmingCharacters(in: .whitespacesAndNewlines), link = link
        // (it moves out of the words. Where it's only how another address begins, as a site's first page is, that other one stays whole)
        if link.isEmpty, let found = rest.range(of: "https?://\\S+", options: .regularExpression) {
            link = String(rest[found])
            rest.removeSubrange(found)
        } else if !link.isEmpty {
            rest = rest.replacingOccurrences(of: "(?<!\\S)" + NSRegularExpression.escapedPattern(for: link) + "(?!\\S)", with: "", options: .regularExpression)
        }
        rest = rest.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty {
            name = rest.split(separator: "\n", maxSplits: 1).first.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
            if name.count <= 200 { rest = String(rest.dropFirst(name.count)).trimmingCharacters(in: .whitespacesAndNewlines) }
        }
        if name.isEmpty, site, !link.isEmpty { name = URL(string: link)?.host()?.replacingOccurrences(of: "^www\\.", with: "", options: .regularExpression) ?? link }
        name = Taken.inOneLine(name)
        title = name.count > 200 ? name.prefix(199).trimmingCharacters(in: .whitespaces) + "…" : name
        note = [rest == title ? "" : rest, link].filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    static func inOneLine(_ words: String) -> String {
        words.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ")
    }
}

/// The window was closed while Kanbo was being asked. What it's asking for isn't taken back then. (An object, as it's read after the window has gone)
private final class Gone { var yes = false }

struct ShareView: View {
    let id: String   // (the same however often Add is pressed: sent twice, added once. Its pictures wait under it)
    let files: Bool   // there are some: they take a moment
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
    @State private var taken: Taking?
    @State private var when = When.none
    @State private var place = ""   // (none chosen: Personal, as always)
    @State private var instead: String?   // it isn't where it was to go
    @State private var gone = Gone()
    private let me: Me?
    private let places: [Places.One]
    @FocusState private var typing: Bool

    init(id: String, files: Bool, read: @escaping () async -> Taken, leave: @escaping (Bool) -> Void) {
        (self.id, self.files, self.read, self.leave) = (id, files, read, leave)
        me = Me.kept
        places = me.map { Places.kept($0.user) } ?? []
    }

    private var said: String { Taken.inOneLine(words) }
    /// What's still to be said once it's added.
    private var more: String { [instead, taken?.later].compactMap { $0 }.joined(separator: " ") }

    var body: some View {
        NavigationStack {
            Group {
                if let done {
                    ContentUnavailableView { Label(done, systemImage: "checkmark.circle") } description: { if !more.isEmpty { Text(more) } }
                } else if me == nil {
                    ContentUnavailableView("Not signed in", systemImage: "person.crop.circle", description: Text("Open Kanbo and sign in. Then share it again."))
                } else {
                    form
                }
            }
            .navigationTitle("Add a Task").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if done == nil { ToolbarItem(placement: .cancellationAction) { Button(me == nil ? "Close" : "Cancel") { gone.yes = busy; leave(busy) } } }   // (once Add has been pressed it's only the window that closes)
                if done == nil, me != nil {
                    ToolbarItem(placement: .confirmationAction) {
                        if busy { ProgressView() } else { Button("Add") { Task { await add() } }.disabled(said.isEmpty || taken == nil) }
                    }
                }
            }
        }
        .tint(scheme == .dark ? Color(red: 0xA6 / 255, green: 0x92 / 255, blue: 1) : Color(red: 0x76 / 255, green: 0x55 / 255, blue: 0xF8 / 255))
        .sensoryFeedback(.success, trigger: done) { _, now in now != nil }
        .task {
            guard me != nil else { return }   // (nobody to keep it for)
            if files { typing = true }
            let came = await read()
            // (pictures take a moment: what was typed meanwhile stays)
            if words.isEmpty { words = came.title }
            if note.isEmpty { note = came.note }
            (shared, taken) = (came.title, came.files)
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
            if files { Section { Pictures(taken: taken) } footer: { if let taken { Text((taken.no + [taken.later].compactMap { $0 }).joined(separator: "\n")) } } }
            Section { TextField("Notes", text: $note, axis: .vertical).lineLimit(3...10).disabled(busy) }
            Section {
                Picker("When", selection: $when) { ForEach(When.allCases) { Text($0.rawValue).tag($0) } }
                if !places.isEmpty { whereTo }
            }
            .pickerStyle(.menu).disabled(busy)
        }
    }

    /// Under their workspaces, when there's more than one, in the order Kanbo gave them: the one they were last in first.
    private var whereTo: some View {
        Picker("Where", selection: $place) {
            Text("Personal").tag("")
            ForEach(places.filter { $0.team == nil }) { Text($0.name).tag($0.id) }
            ForEach(places.compactMap(\.team).reduce(into: [String]()) { all, team in if !all.contains(team) { all.append(team) } }, id: \.self) { team in
                Section(team) { ForEach(places.filter { $0.team == team }) { Text($0.name).tag($0.id) } }
            }
        }
    }

    private func add() async {
        guard let me, taken != nil, !busy, !said.isEmpty else { return }
        busy = true; why = nil
        // what was left as it came is a name, and isn't read for a date
        var body = [said == shared ? "title" : "text": said, "note": note.trimmingCharacters(in: .whitespacesAndNewlines), "timezone": TimeZone.current.identifier, "at": ISO8601DateFormatter().string(from: Date())]
        // (what wasn't chosen isn't said: then the words are read, and it's where it always was)
        body["date"] = when.day()
        if !place.isEmpty { body["projectId"] = place }
        let wish = Wish(id: id, path: "/task", body: body, title: said, page: "/today", user: me.user)
        // (they're kept before it's asked: if the phone closes this window meanwhile, Kanbo asks again and has them)
        var with = Brought(wish: wish, files: taken?.all.map(\.file) ?? [])
        if !with.files.isEmpty, !with.keep() { (why, busy) = ("This \(inHand) couldn't keep what you shared. Make some room on it, and try again.", false); return }
        let left = Left.leave(wish)
        switch await Door.ask(me, wish.path, "POST", wish.body, wish.id) {
        case .done(let task):
            // (an answer without the task's id leaves that open: what goes on it stays, and Kanbo asks again)
            let id = task["id"] as? String
            if id != nil || with.files.isEmpty { Left.drop(wish.id) }
            if id != nil, !with.files.isEmpty { with.task = id; _ = with.keep() }
            instead = task["instead"] as? String
            let day = Door.when(task["date"] as? String, task["time"] as? String)
            await end("Added: \(task["title"] as? String ?? said)" + (day.map { ", \($0)" } ?? ""))
        case .no(let no):
            if gone.yes { return }   // (nobody's there to read it: it's as it was, and Kanbo hears the same when it's next opened, and shows it)
            Left.drop(wish.id)
            if !with.files.isEmpty { with.unkeep() }
            (why, busy) = (no, false)
        case .out:
            if left || !with.files.isEmpty { await end("It's kept on this \(inHand). Open Kanbo and sign in again, and it's added.") } else { (why, busy) = (Door.signIn, false) }
        case .nobody:
            if left || !with.files.isEmpty { await end("Kanbo can't be reached. It's kept on this \(inHand), and added when you next open Kanbo.") } else { (why, busy) = ("Kanbo can't be reached. Try again when you have a connection.", false) }
        }
    }

    private func end(_ words: String) async {
        if gone.yes { return }
        done = words
        let words = more.isEmpty ? words : "\(words) \(more)"
        AccessibilityNotification.Announcement(words).post()
        try? await Task.sleep(for: .seconds(instead != nil ? 4 : words.count > 60 ? 2.4 : 1.4))
        leave(true)
    }
}

/// What came along, to be seen before it's added.
private struct Pictures: View {
    let taken: Taking?

    var body: some View {
        if let taken {
            if !taken.all.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        ForEach(taken.all) { one in
                            if let look = one.look {
                                Image(uiImage: look).resizable().scaledToFill().frame(width: 64, height: 64).clipShape(RoundedRectangle(cornerRadius: 8)).accessibilityLabel("Picture: \(one.file.name)")
                            } else {
                                HStack(spacing: 6) {
                                    Image(systemName: "doc").foregroundStyle(.secondary)
                                    Text(one.file.name).font(.footnote).lineLimit(2).frame(maxWidth: 140, alignment: .leading)
                                }
                                .padding(.horizontal, 10).frame(height: 64).overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.quaternary)).accessibilityElement(children: .ignore).accessibilityLabel("File: \(one.file.name)")
                            }
                        }
                    }
                }
                .scrollIndicators(.hidden)
            }
        } else {
            ProgressView().frame(maxWidth: .infinity, minHeight: 64)
        }
    }
}
