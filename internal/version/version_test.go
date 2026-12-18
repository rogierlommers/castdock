package version

import (
	"runtime/debug"
	"testing"
)

func TestResolve(t *testing.T) {
	buildInfo := func(mainVersion string, ok bool) func() (*debug.BuildInfo, bool) {
		return func() (*debug.BuildInfo, bool) {
			if !ok {
				return nil, false
			}
			return &debug.BuildInfo{Main: debug.Module{Version: mainVersion}}, true
		}
	}
	tests := []struct {
		name    string
		stamped string
		read    func() (*debug.BuildInfo, bool)
		want    string
	}{
		{"stamped wins", "1.0.42", buildInfo("v0.0.0-20261217135941-d71684fe7558", true), "1.0.42"},
		{"module version", "", buildInfo("v0.0.0-20261217135941-d71684fe7558", true), "v0.0.0-20261217135941-d71684fe7558"},
		{"devel", "", buildInfo("(devel)", true), "development"},
		{"empty", "", buildInfo("", true), "development"},
		{"no build info", "", buildInfo("", false), "development"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := resolve(test.stamped, test.read); got != test.want {
				t.Fatalf("resolve() = %q, want %q", got, test.want)
			}
		})
	}
}
