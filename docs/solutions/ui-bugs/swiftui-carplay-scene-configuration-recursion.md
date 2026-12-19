---
title: Preserve SwiftUI scene ownership when adding CarPlay
date: 2026-12-05
module: iOS scene lifecycle
problem_type: ui_bug
component: frontend
severity: high
symptoms:
  - The iPhone test host crashed before XCTest could connect
  - The main thread exhausted its stack in SwiftUI AppSceneDelegate callbacks
root_cause: wrong_api
resolution_type: code_fix
tags: [ios, swiftui, carplay, scenes, app-delegate, startup]
---

# Preserve SwiftUI scene ownership when adding CarPlay

## Problem

During the CarPlay feature implementation, a simulator build succeeded but the
test host crashed at launch. The crash report showed excessive recursion through
SwiftUI's `AppSceneDelegate.responds(to:)` and
`AppSceneDelegate.scene(_:willConnectTo:options:)`, ending in stack exhaustion.
The failure occurred before any CarPlay unit tests ran.

## Root cause

The first application delegate overrode scene configuration to handle CarPlay.
For other scene roles, it returned `connectingSceneSession.configuration`, with
the intention of preserving the phone's existing configuration. In this SwiftUI
application, that forwarded a SwiftUI-managed scene delegate back into SwiftUI's
own delegation path. It was not a neutral fallback.

## Solution

The pending feature branch registers only the CarPlay scene in
`clients/apple/ios/CastDock/Info.plist`, under
`CPTemplateApplicationSceneSessionRoleApplication`. The existing phone
`WindowGroup` in `clients/apple/ios/CastDock/CastDockApp.swift` remains SwiftUI-managed.
The application delegate in `clients/apple/ios/CastDock/CarPlaySceneDelegate.swift`
provides the shared model but does not override scene configuration at all.

Removing the override resolved the startup crash. The final simulator run passed
all 40 tests, including the scene-manifest regression, and Debug and Release
simulator builds succeeded. Actual CarPlay display/signing validation remains a
separate check requiring Apple's entitlement and a matching device profile.

## Prevention

When adding UIKit-managed secondary scenes to a SwiftUI app, do not assume
returning the existing scene configuration is a harmless fallback. Declare only
the additional role where possible, and test normal phone startup as well as the
new framework APIs. A successful build does not exercise scene delegate wiring.
