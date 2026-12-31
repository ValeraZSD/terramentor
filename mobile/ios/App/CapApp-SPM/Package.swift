// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CapApp-SPM",
    platforms: [.iOS(.v17)],
    products: [.library(name: "CapApp-SPM", targets: ["CapApp-SPM"])],
    dependencies: [.package(name: "capacitor-ios", path: "../../../node_modules/@capacitor/ios")],
    targets: [.target(name: "CapApp-SPM", dependencies: [.product(name: "Capacitor", package: "capacitor-ios")])]
)
