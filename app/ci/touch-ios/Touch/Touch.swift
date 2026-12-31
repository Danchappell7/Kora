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
    /// A button or a link, by the start of its name.
    func thing(_ name: String) -> XCUIElement {
        let kinds = [XCUIElement.ElementType.button, .popUpButton, .menuButton, .link, .menuItem, .textField, .textView, .searchField].map { "elementType == \($0.rawValue)" }.joined(separator: " OR ")
        return app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ AND (\(kinds))", name)).firstMatch
    }
    /// What the page says at its top, and whether the keyboard is up.
    func see() -> String {
        let heads = app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "elementType == %d", XCUIElement.ElementType.staticText.rawValue))
        let words = (0..<min(heads.count, 5)).map { heads.element(boundBy: $0).label }.joined(separator: " / ")
        return words.prefix(110) + (app.keyboards.count > 0 ? "  keyboard" : "")
    }
    func tap(_ name: String, wait: UInt32 = 2) {
        let it = thing(name)
        guard it.waitForExistence(timeout: 12) else { say("NOT THERE: \(name)  |  \(see())"); return }
        it.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        sleep(wait); say("tap \(name)  ->  \(see())")
    }
    func swipeBack(hold: TimeInterval = 0.05) {
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).withOffset(CGVector(dx: 1, dy: 0))
        edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)), withVelocity: .default, thenHoldForDuration: hold)
        sleep(2); say("swipe from the edge  ->  \(see())")
    }
    func type(_ words: String) { app.typeText(words); sleep(1); say("type \"\(words)\"  ->  \(see())") }

    /// Signs in as a person does: the phone's own window, the pretend Google page in it (app/ci/pretend.mjs), and back into Kanbo.
    /// Then the app is closed and opened again, and signed out of.
    func testSignIn() {
        continueAfterFailure = true
        log = "/iphone-signin.txt"
        app.launch()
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
        app.terminate(); app.launch()
        say("closed and opened again, still signed in: \(welcome.waitForExistence(timeout: 30))  ->  \(see())"); photo("in-5-again")
        // what a new person is asked first, one window after another
        for i in 1...6 {
            guard let no = ["Skip for now", "Not now", "Later"].first(where: { thing($0).waitForExistence(timeout: 2) }) else { break }
            photo("in-6-asked-\(i)"); tap(no)
        }
        tap("Open menu"); tap("Ada Park"); tap("Sign out", wait: 4); photo("in-7-out")
        app.terminate(); app.launch()
        say("opened after signing out, asked to sign in: \(thing("Continue with Google").waitForExistence(timeout: 30))  ->  \(see())")
    }

    func testKanbo() {
        continueAfterFailure = true
        app.launch()
        _ = thing("My tasks").waitForExistence(timeout: 60); say("the first page is there"); sleep(2); photo("1-today")
        tap("My tasks"); photo("2-tasks")
        tap("Finalise Q3 launch"); photo("3-task")
        swipeBack(hold: 1.2); photo("4-swiped")
        tap("Open menu"); photo("5-menu"); tap("Projects"); photo("6-projects"); swipeBack(hold: 1.2)
        tap("Add a task"); photo("7-new")
        if app.keyboards.count > 0 { type("Call the printer tomorrow"); photo("8-typed") }
        swipeBack(); photo("9-after")
        tap("CRM", wait: 4); photo("10-crm"); tap("Open menu"); tap("Companies", wait: 3); photo("11-companies")
        tap("Gantry Works", wait: 3); photo("12-company")
        tap("Add a note", wait: 3); photo("13-note"); if app.keyboards.count > 0 { type("They open in spring"); photo("13-note-typed") }
        swipeBack(); photo("14-after-note"); swipeBack(); photo("15-back")
        tap("CRM"); tap("Search"); if app.keyboards.count > 0 { type("harbour") }; photo("16-search"); swipeBack()
        // half a comment, and the phone closes the app while something else is in front (src/lib/whileAway.ts)
        tap("My tasks"); tap("Finalise Q3 launch"); tap("Add a comment"); if app.keyboards.count > 0 { type("Still writing") }
        XCUIDevice.shared.press(.home); sleep(10); app.terminate(); sleep(1); app.launch()
        let comment = thing("Add a comment")
        say("closed by the phone and opened again, on the same task: \(comment.waitForExistence(timeout: 30)), with the words \"\(comment.exists ? comment.value as? String ?? "" : "")\"  ->  \(see())"); sleep(1); photo("19-again")
        swipeBack()
        tap("Today", wait: 3); app.swipeUp(); sleep(1); photo("17-down")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: 12)).tap(); sleep(2); photo("18-clock-tapped"); say("tapped the clock")
    }
}
