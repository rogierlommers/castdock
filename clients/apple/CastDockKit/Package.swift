// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "CastDockKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "CastDockKit", targets: ["CastDockKit"])
    ],
    targets: [
        .target(name: "CastDockKit"),
        .testTarget(name: "CastDockKitTests", dependencies: ["CastDockKit"])
    ]
)
