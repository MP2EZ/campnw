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
    override func capacitorDidLoad() {
        webView?.allowsBackForwardNavigationGestures = true
    }
}
