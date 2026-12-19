# CastDockKit

The Swift package the CastDock iOS and macOS apps are built from. It contains everything the two apps have in common:

- `APIClient`, `Models` — the HTTP API contract from [`api/openapi.yaml`](../../../api/openapi.yaml)
- `AppModel`, `PlayerController`, `EpisodeMediaCache`, `KeychainStore` — app state, playback, offline media, and the saved connection
- the screens: Listen, Library, Play History, Discover, System, and the views they share
- `Platform.swift` — the one place where UIKit and AppKit differ

The apps themselves, in [`clients/apple/ios`](../ios) and [`clients/apple/macos`](../macos), add only their entry point, navigation shell, and platform features such as CarPlay or the Mac menu bar.

## Rules

- The package must compile for iOS 17 and macOS 14. Build for both before finishing a change.
- Keep `#if os(...)` out of the views. Add a helper to `Platform.swift` and call that instead.
- Only what the app targets use is `public`. Tests use `@testable import CastDockKit`.
- Tests must not touch the real Keychain or media cache: create models with `AppModel.isolated(...)` from `Tests/CastDockKitTests/TestSupport.swift`. On a Mac, the real Keychain is the developer's own.

## Tests

```sh
# macOS
swift test --package-path clients/apple/CastDockKit

# iOS simulator: also runs the tests that need UIKit or the audio session
(cd clients/apple/CastDockKit && xcodebuild -scheme CastDockKit -destination 'platform=iOS Simulator,name=iPhone 18 Pro' test)
```

`TestSupport.swift` is also compiled into the iOS app's test target, which uses its stubs for the CarPlay tests.
