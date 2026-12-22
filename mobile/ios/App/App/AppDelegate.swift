import PhoneLogic
import UIKit
import UserNotifications

@main
final class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        Refresh.register()
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        UISceneConfiguration(name: "Default", sessionRole: session.role)
    }

    /// With the app in front of the learner there is nothing to remind of.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        SceneDelegate.phone?.review()
        completionHandler()
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {

    private static let screen = "com.terramentor.app.screen"

    private(set) static weak var phone: PhoneViewController?
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let asked = options.notificationResponse != nil || Self.asksForReview(options.urlContexts)
        let before = session.stateRestorationActivity?.userInfo?["path"] as? String
        let phone = PhoneViewController(path: asked ? "/review" : before)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = phone
        window.makeKeyAndVisible()
        self.window = window
        Self.phone = phone
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        if Self.asksForReview(contexts) { Self.phone?.review() }
    }

    /// The widget's address. The app has no scheme of its own on the phone, so no other app can send one.
    private static func asksForReview(_ contexts: Set<UIOpenURLContext>) -> Bool {
        contexts.contains { $0.url.absoluteString == Site.pageOrigin + "/review" }
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        Self.phone?.inUse()
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        Refresh.schedule()
    }

    /// Where the learner was, for a start after the phone closed the app.
    func stateRestorationActivity(for scene: UIScene) -> NSUserActivity? {
        guard let path = Self.phone?.path else { return nil }
        let activity = NSUserActivity(activityType: Self.screen)
        activity.addUserInfoEntries(from: ["path": path])
        return activity
    }
}
