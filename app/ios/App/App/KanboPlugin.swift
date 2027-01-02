import AuthenticationServices
import Capacitor
import Security
import UIKit
import UserNotifications
import WidgetKit

/// What Kanbo asks of an iPhone that Capacitor's own plugins don't do. The page's side is src/lib/native.ts, Android's is KanboPlugin.java.
@objc(KanboPlugin)
final class KanboPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    let identifier = "KanboPlugin"
    let jsName = "Kanbo"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(#selector(signIn(_:))), CAPPluginMethod(#selector(apple(_:))), CAPPluginMethod(#selector(look(_:))),
        CAPPluginMethod(#selector(keep(_:))), CAPPluginMethod(#selector(kept(_:))), CAPPluginMethod(#selector(forget(_:))),
        CAPPluginMethod(#selector(notices(_:))), CAPPluginMethod(#selector(address(_:))), CAPPluginMethod(#selector(unread(_:))), CAPPluginMethod(#selector(leave(_:))), CAPPluginMethod(#selector(noticeSettings(_:))),
        CAPPluginMethod(#selector(offers(_:))), CAPPluginMethod(#selector(scan(_:)))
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

    // MARK: Sign in with Apple

    private var sheet: ASAuthorizationController?
    private var asked: CAPPluginCall?

    /// Apple's own sheet. `nonce` is the SHA-256 of a number only the page knows. Answers with the token and the code, and the first time
    /// only with the person's name, or with nothing when they closed it.
    @objc func apple(_ call: CAPPluginCall) {
        guard let nonce = call.getString("nonce"), !nonce.isEmpty else { return call.reject("No nonce") }
        DispatchQueue.main.async {
            if self.asked != nil { return call.reject("Apple's window is open already") }
            let ask = ASAuthorizationAppleIDProvider().createRequest()
            ask.requestedScopes = [.fullName, .email]
            ask.nonce = nonce
            let sheet = ASAuthorizationController(authorizationRequests: [ask])
            sheet.delegate = self
            sheet.presentationContextProvider = self
            self.asked = call
            self.sheet = sheet
            sheet.performRequests()
        }
    }

    private func closed() -> CAPPluginCall? {
        defer { asked = nil; sheet = nil }
        return asked
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        let call = closed(), words = { (data: Data?) in data.flatMap { String(data: $0, encoding: .utf8) } }
        guard let who = authorization.credential as? ASAuthorizationAppleIDCredential, let token = words(who.identityToken) else { call?.reject("Apple sent no token"); return }
        var answer = ["token": token, "user": who.user]
        answer["code"] = words(who.authorizationCode)
        if let name = who.fullName.map({ PersonNameComponentsFormatter.localizedString(from: $0, style: .default) }), !name.isEmpty { answer["name"] = name }
        call?.resolve(answer)
    }

    /// "unknown" is mostly a phone that isn't signed in to an Apple Account itself: the page says so.
    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        let call = closed(), why = (error as? ASAuthorizationError)?.code
        if why == .canceled { call?.resolve([:]) } else { call?.reject(why == .unknown ? "apple_unknown" : "apple_failed") }
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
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

    // MARK: Notices (Notices.swift does the rest)

    /// May Kanbo show any: "on", "off" or "ask". With ask: true the phone asks the person first, if it hasn't yet.
    @objc func notices(_ call: CAPPluginCall) {
        let tell = { (state: String) in call.resolve(["state": state]) }
        call.getBool("ask") == true ? Notices.shared.ask(tell) : Notices.shared.state(tell)
    }

    /// Where Apple finds this phone. A build run from Xcode has its address at Apple's other door.
    @objc func address(_ call: CAPPluginCall) {
        #if DEBUG
        let door = "sandbox"
        #else
        let door = "production"
        #endif
        Notices.shared.address { address, why in
            if let address { call.resolve(["handle": address, "kind": "apns", "env": door]) } else { call.reject(why ?? "Apple gave no address") }
        }
    }

    /// The number on Kanbo's icon.
    @objc func unread(_ call: CAPPluginCall) {
        Notices.shared.unread(max(0, call.getInt("count") ?? 0))
        call.resolve([:])
    }

    /// Somebody signs out.
    @objc func leave(_ call: CAPPluginCall) {
        Notices.shared.leave()
        call.resolve([:])
    }

    /// The phone's own page about Kanbo's notices.
    @objc func noticeSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let page = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(page) }
            call.resolve([:])
        }
    }

    // MARK: The Home Screen

    /// An iPhone lets no app put a widget there: only whether one of Kanbo's is there already (src/lib/phoneOffers.ts).
    @objc func offers(_ call: CAPPluginCall) {
        WidgetCenter.shared.getCurrentConfigurations { found in
            call.resolve(["there": ((try? found.get()) ?? []).contains { [.systemSmall, .systemMedium, .systemLarge].contains($0.family) }])
        }
    }

    /// "Scan a card" leads into the CRM, which not every team has: it's under Kanbo's icon only once the page has said so (src/lib/scanOffer.ts).
    /// iOS keeps it while Kanbo is closed, and shows it after those of Info.plist: four in all is as many as it shows.
    @objc func scan(_ call: CAPPluginCall) {
        let open = call.getBool("open") == true
        DispatchQueue.main.async {
            UIApplication.shared.shortcutItems = open ? [UIApplicationShortcutItem(type: "/crm?scan=1", localizedTitle: "Scan a card", localizedSubtitle: nil, icon: UIApplicationShortcutIcon(systemImageName: "person.text.rectangle"))] : []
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
        if done == errSecSuccess, call.getString("key") == "kanbo-phone" {
            Me.share(value)
            DispatchQueue.main.async { Notices.shared.sendWaiting() }   // (what has waited for somebody to sign in again)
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
        if call.getString("key") == "kanbo-phone" { Me.share(nil) }
        call.resolve([:])
    }
}
