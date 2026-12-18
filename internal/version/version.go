// Package version reports the application version of the running binary.
package version

import "runtime/debug"

// stamped is set at link time by release builds:
//
//	go build -ldflags "-X github.com/rlommers/castdock/internal/version.stamped=1.0.42"
//
// The container image passes its own tag through the CASTDOCK_VERSION build argument.
var stamped string

// String returns the stamped release version, else the module version Go
// recorded from version control, else "development".
func String() string {
	return resolve(stamped, debug.ReadBuildInfo)
}

func resolve(stamped string, readBuildInfo func() (*debug.BuildInfo, bool)) string {
	if stamped != "" {
		return stamped
	}
	if info, ok := readBuildInfo(); ok && info.Main.Version != "" && info.Main.Version != "(devel)" {
		return info.Main.Version
	}
	return "development"
}
