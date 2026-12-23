# CastDock for macOS

Native SwiftUI Mac app for the CastDock self-hosted podcast server.

## Open in Xcode

Open `CastDock.xcodeproj`, select the `CastDock` scheme and **My Mac**, then run. The project targets macOS 15 and has no third-party dependencies. From the repository root:

```sh
xcodebuild -project clients/apple/macos/CastDock.xcodeproj -scheme CastDock -destination 'platform=macOS' build
```

The app is built from the local Swift package [`clients/apple/CastDockKit`](../CastDockKit), which the iOS app uses too: the API client, models, player, media cache, and every screen. This folder holds only what is specific to the Mac:

- `CastDockApp.swift` — the single main window, the Settings scene, and the menu commands
- `RootSidebarView.swift` — the five areas as a sidebar
- `PlaybackCommands.swift` — the Playback menu and its keyboard shortcuts
- `SettingsView.swift` — the connected server and Disconnect

Every file in `CastDock/` belongs to the app target automatically; a new Swift file needs no project change. Shared behavior belongs in CastDockKit, where its tests are:

```sh
swift test --package-path clients/apple/CastDockKit
```

## Using the app

The first launch asks for a server URL and optional CastDock credentials, exactly like the iOS app. Connection details are stored in the login keychain. HTTP servers are supported for private self-hosting, but HTTPS is strongly recommended.

The sidebar holds **Listen**, **Library**, **Play History**, **Discover**, and **System**. Discover's first row opens **Saved for later**, the server's list of shows bookmarked from the directory; it is the same list as on the iPhone and the web. Outside Listen, a mini player stays at the bottom of the window. Closing the window does not stop playback; reopen it from the **Window** menu.

| Playback menu | Shortcut |
| --- | --- |
| Play/Pause | Space |
| Skip Forward 15 Seconds | ⇧⌘→ |
| Skip Back 15 Seconds | ⇧⌘← |
| Faster / Slower | ⇧⌘↑ / ⇧⌘↓ |
| Sync Now | ⌘R |

While you type in a text field, Space and the ⇧⌘ arrow keys edit the text instead of controlling playback.

The keyboard's media keys and the Now Playing control in Control Center also control playback. **Settings** (⌘,) shows the connected server and its last sync, and disconnects.

The app sends `X-CastDock-Client: macos`, so the server's System page lists its requests and traffic separately from the iPhone and the web player.

## Signing and sandbox

The app runs in the App Sandbox with three entitlements: outgoing network connections, and read/write access to files the user picks (OPML import and export). It needs no restricted entitlement, so automatic signing with any team works, including a Personal Team. To use your own team, change `DEVELOPMENT_TEAM` in the target's build settings.

## Differences from the iOS app

- No CarPlay, and no audio session or background task handling: macOS has neither.
- Up Next reorders by dragging a row; there is no Edit button.
- OPML export opens a save panel instead of the share sheet.
- Sharing show notes uses the macOS sharing menu with the formatted text.
- Episodes in Up Next are downloaded for offline playback as on iPhone, into the app's sandbox container.
