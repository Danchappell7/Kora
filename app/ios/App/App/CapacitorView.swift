import SwiftUI
import WebKit
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        KanboViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

/// Capacitor's screen, with what people expect of an iPhone.
final class KanboViewController: CAPBridgeViewController {
    private var edge: EdgeSwipe?
    override func capacitorDidLoad() {
        if let webView { edge = EdgeSwipe(webView) }
        bridge?.registerPluginInstance(KanboPlugin())
        bridge?.registerPluginInstance(BroughtPlugin())
        bridge?.registerPluginInstance(CardPlugin())
        bridge?.registerPluginInstance(PlacesPlugin())
        Notices.shared.page = { [weak self] in self?.webView?.url }
    }
}

/// A swipe from the left edge goes back. The page is told where the finger is, and does the rest (src/lib/edgeSwipe.ts, which also says
/// why WebKit's own swipe stays off).
final class EdgeSwipe: NSObject, UIGestureRecognizerDelegate {
    private weak var web: WKWebView?

    init(_ web: WKWebView) {
        self.web = web
        super.init()
        web.allowsBackForwardNavigationGestures = false
        let pan = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(swiped(_:)))
        pan.edges = .left
        pan.delegate = self
        web.addGestureRecognizer(pan)
    }

    /// Everything open over a page is a step of its own (src/lib/backSteps.ts), so there's something behind whenever there's something to close.
    func gestureRecognizerShouldBegin(_ pan: UIGestureRecognizer) -> Bool { web?.canGoBack == true }
    /// Nothing on the page scrolls along (each list in it has a scroller of its own), and a button that lights up under the finger doesn't stop it.
    func gestureRecognizer(_ pan: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool { other is UIPanGestureRecognizer }
    func gestureRecognizer(_ pan: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { !(other is UIPanGestureRecognizer) }

    @objc private func swiped(_ pan: UIScreenEdgePanGestureRecognizer) {
        guard let web else { return }
        let x = max(0, pan.translation(in: web).x), y = pan.location(in: web).y
        switch pan.state {
        case .began: tell("start", x, y)
        case .changed: tell("move", x, y)
        // where the finger was heading as it let go, not only where it was
        case .ended: tell(x + pan.velocity(in: web).x * 0.2 > web.bounds.width * 0.4 ? "back" : "stay", x, y)
        case .cancelled, .failed: tell("stay", x, y)
        default: break
        }
    }
    private func tell(_ what: String, _ x: CGFloat, _ y: CGFloat) { web?.evaluateJavaScript("window.kanboEdge?.('\(what)', \(Int(x)), \(Int(y)))", completionHandler: nil) }
}
