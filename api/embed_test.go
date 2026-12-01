package api

import (
	"testing"

	"gopkg.in/yaml.v3"
)

func TestOpenAPIDocumentIsValidYAMLAndCoversJSONEndpoints(t *testing.T) {
	contents, err := Files.ReadFile("openapi.yaml")
	if err != nil {
		t.Fatalf("ReadFile() error = %v", err)
	}
	var document struct {
		OpenAPI string                 `yaml:"openapi"`
		Paths   map[string]interface{} `yaml:"paths"`
	}
	if err := yaml.Unmarshal(contents, &document); err != nil {
		t.Fatalf("OpenAPI YAML error = %v", err)
	}
	if document.OpenAPI != "3.0.3" {
		t.Fatalf("openapi = %q", document.OpenAPI)
	}
	for _, path := range []string{"/healthz", "/api/session", "/api/home", "/api/episodes/{id}", "/api/episodes/{id}/queue", "/api/episodes/{id}/archive", "/api/episodes/{id}/played", "/api/episodes/{id}/playback", "/api/feeds/{id}/playback-options", "/api/queue/reorder", "/api/library/import", "/api/library/export.opml", "/api/system/network-events/stream"} {
		if _, ok := document.Paths[path]; !ok {
			t.Errorf("OpenAPI document missing %s", path)
		}
	}
	for _, path := range []string{"/login", "/logout", "/episodes/{id}/played", "/feeds/{id}/playback-options", "/library/import", "/library/export.opml", "/system/network-events/stream"} {
		if _, ok := document.Paths[path]; ok {
			t.Errorf("OpenAPI document still publishes removed route %s", path)
		}
	}
}
