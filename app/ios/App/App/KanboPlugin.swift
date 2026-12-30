import AuthenticationServices
import Capacitor
import Security
import UIKit

/// What Kanbo asks of an iPhone that Capacitor's own plugins don't do. The page's side is src/lib/native.ts, Android's is KanboPlugin.java.
@objc(KanboPlugin)
final class KanboPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    let identifier = "KanboPlugin"
    let jsName = "Kanbo"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(#selector(signIn(_:))), CAPPluginMethod(#selector(look(_:))),
        CAPPluginMethod(#selector(keep(_:))), CAPPluginMethod(#selector(kept(_:))), CAPPluginMethod(#selector(forget(_:)))
    ]

    /// The Keychain outlives the app: somebody who deletes Kanbo and installs it again starts signed out.
    override func load() {
        let been = "kanbo-has-been-here"
        if !UserDefaults.standard.bool(forKey: been) {
            SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
            UserDefaults.standard.set(true, forKey: been)
        }
    }

    // MARK: Signing in

    private var window: ASWebAuthenticationSession?

    /// The phone's own window for signing in: Google and the others refuse a page inside an app. Answers with the address it ended on,
    /// or without one when the person closed it.
    @objc func signIn(_ call: CAPPluginCall) {
        guard let url = URL(string: call.getString("url") ?? ""), url.scheme == "https" || url.host == "localhost" else { return call.reject("That isn't an address") }
        DispatchQueue.main.async {
            let window = ASWebAuthenticationSession(url: url, callback: .customScheme(Bundle.main.bundleIdentifier ?? "uk.co.kanbo.app")) { [weak self] back, error in
                self?.window = nil
                if let back { call.resolve(["url": back.absoluteString]) } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { call.resolve([:]) } else {
                    call.reject(error?.localizedDescription ?? "The sign-in window didn't open")
                }
            }
            window.presentationContextProvider = self
            self.window = window
            window.start()
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }

    // MARK: Light and dark

    /// The keyboard, the date pickers and the phone's own menus follow Kanbo's look: "light", "dark", or anything else for whatever the phone is set to.
    @objc func look(_ call: CAPPluginCall) {
        let theme = call.getString("theme")
        DispatchQueue.main.async {
            self.bridge?.viewController?.view.window?.overrideUserInterfaceStyle = theme == "dark" ? .dark : theme == "light" ? .light : .unspecified
            call.resolve([:])
        }
    }

    // MARK: Kept on this phone, and only this one

    private let service = "uk.co.kanbo.app.kept"
    private func place(_ call: CAPPluginCall) -> [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: call.getString("key") ?? ""]
    }

    @objc func keep(_ call: CAPPluginCall) {
        guard let value = call.getString("value")?.data(using: .utf8) else { return call.reject("Nothing to keep") }
        var done = SecItemUpdate(place(call) as CFDictionary, [kSecValueData: value] as CFDictionary)
        if done == errSecItemNotFound {
            var new = place(call)
            new[kSecValueData] = value
            new[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            done = SecItemAdd(new as CFDictionary, nil)
        }
        if done == errSecSuccess { call.resolve([:]) } else { call.reject("The Keychain said \(done)") }
    }

    @objc func kept(_ call: CAPPluginCall) {
        var asked = place(call), found: CFTypeRef?
        asked[kSecReturnData] = true
        let done = SecItemCopyMatching(asked as CFDictionary, &found)
        if let data = found as? Data, let value = String(data: data, encoding: .utf8) { call.resolve(["value": value]) } else if done == errSecItemNotFound { call.resolve([:]) } else {
            call.reject("The Keychain said \(done)")
        }
    }

    @objc func forget(_ call: CAPPluginCall) {
        SecItemDelete(place(call) as CFDictionary)
        call.resolve([:])
    }
}
