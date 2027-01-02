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
        bridge?.registerPluginInstance(RingPlugin())
        bridge?.registerPluginInstance(MeetingPlugin())
        Notices.shared.page = { [weak self] in self?.webView?.url }
    }

    // MARK: On an iPad

    private var pad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    /// An iPad turns whichever way it's held, an iPhone stays upright. (Capacitor asks Info.plist for the iPhone's list on both.)
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { pad ? .all : super.supportedInterfaceOrientations }

    /// A window that doesn't fill the iPad's screen has the system's own buttons in its top corner, over the page. The page makes room for
    /// the clock at its top already (native.css), and is told here how much more those buttons need.
    private func clearOfTheButtons() {
        guard #available(iOS 26.0, *), pad, let window = view.window else { return }
        // (asked of the window: the page's own answer would have what's added here in it already)
        let more = max(0, window.edgeInsets(for: .safeArea(cornerAdaptation: .vertical)).top - window.safeAreaInsets.top)
        if abs(additionalSafeAreaInsets.top - more) > 0.5 { additionalSafeAreaInsets.top = more }
    }
    override func viewDidLayoutSubviews() { super.viewDidLayoutSubviews(); clearOfTheButtons() }
    override func viewSafeAreaInsetsDidChange() { super.viewSafeAreaInsetsDidChange(); clearOfTheButtons() }

    /// Share and its like hang from a place on an iPad's page, and take the app down when they have none. Whoever shows one without saying where: the middle.
    override func present(_ sheet: UIViewController, animated: Bool, completion: (() -> Void)? = nil) {
        if pad, sheet is UIActivityViewController || sheet.modalPresentationStyle == .popover, let hung = sheet.popoverPresentationController, hung.sourceItem == nil, hung.sourceView == nil {
            hung.sourceView = view
            hung.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
            hung.permittedArrowDirections = []
        }
        super.present(sheet, animated: animated, completion: completion)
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
        // where the finger was heading as it let go, not only where it was. (200 at most, on an iPad: farEnough in src/lib/edgeSwipe.ts)
        case .ended: tell(x + pan.velocity(in: web).x * 0.2 > min(web.bounds.width * 0.4, 200) ? "back" : "stay", x, y)
        case .cancelled, .failed: tell("stay", x, y)
        default: break
        }
    }
    private func tell(_ what: String, _ x: CGFloat, _ y: CGFloat) { web?.evaluateJavaScript("window.kanboEdge?.('\(what)', \(Int(x)), \(Int(y)))", completionHandler: nil) }
}
