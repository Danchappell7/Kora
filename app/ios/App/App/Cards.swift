import AVFoundation
import Capacitor
import PhotosUI
import UIKit
import Vision
import VisionKit

/// A business card, read on this phone: its own scanner takes and straightens the picture, and its own reader gives the lines, with their places.
/// Which of them is the name is for the page to say (src/lib/cardText.ts). The picture is in memory until it's read, and nowhere else.
/// The page's side is src/lib/cards.ts, Android's is Cards.java.
@objc(CardPlugin)
final class CardPlugin: CAPPlugin, CAPBridgedPlugin, VNDocumentCameraViewControllerDelegate, PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate {
    let identifier = "CardPlugin"
    let jsName = "KanboCards"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(#selector(scan(_:))), CAPPluginMethod(#selector(left(_:))), CAPPluginMethod(#selector(forget(_:))), CAPPluginMethod(#selector(settings(_:)))]

    /// The scanner is open for this one.
    private var asked: CAPPluginCall?
    /// The picture that's being read, until its answer has gone; and after that, when there was nobody to give it to.
    private var latest: Reading?

    /// One picture, and the request it answers: a second card may be asked for while the first is still being read.
    private final class Reading {
        var call: CAPPluginCall?
        var found: [String: Any]?
        init(_ call: CAPPluginCall?) { self.call = call }
    }

    /// Answers { lines: [{ text, x, y, w, h }], width, height }, from the top left, or {} when the person closed it. "no_camera": they don't
    /// let Kanbo use it. "not_readable": there was nothing to read.
    @objc func scan(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            // (asked for once more while it's open: what's on the screen answers the newer one)
            if let before = self.asked { self.asked = call; return before.resolve([:]) }
            self.asked = call
            // (one that was kept for a page that never came for it is older than this)
            if self.latest?.call == nil { self.latest = nil }
            // a test phone on a Mac has no camera: a picture of a card from their photos, which needs nobody's yes
            guard VNDocumentCameraViewController.isSupported else { return self.pick() }
            AVCaptureDevice.requestAccess(for: .video) { yes in
                DispatchQueue.main.async {
                    guard yes else { return self.fail("no_camera") }
                    let camera = VNDocumentCameraViewController()
                    camera.delegate = self
                    self.show(camera)
                }
            }
        }
    }

    /// The page was loaded afresh since the scan (the phone had closed it, to have its memory): is there a card that was read for the one before?
    /// { there: true }. With `take` it's handed over, now or as soon as it's read, in the same form as scan's.
    @objc func left(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let take = call.getBool("take") == true
            guard self.latest != nil || self.asked != nil else { return call.resolve([:]) }
            guard take else { return call.resolve(["there": true]) }
            guard let one = self.latest else { self.asked = call; return }
            guard let found = one.found else { one.call = call; return }
            self.latest = nil
            call.resolve(found)
        }
    }
    /// Signed out.
    @objc func forget(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.latest = nil
            call.resolve([:])
        }
    }

    /// The phone's settings, at Kanbo's page.
    @objc func settings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let page = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(page) }
            call.resolve([:])
        }
    }

    private func answer(_ found: [String: Any]) {
        let call = asked
        asked = nil
        call?.resolve(found)
    }
    private func fail(_ why: String) {
        let call = asked
        asked = nil
        call?.reject(why)
    }
    /// The picture is taken. Whoever asked for it gets what's in it, whatever is asked for next; and the page can say that it's being read.
    private func begin() -> Reading {
        let one = Reading(asked)
        asked = nil
        latest = one
        notifyListeners("reading", data: [:])
        return one
    }
    /// What's in it. Nil: nothing that could be read.
    private func done(_ one: Reading, _ found: [String: Any]? = nil) {
        // (nobody is waiting: no lines means "couldn't be read", which the next page has to hear as well)
        guard let call = one.call else { one.found = found ?? ["lines": [Any]()]; return }
        if latest === one { latest = nil }
        if let found = found { call.resolve(found) } else { call.reject("not_readable") }
    }
    private func show(_ window: UIViewController) {
        guard var on = bridge?.viewController else { return fail("not_readable") }
        while let over = on.presentedViewController, !over.isBeingDismissed { on = over }
        on.present(window, animated: true)
    }

    // MARK: The scanner

    func documentCameraViewController(_ camera: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
        camera.dismiss(animated: true)
        // (somebody who went on and took the next card as well gets the first: two people in one form would be worse)
        if scan.pageCount > 0 { read(scan.imageOfPage(at: 0), for: begin()) } else { answer([:]) }
    }
    func documentCameraViewControllerDidCancel(_ camera: VNDocumentCameraViewController) {
        camera.dismiss(animated: true)
        answer([:])
    }
    func documentCameraViewController(_ camera: VNDocumentCameraViewController, didFailWithError error: Error) {
        camera.dismiss(animated: true)
        fail(AVCaptureDevice.authorizationStatus(for: .video) == .authorized ? "not_readable" : "no_camera")
    }

    // MARK: …or a picture of a card

    private func pick() {
        var wanted = PHPickerConfiguration()
        wanted.filter = .images
        wanted.selectionLimit = 1
        let photos = PHPickerViewController(configuration: wanted)
        photos.delegate = self
        photos.presentationController?.delegate = self
        show(photos)
    }
    func picker(_ photos: PHPickerViewController, didFinishPicking picked: [PHPickerResult]) {
        photos.dismiss(animated: true)
        guard let one = picked.first?.itemProvider else { return answer([:]) }
        let reading = begin()
        guard one.canLoadObject(ofClass: UIImage.self) else { return done(reading) }
        one.loadObject(ofClass: UIImage.self) { picture, _ in
            DispatchQueue.main.async { if let picture = picture as? UIImage { self.read(picture, for: reading) } else { self.done(reading) } }
        }
    }
    /// Pulled down with a finger.
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { answer([:]) }

    // MARK: Reading it

    private func read(_ picture: UIImage, for one: Reading) {
        guard let image = picture.cgImage else { return done(one) }
        let wide = picture.size.width * picture.scale, high = picture.size.height * picture.scale, up = Self.up(picture.imageOrientation)
        DispatchQueue.global(qos: .userInitiated).async {
            let reader = VNRecognizeTextRequest()
            reader.recognitionLevel = .accurate
            // (it would make words of addresses: "ada@brightwell" isn't one)
            reader.usesLanguageCorrection = false
            reader.recognitionLanguages = Self.languages((try? reader.supportedRecognitionLanguages()) ?? [])
            try? VNImageRequestHandler(cgImage: image, orientation: up).perform([reader])
            let lines: [[String: Any]] = (reader.results ?? []).compactMap { seen in
                guard let text = seen.topCandidates(1).first?.string else { return nil }
                // its places are parts of the picture, from the bottom left
                let box = seen.boundingBox
                return ["text": text, "x": Double(box.minX * wide), "y": Double((1 - box.maxY) * high), "w": Double(box.width * wide), "h": Double(box.height * high)]
            }
            DispatchQueue.main.async {
                mark("a card was read: \(lines.count) lines")
                self.done(one, lines.isEmpty ? nil : ["lines": lines, "width": Double(wide), "height": Double(high)])
            }
        }
    }

    /// The person's own languages, as far as the phone can read them, and English.
    private static func languages(_ can: [String]) -> [String] {
        var all: [String] = []
        for wanted in Locale.preferredLanguages + ["en-GB", "en-US"] {
            let plain = wanted.split(separator: "-").first ?? ""
            if let one = can.first(where: { $0 == wanted }) ?? can.first(where: { $0.split(separator: "-").first == plain }), !all.contains(one) { all.append(one) }
        }
        return all.isEmpty ? ["en-US"] : all
    }

    private static func up(_ way: UIImage.Orientation) -> CGImagePropertyOrientation {
        switch way {
        case .down: return .down
        case .left: return .left
        case .right: return .right
        case .upMirrored: return .upMirrored
        case .downMirrored: return .downMirrored
        case .leftMirrored: return .leftMirrored
        case .rightMirrored: return .rightMirrored
        default: return .up
        }
    }
}
