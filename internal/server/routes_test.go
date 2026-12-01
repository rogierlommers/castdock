package server

import (
	"net/http"
	"strings"
	"testing"

	apidocs "github.com/rlommers/castdock/api"
	"gopkg.in/yaml.v3"
)

func TestDocumentedServiceRoutesMatchOpenAPIBidirectionally(t *testing.T) {
	contents, err := apidocs.Files.ReadFile("openapi.yaml")
	if err != nil {
		t.Fatalf("ReadFile() error = %v", err)
	}
	var document struct {
		OpenAPI string                            `yaml:"openapi"`
		Paths   map[string]map[string]interface{} `yaml:"paths"`
	}
	if err := yaml.Unmarshal(contents, &document); err != nil {
		t.Fatalf("OpenAPI YAML error = %v", err)
	}
	if document.OpenAPI != "3.0.3" {
		t.Fatalf("openapi = %q", document.OpenAPI)
	}

	documented := make(map[string]struct{})
	for path, methods := range document.Paths {
		for method := range methods {
			method = strings.ToUpper(method)
			switch method {
			case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
				documented[method+" "+path] = struct{}{}
			}
		}
	}
	registered := make(map[string]struct{})
	for _, route := range serviceRouteDescriptions() {
		if route.Classification == routeServiceOperation {
			registered[route.Pattern] = struct{}{}
		}
	}
	for operation := range documented {
		if _, ok := registered[operation]; !ok {
			t.Errorf("OpenAPI operation %s is not registered", operation)
		}
	}
	for operation := range registered {
		if _, ok := documented[operation]; !ok {
			t.Errorf("registered service operation %s is missing from OpenAPI", operation)
		}
	}
}

func TestImplementationRoutesAreExplicitlyClassifiedOutsideOpenAPI(t *testing.T) {
	want := map[string]routeClassification{
		"GET /api/openapi.yaml": routeOpenAPIDocument,
		"GET /swagger":          routeSwaggerImplementation,
		"GET /swagger/":         routeSwaggerImplementation,
		"GET /":                 routeSPAFallback,
	}
	for _, route := range serviceRouteDescriptions() {
		if classification, ok := want[route.Pattern]; ok {
			if route.Classification != classification {
				t.Errorf("route %s classification = %q, want %q", route.Pattern, route.Classification, classification)
			}
			delete(want, route.Pattern)
		}
	}
	for pattern := range want {
		t.Errorf("implementation route %s is not described", pattern)
	}
}
