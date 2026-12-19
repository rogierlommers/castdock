"""Check resolved device signing settings without provisioning or installing an app."""

import json
from pathlib import Path
import subprocess
import xml.etree.ElementTree as ET


PROJECT = Path(__file__).resolve().parents[1] / "CastDock.xcodeproj"
VARIANTS = {
    "CastDock": ("Debug", "Release", "", "Automatic"),
    "CastDock CarPlay": (
        "CarPlay Debug",
        "CarPlay Release",
        "CastDock/CarPlay.entitlements",
        "Manual",
    ),
}


def check(condition, message):
    if not condition:
        raise SystemExit(message)


for scheme, (debug, release, entitlements, signing_style) in VARIANTS.items():
    tree = ET.parse(PROJECT / "xcshareddata" / "xcschemes" / f"{scheme}.xcscheme")
    for action in (
        "TestAction",
        "LaunchAction",
        "AnalyzeAction",
        "ProfileAction",
        "ArchiveAction",
    ):
        expected = release if action in ("ProfileAction", "ArchiveAction") else debug
        check(
            tree.find(action).get("buildConfiguration") == expected,
            f"{scheme}: {action} must use {expected}",
        )

    for configuration in (debug, release):
        output = subprocess.check_output(
            [
                "xcodebuild",
                "-project",
                str(PROJECT),
                "-scheme",
                scheme,
                "-configuration",
                configuration,
                "-sdk",
                "iphoneos",
                "-destination",
                "generic/platform=iOS",
                "-showBuildSettings",
                "-json",
            ],
            text=True,
        )
        settings = next(
            item["buildSettings"]
            for item in json.loads(output)
            if item["target"] == "CastDock"
        )
        check(
            settings.get("CODE_SIGN_ENTITLEMENTS", "") == entitlements,
            f"{configuration}: unexpected signing entitlements",
        )
        check(
            settings["CODE_SIGN_STYLE"] == signing_style,
            f"{configuration}: expected {signing_style} signing",
        )
        print(
            f"PASS: {scheme} / {configuration} — {signing_style}, "
            f"entitlements: {entitlements or 'none'}"
        )
