package server

import (
	"net/http"
	"strings"
	"testing"
)

// Traffic statistics persist these descriptions as categories, so every
// documented operation should have its own.
func TestNetworkEventDescriptionNamesEveryServiceOperation(t *testing.T) {
	for _, route := range serviceRouteDescriptions() {
		if route.Classification != routeServiceOperation {
			continue
		}
		method, pattern, _ := strings.Cut(route.Pattern, " ")
		path := strings.ReplaceAll(pattern, "{id}", "7")
		if got := networkEventDescription(method, path); got == "Client request" {
			t.Errorf("%s %s has no network event description", method, path)
		}
	}
	if got := networkEventDescription(http.MethodGet, "/api/system/traffic"); got != "Traffic statistics synchronized" {
		t.Fatalf("traffic description = %q", got)
	}
}
