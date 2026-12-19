---
title: Keep restricted CarPlay signing opt-in for ordinary iPhone builds
date: 2026-12-06
category: build-errors
module: iOS signing
problem_type: build_error
component: infrastructure
severity: medium
symptoms:
  - Personal Team signing failed after adding the CarPlay audio entitlement
  - Xcode suggested removing a valid entitlement that was missing from the profile
root_cause: config_error
resolution_type: config_change
tags: [ios, xcode, signing, carplay, entitlements, personal-team]
---

# Keep restricted CarPlay signing opt-in for ordinary iPhone builds

## Problem

The initial CarPlay feature requested `com.apple.developer.carplay-audio` in the
normal Debug and Release configurations. Simulator builds and tests passed, but
the user's automatically managed Personal Team profile could not include the
capability, preventing installation of the ordinary app on an iPhone.

Xcode described the entitlement as "likely not a valid entitlement." The key is
valid for CarPlay audio; the missing authorization in the selected profile was
the relevant constraint. Declaring a capability in an entitlement file does not
authorize the signing team to use it, and simulator success does not establish
device provisioning compatibility.

## Solution

The pending branch separates signing without creating a second app target:

- The existing CastDock scheme uses Debug and Release with automatic signing and
  an explicitly empty `CODE_SIGN_ENTITLEMENTS` setting.
- The CastDock CarPlay scheme uses CarPlay Debug and CarPlay Release with manual
  signing and `CastDock/CarPlay.entitlements`. Its developer team and approved
  profile must be configured locally for those configurations only.
- Both variants retain the same code, bundle identifier, and server contracts.
  CarPlay approval is required only when selecting the opt-in signing variant.

Configuration lives in `clients/apple/ios/CastDock.xcodeproj/project.pbxproj`; the opt-in
scheme is at
`clients/apple/ios/CastDock.xcodeproj/xcshareddata/xcschemes/CastDock CarPlay.xcscheme`.
`clients/apple/ios/scripts/check-signing.py` validates scheme action mappings and the
resolved signing settings for all four device configurations without provisioning
or installing an app.

## Prevention and validation

Keep restricted capabilities out of default signing until ordinary developer
accounts can build without them. Configure CarPlay signing by configuration, not
the Xcode All scope, so selecting an approved profile cannot accidentally change
the phone-only defaults. Preserve the opt-in scheme's Debug and Release behavior
alongside the ordinary configurations when changing build settings.

The resolved signing checks passed, all four simulator build configurations
compiled, and all 40 tests passed under the ordinary scheme. Physical-device
signing and installation were not attempted; the user still needs to select their
team and run the ordinary CastDock scheme on their iPhone.
