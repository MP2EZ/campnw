import UIKit
import Capacitor

// iOS 27 won't launch an app built with the iOS 27 SDK unless it adopts the
// UIScene lifecycle. This follows Capacitor 8.5's template, except the scene
// manifest in Info.plist names no storyboard: the window and its single
// CAPBridgeViewController are created here, so Main.storyboard can't start a
// second bridge.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = AppViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

// Edge swipe goes back (and forward) through the WebView's history, as in any
// iOS app. React Router's pushState entries are in that history, so a swipe
// from a secondary page returns to the one before it (FEAT-17, App Review 4.2).
class AppViewController: CAPBridgeViewController {
    // The page's --bg in each theme (web/src/App.css), shown until the page
    // paints, so the launch doesn't flash the other theme's background
    // (item 54). It follows the in-app Appearance choice, which the page
    // mirrors into Preferences (web/src/lib/theme.ts); System follows the
    // phone. capacitor.config.ts's backgroundColor is one fixed colour.
    private static let light = UIColor(red: 0xf5 / 255, green: 0xf5 / 255, blue: 0xf0 / 255, alpha: 1)
    private static let dark = UIColor(red: 0x17 / 255, green: 0x17 / 255, blue: 0x14 / 255, alpha: 1)

    private static var pageBackground: UIColor {
        switch UserDefaults.standard.string(forKey: "CapacitorStorage.campable-theme") {
        case "light": return light
        case "dark": return dark
        default: return UIColor { $0.userInterfaceStyle == .dark ? dark : light }
        }
    }

    override func capacitorDidLoad() {
        // view is the WebView (CAPBridgeViewController.loadView). Capacitor
        // makes it non-opaque until the first load finishes, so this colour
        // shows through until the page paints.
        webView?.backgroundColor = Self.pageBackground
        webView?.scrollView.backgroundColor = Self.pageBackground
        webView?.allowsBackForwardNavigationGestures = true
        bridge?.registerPluginInstance(NavGesturePlugin())
        bridge?.registerPluginInstance(ShareFilePlugin())
    }
}

// The WebView has one history for all tabs, so on a tab's root page a swipe
// would land on another tab's page. The app turns the gesture off on tab
// roots and on for pages pushed within a tab (FEAT-34, web/src/lib/nativeGesture.ts).
// Kept in this file so it needs no Xcode project change.
@objc(NavGesturePlugin)
class NavGesturePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "NavGesturePlugin"
    let jsName = "NavGesture"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setBackGesture", returnType: CAPPluginReturnPromise)
    ]

    @objc func setBackGesture(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? true
        DispatchQueue.main.async {
            self.bridge?.webView?.allowsBackForwardNavigationGestures = enabled
            call.resolve()
        }
    }
}

// "Export data" in the app's Account tab: a blob download does nothing in a
// WebView, so the app hands the JSON to the iOS share sheet as a file (Save to
// Files, AirDrop, Mail). The completion handler also fires when someone backs
// out of a share extension with the sheet still up, so the file is not
// deleted there: each export clears the previous one instead
// (FEAT-34, web/src/lib/shareFile.ts).
@objc(ShareFilePlugin)
class ShareFilePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ShareFilePlugin"
    let jsName = "ShareFile"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareUrl", returnType: CAPPluginReturnPromise)
    ]

    private var exportDir: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("share-export", isDirectory: true)
    }

    @objc func share(_ call: CAPPluginCall) {
        guard let filename = call.getString("filename"), let text = call.getString("text") else {
            call.reject("filename and text are required")
            return
        }
        let dir = exportDir
        let url = dir.appendingPathComponent((filename as NSString).lastPathComponent)
        do {
            try? FileManager.default.removeItem(at: dir)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try text.write(to: url, atomically: true, encoding: .utf8)
        } catch {
            call.reject("Couldn't prepare the file")
            return
        }
        present([url], call)
    }

    // Share links (watches, trips): the sheet with the campable.co link,
    // since the WebView's own origin is capacitor://localhost (item 18,
    // web/src/components/ShareButton.tsx).
    @objc func shareUrl(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = URL(string: raw),
              url.scheme == "https" else {
            call.reject("An https url is required")
            return
        }
        present([url], call)
    }

    private func present(_ items: [Any], _ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard var vc = self.bridge?.viewController else {
                call.reject("Nothing to show the share sheet from")
                return
            }
            // Present over whatever is already up (a Browser sheet, say):
            // presenting from a busy controller does nothing and the call
            // would never settle.
            while let top = vc.presentedViewController, !top.isBeingDismissed { vc = top }
            if vc is UIActivityViewController {
                call.reject("A share sheet is already open")
                return
            }
            let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = vc.view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 0, height: 0)
            var settled = false
            sheet.completionWithItemsHandler = { activityType, completed, _, error in
                // Backing out of an extension (a type, not completed) leaves
                // the sheet up: wait for the pick or the dismissal.
                guard !settled, completed || activityType == nil || error != nil else { return }
                settled = true
                if let error = error {
                    call.reject(error.localizedDescription)
                } else {
                    call.resolve(["completed": completed])
                }
            }
            vc.present(sheet, animated: true)
        }
    }
}
