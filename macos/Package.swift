// swift-tools-version: 5.9
import PackageDescription

var products: [Product] = [.library(name: "PRReviewCore", targets: ["PRReviewCore"])]
var targets: [Target] = [.target(name: "PRReviewCore"), .testTarget(name: "PRReviewCoreTests", dependencies: ["PRReviewCore"])]
#if os(macOS)
products.append(.executable(name: "PRReview", targets: ["PRReview"]))
targets.append(.executableTarget(name: "PRReview", dependencies: ["PRReviewCore"], resources: [.copy("Resources")]))
#endif
let package = Package(name: "PRReview", platforms: [.macOS(.v14)], products: products, targets: targets)
