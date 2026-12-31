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
        return lines[(at + 1)..<min(at + 7, lines.count)].map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: " | ")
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
        (button.exists ? button : other.exists ? other : third.exists ? third : words).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        sleep(wait); say("tap \(name)  ->  \(see())")
    }
    func swipeBack(hold: TimeInterval = 0.05) {
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).withOffset(CGVector(dx: 1, dy: 0))
        edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)), withVelocity: .default, thenHoldForDuration: hold)
        sleep(2); say("swipe from the edge  ->  \(see())")
    }
    func type(_ words: String) { app.typeText(words); sleep(1); say("type \"\(words)\"  ->  \(see())") }
    /// A long press on Kanbo's icon, and one of the things it offers.
    func fromIcon(_ what: String, _ name: String) {
        let home = XCUIApplication(bundleIdentifier: "com.apple.springboard"), icon = home.icons["Kanbo"].firstMatch
        XCUIDevice.shared.press(.home); sleep(2)
        for _ in 1...3 where !(icon.exists && icon.isHittable) { home.swipeLeft(); sleep(2) }
        guard icon.exists, icon.isHittable else { say("KANBO'S ICON ISN'T THERE"); photo(name); return }
        icon.press(forDuration: 1.4); let line = home.buttons[what].firstMatch, there = line.waitForExistence(timeout: 6); sleep(1); photo(name)
        guard there else { say("THE ICON DOESN'T OFFER: \(what)"); XCUIDevice.shared.press(.home); return }
        line.tap(); _ = app.wait(for: .runningForeground, timeout: 40)
    }
    /// The window for a new task, with the keyboard up.
    func newTask() -> String { [thing("Add and keep going").waitForExistence(timeout: 40) ? "its window is there" : "NO WINDOW", app.keyboards.firstMatch.waitForExistence(timeout: 5) ? "with the keyboard" : "NO KEYBOARD"].joined(separator: ", ") + "  ->  \(see())" }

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
        tap("CRM", wait: 4); photo("in-7-crm"); tap("Open menu"); tap("Companies", wait: 3); tap("Harbour & Vale", wait: 3); say("the CRM, online: \(crm())"); photo("in-7-crm-company"); sleep(8)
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
        tap("Open menu"); tap("Ada Park"); tap("Sign out", wait: 4); photo("in-12-out")
        app.terminate(); open()
        say("opened after signing out, asked to sign in: \(thing("Continue with Google").waitForExistence(timeout: 30))  ->  \(see())")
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
    }
}
