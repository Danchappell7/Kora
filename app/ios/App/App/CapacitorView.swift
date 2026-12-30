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
}
