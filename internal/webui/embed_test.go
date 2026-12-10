package webui

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestDistFSContainsIndex(t *testing.T) {
	distFS, err := DistFS()
	if err != nil {
		t.Fatalf("DistFS() error = %v", err)
	}
	if _, err := fs.Stat(distFS, "index.html"); err != nil {
		t.Fatalf("embedded dist missing index.html: %v", err)
	}
}

func TestSPAHandler_ETagDotfilesAndCaching(t *testing.T) {
	memFS := fstest.MapFS{
		"index.html":        {Data: []byte("<!doctype html><html><body>DN42</body></html>")},
		".gitkeep":          {Data: []byte("secret-keep")},
		"assets/app.js":     {Data: []byte("console.log('ok');")},
		"assets/.hidden.js": {Data: []byte("secret-asset")},
		"favicon.svg":       {Data: []byte("<svg></svg>")},
	}

	h := SPAHandler(memFS)

	// 1. Root index serves strong ETag and Cache-Control: no-cache.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET / = %d, want 200", rec.Code)
	}
	etag := rec.Header().Get("ETag")
	if len(etag) != 18 || !strings.HasPrefix(etag, `"`) || !strings.HasSuffix(etag, `"`) {
		t.Fatalf("ETag = %q, want strong quoted 16-hex ETag", etag)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
		t.Errorf("Cache-Control = %q, want no-cache", cc)
	}

	// 2. If-None-Match hits 304 Not Modified for root and SPA fallback routes.
	for _, p := range []string{"/", "/index.html", "/peering/us-sjc"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		req.Header.Set("If-None-Match", etag)
		rec = httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotModified {
			t.Errorf("GET %s with matching If-None-Match = %d, want 304", p, rec.Code)
		}
		if rec.Body.Len() != 0 {
			t.Errorf("GET %s 304 response should have empty body, got %q", p, rec.Body.String())
		}
	}

	// 3. HEAD / returns 200 with ETag and empty body.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodHead, "/", nil))
	if rec.Code != http.StatusOK || rec.Body.Len() != 0 || rec.Header().Get("ETag") != etag {
		t.Errorf("HEAD / = %d body=%d etag=%q", rec.Code, rec.Body.Len(), rec.Header().Get("ETag"))
	}

	// 4. Hidden dotfiles and dot segments always return 404.
	for _, hidden := range []string{"/.gitkeep", "/.env", "/assets/.hidden.js", "/foo/.bar/baz"} {
		rec = httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, hidden, nil))
		if rec.Code != http.StatusNotFound {
			t.Errorf("GET %s = %d, want 404", hidden, rec.Code)
		}
	}

	// 5. Static assets get immutable cache header; missing assets return 404.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/assets/app.js", nil))
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Errorf("GET /assets/app.js = %d Cache-Control=%q", rec.Code, rec.Header().Get("Cache-Control"))
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/assets/missing.js", nil))
	if rec.Code != http.StatusNotFound {
		t.Errorf("GET /assets/missing.js = %d, want 404", rec.Code)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/favicon.svg", nil))
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "public, max-age=300" {
		t.Errorf("GET /favicon.svg = %d Cache-Control=%q", rec.Code, rec.Header().Get("Cache-Control"))
	}

	// 6. Disallowed method returns 405.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/", nil))
	if rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST / = %d, want 405", rec.Code)
	}

	// 7. Missing index.html returns 500.
	emptyHandler := SPAHandler(fstest.MapFS{})
	rec = httptest.NewRecorder()
	emptyHandler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusInternalServerError {
		t.Errorf("missing index.html = %d, want 500", rec.Code)
	}
}
