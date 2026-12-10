package model

import (
	"log/slog"
	"net/http"
	"runtime/debug"
	"time"
)

type statusRecorder struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
}

func (r *statusRecorder) WriteHeader(code int) {
	if r.wroteHeader {
		return
	}
	r.status = code
	r.wroteHeader = true
	r.ResponseWriter.WriteHeader(code)
}

func (r *statusRecorder) Write(p []byte) (int, error) {
	if !r.wroteHeader {
		r.WriteHeader(http.StatusOK)
	}
	return r.ResponseWriter.Write(p)
}

func (r *statusRecorder) Unwrap() http.ResponseWriter {
	return r.ResponseWriter
}

type flushStatusRecorder struct {
	*statusRecorder
	http.Flusher
}

func wrapResponseWriter(w http.ResponseWriter) (*statusRecorder, http.ResponseWriter) {
	rec := &statusRecorder{
		ResponseWriter: w,
		status:         http.StatusOK,
	}
	if flusher, ok := w.(http.Flusher); ok {
		return rec, &flushStatusRecorder{statusRecorder: rec, Flusher: flusher}
	}
	return rec, rec
}

// WrapHTTPHandler wraps an http.Handler with panic recovery and concise structured access/rate-limit logging.
// It preserves http.Flusher support for SSE streams and avoids corrupting responses when a panic occurs
// after response headers have already been written.
func WrapHTTPHandler(
	next http.Handler,
	logger *slog.Logger,
	clientIPFn func(*http.Request) string,
	quietPathFn func(path string) bool,
) http.Handler {
	if logger == nil {
		logger = slog.Default()
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec, wrapped := wrapResponseWriter(w)

		defer func() {
			if recovered := recover(); recovered != nil {
				logger.Error("http handler panic recovered",
					"method", r.Method,
					"path", r.URL.Path,
					"panic", recovered,
					"stack", string(debug.Stack()),
				)
				if !rec.wroteHeader {
					WriteAPIError(wrapped, http.StatusInternalServerError, ErrCodeUpstreamError, "internal server error")
				}
			}

			clientIP := r.RemoteAddr
			if clientIPFn != nil {
				if ip := clientIPFn(r); ip != "" {
					clientIP = ip
				}
			}
			attrs := []any{
				"method", r.Method,
				"path", r.URL.Path,
				"status", rec.status,
				"duration_ms", time.Since(start).Milliseconds(),
				"client_ip", clientIP,
			}

			switch {
			case rec.status >= http.StatusInternalServerError:
				logger.Error("http request failed", attrs...)
			case rec.status == http.StatusTooManyRequests:
				logger.Warn("http request rate limited", attrs...)
			case rec.status >= http.StatusBadRequest:
				logger.Warn("http request rejected", attrs...)
			case quietPathFn != nil && quietPathFn(r.URL.Path):
				logger.Debug("http request", attrs...)
			default:
				logger.Info("http request", attrs...)
			}
		}()

		next.ServeHTTP(wrapped, r)
	})
}
