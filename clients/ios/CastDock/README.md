# CastDock for iOS

Native SwiftUI client for the CastDock self-hosted podcast server.

## Open in Xcode

Open `CastDock.xcodeproj`, select the `CastDock` scheme and an iPhone simulator, then run. The project targets iOS 17 and has no third-party dependencies.

The first launch asks for a server URL and optional CastDock credentials. Connection details are stored in Keychain, and the active hostname is shown in Settings. HTTP servers are supported for private self-hosting, but HTTPS is strongly recommended because credentials, session cookies, and playback state otherwise travel in plaintext. If a backend restart invalidates its in-memory session, the client automatically signs in again and retries the protected request.

## MVP scope

- Expandable Inbox and Up Next rows with play-time-left estimates and inline queue, play, archive, and show-note actions
- Native AVPlayer streaming with a Home-screen Now Playing section for play/pause, live play-time-left, ±15-second seeking, subscription playback speed, marking as played, and expandable show notes
- Five-second playback synchronization
- Immediate Up Next removal after a completed playback update is accepted by the server
- The loaded Now Playing episode is hidden from Up Next before completion without changing its server-owned queue state
- Manual Sync action with confirmation only after the latest Home response is received, decoded, and applied
- A persistent small-text Home footer shows the last successful library refresh or playback sync in the device's local date/time. A failed sync replaces the timestamp with the latest error until a subsequent sync succeeds. Status is kept for the current connection in memory and resets on disconnect or app restart; media downloads and playback-speed changes do not update it.
- Automatic server refresh whenever the app becomes active. Inbox and Up Next reload, and a paused Now Playing episode adopts the server's position and playback speed or clears if it was completed on another client. Active local playback is not restarted or repositioned by the refresh.
- Cached artwork for active episodes and automatic Up Next audio downloads over Wi-Fi or cellular
- Offline playback from cached audio, with cached artwork and audio deleted when an episode is archived
- A Settings cache overview listing every cached file, its episode, and its size
- Background audio, Now Playing metadata and lock-screen controls
- Play/pause controls follow AVPlayer state and audio interruptions. If another app takes audio control, CastDock stays paused until you explicitly resume; returning to the app does not take audio back.

Library management, Archive, Recent Published, Play History and OPML remain web-only in this milestone.

## Playback handoff checks

After changing lifecycle or audio-session handling, also check on a physical iPhone:

1. Pause a loaded episode, background CastDock, then mark it played in the web client. Return to CastDock: the episode should disappear from Up Next and Now Playing without undoing the web completion.
2. With CastDock paused in the background, change the episode position or feed speed in the web client. Return to CastDock: paused Now Playing should adopt the server values.
3. Play an episode, start audio in another app, then return to CastDock. The control should offer Play, remain paused, and resume only when tapped. Repeat after manually pausing CastDock before starting the other app.
4. Background and foreground CastDock while it continues playing: playback should continue without a restart or seek.
