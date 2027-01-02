import XCTest

/// Uses Kanbo as a finger does: opens it, taps, types, swipes back, and photographs each step. What it saw is in iphone-touch.txt.
final class Touch: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "uk.co.kanbo.app")
    let out = ProcessInfo.processInfo.environment["OUT"] ?? NSTemporaryDirectory()
    var said: [String] = [], log = "/iphone-touch.txt"
    let start = Date()

    func say(_ what: String) {
        said.append(String(format: "%6.1f s  ", Date().timeIntervalSince(start)) + what)
        try? (said.joined(separator: "\n") + "\n").write(toFile: out + log, atomically: true, encoding: .utf8)
    }
    func photo(_ name: String) {
        let picture = XCUIScreen.main.screenshot()
        do { try picture.pngRepresentation.write(to: URL(fileURLWithPath: out + "/iphone-touch-" + name + ".png")) } catch { say("no picture \(name): \(error)") }
    }
    /// Starts Kanbo. A test machine that's busy sometimes gives up on that: it's asked again, and said.
    func open() {
        app.launch()
        for i in 1...3 where !app.wait(for: .runningForeground, timeout: 40) { say("Kanbo didn't come to the front (\(i)): asked again"); app.launch() }
    }
    /// A button or a link, by the start of its name (or all of it: "=Add a task").
    func thing(_ name: String) -> XCUIElement {
        let all = name.hasPrefix("="), wanted = all ? String(name.dropFirst()) : name
        let kinds = [XCUIElement.ElementType.button, .popUpButton, .menuButton, .link, .menuItem, .textField, .textView, .searchField].map { "elementType == \($0.rawValue)" }.joined(separator: " OR ")
        return app.descendants(matching: .any).matching(NSPredicate(format: "label \(all ? "==" : "BEGINSWITH") %@ AND (\(kinds))", wanted)).firstMatch
    }
    /// A button that opens a window (aria-haspopup: the + of the bar, the CRM's menu) is a "pop-up button" to VoiceOver, and no button at all to XCTest.
    func opener(_ name: String) -> XCUIElement {
        app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND elementType != %d", name.hasPrefix("=") ? String(name.dropFirst()) : name, XCUIElement.ElementType.staticText.rawValue)).firstMatch
    }
    /// The same by the start of its name (the account's button: a name, then an address).
    func starter(_ name: String) -> XCUIElement {
        app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ AND elementType != %d", name, XCUIElement.ElementType.staticText.rawValue)).firstMatch
    }
    /// Does the page say this anywhere?
    func says(_ words: String) -> Bool { app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch.exists }
    /// Going back leaves the task under the finger alone.
    func ticked() { say(says("Completed “") ? "THE TASK UNDER THE FINGER WAS COMPLETED" : "no task was completed by that") }
    /// While that file is there, the pretend service doesn't answer (app/ci/pretend.mjs).
    func away(_ on: Bool) {
        if on { FileManager.default.createFile(atPath: out + "/away", contents: Data()) } else { try? FileManager.default.removeItem(atPath: out + "/away") }
        sleep(2)
    }
    /// (the window stays open for the next one: it's closed, as a person would)
    func add(_ words: String) {
        tap("=Add a task"); if app.keyboards.count > 0 { app.typeText(words + "\n") }; sleep(3); say("added \"\(words)\"  ->  \(see())")
        if thing("=Close").exists { tap("=Close") }
    }
    func tasks() -> String { [says("Order the new sign") ? "the first task is there" : "no first task", says("Call the printer") ? "the second is there" : "no second", says("reach Kanbo just now") ? "it says it can't reach Kanbo" : "no line about the connection"].joined(separator: ", ") }
    /// What was written on the open task, and whether it still waits for a connection. (The line's hover text may stand in for its words.)
    func talk() -> String { [says("The first one is in") ? "the comment is there" : "NO COMMENT", says("Not sent yet") || says("sent as soon as there's a connection") ? "not sent yet" : "nothing waits (after the name: \(after("Ada Park")))"].joined(separator: ", ") }
    /// What the phone tells of the page right after these words: what somebody who can't see it would hear.
    func after(_ words: String) -> String {
        let lines = app.webViews.firstMatch.debugDescription.components(separatedBy: "\n")
        guard let at = lines.lastIndex(where: { $0.contains(words) }) else { return "-" }
        return lines[at..<min(at + 7, lines.count)].map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: " | ")
    }
    /// The CRM from what was kept on the phone: from when it is, and how much of a table or a company is there.
    func crm() -> String { [says("This is how it was") ? "it says from when it is" : "no line", says("Harbour & Vale") ? "the company" : "NO COMPANY", says("Tom Okoro") ? "a name from it" : "no name", says("Discovery call") ? "its next meeting" : "no meeting"].joined(separator: ", ") }
    /// What the page says at its top, and whether the keyboard is up.
    func see() -> String {
        let heads = app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "elementType == %d", XCUIElement.ElementType.staticText.rawValue))
        let words = (0..<min(heads.count, 5)).map { heads.element(boundBy: $0).label }.joined(separator: " / ")
        return words.prefix(110) + (app.keyboards.count > 0 ? "  keyboard" : "")
    }
    func tap(_ name: String, wait: UInt32 = 2) {
        // (last its words alone: a choice in a list can be nothing more to XCTest)
        let button = thing(name), other = opener(name), third = starter(name), words = app.webViews.firstMatch.staticTexts.matching(NSPredicate(format: "label == %@", name)).firstMatch
        guard button.waitForExistence(timeout: 7) || other.waitForExistence(timeout: 5) || third.waitForExistence(timeout: 2) || words.exists else { say("NOT THERE: \(name)  |  \(see())"); return }
        let it = button.exists ? button : other.exists ? other : third.exists ? third : words
        for _ in 1...6 where it.frame.midY > app.frame.height - 44 { app.swipeUp(velocity: .slow); sleep(1) }   // (what's below the edge is brought up first)
        it.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        sleep(wait); say("tap \(name)  ->  \(see())")
    }
    func swipeBack(hold: TimeInterval = 0.05) {
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).withOffset(CGVector(dx: 1, dy: 0))
        edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)), withVelocity: .default, thenHoldForDuration: hold)
        sleep(2); say("swipe from the edge  ->  \(see())")
    }
    func type(_ words: String) { app.typeText(words); sleep(1); say("type \"\(words)\"  ->  \(see())") }
    /// A long press on Kanbo's icon: one of the things it offers, or nothing when that isn't among them.
    func onIcon(_ what: String, _ name: String) -> XCUIElement? {
        XCUIDevice.shared.press(.home); sleep(2)
        // (its widget is called Kanbo too, and has a menu of its own: the icon is the small one)
        let all = home.icons.matching(identifier: "Kanbo"), icon = (0..<all.count).map { all.element(boundBy: $0) }.first { $0.frame.width < 120 } ?? all.firstMatch
        for _ in 1...3 where !(icon.exists && icon.isHittable) { home.swipeLeft(); sleep(2) }
        guard icon.exists, icon.isHittable else { say("KANBO'S ICON ISN'T THERE"); photo(name); return nil }
        icon.press(forDuration: 1.4); let line = home.buttons[what].firstMatch, there = line.waitForExistence(timeout: 6); sleep(1); photo(name)
        guard there else { say("THE ICON DOESN'T OFFER: \(what)"); XCUIDevice.shared.press(.home); return nil }
        return line
    }
    /// …and pressed.
    func fromIcon(_ what: String, _ name: String) {
        guard let line = onIcon(what, name) else { return }
        line.tap(); _ = app.wait(for: .runningForeground, timeout: 40)
    }
    /// "Scan a card" leads into the CRM: it's among them only while one is open to somebody who's signed in (src/lib/scanOffer.ts). The menu itself is
    /// there either way: "New task" is in it. (The phone is left on its Home Screen.)
    func cardOnIcon(_ when: String, _ wanted: Bool, _ name: String) {
        guard onIcon("New task", name) != nil else { return }
        let there = home.buttons["Scan a card"].firstMatch.exists
        say("\u{201c}Scan a card\u{201d} on the icon, \(when)  ->  \(there == wanted ? (there ? "there" : "not there") : there ? "IT'S STILL THERE" : "NOT THERE")")
        XCUIDevice.shared.press(.home); sleep(1)
    }

    // MARK: The CRM in somebody's hand

    /// "Scan a card" has been tapped. A simulator has no camera, so Kanbo asks for a picture (Cards.swift): the newest is the card, or the one after
    /// those that came later (pictures-ios.sh).
    /// True once the form is there, filled in.
    func scanned(_ name: String, nth: Int = 0) -> Bool {
        let form = app.webViews.firstMatch.staticTexts.matching(NSPredicate(format: "label == 'Check the details'")).firstMatch
        let photos = app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'"))
        for i in 1...4 {
            // (the photos are another program's page in Kanbo's: XCTest can see them later than a person does)
            if !photos.firstMatch.waitForExistence(timeout: 20) { let first = app.buttons["Photos"].firstMatch; if first.exists { first.tap() } }
            guard photos.firstMatch.waitForExistence(timeout: 30) else { say("NO PHOTOS TO CHOOSE FROM  ->  \(labels(app, 260))"); photo("\(name)-none"); return false }
            sleep(2); photo("\(name)-photos-\(i)")
            // (which end the newest is at has changed between systems: where it should be from the first, then from the last, and then their neighbours)
            let all = photos.allElementsBoundByIndex, at = [nth, all.count - 1 - nth, nth == 0 ? 1 : 0, all.count - 2][i - 1]
            guard all.indices.contains(at) else { break }
            say("photo \(at + 1) of \(all.count): \(all[at].label)")
            all[at].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            if form.waitForExistence(timeout: 20) { sleep(1); photo(name); return true }
            say("that was no card  ->  \(see())"); guard thing("=Try again").exists else { break }
            tap("=Try again", wait: 1)
        }
        say("NO CARD WAS READ"); photo("\(name)-unread"); return false
    }
    /// What the fields of the open window hold.
    func fields() -> String {
        app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "elementType IN %@", [XCUIElement.ElementType.textField, .textView].map { $0.rawValue })).allElementsBoundByIndex.compactMap { $0.value as? String }.filter { !$0.isEmpty }.joined(separator: ", ")
    }
    /// A card becomes a person, the person is rung, the call is logged, and they go among the phone's contacts.
    func hand() {
        tap("=Create"); photo("in-26-menu"); tap("=Scan a card", wait: 1)
        guard scanned("in-26-card", nth: 2) else { if thing("=Cancel").exists { tap("=Cancel") }; if app.buttons["Cancel"].firstMatch.exists { app.buttons["Cancel"].firstMatch.tap(); sleep(2) }; return }
        say("the card: \(fields())  |  the company: \(says("Harbour & Vale") ? "yes" : "NO")  |  the fax beside it: \(says("020 7946 0299") ? "yes" : "NO")")
        tap("=Save", wait: 3); photo("in-26-saved")
        // (they're still on the company's page, where the way to the lists is back: a record has no menu of its own)
        tap("Companies", wait: 3); tap("Open menu"); tap("=People", wait: 3); say("Ivy Chen is \(says("Ivy Chen") ? "in the list" : "NOT IN THE LIST")"); photo("in-26-people")
        tap("Ivy Chen", wait: 3); photo("in-27-person")
        // (a simulator can't ring anybody: the phone only notes that it was asked to. Kanbo is left, as it is for a call)
        // (away for less than ten seconds wasn't a call, and a busy test phone takes a few of them to leave)
        tap("Call +44", wait: 1); XCUIDevice.shared.press(.home); sleep(18); app.activate()
        let asks = app.webViews.firstMatch.staticTexts.matching(NSPredicate(format: "label == 'How did the call with Ivy go?'")).firstMatch, asked = asks.waitForExistence(timeout: 15)
        say(asked ? "back after 18 s: it asks how the call went" : "IT DOESN'T ASK HOW THE CALL WENT  ->  \(see())"); sleep(1); photo("in-27-asks")
        if asked {
            // (nothing is chosen for them: Save waits until they say how it went)
            let waits = !thing("=Save").isEnabled
            tap("=Left a voicemail", wait: 1); say("Save waited for how it went, and no longer: \(waits && thing("=Save").isEnabled ? "yes" : "NO")"); tap("What was it about?", wait: 1); if app.keyboards.count > 0 { type("Spring prices") } else { say("NO KEYBOARD") }
            photo("in-27-typed"); tap("=Save", wait: 3); say("the call is \(says("Spring prices") ? "on their page" : "NOT ON THEIR PAGE")"); photo("in-27-logged")
        }
        tap("=More"); tap("=Add to phone contacts", wait: 5); photo("in-28-contact")
        // the phone's own window for what's shared: that it's there, with a contact in it, is as far as this goes (the rest is the phone's)
        let close = app.buttons.matching(NSPredicate(format: "label == 'Close' OR identifier == 'header.closeButton'")).firstMatch, sheet = app.otherElements["ActivityListView"].firstMatch
        let there = sheet.exists || close.exists
        say("the phone's window for the contact: \(there)  ->  \(sheet.exists ? sheet.descendants(matching: .any).allElementsBoundByIndex.prefix(40).map { $0.label }.filter { !$0.isEmpty }.joined(separator: " / ") : labels(home, 260))")
        if close.exists { close.tap() } else if there { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.06)).tap() }
        sleep(2); if sheet.exists || close.exists { app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.155)).tap(); sleep(2) }   // (the first press can come while it's still on its way up)
        say("\u{2026}and closed: \(!sheet.exists && !close.exists)  ->  \(see())")
        tap("People", wait: 3); if says("Call +44") { tap("People", wait: 3) }; tap("Open menu"); tap("Companies", wait: 3); tap("Harbour & Vale", wait: 3)   // (where the next step begins)
    }

    // MARK: Notices

    let home = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    /// Something of the phone's own that says this.
    func shown(_ words: String) -> XCUIElement { home.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
    /// Apple brings a test phone nothing. pretend.mjs sees this file, and hands what Kanbo's server would send to Apple's own tool. True once it's on the screen.
    func comes(_ buttons: String, says words: String, _ name: String) -> Bool {
        try? "\(buttons)|Order the new sign".write(toFile: out + "/notice", atomically: true, encoding: .utf8)
        let there = shown(words).waitForExistence(timeout: 25)
        photo(name); say(there ? "a notice: \(shown(words).label.prefix(120))" : "NO NOTICE THAT SAYS: \(words)")
        return there
    }
    /// Pressed for a while, it shows its buttons. One that has gone from the top by then is in the phone's list, which comes down from the edge.
    func buttons(of words: String, _ name: String, has: String = "In 1 Hour") -> Bool {
        for i in 1...3 {
            let notice = shown(words)
            if notice.exists, notice.isHittable { notice.press(forDuration: 1.3) }
            // (when a reply is all that a notice offers, its field can be there at once, and no button for it)
            if home.buttons[has].firstMatch.waitForExistence(timeout: 4) || (has == "Reply" && home.keyboards.firstMatch.exists) { sleep(1); photo(name); return true }
            photo("\(name)-pressed-\(i)"); say("(no buttons yet: \(i)\(shown(words).exists ? "" : ", and the notice has gone"))")
            home.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0)).press(forDuration: 0.05, thenDragTo: home.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.9))); sleep(2); photo("\(name)-list-\(i)")
        }
        say("THE NOTICE HAS NO BUTTONS"); return false
    }
    /// What the phone has asked Kanbo for with its own key, as the pretend service noted it.
    func asked() -> String {
        let lines = ((try? String(contentsOfFile: out + "/iphone-signin-service.txt", encoding: .utf8)) ?? "").components(separatedBy: "\n").filter { $0.contains("the phone asks") }
        return lines.isEmpty ? "nothing" : lines.map { $0.components(separatedBy: "asks: ").last ?? $0 }.joined(separator: "  |  ")
    }
    /// How long until Kanbo's service has heard it: a number, never "it'll have got there".
    func heard(_ what: String, _ most: Double = 45) -> String {
        let since = Date()
        while Date().timeIntervalSince(since) < most { if asked().contains(what) { return String(format: "heard after %.0f s", Date().timeIntervalSince(since)) }; usleep(400_000) }
        return "NOT HEARD WITHIN \(Int(most)) s"
    }
    /// What another program shows, read in one go. (Asked one by one, it fails when the page changes meanwhile, and the test ends there.)
    func labels(_ of: XCUIApplication, _ most: Int = 600) -> String {
        var all: [String] = []
        func add(_ it: XCUIElementSnapshot) { if !it.label.isEmpty, all.last != it.label { all.append(it.label) }; for one in it.children { add(one) } }
        if let it = try? of.snapshot() { add(it) }
        return String(all.joined(separator: " / ").prefix(most))
    }
    /// Switched on in Settings, as a person does. Then one comes in while Kanbo is away, and another, and their buttons are pressed.
    func notices() {
        tap("Open menu"); tap("=Settings", wait: 3); tap("Shortcuts", wait: 3); photo("in-11-shortcuts"); tap("All settings", wait: 2)
        tap("Notifications", wait: 3); tap("Push notifications on this device", wait: 1)
        let yes = home.buttons["Allow"].firstMatch
        if yes.waitForExistence(timeout: 15) { photo("in-12-asks"); yes.tap(); sleep(5) } else { say("THE PHONE DIDN'T ASK") }
        say("notifications are \(says("Kanbo can reach this device") ? "on" : "NOT ON")"); photo("in-12-on")
        XCUIDevice.shared.press(.home); sleep(2)
        if comes("due", says: "Due now", "in-13-notice"), buttons(of: "Due now", "in-13-buttons") {
            home.buttons["Done"].firstMatch.tap(); say("Done, on a notice  ->  \(heard("/done"))")
        }
        XCUIDevice.shared.press(.home); sleep(2)
        if comes("talk", says: "mentioned you", "in-14-notice"), buttons(of: "mentioned you", "in-14-buttons") {
            home.buttons["Reply"].firstMatch.tap(); sleep(3)
            if home.keyboards.firstMatch.waitForExistence(timeout: 8) { home.typeText("The large one"); sleep(1) } else { say("NO KEYBOARD FOR THE REPLY") }
            photo("in-14-reply"); home.buttons["Send"].firstMatch.tap(); say("a reply  ->  \(heard("/reply"))")
        }
        XCUIDevice.shared.press(.home); sleep(2)
        if comes("given", says: "assigned you a task", "in-15-notice") {
            let notice = shown("assigned you a task"); if notice.exists, notice.isHittable { notice.tap() } else { say("(it had gone from the top)") }
            say("a press on one opens Kanbo: \(app.wait(for: .runningForeground, timeout: 15))"); sleep(4); say("on  \(see())"); photo("in-15-open")
        }
        if app.state != .runningForeground { app.activate(); sleep(3) }
        swipeBack(); if !thing("Open menu").isHittable { swipeBack() }   // (off the task, and off Settings if that's still under it)
    }
    /// Today's tasks on the Home Screen (Widgets/), put there and ticked off as a person does.
    func widget() {
        func part(_ words: String) -> XCUIElement { home.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        func seen() -> String { labels(home) }
        XCUIDevice.shared.press(.home); sleep(2); XCUIDevice.shared.press(.home); sleep(2)
        home.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72)).press(forDuration: 2.5); sleep(2); photo("in-18-edit")
        for word in ["Edit", "Add Widget"] { let it = home.buttons[word].firstMatch; if it.waitForExistence(timeout: 4) { it.tap(); sleep(2) } else { say("no “\(word)” here  ->  \(seen())") } }
        let search = home.searchFields.firstMatch
        guard search.waitForExistence(timeout: 6) else { say("NO LIST OF WIDGETS  ->  \(seen())"); photo("in-18-list"); XCUIDevice.shared.press(.home); return }
        search.tap(); sleep(1); search.typeText("Kanbo"); sleep(3); photo("in-18-list"); say("widgets called Kanbo  ->  \(seen())")
        let ours = home.cells.matching(NSPredicate(format: "label CONTAINS %@", "Kanbo")).firstMatch
        if ours.exists { ours.tap() } else { home.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.28)).tap() }
        sleep(3); photo("in-19-small"); home.swipeLeft(); sleep(2); photo("in-19-medium")
        let add = home.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Add Widget")).firstMatch
        guard add.exists else { say("CAN'T ADD IT  ->  \(seen())"); XCUIDevice.shared.press(.home); return }
        add.tap(); sleep(3); if home.buttons["Done"].firstMatch.exists { home.buttons["Done"].firstMatch.tap() } else { XCUIDevice.shared.press(.home) }
        sleep(8); photo("in-20-widget"); say("on the Home Screen  ->  \(seen())")
        let ring = part("Mark ")
        guard ring.exists else { say("NOTHING TO TICK  ->  asked: \(asked())"); return }
        let it = ring.label; ring.tap(); usleep(900_000); photo("in-20-ticked"); let since = Date(); _ = part("Reopen ").waitForExistence(timeout: 20); say(String(format: "the tick shows after %.0f s more; ", Date().timeIntervalSince(since)) + heard("/done", 20)); sleep(3); photo("in-20-ticked-later"); say("\(it)  ->  \(part("Reopen ").exists ? part("Reopen ").label : "NOT TICKED")  |  asked: \(asked())")
        // (the words can be right while the picture still shows the old list: looked at later once more, and after going away and coming back)
        sleep(12); photo("in-20-ticked-much-later"); app.activate(); sleep(3); XCUIDevice.shared.press(.home); sleep(4); photo("in-20-ticked-back"); say("\u{2026}away and back  ->  \(labels(home, 260))")
        if part("Add a task").exists { part("Add a task").tap(); sleep(6); photo("in-20-add"); say("its +  ->  \(app.state == .runningForeground ? "Kanbo opened" : "KANBO DIDN'T OPEN")") }
    }
    /// Kanbo in the phone's own share sheet. The sheet comes up empty and fills in its own time (half a minute on a busy machine): waited for. Its row is
    /// moved along by where it stands on the screen: a swipe on an app that isn't drawn ends the whole run.
    func kanbo(in app: XCUIApplication) -> XCUIElement? {
        let ours = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Kanbo'")).firstMatch
        let others = app.cells.matching(NSPredicate(format: "label IN %@", ["Messages", "Mail", "Reminders", "News", "AirDrop"]))
        func shown(_ it: XCUIElement) -> Bool { it.exists && it.isHittable }
        func one() -> XCUIElement? { others.allElementsBoundByIndex.first { shown($0) } }
        sleep(3)
        for _ in 1...20 where !shown(ours) && one() == nil { sleep(2) }
        var row: CGFloat?
        for _ in 1...5 where !shown(ours) {
            if let it = one() { row = it.frame.midY }
            guard let y = row else { break }
            let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width * 0.8, dy: y))
            from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: -app.frame.width * 0.6, dy: 0))); sleep(2)
        }
        return shown(ours) ? ours : nil
    }
    /// A page is shared from the phone's browser, and becomes a task there (Share.swift).
    func share() {
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        func part(_ words: String, all: Bool = false) -> XCUIElement { safari.descendants(matching: .any).matching(NSPredicate(format: all ? "label == %@" : "label CONTAINS %@", words)).firstMatch }
        func seen() -> String { labels(safari) }
        guard let page = URL(string: "http://localhost:9977/prices") else { return }
        safari.open(page); sleep(8)
        for word in ["Continue", "Not Now", "Close"] { let it = safari.buttons[word].firstMatch; if it.exists, it.isHittable { it.tap(); sleep(2) } }
        photo("in-21-safari")
        // (its button is in the bar, or in the menu behind the bar's own button)
        func button() -> XCUIElement? { [safari.buttons["ShareButton"].firstMatch, safari.buttons["Share"].firstMatch, part("Share", all: true)].first { $0.exists && $0.isHittable } }
        if button() == nil { for more in ["MoreMenuButton", "More", "Page Menu"] { let it = safari.buttons[more].firstMatch; if it.exists, it.isHittable { it.tap(); sleep(2); break } } }
        guard let go = button() else { say("SAFARI HAS NO SHARE BUTTON  ->  \(seen())"); app.activate(); sleep(3); return }
        go.tap(); let found = kanbo(in: safari); photo("in-21-sheet")
        guard let ours = found else { say("SHARING DOESN'T OFFER KANBO  ->  \(seen())"); app.activate(); sleep(3); return }
        ours.tap(); sleep(5); photo("in-22-window"); say("shared from Safari  ->  \(seen())")
        let add = safari.buttons["Add"].firstMatch
        if add.waitForExistence(timeout: 12) { sleep(1); photo("in-22-filled"); add.tap(); sleep(1); photo("in-22-added"); sleep(5) } else { say("ITS WINDOW HAS NO “Add”") }
        say("shared and added  ->  \(heard("/prices"))  |  asked: \(asked())")
        app.activate(); sleep(3)
    }

    /// "Add a Task" and "What's on Today" (Siri.swift), as the phone's own Shortcuts app runs them: Siri, Spotlight and the Action button do the same.
    func shortcuts() {
        let other = XCUIApplication(bundleIdentifier: "com.apple.shortcuts")
        func part(_ words: String) -> XCUIElement { other.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        func all() -> String { labels(other, 700) }
        other.launch(); sleep(6)
        for i in 1...3 { if let on = ["Continue", "Get Started", "Not Now", "OK"].map({ other.buttons[$0].firstMatch }).first(where: { $0.exists && $0.isHittable }) { photo("in-16-shortcuts-first-\(i)"); on.tap(); sleep(2) } }
        say("the Shortcuts app  ->  \(all())"); photo("in-16-shortcuts")
        // (it opens on the person's own ones; what apps bring is a page back, at the end)
        let back = other.buttons["Library"].firstMatch; if back.exists, back.isHittable { back.tap(); sleep(3) }
        photo("in-16-shortcuts-library"); say("its first page  ->  \(all())")
        for _ in 1...6 where !part("Add a Task").exists { if part("Kanbo").exists, part("Kanbo").isHittable { part("Kanbo").tap() } else { other.swipeUp() }; sleep(2) }
        photo("in-16-shortcuts-kanbo")
        guard part("Add a Task").exists else { say("SHORTCUTS DOESN'T OFFER IT  ->  \(all())"); app.activate(); sleep(3); return }
        // its question comes up in a window of the phone's own, whichever program that is
        say("the shortcut is pressed at \(ISO8601DateFormatter().string(from: Date()))")
        part("Add a Task").tap(); let since = Date(); var asks: XCUIApplication?
        let programs = ["com.apple.springboard", "com.apple.shortcuts", "com.apple.ShortcutsUI", "com.apple.siri"].map { XCUIApplication(bundleIdentifier: $0) }
        while asks == nil, Date().timeIntervalSince(since) < 45 {
            asks = programs.first { ($0.state == .runningForeground || $0.state == .runningBackground) && labels($0, 4000).contains("What needs doing?") }
            if asks == nil { usleep(500_000) }
        }
        photo("in-17-asks")
        guard let asks else { say("THE SHORTCUT DOESN'T ASK  ->  \(all())"); app.activate(); sleep(3); return }
        say(String(format: "the shortcut asks what needs doing after %.0f s", Date().timeIntervalSince(since)))
        let field = asks.textFields.firstMatch, words = field.exists ? field : asks.textViews.firstMatch
        if words.exists { words.tap(); sleep(1); words.typeText("Call the printer tomorrow at 10"); sleep(1); photo("in-17-typed") } else { say("NOWHERE TO TYPE IT  ->  \(labels(asks))") }
        let done = asks.buttons["Done"].firstMatch; if done.exists { done.tap() }
        say("added by the shortcut  ->  \(heard("POST /task {"))"); sleep(2); photo("in-17-added")
        // the phone's own card with the answer stays on top of everything until somebody closes it
        for _ in 1...8 { let close = asks.buttons["Done"].firstMatch; if close.exists { close.tap() }; sleep(2); if !labels(asks, 4000).contains("Added: ") { break } }
        say(labels(asks, 4000).contains("Added: ") ? "THE ANSWER'S CARD IS STILL THERE" : "the answer's card is closed")
        app.activate(); sleep(3)
    }

    /// The window for a new task, with the keyboard up.
    func newTask() -> String { [thing("Add and keep going").waitForExistence(timeout: 40) ? "its window is there" : "NO WINDOW", app.keyboards.firstMatch.waitForExistence(timeout: 5) ? "with the keyboard" : "NO KEYBOARD"].joined(separator: ", ") + "  ->  \(see())" }

    /// A picture is shared from Photos: Kanbo's window takes it (Taking.swift), and it's on its task when Kanbo is next opened (src/lib/brought.ts).
    /// The pretend service says what came, and how big it was. `long`: the last one among them, which is 1,206 by 9,000 (pictures-ios.sh), and has to stay so.
    func picture(_ title: String, long: Bool = false) {
        let name = long ? "in-27" : "in-26"
        let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")
        func came(_ what: String, _ most: Double) -> String {
            let since = Date()
            while true {
                let lines = ((try? String(contentsOfFile: out + "/iphone-signin-service.txt", encoding: .utf8)) ?? "").components(separatedBy: "\n").filter { $0.contains("a file came") || $0.contains("  on \"") }
                if lines.contains(where: { $0.contains(what) }) || Date().timeIntervalSince(since) > most { return lines.isEmpty ? "NOTHING" : lines.map { String($0.dropFirst(10)) }.joined(separator: "  |  ") }
                usleep(400_000)
            }
        }
        photos.launch()
        // (its own news lies over the pictures the first time, and comes when it likes: after six seconds it wasn't there yet, and then it was)
        _ = photos.buttons["Continue"].firstMatch.waitForExistence(timeout: long ? 4 : 30); sleep(2)
        for word in ["Continue", "Not Now", "Don’t Allow", "Close"] { let it = photos.buttons[word].firstMatch; if it.exists, it.isHittable { it.tap(); sleep(3) } }
        photo("\(name)-photos")
        let all = photos.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo' OR label BEGINSWITH 'Screenshot'")), there = all.firstMatch.waitForExistence(timeout: 10), one = long && there ? all.element(boundBy: all.count - 1) : all.firstMatch
        guard one.waitForExistence(timeout: 10) else { say("NO PICTURES IN PHOTOS  ->  \(labels(photos))"); app.activate(); sleep(3); return }
        one.tap(); sleep(3)
        let go = photos.buttons["Share"].firstMatch
        guard go.waitForExistence(timeout: 8) else { say("PHOTOS HAS NO SHARE BUTTON  ->  \(labels(photos))"); photo("\(name)-one"); app.activate(); sleep(3); return }
        go.tap(); let found = kanbo(in: photos); photo("\(name)-sheet")
        guard let ours = found else { say("SHARING A PICTURE DOESN'T OFFER KANBO  ->  \(labels(photos))"); app.activate(); sleep(3); return }
        ours.tap(); sleep(6); say("a picture shared from Photos  ->  \(labels(photos))")
        if photos.keyboards.firstMatch.waitForExistence(timeout: 8) { photos.typeText(title) } else { say("NO KEYBOARD IN ITS WINDOW") }
        sleep(1); photo("\(name)-filled")
        let add = photos.buttons["Add"].firstMatch
        if add.exists, add.isEnabled { add.tap(); sleep(1); photo("\(name)-added"); sleep(4) } else { say("ITS WINDOW CAN'T ADD IT  ->  \(labels(photos))") }
        say("added  ->  \(heard(title))  |  files: \(came("-", 0))")
        app.activate(); let now = came(title, 30); say("Kanbo opened  ->  files: \(now)"); if long { say(now.contains("1206 x 9000") ? "the long one is as wide as it was" : "NO LONG PICTURE CAME AS IT WAS") }; sleep(1); photo("\(name)-line")
        tap("=Open", wait: 4); app.swipeUp(); sleep(1); photo("\(name)-task"); say("on its task: \(says(title) ? "its page is open" : "ITS PAGE ISN'T OPEN")  ->  \(see())")
        swipeBack()
    }

    /// Signs in as a person does: the phone's own window, the pretend Google page in it (app/ci/pretend.mjs), and back into Kanbo.
    /// Then the app is closed and opened again, and signed out of.
    func testSignIn() {
        continueAfterFailure = true
        log = "/iphone-signin.txt"
        open()
        _ = thing("Continue with Google").waitForExistence(timeout: 60); sleep(1); say("opened  ->  \(see())"); photo("in-1-first")
        tap("Continue with Google", wait: 1)
        // the phone asks first whether Kanbo may use that address to sign in
        let go = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Continue"]
        if go.waitForExistence(timeout: 15) { photo("in-2-asks"); go.tap(); say("the phone asked, and Continue was pressed") } else { say("the phone didn't ask  |  \(see())") }
        // the window is another program's: its page is looked for there as well. (A slow test phone needs half a minute to show it)
        let window = XCUIApplication(bundleIdentifier: "com.apple.SafariViewService"), named = NSPredicate(format: "label CONTAINS 'Ada Park'")
        let pages = [app, window].map { $0.descendants(matching: .any).matching(named).firstMatch }
        var there = false
        for _ in 1...20 { there = pages.contains { $0.exists }; if there { break }; sleep(2) }
        sleep(1); photo("in-3-window"); say("the page in the window is there: \(there)")
        let welcome = thing("Skip for now")
        for _ in 1...5 {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()   // the whole page in the window is its button
            if welcome.waitForExistence(timeout: 12) { break }
        }
        say("back in Kanbo: \(welcome.exists)"); sleep(2); say("signed in  ->  \(see())"); photo("in-4-signed-in")
        app.terminate(); open()
        say("closed and opened again, still signed in: \(welcome.waitForExistence(timeout: 30))  ->  \(see())"); photo("in-5-again")
        // typing in that window: it moves up, and its buttons stay in sight
        tap("First name"); let keys = app.keyboards.firstMatch
        say(keys.exists ? "typing a name: \"Skip for now\" ends at \(Int(welcome.frame.maxY)), the keyboard starts at \(Int(keys.frame.minY))" : "no keyboard"); photo("in-5-typing")
        // what a new person is asked first, one window after another
        for i in 1...6 {
            guard let no = ["Skip for now", "Not now", "Later"].first(where: { thing($0).waitForExistence(timeout: 2) }) else { break }
            photo("in-6-asked-\(i)"); tap(no)
        }
        // a task; then nobody answers, and the sign-in has run out (pretend.mjs): closed and opened, another task, closed and opened again, and back
        tap("My tasks"); add("Order the new sign"); say("online: \(tasks())"); photo("in-7-online")
        tap("CRM", wait: 4); photo("in-7-crm"); tap("Open menu"); tap("Companies", wait: 3); tap("Harbour & Vale", wait: 3); say("the CRM, online: \(crm())"); photo("in-7-crm-company"); hand(); sleep(8)
        away(true); XCUIDevice.shared.press(.home); sleep(3); app.terminate(); open()   // (put away first, as people do: that's when it notes where they were)
        let since = Date(); _ = thing("My tasks").waitForExistence(timeout: 60)
        say(String(format: "nobody answers, closed and opened: there after %.0f s", Date().timeIntervalSince(since))); sleep(6); say("the CRM, on the same company: \(crm())"); photo("in-8-crm-company")
        tap("Companies", wait: 3); say("its companies: \(crm())"); photo("in-8-crm-companies")
        tap("My tasks"); say(tasks()); photo("in-8-no-answer")
        add("Call the printer"); say(tasks()); photo("in-9-added")
        // a comment there: it waits on its task, is still on it when Kanbo is opened again, and goes off once there's an answer
        tap("Order the new sign"); tap("Add a comment"); if app.keyboards.count > 0 { type("The first one is in") }; tap("Send comment"); say("a comment there: \(talk())"); photo("in-9-comment"); swipeBack()
        app.terminate(); open(); _ = thing("My tasks").waitForExistence(timeout: 60); tap("My tasks"); say("closed and opened again: \(tasks())"); photo("in-10-again")
        tap("Order the new sign"); say("its comment: \(talk())"); photo("in-10-comment"); swipeBack()
        away(false); sleep(20); say("it answers again: \(tasks())"); photo("in-11-back")
        tap("Order the new sign"); say("its comment: \(talk())"); photo("in-11-comment")
        // a teammate's comment is reported (0064): the pretend service notes what arrived
        app.swipeUp(); sleep(1); tap("Report Leo Grant’s comment"); tap("Rude, hateful or bullying"); photo("in-11-report"); tap("Send report"); say("a report: \(says("isn't told") ? "it says thank you" : "NO THANK YOU")"); photo("in-11-reported"); tap("=Done"); swipeBack()
        notices()
        shortcuts()
        share()
        widget()
        app.activate(); sleep(3); if !thing("Open menu").isHittable { tap("Close"); sleep(1) }   // (New task, opened by the widget's +, closes with "Close", not "Cancel")
        picture("Hang the picture"); picture("Read this one", long: true)
        tap("Open menu"); tap("Ada Park"); tap("Sign out", wait: 4); photo("in-12-out")
        cardOnIcon("signed out", false, "in-12-icon")
        app.terminate(); open()
        say("opened after signing out, asked to sign in: \(thing("Continue with Google").waitForExistence(timeout: 30))  ->  \(see())")
        // Apple's own sheet. This phone has no Apple Account, so nobody gets in: what the phone says to that, and what Kanbo says after it
        let apple = thing("Continue with Apple").waitForExistence(timeout: 10); photo("in-24-apple")
        if apple {
            tap("Continue with Apple", wait: 7); photo("in-24-asks"); say("Continue with Apple  ->  the phone: \(labels(home, 260))")
            for name in ["Close", "Cancel", "Not Now", "OK"] { let button = home.buttons[name].firstMatch; if button.exists { button.tap(); sleep(3); break } }
            photo("in-24-after"); say("\u{2026}and closed  ->  \(see())")
        } else { say("NO BUTTON FOR APPLE") }
        invitation()
        cardOnIcon("signed in again", true, "in-25-icon")
        comment()
        pull()
        whenAndWhere()
        terms()
        focus()
        meeting()
        lock()
        presses()
        calendar()
        many()
    }
    /// A notice about one comment among many: pressed, its task opens there (src/lib/atComment.ts).
    func comment() {
        func one() -> String {
            let it = app.webViews.firstMatch.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "This is the one")).firstMatch
            guard it.waitForExistence(timeout: 15) else { return "THE COMMENT ISN'T THERE" }
            return "\(it.frame.minY > 60 && it.frame.maxY < app.frame.height - 60 ? "in view" : "NOT IN VIEW"), at \(Int(it.frame.minY)) of \(Int(app.frame.height))"
        }
        XCUIDevice.shared.press(.home); sleep(2)
        guard comes("comment", says: "Leo Grant commented", "in-26-notice") else { return app.activate() }
        let notice = shown("Leo Grant commented"); if notice.exists, notice.isHittable { notice.tap() } else { say("(it had gone from the top)"); app.activate() }
        _ = app.wait(for: .runningForeground, timeout: 15); say("a notice about a comment  ->  \(one())"); photo("in-26-comment"); sleep(5); say("a moment later  ->  \(one())"); photo("in-26-later")
        swipeBack()
    }
    /// A page pulled down from its top is read again (src/lib/pullToRefresh.ts): the service tells nobody of this task by itself.
    func pull() {
        func there() -> String { says("Ring the electrician") ? "there" : "not there" }
        tap("My tasks", wait: 3); try? "new|Ring the electrician".write(toFile: out + "/notice", atomically: true, encoding: .utf8); sleep(3)
        say("a task from a colleague, before the page is pulled down  ->  \(there())")
        let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)), down = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.62))
        top.press(forDuration: 0.02, thenDragTo: down); photo("in-27-pulled"); sleep(5); say("pulled down  ->  \(there())  ->  \(see())"); photo("in-27-after")
    }
    /// A file beside `away` that the pretend service looks for (app/ci/pretend.mjs), or none any more.
    func tell(_ name: String, _ words: String?) {
        if let words { try? words.write(toFile: out + "/" + name, atomically: true, encoding: .utf8) } else { try? FileManager.default.removeItem(atPath: out + "/" + name) }
    }
    /// Does this phone show names and titles? As it last told the pretend service: the switch itself is two things to XCTest, and only one has a value.
    func named() -> Bool {
        let all = (try? String(contentsOfFile: out + "/iphone-signin-service.txt", encoding: .utf8)) ?? ""
        return !(all.components(separatedBy: "\n").last { $0.contains("this phone: ") }?.hasSuffix("no names") ?? false)
    }
    /// What the pretend service has noted of what Ada agreed to.
    func agreed() -> String {
        let all = (try? String(contentsOfFile: out + "/iphone-signin-service.txt", encoding: .utf8)) ?? ""
        let hers = all.components(separatedBy: "\n").filter { $0.contains("Ada agreed to the") }.map { String($0.drop(while: { $0 != "A" })) }
        return hers.isEmpty ? "nothing" : hers.joined(separator: " | ")
    }
    /// The Terms, once (TermsAsk.tsx), by somebody who signs in again; the AI's question (AiAsk.tsx) the next time Kanbo is opened; and an app that's too old for Kanbo's server (UpdateNeeded.tsx).
    func terms() {
        app.terminate(); open(); _ = thing("My tasks").waitForExistence(timeout: 60)
        tap("Open menu"); tap("Ada Park"); tap("Sign out", wait: 4); _ = thing("Continue with Google").waitForExistence(timeout: 30)
        tell("asks", ""); tap("Continue with Google", wait: 1)
        let go = home.buttons["Continue"]; if go.waitForExistence(timeout: 15) { go.tap() }
        let window = XCUIApplication(bundleIdentifier: "com.apple.SafariViewService"), named = NSPredicate(format: "label CONTAINS 'Ada Park'")
        let pages = [app, window].map { $0.descendants(matching: .any).matching(named).firstMatch }, agree = thing("=Agree")
        for _ in 1...20 { if pages.contains(where: { $0.exists }) { break }; sleep(2) }
        for _ in 1...5 { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap(); if agree.waitForExistence(timeout: 12) { break } }
        say("signed in again, asked about the Terms: \(agree.exists)  ->  \(see())"); sleep(1); photo("in-26-terms")
        tap("=Agree", wait: 4); say("agreed: \(agreed())  ->  \(see())"); photo("in-26-agreed")
        app.terminate(); open(); let use = thing("=Use the AI")
        say("opened again, asked about the AI: \(use.waitForExistence(timeout: 40))  ->  \(see())"); sleep(1); photo("in-27-ai")
        tap("=Use the AI", wait: 4); say("agreed: \(agreed())  ->  \(see())")
        tell("lowest", "99"); app.terminate(); open(); var old = false
        for _ in 1...20 { old = says("This version is too old"); if old { break }; sleep(2) }
        say("a version that's too old: \(old)  ->  \(see())"); sleep(1); photo("in-28-too-old")
        tell("lowest", nil); app.terminate(); open()
        say("the number put right, Kanbo is back: \(thing("My tasks").waitForExistence(timeout: 60))  ->  \(see())"); tell("asks", nil)
    }
    /// A page with words selected on it is shared, and its day and project are chosen in the window (Share.swift, Page.js). Then once more while nobody
    /// answers, and the project is archived before it gets through (pretend.mjs): it's added all the same, and Kanbo says so once.
    func whenAndWhere() {
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        func part(_ words: String) -> XCUIElement { safari.descendants(matching: .any).matching(NSPredicate(format: "label == %@", words)).firstMatch }
        func share(again: Bool = false) -> Bool {
            if again { safari.activate(); sleep(3) } else if let page = URL(string: "http://localhost:9977/lamps") { safari.open(page); sleep(6) }   // (while nobody answers, no page comes either: it's still open)
            func button() -> XCUIElement? { [safari.buttons["ShareButton"].firstMatch, safari.buttons["Share"].firstMatch, part("Share")].first { $0.exists && $0.isHittable } }
            if button() == nil { for more in ["MoreMenuButton", "More", "Page Menu"] { let it = safari.buttons[more].firstMatch; if it.exists, it.isHittable { it.tap(); sleep(2); break } } }
            guard let go = button() else { say("SAFARI HAS NO SHARE BUTTON  ->  \(labels(safari))"); return false }
            go.tap()
            guard let ours = kanbo(in: safari) else { say("SHARING DOESN'T OFFER KANBO  ->  \(labels(safari))"); return false }
            ours.tap(); return safari.buttons["Add"].firstMatch.waitForExistence(timeout: 15)
        }
        func choose(_ what: String, _ wanted: String, _ name: String) {
            let row = safari.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", what)).firstMatch
            for _ in 1...3 where !(row.exists && row.isHittable) { safari.swipeUp(); sleep(1) }
            guard row.exists else { return say("THE WINDOW DOESN'T ASK: \(what)  ->  \(labels(safari))") }
            row.tap(); sleep(2); photo(name)
            let one = safari.buttons[wanted].firstMatch
            if one.waitForExistence(timeout: 5) { one.tap(); sleep(1) } else { say("\(what.uppercased()) DOESN'T OFFER: \(wanted)  ->  \(labels(safari))") }
        }
        sleep(6); XCUIDevice.shared.press(.home); sleep(2)   // (Kanbo has just been opened: the phone knows her projects)
        guard share() else { say("NO WINDOW TO CHOOSE IN"); return }
        sleep(2); photo("in-28-window"); say("shared with words selected  ->  \(labels(safari))")
        choose("When", "Tomorrow", "in-28-when"); say("the keyboard stays: \(safari.keyboards.firstMatch.exists)"); choose("Where", "Shop refit", "in-28-where"); photo("in-28-chosen")
        safari.buttons["Add"].firstMatch.tap(); say("added  ->  \(heard("Shop lamps"))  |  asked: \(asked().components(separatedBy: "  |  ").last ?? "")"); sleep(4)
        away(true)
        if share(again: true) {
            sleep(2); let words = safari.textFields.firstMatch.exists ? safari.textFields.firstMatch : safari.textViews.firstMatch
            if words.exists { words.tap(); words.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12) + "Ask about the lamps") }
            choose("Where", "Shop refit", "in-29-where"); safari.buttons["Add"].firstMatch.tap(); sleep(2); photo("in-29-later"); sleep(14)
        }
        away(false); sleep(2); app.activate(); say("an answer again  ->  \(heard("Ask about the lamps"))  |  Kanbo says it: \(app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'is archived, so'")).firstMatch.waitForExistence(timeout: 20))"); photo("in-29-said")
        app.terminate(); open(); sleep(8); say("opened once more, and says it again: \(says("is archived, so"))")
        // words that Kanbo won't have: they're still on the phone, with the reason, until they're deleted
        away(true)
        if share(again: true) {
            sleep(2); let words = safari.textFields.firstMatch.exists ? safari.textFields.firstMatch : safari.textViews.firstMatch
            if words.exists { words.tap(); words.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12) + "Ask about everything") }
            safari.buttons["Add"].firstMatch.tap(); sleep(14)
        }
        away(false); app.activate(); let kept = app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'What you wrote is still on this'")).firstMatch
        say("words that Kanbo won't have are kept: \(kept.waitForExistence(timeout: 20))  ->  \(see())"); photo("in-33-refused")
        if kept.exists { tap("=Copy"); say("copied: \(says("Copied."))"); photo("in-33-copied"); tap("=Delete it", wait: 3); say("deleted: \(says("What you wrote is still") ? "IT'S STILL THERE" : "it has gone")") }
    }
    /// A focus block of five minutes, the shortest there is, with Kanbo out of sight when it ends: the phone says so, and a press on that opens the
    /// focus page. Since she signed in again Kanbo's notices are off, so the page says once that the phone stays silent.
    func focus() {
        // (a task that's late: one with no day doesn't offer it)
        tap("My tasks"); add("Paint the door 5m 2026-01-02"); tap("Paint the door"); let from = Date(); tap("Start 5m focus")
        say(says("stays silent") ? "a focus block: the page says the phone stays silent" : "NO LINE ABOUT A SILENT PHONE"); photo("in-31-focus")
        tap("Switch it on", wait: 3); say("switched on: \(says("stays silent") ? "STILL SILENT" : "the line has gone")"); photo("in-31-on")
        // that one notice has a row of its own in Settings. The names are switched off there, and Kanbo is left with Settings still open
        tap("Exit"); tap("Open menu"); tap("=Settings", wait: 3); tap("Notifications", wait: 3)
        say("its row in Settings: \(opener("When your focus time is up").waitForExistence(timeout: 10) ? "there" : "NOT THERE")"); tap("=Show names and titles"); photo("in-31-settings")
        XCUIDevice.shared.press(.home); let words = "Focus time is over"
        guard shown(words).waitForExistence(timeout: 330) else { say("THE PHONE DIDN'T SAY THAT THE TIME IS UP"); photo("in-31-over"); return }
        say("the phone says it \(Int(Date().timeIntervalSince(from))) s after the start, \(shown(words).label.contains("Paint the door") ? "WITH THE TASK'S NAME" : "without the task's name"): \(shown(words).label.prefix(120))"); photo("in-31-over")
        if !shown(words).isHittable { home.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0)).press(forDuration: 0.05, thenDragTo: home.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.9))); sleep(2) }
        guard shown(words).exists else { say("(it had gone from the top, and isn't in the list)"); return }
        shown(words).tap(); let opened = app.wait(for: .runningForeground, timeout: 15); sleep(4)
        say("a press on it opens Kanbo: \(opened), \(says("banked") ? "the block is done" : "THE BLOCK ISN'T SHOWN AS DONE")  ->  \(see())"); photo("in-31-done")
    }
    /// A focus block as the phone shows it while it lasts (FocusCard.swift): beside the camera, and in the list that comes down from the top, which is the
    /// Lock Screen's. Running, paused, over while Kanbo is out of sight, and stopped.
    func lock() {
        func list(_ name: String) {
            XCUIDevice.shared.press(.home); sleep(3); if name == "in-41-lock" { photo("in-41-lock-island") }
            home.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0)).press(forDuration: 0.05, thenDragTo: home.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.9))); sleep(3); photo(name)
        }
        func back() { app.activate(); _ = app.wait(for: .runningForeground, timeout: 15); sleep(2) }
        let over = "No focus block is running"
        // (Kanbo in front first, whatever the step before ended with: a question to one that isn't takes a minute and a half, and ends the test)
        // (and nothing over the page: Settings were left open by the step before)
        back(); if thing("Close settings").exists { tap("Close settings") }; if thing("=Exit").exists { tap("=Exit") }
        // (the names were switched off for the last one)
        if !named() { tap("Open menu"); tap("=Settings", wait: 3); tap("Notifications", wait: 3); tap("=Show names and titles"); tap("Close settings") }
        tap("My tasks"); add("Mend the gate 5m 2026-01-02"); tap("Mend the gate"); tap("Start 5m focus", wait: 3)
        list("in-41-lock"); say("on the Lock Screen: \(shown("Mend the gate").exists ? "the task is there" : "NO TASK")  ->  \(labels(home, 260))")
        back(); tap("Pause focus timer"); list("in-41-lock-paused"); say("paused: \(shown("Paused").exists ? "it says so" : "IT DOESN'T SAY SO")  ->  \(labels(home, 260))")
        back(); tap("Resume focus timer"); let from = Date(); list("in-41-lock-again"); say("going on: \(shown("Paused").exists ? "IT STILL SAYS PAUSED" : "no longer paused")")
        // (the phone takes it away when it wakes Kanbo, which nobody can promise: until then it says by itself that nothing runs)
        XCUIDevice.shared.press(.home); sleep(UInt32(max(1, 330 - Date().timeIntervalSince(from)))); list("in-41-lock-over")
        say("its time is over, Kanbo out of sight: \(shown(over).exists ? "it says that nothing runs" : "it has gone, or still counts: see the picture")  ->  \(labels(home, 260))")
        back(); list("in-41-lock-gone"); say("…and after Kanbo was open: \(shown(over).exists ? "IT'S STILL THERE" : "gone")")
        back(); tap("Start focus timer"); list("in-41-lock-second"); say("a second one: \(labels(home, 200))")
        back(); tap("Reset timer"); list("in-41-lock-stopped"); say("stopped  ->  \(labels(home, 200))"); back(); tap("=Exit")
    }
    /// An invitation that went to another address of hers, opened on this phone while nobody is signed in: she signs in with Google, is asked, and joins.
    func invitation() {
        app.open(URL(string: "uk.co.kanbo.app://open?claim=" + String(repeating: "I", count: 43))!); sleep(5)
        say("an invitation opened, signed out  ->  \(see())"); photo("in-25-signin")
        tap("Continue with Google", wait: 1)
        let go = home.buttons["Continue"]; if go.waitForExistence(timeout: 15) { go.tap() }
        let window = XCUIApplication(bundleIdentifier: "com.apple.SafariViewService"), named = NSPredicate(format: "label CONTAINS 'Ada Park'")
        let pages = [app, window].map { $0.descendants(matching: .any).matching(named).firstMatch }, join = starter("Join Rillbrook")
        for _ in 1...20 { if pages.contains(where: { $0.exists }) { break }; sleep(2) }
        for _ in 1...5 { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap(); if join.waitForExistence(timeout: 12) { break } }
        say("asked whether to join: \(join.exists)  ->  \(see())"); sleep(1); photo("in-25-asks")
        tap("=Join Rillbrook", wait: 6); say("joined: \(says("Rillbrook"))  ->  \(see())"); photo("in-25-joined")
        offers()
    }
    /// What Kanbo offers by itself on Today (components/phone/PhoneOffers.tsx): signing out had switched this phone's notices off, and now there's a
    /// task with a time. (The phone has said yes already, so it isn't asked again. That a day has passed can't be pretended here: Android's test does.)
    func offers() {
        add("Ring Leo tomorrow at 10"); tap("=Today", wait: 3)
        let yes = thing("=Continue"); let there = yes.waitForExistence(timeout: 40); sleep(1); photo("in-26-offer")
        say("its card: \(says("Know when something needs you") ? "it's there" : "NOT THERE"), and \(thing("Not now").exists ? "A WAY ROUND IT" : "one button")")
        // (the day's plan above it can leave its button under the bar at the bottom)
        for _ in 1...5 where there && !yes.isHittable { app.swipeUp(velocity: .slow); sleep(2) }
        guard there, yes.isHittable else { say("ITS BUTTON CAN'T BE PRESSED  ->  \(see())"); return }
        yes.tap(); sleep(5); say("…and pressed: \(says("Know when something needs you") ? "THE CARD IS STILL THERE" : "it has gone")  ->  \(see())"); photo("in-26-on")
    }
    /// Before a meeting (MeetingPlugin.swift): her calendar is there from here on (pretend.mjs), with one in about seven minutes and one she declined. The phone
    /// says so five minutes before, with Kanbo out of sight, and "Join" opens the link outside Kanbo.
    func meeting() {
        let starts = (Date().timeIntervalSince1970 / 60).rounded(.up) * 60 + 420, due = Date(timeIntervalSince1970: starts - 300), words = "Design review"
        tell("meeting", String(Int(starts) * 1000))
        app.terminate(); open(); _ = thing("My tasks").waitForExistence(timeout: 60); sleep(8)
        tap("Open menu"); tap("=Settings", wait: 3); tap("Notifications", wait: 3)
        // (the phone's own list of choices opens over the page)
        tap("Before a meeting"); let five = app.buttons["5 minutes"].firstMatch.waitForExistence(timeout: 5) ? app.buttons["5 minutes"].firstMatch : app.descendants(matching: .any).matching(NSPredicate(format: "label == '5 minutes'")).firstMatch
        if five.exists { five.tap(); sleep(3) } else { say("NO LIST OF MINUTES  ->  \(see())") }
        for _ in 1...2 where !named() { tap("=Show names and titles"); sleep(4) }; say("names and titles: \(named() ? "on" : "STILL OFF")")   // (switched off before, for the focus block)
        photo("in-40-meeting-settings"); say("its row in Settings: \(says("moved or cancelled since then isn't known yet") ? "there" : "NOT THERE")")
        XCUIDevice.shared.press(.home)
        // (looked for once a second: one without the name in it says that there is one, and that it's the name that's missing)
        let bare = shown("A meeting"); var late = false
        for _ in 1...Int(max(10, due.timeIntervalSinceNow + 45)) { if shown(words).exists { break }; if bare.exists { late = true }; sleep(1) }
        guard shown(words).exists else {
            say(late ? "THE PHONE SAID IT WITHOUT THE MEETING'S NAME" : "THE PHONE DIDN'T SAY THAT THERE'S A MEETING"); photo("in-40-meeting"); tell("meeting", nil)
            app.activate(); _ = app.wait(for: .runningForeground, timeout: 15); return
        }
        say("before a meeting  ->  said \(Int(Date().timeIntervalSince(due))) s after it was due: \(shown(words).label.prefix(120))\(shown("she declined").exists ? "  |  THE ONE SHE DECLINED IS THERE TOO" : "")"); photo("in-40-meeting")
        if !shown(words).isHittable { home.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0)).press(forDuration: 0.05, thenDragTo: home.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.9))); sleep(2) }
        if shown(words).exists { shown(words).press(forDuration: 1.3) }
        let join = home.buttons["Join"].firstMatch, safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari"), there = join.waitForExistence(timeout: 5); photo("in-40-meeting-held")
        if there { join.tap(); say("Join  ->  \(safari.wait(for: .runningForeground, timeout: 20) ? "opened outside Kanbo" : "NOT OPENED")"); sleep(2); photo("in-40-meeting-join") } else { say("IT HAS NO BUTTON TO JOIN") }
        tell("meeting", nil); app.activate(); sleep(2)
    }
    /// The newer buttons: an approval, one that has changed since, a task for today, and an answer in the CRM. (A simulator has no passcode, so that
    /// "Approve" waits for an unlocked phone can't be seen here: app/ci/press.test.ts reads that it's asked for)
    func presses() {
        func way(_ kind: String, _ words: String, _ button: String, _ name: String) -> Bool {
            XCUIDevice.shared.press(.home); sleep(2)
            guard comes(kind, says: words, "in-42-press-\(name)-notice"), buttons(of: words, "in-42-press-\(name)", has: button) else { return false }
            let it = home.buttons[button].firstMatch; if it.exists { it.tap() } else { say("no button for it: the field for the reply was there at once") }
            return true
        }
        if way("approve", "asked for your approval", "Approve", "approve") { say("Approve, on a notice  ->  \(heard("/approve"))") }
        if way("changed", "asked for your approval", "Approve", "changed") {
            say("one that has changed: it's \(shown("It has changed since you were asked").waitForExistence(timeout: 25) ? "told" : "NOT TOLD")"); photo("in-42-press-changed-told")
        }
        if way("today", "assigned you a task", "Add to Today", "today") { say("Add to Today  ->  \(heard("/today {"))") }
        if way("answer", "mentioned you on", "Reply", "crm") {
            sleep(3); if home.keyboards.firstMatch.waitForExistence(timeout: 8) { home.typeText("I will ring them"); sleep(1) } else { say("NO KEYBOARD FOR THE REPLY") }
            photo("in-42-press-crm-reply"); home.buttons["Send"].firstMatch.tap(); say("a reply in the CRM  ->  \(heard("I will ring them"))")
        }
        XCUIDevice.shared.press(.home); sleep(2)
    }
    /// The Calendar page under a real finger, with her week in it (pretend.mjs, "calendar"). A swipe moves the hours or brings the next days, and makes nothing; a finger
    /// that's held makes something at that hour, and carries it to another one; it's in the month and the list as well, and there without a connection.
    func calendar() {
        tell("calendar", ""); app.terminate(); open(); _ = thing("My tasks").waitForExistence(timeout: 60); sleep(8)
        tap("Open menu"); tap("=Calendar", wait: 5)
        let web = app.webViews.firstMatch, day = DateFormatter(); day.locale = Locale(identifier: "en_GB"); day.dateFormat = "EEEE d MMMM"
        func on(_ n: Int) -> String { day.string(from: Calendar.current.date(byAdding: .day, value: n, to: Date())!) }
        func lies(_ what: String) -> String { let it = starter(what); return it.exists ? it.label : "NOT THERE" }
        func days() -> String { let seen = (0...7).map { on($0) }.filter { web.descendants(matching: .any).matching(NSPredicate(format: "label == %@", $0)).firstMatch.exists }; return seen.isEmpty ? "no days" : seen.joined(separator: ", ") }
        say("the Calendar page  ->  \(days())  |  \(lies("Team catch-up"))  |  \(lies("Launch plan"))"); photo("in-43-calendar")
        // (the hours themselves aren't read out, so an hour's place goes by her meeting tomorrow, 9 to 10)
        let nine = starter("Harbour & Vale, first ideas"); guard nine.waitForExistence(timeout: 20) else { say("HER WEEK ISN'T THERE  ->  \(see())"); return tell("calendar", nil) }
        for _ in 1...8 { let y = nine.frame.minY + 6 * nine.frame.height, h = app.frame.height; if y > h * 0.38, y < h * 0.62 { break }; let by = max(-260, min(260, h / 2 - y)), mid = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            mid.withOffset(CGVector(dx: 0, dy: -by / 2)).press(forDuration: 0.05, thenDragTo: mid.withOffset(CGVector(dx: 0, dy: by / 2)), withVelocity: .slow, thenHoldForDuration: 0.2); sleep(1) }
        say("the hours moved with a finger  ->  tomorrow at 9 is \(Int(nine.frame.minY)) down, an hour is \(Int(nine.frame.height))\(app.keyboards.count > 0 || says("New task") ? "  |  SOMETHING WAS MADE" : "")")
        let right = app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.55)), left = app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.55))
        right.press(forDuration: 0.02, thenDragTo: left, withVelocity: .fast, thenHoldForDuration: 0); sleep(2); say("a swipe to the side  ->  \(days())"); left.press(forDuration: 0.02, thenDragTo: right, withVelocity: .fast, thenHoldForDuration: 0); sleep(2); say("and back  ->  \(days())")
        func hour(_ h: CGFloat) -> XCUICoordinate { app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: nine.frame.midX, dy: nine.frame.minY + (h - 9) * nine.frame.height)) }
        hour(15.1).press(forDuration: 0.9); sleep(3); say("a finger held at 15:00 tomorrow  ->  \(says("Any time that day") ? "the window for something new" : "NOTHING NEW")  ->  \(see())"); photo("in-43-held")
        tap("=Title"); type("Measure the shelf"); photo("in-43-typed"); tap("Add task", wait: 3); say("added there  ->  \(lies("Measure the shelf"))"); photo("in-43-added")
        sleep(12); hour(15.1).press(forDuration: 0.9, thenDragTo: hour(17.1), withVelocity: .slow, thenHoldForDuration: 0.6); sleep(1); photo("in-43-moved"); say("held, and carried two hours down  ->  \(lies("Measure the shelf"))")
        tap("=Undo"); say("Undo  ->  \(lies("Measure the shelf"))"); sleep(10)
        hour(15.1).tap(); sleep(3); say("a tap on it  ->  \(see())"); photo("in-43-open"); swipeBack(); say("and back  ->  \(days())")
        for name in ["Month", "List", "3 days"] { tap("Shown"); tap("=" + name, wait: 3); say("\(name)  ->  \(lies("Measure the shelf"))  |  \(lies("Harbour & Vale"))"); photo("in-43-" + name.replacingOccurrences(of: " ", with: "").lowercased()) }
        away(true); app.terminate(); open(); sleep(6); if !starter("Shown").exists { tap("Open menu"); tap("=Calendar", wait: 5) }
        say("without a connection  ->  \(says("reach Kanbo just now") ? "it says it can't reach Kanbo" : "no line about the connection")  |  \(lies("Measure the shelf"))  |  \(lies("Harbour & Vale"))"); photo("in-43-no-answer")
        away(false); tell("calendar", nil); sleep(3)
    }
    /// How long until Today is there with what's due: with a sign-in that has run out, with a great many tasks (pretend.mjs), and with nobody answering.
    func many() {
        let last = "The last of 20000 shelves"
        func started(_ what: String, _ words: String, _ most: Double = 60) {
            XCUIDevice.shared.press(.home); sleep(3); app.terminate(); let from = Date(); open()
            var there = false; while !there, Date().timeIntervalSince(from) < most { there = says(words); if !there { usleep(200_000) } }
            say("\(what)  ->  " + (there ? String(format: "there after %.1f s", Date().timeIntervalSince(from)) : "NOT THERE WITHIN \(Int(most)) s") + "  |  \(see())")
        }
        // (Kanbo opens where it was left: My tasks would only have one team's, and these are another's. From the Calendar "Today" is a button of its own, which stays there)
        tap("My tasks"); tap("=Today", wait: 3)
        started("one more start: Today", "Today")
        try? "20000".write(toFile: out + "/many", atomically: true, encoding: .utf8); sleep(5)
        started("20,000 tasks, read for the first time", last, 150); sleep(20); photo("in-28-many")
        sleep(50); started("opened again, with a sign-in that has run out", last); photo("in-28-again"); sleep(10)
        away(true); started("nobody answers", last); photo("in-28-no-answer")
        tap("Search"); if app.keyboards.count > 0 { type("shelf 12346") }; sleep(3); say("one of them looked for there: \(says("Count shelf 12346") ? "found" : "NOT FOUND")"); photo("in-28-found")
        away(false)
    }

    func testKanbo() {
        continueAfterFailure = true
        open()
        _ = thing("My tasks").waitForExistence(timeout: 60); say("the first page is there"); sleep(2); photo("1-today")
        tap("My tasks"); photo("2-tasks")
        tap("Finalise Q3 launch"); photo("3-task")
        swipeBack(hold: 1.2); photo("4-swiped")
        // the same swipe over the list itself: back a page, and the task under the finger is left alone
        swipeBack(); ticked(); tap("My tasks")
        tap("Open menu"); photo("5-menu"); tap("Projects"); photo("6-projects"); swipeBack(hold: 1.2)
        tap("Add a task"); photo("7-new")
        if app.keyboards.count > 0 { type("Call the printer tomorrow"); photo("8-typed") }
        swipeBack(); ticked(); photo("9-after")
        tap("My tasks"); say("the task typed before going back is \(says("Call the printer tomorrow") ? "there" : "LOST")")   // (now: the demo begins afresh after the CRM)
        tap("CRM", wait: 4); photo("10-crm"); tap("Open menu"); tap("Companies", wait: 3); photo("11-companies")
        tap("Gantry Works", wait: 3); photo("12-company")
        tap("Add a note", wait: 3); photo("13-note"); if app.keyboards.count > 0 { type("They open in spring"); photo("13-note-typed") }
        swipeBack(); photo("14-after-note"); swipeBack(); photo("15-back")
        tap("CRM"); tap("Search"); if app.keyboards.count > 0 { type("harbour") }; photo("16-search"); swipeBack()
        // half a comment, and the phone closes the app while something else is in front (src/lib/whileAway.ts)
        tap("My tasks"); tap("Finalise Q3 launch"); tap("Add a comment"); if app.keyboards.count > 0 { type("Still writing") }
        XCUIDevice.shared.press(.home); sleep(10); app.terminate(); sleep(1); open()
        let comment = thing("Add a comment")
        say("closed by the phone and opened again, on the same task: \(comment.waitForExistence(timeout: 30)), with the words \"\(comment.exists ? comment.value as? String ?? "" : "")\"  ->  \(see())"); sleep(1); photo("19-again")
        swipeBack()
        tap("=Today", wait: 3); app.swipeUp(); sleep(1); photo("17-down")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: 12)).tap(); sleep(2); photo("18-clock-tapped"); say("tapped the clock")
        // a long press on the icon: a new task while Kanbo is open behind it; then with Kanbo closed; and the Inbox
        fromIcon("New task", "20-icon"); say("a new task from the icon: \(newTask())")
        if app.keyboards.count > 0 { type("Order more chairs"); photo("20-icon-new"); app.typeText("\n"); sleep(2); tap("Close") }   // (Return adds it and asks for the next one)
        tap("My tasks"); say("it is \(says("Order more chairs") ? "among the tasks" : "LOST")")
        app.terminate(); fromIcon("New task", "21-icon"); say("the same with Kanbo closed: \(newTask())"); sleep(1); photo("21-icon-new")
        fromIcon("Inbox", "22-icon"); sleep(3); say("the Inbox from the icon  ->  \(see())"); photo("22-icon-inbox")
        fromIcon("Search", "23-icon"); sleep(3); say("the search from the icon  ->  \(see())"); photo("23-icon-search")
        fromIcon("Scan a card", "24-icon"); say("a card, from the icon: \(scanned("24-icon-card") ? "the form is filled in" : "NO")")
    }

    // MARK: The iPad (pictures-ipad.sh). There's room for the sidebar, it turns, and another app can stand beside it.

    /// A picture of the iPad, as big as its screen. The store takes them as they are, so the size is said as well.
    func shot(_ name: String) {
        let picture = XCUIScreen.main.screenshot(), dots = picture.image.size, by = picture.image.scale
        do { try picture.pngRepresentation.write(to: URL(fileURLWithPath: out + "/" + name + ".png")) } catch { say("no picture \(name): \(error)") }
        say("picture \(name), \(Int(dots.width * by)) x \(Int(dots.height * by))")
    }
    /// Pressed where it is, without bringing it up first: the sidebar's foot is close to the edge, and in reach.
    func press(_ name: String, wait: UInt32 = 3) {
        let it = thing("=" + name), other = opener(name)
        guard it.waitForExistence(timeout: 10) || other.exists else { say("NOT THERE: \(name)  |  \(see())"); return }
        (it.exists ? it : other).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap(); sleep(wait); say("press \(name)  ->  \(see())")
    }
    /// Signed in through the same window as on the iPhone, and past what a new person is asked.
    func comeIn() {
        open(); _ = thing("Continue with Google").waitForExistence(timeout: 60); sleep(1); say("opened  ->  \(see())")
        let pages = [app, XCUIApplication(bundleIdentifier: "com.apple.SafariViewService")].map { $0.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Ada Park'")).firstMatch }
        // (somebody who has answered the first questions long ago, as in the store's week, isn't asked them: then the way in has gone, and that's all)
        let welcome = thing("Skip for now"), door = thing("Continue with Google")
        // an iPad that has only just started can let the first press go by, and then no window comes (round 38): it's pressed again. And a busy one takes its
        // time to ask and to open the window, which hides the page behind it: nobody is in because the way in can't be seen (round 46)
        let go = home.buttons["Continue"], window = { pages.contains { $0.exists } }, inside = { welcome.exists || (!window() && !go.exists && !door.exists) }
        for turn in 1...3 {
            press("Continue with Google", wait: 1)
            var asked = false
            for _ in 1...20 { if go.exists { go.tap(); asked = true; break }; if window() { break }; sleep(2) }
            if !asked { say("the iPad didn't ask") }
            for _ in 1...20 { if window() || welcome.exists { break }; sleep(2) }
            sleep(1)
            for _ in 1...5 { if go.exists { go.tap(); sleep(3) }; if inside() { break }; app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap(); if welcome.waitForExistence(timeout: 12) { break } }
            if inside() { break }
            say("no way in after press \(turn)  ->  \(see())"); shot("ipad-0-no-way-in-\(turn)")
        }
        XCTAssertTrue(inside(), "nobody is signed in")
        // (what she's asked first can take a while to come, and hides the page behind it: nothing more is asked once the page is there and two looks found no question)
        var quiet = 0
        for _ in 1...20 {
            if let no = ["Skip for now", "Not now", "Later"].first(where: { thing("=" + $0).waitForExistence(timeout: 2) }) { press(no); quiet = 0; continue }
            quiet += 1; if quiet > 1, starter("Switch workspace").exists || opener("Open menu").exists { break }
        }
        say("signed in  ->  \(see())")
    }
    /// How Kanbo's window stands on the screen, and whether what's at the top of the page is clear of the clock and of the window's own buttons.
    func stands(_ how: String) {
        let w = app.frame, first = starter("Switch workspace"), menu = opener("Open menu"), top = first.exists ? first.frame : menu.exists ? menu.frame : .zero
        say("\(how): the window is \(Int(w.width)) x \(Int(w.height)) at \(Int(w.minX)),\(Int(w.minY)), \(first.exists ? "with the sidebar" : menu.exists ? "with the menu's button" : "WITH NEITHER SIDEBAR NOR MENU"), the page begins \(Int(top.minY - w.minY)) below its top")
    }
    func turn(_ to: UIDeviceOrientation) { XCUIDevice.shared.orientation = to; sleep(3) }

    func testIPad() {
        continueAfterFailure = true
        log = "/ipad.txt"; turn(.portrait); comeIn()
        stands("upright"); shot("ipad-1-today")
        XCTAssertTrue(starter("Switch workspace").exists, "no sidebar on an iPad that stands upright")
        press("My tasks"); press("New task")
        let words = thing("=Task title")
        if words.waitForExistence(timeout: 8) { words.tap(); sleep(1); words.typeText("Order the new sign"); sleep(1); shot("ipad-2-typed"); app.typeText("\n"); sleep(3) } else { say("NO WINDOW FOR A NEW TASK  ->  \(see())") }
        say("added: \(says("Order the new sign"))"); shot("ipad-3-added")
        XCTAssertTrue(says("Order the new sign"), "the task isn't there")
        press("Order the new sign"); shot("ipad-4-task")

        // half a comment, and it's turned: the task is still open, with the words in it
        let comment = opener("Add a comment")
        if comment.waitForExistence(timeout: 5) { comment.tap(); sleep(1); comment.typeText("The large one") }
        turn(.landscapeLeft); stands("lying down"); shot("ipad-5-turned")
        say("turned, the comment says \"\(comment.exists ? comment.value as? String ?? "" : "NO COMMENT FIELD")\"")
        XCTAssertGreaterThan(app.frame.width, app.frame.height, "it doesn't turn")

        // the iPad's own window for sharing hangs in the middle of the page. Without a place to hang from, it would close the app
        press("Share link", wait: 4); let sheet = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Copy' OR identifier == 'ActivityListView'")).firstMatch
        let came = sheet.waitForExistence(timeout: 10); say(came ? "the window for sharing is open" : "NO WINDOW FOR SHARING  ->  \(labels(app, 300))"); shot("ipad-6-share")
        XCTAssertEqual(app.state, .runningForeground, "sharing closed the app")
        let outside = app.otherElements["PopoverDismissRegion"].firstMatch, close = app.buttons["Close"].firstMatch
        // (beside the window, at the very top: halfway down the left side a press that comes late lands on the sidebar, and another page opens)
        for _ in 0..<2 where sheet.exists {
            if close.exists, close.isHittable { close.tap() } else { (outside.exists ? outside : app).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.008)).tap() }
            sleep(2)
        }
        say("the window for sharing is \(sheet.exists ? "STILL THERE" : "closed")  ->  \(see())")
        press("Close task"); stands("the task closed"); shot("ipad-7-lying")

        // another app beside it: Kanbo takes the left half with the keys for that (Globe, Control and the left arrow), if this iPad has windows
        let whole = app.frame.width
        app.typeKey(.leftArrow, modifierFlags: [.function, .control]); sleep(4)
        if app.frame.width < whole * 0.9 { stands("half the screen"); shot("ipad-8-half"); press("My tasks"); shot("ipad-8-half-tasks") } else { say("it couldn't be made half as wide (windows are off on this iPad)"); shot("ipad-8-not-half") }

        turn(.portrait); app.activate(); sleep(3); stands("upright again"); shot("ipad-9-upright")
        // (what it's called, to somebody who holds it)
        app.open(URL(string: "uk.co.kanbo.app://open?focus=1")!); sleep(4); press("Start focus timer")
        say("a focus block: \(says("Your iPad stays silent") ? "the iPad stays silent" : says("stays silent") ? "IT'S CALLED SOMETHING ELSE" : "NO LINE ABOUT SILENCE")"); shot("ipad-9-focus"); press("Exit")
        press("Settings", wait: 4); shot("ipad-10-settings")
    }

    /// The pictures for the App Store, upright and as they come: pretend.mjs with STORE=1 has a team and a week in it.
    func testIPadStore() {
        continueAfterFailure = true
        log = "/ipad-store.txt"; turn(.portrait); comeIn()
        press("Dismiss “Get set up”"); press("Today", wait: 4); shot("store-1-today")
        press("New task"); let words = thing("=Task title")
        if words.waitForExistence(timeout: 8) { words.tap(); sleep(1); words.typeText("Call Sam about the venue Friday 3pm"); sleep(2) }
        shot("store-2-add"); press("Cancel")
        // (beside each project in the sidebar stand its star and its bin, with its name in theirs)
        let project = app.webViews.firstMatch.buttons.matching(NSPredicate(format: "label CONTAINS 'Spring launch' AND NOT (label MATCHES '(Pin|Unpin|Archive|Delete) .*')")).firstMatch
        if project.waitForExistence(timeout: 8) { project.tap(); sleep(3) } else { say("NO PROJECT IN THE SIDEBAR") }
        tap("Board", wait: 3); shot("store-3-board")
        press("Calendar", wait: 4); shot("store-4-calendar")
        tap("Team"); tap("Workload", wait: 3); shot("store-5-workload")
        press("CRM", wait: 6); press("Deals", wait: 5); shot("store-6-deals")
        press("Back to Kanbo", wait: 4); press("Switch to dark theme"); press("Today", wait: 4); shot("store-7-dark")
    }
}
