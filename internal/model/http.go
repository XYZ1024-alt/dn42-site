package model

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
)

// StrongETag computes a strong quoted ETag from the first 16 hex chars of SHA-256(data).
func StrongETag(data []byte) string {
	sum := sha256.Sum256(data)
	return fmt.Sprintf(`"%x"`, sum[:8])
}

// MatchETag reports whether an HTTP If-None-Match header value matches etag per RFC 9110 weak comparison.
func MatchETag(ifNoneMatch, etag string) bool {
	if strings.TrimSpace(ifNoneMatch) == "" || etag == "" {
		return false
	}
	target := strings.TrimPrefix(strings.TrimSpace(etag), "W/")
	for _, raw := range strings.Split(ifNoneMatch, ",") {
		cand := strings.TrimSpace(raw)
		if cand == "*" {
			return true
		}
		if strings.TrimPrefix(cand, "W/") == target {
			return true
		}
	}
	return false
}

// WriteJSON encodes payload as JSON with the given HTTP status code.
func WriteJSON(w http.ResponseWriter, status int, payload any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("marshal json response: %w", err)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if _, err := w.Write(data); err != nil {
		return fmt.Errorf("write json response: %w", err)
	}
	return nil
}

// WriteAPIError writes a standard structured API error JSON response.
func WriteAPIError(w http.ResponseWriter, status int, code, message string) {
	_ = WriteJSON(w, status, APIErrorResponse{
		Error: APIErrorDetail{
			Code:    code,
			Message: message,
		},
	})
}

// SSEWriter writes Server-Sent Events to an http.ResponseWriter with immediate flushing.
// All write operations are safe for concurrent use.
type SSEWriter struct {
	mu      sync.Mutex
	w       http.ResponseWriter
	flusher http.Flusher
}

// NewSSEWriter prepares SSE headers and returns a flushing writer.
func NewSSEWriter(w http.ResponseWriter) (*SSEWriter, error) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		return nil, fmt.Errorf("streaming unsupported by response writer")
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()
	return &SSEWriter{w: w, flusher: flusher}, nil
}

// SendEvent marshals data as JSON and writes a single SSE event block.
func (s *SSEWriter) SendEvent(event string, data any) error {
	payload, err := json.Marshal(data)
	if err != nil {
		return fmt.Errorf("marshal sse event %q: %w", event, err)
	}
	return s.SendRawEvent(event, payload)
}

// SendRawEvent writes a pre-encoded JSON payload for an SSE event.
func (s *SSEWriter) SendRawEvent(event string, rawJSON []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := fmt.Fprintf(s.w, "event: %s\ndata: %s\n\n", event, rawJSON); err != nil {
		return fmt.Errorf("write raw sse event %q: %w", event, err)
	}
	s.flusher.Flush()
	return nil
}

// SendComment writes an SSE comment frame (e.g. keepalive heartbeat) and flushes immediately.
func (s *SSEWriter) SendComment(comment string) error {
	safe := strings.ReplaceAll(strings.ReplaceAll(comment, "\r", ""), "\n", " ")
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := fmt.Fprintf(s.w, ": %s\n\n", safe); err != nil {
		return fmt.Errorf("write sse comment: %w", err)
	}
	s.flusher.Flush()
	return nil
}
