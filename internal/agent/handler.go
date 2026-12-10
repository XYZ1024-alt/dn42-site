package agent

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/bird"
	"github.com/XYZ1024-alt/dn42-site/internal/model"
	"github.com/XYZ1024-alt/dn42-site/internal/security"
)

// Server serves the dn42-agent HTTP API.
type Server struct {
	cfg         Config
	bird        bird.Client
	runner      CommandRunner
	concurrency *security.ConcurrencyLimiter
	logger      *slog.Logger
	nowFn       func() time.Time
}

// NewServer constructs an agent HTTP handler server.
func NewServer(cfg Config, birdClient bird.Client, runner CommandRunner, logger *slog.Logger) *Server {
	if logger == nil {
		logger = slog.Default()
	}
	return &Server{
		cfg:         cfg,
		bird:        birdClient,
		runner:      runner,
		concurrency: security.NewConcurrencyLimiter(cfg.LG.MaxConcurrent, 0),
		logger:      logger,
		nowFn:       time.Now,
	}
}

// Handler returns the configured http.Handler with auth, recovery, and logging middleware.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.handleHealthz)
	mux.Handle("GET /agent/v1/status", s.requireBearerAuth(http.HandlerFunc(s.handleStatus)))
	mux.Handle("POST /agent/v1/lg/route", s.requireBearerAuth(http.HandlerFunc(s.handleLGRoute)))
	mux.Handle("GET /agent/v1/lg/stream", s.requireBearerAuth(http.HandlerFunc(s.handleLGStream)))
	return model.WrapHTTPHandler(
		mux,
		s.logger,
		func(r *http.Request) string { return r.RemoteAddr },
		func(p string) bool { return p == "/healthz" },
	)
}

func (s *Server) requireBearerAuth(next http.Handler) http.Handler {
	expected := []byte(s.cfg.AuthToken)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		authHeader := r.Header.Get("Authorization")
		const prefix = "Bearer "
		if !strings.HasPrefix(authHeader, prefix) {
			model.WriteAPIError(w, http.StatusUnauthorized, model.ErrCodeUpstreamError, "missing bearer authorization")
			return
		}
		provided := []byte(authHeader[len(prefix):])
		if len(expected) == 0 || len(provided) != len(expected) || subtle.ConstantTimeCompare(provided, expected) != 1 {
			model.WriteAPIError(w, http.StatusUnauthorized, model.ErrCodeUpstreamError, "invalid bearer token")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) handleHealthz(w http.ResponseWriter, _ *http.Request) {
	_ = model.WriteJSON(w, http.StatusOK, model.HealthResponse{Status: "ok"})
}

func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	var (
		statusInfo bird.StatusInfo
		statusErr  error
		protoInfo  bird.ProtocolsInfo
		protoErr   error
		v4Routes   int
		v4Err      error
		v6Routes   int
		v6Err      error
	)

	var wg sync.WaitGroup
	wg.Add(4)
	go func() {
		defer wg.Done()
		statusInfo, statusErr = s.bird.ShowStatus(ctx)
	}()
	go func() {
		defer wg.Done()
		protoInfo, protoErr = s.bird.ShowProtocolsAll(ctx, s.cfg.OwnASN, s.cfg.Bird.IBGPPeerMap)
	}()
	go func() {
		defer wg.Done()
		v4Routes, v4Err = s.bird.ShowRouteCount(ctx, s.cfg.Bird.Master4Table)
	}()
	go func() {
		defer wg.Done()
		v6Routes, v6Err = s.bird.ShowRouteCount(ctx, s.cfg.Bird.Master6Table)
	}()
	wg.Wait()

	var errs []string
	if statusErr != nil {
		errs = append(errs, fmt.Sprintf("show status: %v", statusErr))
	}
	if protoErr != nil {
		errs = append(errs, fmt.Sprintf("show protocols: %v", protoErr))
	}

	if statusErr != nil && protoErr != nil {
		s.logger.Error("bird status collection failed", "error", strings.Join(errs, "; "))
		model.WriteAPIError(w, http.StatusServiceUnavailable, model.ErrCodeUpstreamError, "failed to query BIRD control socket")
		return
	}

	if v4Err != nil && !bird.IsNotInTable(v4Err) {
		errs = append(errs, fmt.Sprintf("master4 count: %v", v4Err))
	}
	if v6Err != nil && !bird.IsNotInTable(v6Err) {
		errs = append(errs, fmt.Sprintf("master6 count: %v", v6Err))
	}

	roaV4 := protoInfo.ROAV4
	roaV6 := protoInfo.ROAV6
	needROA4 := roaV4 == 0 && strings.TrimSpace(s.cfg.Bird.ROA4Table) != ""
	needROA6 := roaV6 == 0 && strings.TrimSpace(s.cfg.Bird.ROA6Table) != ""
	if needROA4 || needROA6 {
		var roaWG sync.WaitGroup
		if needROA4 {
			roaWG.Add(1)
			go func() {
				defer roaWG.Done()
				if count, roaErr := s.bird.ShowRouteCount(ctx, s.cfg.Bird.ROA4Table); roaErr == nil {
					roaV4 = count
				}
			}()
		}
		if needROA6 {
			roaWG.Add(1)
			go func() {
				defer roaWG.Done()
				if count, roaErr := s.bird.ShowRouteCount(ctx, s.cfg.Bird.ROA6Table); roaErr == nil {
					roaV6 = count
				}
			}()
		}
		roaWG.Wait()
	}

	roaUpdatedAt := strings.TrimSpace(protoInfo.ROAUpdatedAt)
	if roaUpdatedAt == "" {
		roaUpdatedAt = strings.TrimSpace(statusInfo.LastReconfig)
	}

	ebgpPeers := protoInfo.EbgpPeers
	if ebgpPeers == nil {
		ebgpPeers = []model.EbgpPeer{}
	}
	ibgpPeers := protoInfo.IbgpPeers
	if ibgpPeers == nil {
		ibgpPeers = []model.IbgpPeer{}
	}

	resp := model.AgentStatusResponse{
		BirdVersion:   statusInfo.BirdVersion,
		RouterID:      statusInfo.RouterID,
		UptimeSeconds: statusInfo.UptimeSeconds,
		LastReconfig:  statusInfo.LastReconfig,
		ROA: model.ROAStatus{
			V4Count:   roaV4,
			V6Count:   roaV6,
			UpdatedAt: roaUpdatedAt,
		},
		Routes: model.RouteCounts{
			IPv4: v4Routes,
			IPv6: v6Routes,
		},
		EbgpPeers: ebgpPeers,
		IbgpPeers: ibgpPeers,
		Error:     strings.Join(errs, "; "),
	}

	if err := model.WriteJSON(w, http.StatusOK, resp); err != nil {
		s.logger.Error("write agent status response", "error", err)
	}
}

func (s *Server) handleLGRoute(w http.ResponseWriter, r *http.Request) {
	body := io.LimitReader(r.Body, 4096)
	var req model.AgentRouteRequest
	if err := json.NewDecoder(body).Decode(&req); err != nil {
		model.WriteAPIError(w, http.StatusBadRequest, model.ErrCodeInvalidTarget, "invalid JSON request payload")
		return
	}

	// Always re-validate target strictly against DN42 CIDRs on the agent side.
	resolved, err := security.ValidateLiteralIPOrPrefix(req.Target)
	if err != nil {
		if targetErr, ok := security.AsTargetError(err); ok {
			model.WriteAPIError(w, targetErr.HTTPStatus, targetErr.Code, targetErr.Message)
			return
		}
		model.WriteAPIError(w, http.StatusBadRequest, model.ErrCodeInvalidTarget, err.Error())
		return
	}

	if req.Family != "" && req.Family != resolved.Family {
		model.WriteAPIError(w, http.StatusBadRequest, model.ErrCodeInvalidTarget, "requested address family does not match target IP")
		return
	}

	release, ok := s.concurrency.Acquire("")
	if !ok {
		model.WriteAPIError(w, http.StatusTooManyRequests, model.ErrCodeRateLimited, "agent looking glass concurrency limit reached")
		return
	}
	defer release()

	table := s.cfg.Bird.Master4Table
	if resolved.Family == model.FamilyIPv6 {
		table = s.cfg.Bird.Master6Table
	}

	var (
		routes []model.RouteEntry
		raw    string
	)
	if detailClient, ok := s.bird.(bird.RouteDetailClient); ok {
		routes, raw, err = detailClient.ShowRouteForDetail(r.Context(), table, resolved.QueryTarget, req.Detail)
	} else {
		routes, raw, err = s.bird.ShowRouteFor(r.Context(), table, resolved.QueryTarget)
	}
	if err != nil {
		s.logger.Error("bird show route failed", "target", resolved.QueryTarget, "error", err)
		model.WriteAPIError(w, http.StatusBadGateway, model.ErrCodeUpstreamError, "failed to query BIRD route table")
		return
	}
	if routes == nil {
		routes = []model.RouteEntry{}
	}

	resp := model.AgentRouteResponse{
		Target: resolved.QueryTarget,
		Family: resolved.Family,
		Routes: routes,
		Raw:    raw,
	}
	if err := model.WriteJSON(w, http.StatusOK, resp); err != nil {
		s.logger.Error("write agent route response", "error", err)
	}
}

func (s *Server) handleLGStream(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	tool := strings.TrimSpace(q.Get("tool"))
	target := strings.TrimSpace(q.Get("target"))
	reqFamily := strings.TrimSpace(q.Get("family"))

	if tool != model.ToolPing && tool != model.ToolMTR {
		model.WriteAPIError(w, http.StatusBadRequest, model.ErrCodeInvalidTarget, "tool must be ping or mtr")
		return
	}

	// Strictly re-validate target as a single DN42 IP literal before starting SSE or exec.
	addr, family, err := security.ValidateLiteralIP(target)
	if err != nil {
		if targetErr, ok := security.AsTargetError(err); ok {
			model.WriteAPIError(w, targetErr.HTTPStatus, targetErr.Code, targetErr.Message)
			return
		}
		model.WriteAPIError(w, http.StatusBadRequest, model.ErrCodeInvalidTarget, err.Error())
		return
	}

	if reqFamily != "" && reqFamily != family {
		model.WriteAPIError(w, http.StatusBadRequest, model.ErrCodeInvalidTarget, "requested address family does not match target IP")
		return
	}

	release, ok := s.concurrency.Acquire("")
	if !ok {
		model.WriteAPIError(w, http.StatusTooManyRequests, model.ErrCodeRateLimited, "agent looking glass concurrency limit reached")
		return
	}
	defer release()

	sse, err := model.NewSSEWriter(w)
	if err != nil {
		model.WriteAPIError(w, http.StatusInternalServerError, model.ErrCodeUpstreamError, "streaming is not supported")
		return
	}

	startedAt := s.nowFn().UTC()
	canonicalIP := addr.String()

	if err := sse.SendEvent("meta", model.LGStreamMeta{
		NodeID:     s.cfg.NodeID,
		Tool:       tool,
		Target:     canonicalIP,
		ResolvedIP: canonicalIP,
		Family:     family,
		StartedAt:  startedAt.Format(time.RFC3339),
	}); err != nil {
		return
	}

	seq := 0
	runRes, runErr := s.runner.Run(r.Context(), tool, canonicalIP, family, StreamCallbacks{
		OnLine: func(line string) error {
			seq++
			return sse.SendEvent("line", model.LGStreamLine{
				Seq:  seq,
				Text: line,
			})
		},
		OnProgress: func(progress model.LGStreamProgress) error {
			return sse.SendEvent("progress", progress)
		},
	})

	if runErr != nil {
		// If the client disconnected, avoid writing further events.
		if errors.Is(r.Context().Err(), context.Canceled) {
			return
		}
		s.logger.Warn("agent lg stream command error", "tool", tool, "target", canonicalIP, "error", runErr)
		_ = sse.SendEvent("error", model.APIErrorDetail{
			Code:    model.ErrCodeUpstreamError,
			Message: sanitizeStreamError(tool, runErr),
		})
		return
	}

	if runRes.MTR != nil {
		mtrPayload := *runRes.MTR
		mtrPayload.NodeID = s.cfg.NodeID
		mtrPayload.Target = canonicalIP
		mtrPayload.ResolvedIP = canonicalIP
		mtrPayload.Family = family
		if mtrPayload.StartedAt == "" {
			mtrPayload.StartedAt = startedAt.Format(time.RFC3339)
		}
		if err := sse.SendEvent("mtr", mtrPayload); err != nil {
			return
		}
	}

	durationMs := s.nowFn().UTC().Sub(startedAt).Milliseconds()
	if durationMs < 0 {
		durationMs = 0
	}
	_ = sse.SendEvent("done", model.LGStreamDone{
		ExitCode:   runRes.ExitCode,
		DurationMs: durationMs,
	})
}

func sanitizeStreamError(tool string, err error) string {
	toolLabel := "diagnostic tool"
	switch tool {
	case model.ToolPing:
		toolLabel = "ping"
	case model.ToolMTR:
		toolLabel = "xmtr"
	}

	switch {
	case errors.Is(err, context.DeadlineExceeded) || errors.Is(err, errCommandTimeout):
		return fmt.Sprintf("%s timed out before completing", toolLabel)
	case errors.Is(err, exec.ErrNotFound) || errors.Is(err, os.ErrNotExist) || errors.Is(err, errToolNotFound) ||
		strings.Contains(strings.ToLower(err.Error()), "not found"):
		return fmt.Sprintf("%s is unavailable on this node", toolLabel)
	case errors.Is(err, errOutputLimitExceeded):
		return fmt.Sprintf("%s output exceeded safety limit", toolLabel)
	default:
		return fmt.Sprintf("%s execution failed on node", toolLabel)
	}
}
