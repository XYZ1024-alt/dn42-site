package webui

import (
	"embed"
	"io/fs"
	"net/http"
	"path"
	"strings"
)

//go:embed all:dist
var embeddedDist embed.FS

// DistFS returns the embedded frontend dist filesystem rooted at dist/.
func DistFS() (fs.FS, error) {
	return fs.Sub(embeddedDist, "dist")
}

// SPAHandler serves static assets from staticFS with SPA fallback to index.html.
func SPAHandler(staticFS fs.FS) http.Handler {
	fileServer := http.FileServer(http.FS(staticFS))

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
			return
		}

		cleanPath := path.Clean("/" + r.URL.Path)
		relPath := strings.TrimPrefix(cleanPath, "/")

		if relPath == "" || relPath == "index.html" {
			serveIndexHTML(w, r, staticFS)
			return
		}

		info, err := fs.Stat(staticFS, relPath)
		if err == nil && !info.IsDir() {
			if strings.HasPrefix(relPath, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else {
				w.Header().Set("Cache-Control", "public, max-age=300")
			}
			fileServer.ServeHTTP(w, r)
			return
		}

		// If the path explicitly looks like a missing static asset, return 404 instead of index.html.
		if strings.HasPrefix(relPath, "assets/") {
			http.NotFound(w, r)
			return
		}

		// SPA fallback to index.html for client-side routes.
		serveIndexHTML(w, r, staticFS)
	})
}

func serveIndexHTML(w http.ResponseWriter, r *http.Request, staticFS fs.FS) {
	data, err := fs.ReadFile(staticFS, "index.html")
	if err != nil {
		http.Error(w, "frontend bundle missing", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(data)
}
