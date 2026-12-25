// swift-tools-version: 5.9
import PackageDescription

// What the app decides without a phone: `swift test` runs on a Mac and on Linux.
let package = Package(
    name: "PhoneLogic",
    platforms: [.iOS(.v17), .macOS(.v13)],
    products: [
        .library(name: "PhoneLogic", targets: ["PhoneLogic"])
    ],
    targets: [
        .target(name: "PhoneLogic"),
        .testTarget(name: "PhoneLogicTests", dependencies: ["PhoneLogic"])
    ]
)
