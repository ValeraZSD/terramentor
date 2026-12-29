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
        SceneDelegate.phone?.go(to: Reminders.goal(response))
        completionHandler()
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {

    private static let screen = "com.terramentor.app.screen"

    private(set) static weak var phone: PhoneViewController?
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let asked = options.notificationResponse.map { Reminders.goal($0) } ?? Self.goal(options.urlContexts)
        let before = session.stateRestorationActivity?.userInfo?["path"] as? String
        let phone = PhoneViewController(path: asked?.rawValue ?? before)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = phone
        window.makeKeyAndVisible()
        self.window = window
        Self.phone = phone
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        if let goal = Self.goal(contexts) { Self.phone?.go(to: goal) }
    }

    /// The widget's address. The app has no scheme of its own on the phone, so no other app can send one.
    private static func goal(_ contexts: Set<UIOpenURLContext>) -> DueCount.Goal? {
        let addresses = contexts.map(\.url.absoluteString)
        return DueCount.Goal.allCases.first { addresses.contains(Site.pageOrigin + $0.rawValue) }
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
