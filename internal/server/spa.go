package server

import (
	"fmt"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
)

const (
	indexCacheControl = "no-cache"
	assetCacheControl = "public, max-age=31536000, immutable"
)

type spaHandler struct {
	files fs.FS
	index []byte
}

func newSPAHandler(embedded fs.FS) (http.Handler, error) {
	dist, err := fs.Sub(embedded, "dist")
	if err != nil {
		return nil, fmt.Errorf("open embedded web bundle: %w", err)
	}
	index, err := fs.ReadFile(dist, "index.html")
	if err != nil {
		return nil, fmt.Errorf("read embedded web bundle dist/index.html: %w", err)
	}
	if len(index) == 0 {
		return nil, fmt.Errorf("embedded web bundle dist/index.html is empty")
	}
	return &spaHandler{files: dist, index: index}, nil
}

func (h *spaHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	requestPath := path.Clean("/" + strings.TrimPrefix(r.URL.Path, "/"))
	if reservedServicePath(requestPath) {
		http.NotFound(w, r)
		return
	}

	name := strings.TrimPrefix(requestPath, "/")
	if name == "index.html" {
		h.serveIndex(w)
		return
	}
	if name != "" {
		if info, err := fs.Stat(h.files, name); err == nil && !info.IsDir() {
			h.serveFile(w, r, name)
			return
		}
	}

	if name == "assets" || (name != "" && (strings.HasPrefix(name, "assets/") || path.Ext(name) != "")) {
		http.NotFound(w, r)
		return
	}
	h.serveIndex(w)
}

func (h *spaHandler) serveFile(w http.ResponseWriter, r *http.Request, name string) {
	contents, err := fs.ReadFile(h.files, name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if contentType := mime.TypeByExtension(path.Ext(name)); contentType != "" {
		w.Header().Set("Content-Type", contentType)
	}
	if strings.HasPrefix(name, "assets/") {
		w.Header().Set("Cache-Control", assetCacheControl)
	} else {
		w.Header().Set("Cache-Control", indexCacheControl)
	}
	w.Write(contents)
}

func (h *spaHandler) serveIndex(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", indexCacheControl)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Write(h.index)
}

func reservedServicePath(requestPath string) bool {
	return requestPath == "/api" || strings.HasPrefix(requestPath, "/api/") ||
		requestPath == "/swagger" || strings.HasPrefix(requestPath, "/swagger/") ||
		requestPath == "/healthz" || strings.HasPrefix(requestPath, "/healthz/")
}
