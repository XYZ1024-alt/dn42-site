package model

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

type nonFlushWriter struct {
	header http.Header
	code   int
	buf    bytes.Buffer
}

func (n *nonFlushWriter) Header() http.Header {
	if n.header == nil {
		n.header = make(http.Header)
	}
	return n.header
}

func (n *nonFlushWriter) Write(p []byte) (int, error) {
	return n.buf.Write(p)
}

func (n *nonFlushWriter) WriteHeader(statusCode int) {
	n.code = statusCode
}

type syncResponseWriter struct {
	mu      sync.Mutex
	header  http.Header
	code    int
	buf     bytes.Buffer
	flushes int
}

func (s *syncResponseWriter) Header() http.Header {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.header == nil {
		s.header = make(http.Header)
	}
	return s.header
}

func (s *syncResponseWriter) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.Write(p)
}

func (s *syncResponseWriter) WriteHeader(statusCode int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.code = statusCode
}

func (s *syncResponseWriter) Flush() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.flushes++
}

func TestWriteJSONAndAPIError(t *testing.T) {
	rec := httptest.NewRecorder()
	if err := WriteJSON(rec, http.StatusCreated, HealthResponse{Status: "ok"}); err != nil {
		t.Fatalf("WriteJSON() error = %v", err)
	}
	if rec.Code != http.StatusCreated {
		t.Errorf("status = %d, want 201", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json; charset=utf-8" {
		t.Errorf("Content-Type = %q", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Errorf("Cache-Control = %q", cc)
	}

	errRec := httptest.NewRecorder()
	WriteAPIError(errRec, http.StatusTooManyRequests, ErrCodeRateLimited, "slow down")
	if errRec.Code != http.StatusTooManyRequests {
		t.Errorf("WriteAPIError status = %d, want 429", errRec.Code)
	}
	var parsed APIErrorResponse
	if err := json.Unmarshal(errRec.Body.Bytes(), &parsed); err != nil {
		t.Fatalf("unmarshal error body: %v", err)
	}
	if parsed.Error.Code != ErrCodeRateLimited || parsed.Error.Message != "slow down" {
		t.Errorf("unexpected error payload: %+v", parsed)
	}
}

func TestStrongETagAndMatchETag(t *testing.T) {
	tag := StrongETag([]byte("hello world"))
	if len(tag) != 18 || !strings.HasPrefix(tag, `"`) || !strings.HasSuffix(tag, `"`) {
		t.Fatalf("StrongETag = %q, want quoted 16-hex string", tag)
	}
	if tag != StrongETag([]byte("hello world")) {
		t.Fatalf("StrongETag not deterministic")
	}
	if tag == StrongETag([]byte("hello world!")) {
		t.Fatalf("StrongETag collided for different inputs")
	}

	if !MatchETag(tag, tag) {
		t.Errorf("expected exact ETag match")
	}
	if !MatchETag("W/"+tag, tag) {
		t.Errorf("expected weak ETag match")
	}
	if !MatchETag(`"other", `+tag+`, "more"`, tag) {
		t.Errorf("expected comma-separated ETag list match")
	}
	if !MatchETag("*", tag) {
		t.Errorf("expected wildcard ETag match")
	}
	if MatchETag(`"different"`, tag) || MatchETag("", tag) || MatchETag(tag, "") {
		t.Errorf("unexpected ETag match")
	}
}

func TestSSEWriter_ConcurrentAndComment(t *testing.T) {
	if _, err := NewSSEWriter(&nonFlushWriter{}); err == nil {
		t.Fatalf("expected error for non-flusher ResponseWriter")
	}

	sw := &syncResponseWriter{}
	sse, err := NewSSEWriter(sw)
	if err != nil {
		t.Fatalf("NewSSEWriter() error = %v", err)
	}
	if ct := sw.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		t.Errorf("Content-Type = %q", ct)
	}

	if err := sse.SendComment("keepalive\ninjected"); err != nil {
		t.Fatalf("SendComment() error = %v", err)
	}

	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(2)
		go func(seq int) {
			defer wg.Done()
			_ = sse.SendEvent("line", LGStreamLine{Seq: seq, Text: "ping"})
		}(i)
		go func() {
			defer wg.Done()
			_ = sse.SendComment("keepalive")
		}()
	}
	wg.Wait()

	body := sw.buf.String()
	if !strings.Contains(body, ": keepalive injected\n\n") {
		t.Errorf("expected sanitized comment frame in body:\n%s", body)
	}
	if strings.Count(body, "event: line\n") != 12 {
		t.Errorf("expected 12 line events, got %d", strings.Count(body, "event: line\n"))
	}
	if strings.Count(body, ": keepalive\n\n") != 12 {
		t.Errorf("expected 12 keepalive frames, got %d", strings.Count(body, ": keepalive\n\n"))
	}
}

func TestWrapHTTPHandler_RecoveryLoggingAndFlusher(t *testing.T) {
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelDebug}))

	mux := http.NewServeMux()
	mux.HandleFunc("GET /ok", func(w http.ResponseWriter, _ *http.Request) {
		_ = WriteJSON(w, http.StatusOK, HealthResponse{Status: "ok"})
	})
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		_ = WriteJSON(w, http.StatusOK, HealthResponse{Status: "ok"})
	})
	mux.HandleFunc("GET /limited", func(w http.ResponseWriter, _ *http.Request) {
		WriteAPIError(w, http.StatusTooManyRequests, ErrCodeRateLimited, "too fast")
	})
	mux.HandleFunc("GET /panic-before-header", func(http.ResponseWriter, *http.Request) {
		panic("boom before header")
	})
	mux.HandleFunc("GET /panic-after-sse", func(w http.ResponseWriter, _ *http.Request) {
		sse, err := NewSSEWriter(w)
		if err != nil {
			t.Errorf("NewSSEWriter failed through middleware: %v", err)
			return
		}
		_ = sse.SendComment("started")
		panic("boom mid-stream")
	})

	wrapped := WrapHTTPHandler(
		mux,
		logger,
		func(*http.Request) string { return "203.0.113.10" },
		func(p string) bool { return p == "/healthz" },
	)

	// 1. Panic before headers returns 500 JSON error.
	rec := httptest.NewRecorder()
	wrapped.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/panic-before-header", nil))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("panic status = %d, want 500", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "internal server error") {
		t.Errorf("expected JSON 500 body, got %s", rec.Body.String())
	}

	// 2. Panic after SSE headers are written exits safely without writing JSON into stream.
	rec = httptest.NewRecorder()
	wrapped.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/panic-after-sse", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("SSE panic status = %d, want 200 (headers already sent)", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "internal server error") || !strings.Contains(rec.Body.String(), ": started\n\n") {
		t.Errorf("unexpected SSE body after panic: %q", rec.Body.String())
	}

	// 3. 429 and normal requests log structured fields.
	rec = httptest.NewRecorder()
	wrapped.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/limited", nil))
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("limited status = %d, want 429", rec.Code)
	}

	rec = httptest.NewRecorder()
	wrapped.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("healthz status = %d, want 200", rec.Code)
	}

	rec = httptest.NewRecorder()
	wrapped.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/ok", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("ok status = %d, want 200", rec.Code)
	}

	// 4. Non-flusher writer does not falsely gain http.Flusher through middleware.
	nfw := &nonFlushWriter{}
	wrappedNoFlush := WrapHTTPHandler(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if _, ok := w.(http.Flusher); ok {
			t.Errorf("non-flusher writer unexpectedly implemented http.Flusher")
		}
		w.WriteHeader(http.StatusNoContent)
	}), logger, nil, nil)
	wrappedNoFlush.ServeHTTP(nfw, httptest.NewRequest(http.MethodGet, "/check", nil))

	logs := logBuf.String()
	for _, want := range []string{
		"http handler panic recovered",
		"boom before header",
		"http request rate limited",
		"client_ip=203.0.113.10",
		"level=DEBUG msg=\"http request\" method=GET path=/healthz",
		"level=INFO msg=\"http request\" method=GET path=/ok",
	} {
		if !strings.Contains(logs, want) {
			t.Errorf("logs missing %q:\n%s", want, logs)
		}
	}
}
