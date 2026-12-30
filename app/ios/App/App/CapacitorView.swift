import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        KanboViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

/// Capacitor's screen, with what people expect of an iPhone.
final class KanboViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        // a swipe from the left edge goes back (src/lib/backSteps.ts says what back is)
        webView?.allowsBackForwardNavigationGestures = true
        bridge?.registerPluginInstance(KanboPlugin())
    }

    #if DEBUG
    private var probe: SwipeProbe?
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard probe == nil, let file = ProcessInfo.processInfo.environment["KANBO_SWIPE_LOG"], let web = webView, let window = view.window else { return }
        probe = SwipeProbe(web, window, file)
    }
    #endif
}

#if DEBUG
import WebKit
import UIKit.UIGestureRecognizerSubclass

/// For the test only, which names a file in KANBO_SWIPE_LOG: writes down what a swipe from the left edge meets. XCUITest's drags
/// don't start WebKit's own recogniser, so when that hasn't begun the swipe is played as WebKit's own tests play it: past the
/// recogniser, but through the same question (is there anything to go back to?) and the same step back.
final class SwipeProbe: UIGestureRecognizer, UIGestureRecognizerDelegate {
    private let web: WKWebView, file: String, plain = UIScreenEdgePanGestureRecognizer(), start = Date()
    private var began = false, fromEdge = false, moves = 0

    init(_ web: WKWebView, _ window: UIWindow, _ file: String) {
        self.web = web; self.file = file
        super.init(target: nil, action: nil)
        plain.edges = .left
        for g in [self, plain] as [UIGestureRecognizer] { g.delegate = self; g.cancelsTouchesInView = false; g.delaysTouchesEnded = false; window.addGestureRecognizer(g) }
        for g in webKits + [plain] { g.addTarget(self, action: #selector(told(_:))) }
        say("ready  WebKit \(Bundle(for: WKWebView.self).infoDictionary?["CFBundleVersion"] ?? "?")  " + all())
    }

    private var webKits: [UIScreenEdgePanGestureRecognizer] { (web.gestureRecognizers ?? []).compactMap { $0 as? UIScreenEdgePanGestureRecognizer } }
    private func say(_ what: String) {
        let line = Data((String(format: "%7.2f s  ", Date().timeIntervalSince(start)) + what + "\n").utf8)
        if let f = FileHandle(forWritingAtPath: file) { f.seekToEndOfFile(); f.write(line); f.closeFile() } else { try? line.write(to: URL(fileURLWithPath: file)) }
    }
    private func all() -> String {
        let list = web.backForwardList
        return "allows \(web.allowsBackForwardNavigationGestures), canGoBack \(web.canGoBack), behind \(list.backList.map { $0.url.absoluteString }), here \(list.currentItem?.url.absoluteString ?? "nothing"), "
            + webKits.map { "\(type(of: $0)) edges \($0.edges.rawValue) on \($0.isEnabled) state \($0.state.rawValue)" }.joined(separator: ", ")
    }

    @objc private func told(_ g: UIGestureRecognizer) {
        if g !== plain, g.state == .began { began = true }
        if g.state != .changed { say("\(g === plain ? "a plain edge recogniser" : "WebKit's recogniser") now says \(g.state.rawValue)") }
    }
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let t = touches.first else { return }
        let x = t.location(in: nil).x
        fromEdge = x < 5; began = false; moves = 0
        guard fromEdge else { return }
        let mark = t.responds(to: NSSelectorFromString("_edgeType")) ? t.value(forKey: "_edgeType") : nil
        say("down at x \(x), edge mark \(mark ?? "?"), " + all())
    }
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard fromEdge, moves < 4, let t = touches.first else { return }
        moves += 1
        say("at x \(t.location(in: nil).x): " + webKits.map { "edges \($0.edges.rawValue) state \($0.state.rawValue)\(t.gestureRecognizers?.contains($0) == true ? "" : ", no longer following")" }.joined(separator: "; "))
    }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        state = .failed
        guard fromEdge else { return }
        say("up; WebKit's recogniser began: \(began)")
        if !began { DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.play() } }
    }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        state = .failed
        if fromEdge { say("the touch was cancelled; WebKit's recogniser began: \(began)") }
    }

    private func ask(_ name: String) -> Bool? {
        let s = NSSelectorFromString(name)
        guard web.responds(to: s), let call = web.method(for: s) else { return nil }
        return unsafeBitCast(call, to: (@convention(c) (AnyObject, Selector) -> Bool).self)(web, s)
    }
    private func play() {
        let may = ask("_beginBackSwipeForTesting")
        say("WebKit lets a back swipe begin: \(may.map { "\($0)" } ?? "no such call")")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            if may == true { _ = self.ask("_completeBackSwipeForTesting") } else { self.web.goBack() }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { self.say("after \(may == true ? "that swipe" : "goBack()"): " + self.all()) }
        }
    }
}
#endif
