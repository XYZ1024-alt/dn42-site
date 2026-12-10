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
	"strings"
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

// Handler returns the configured http.Handler with auth middleware on /agent/v1/*.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.handleHealthz)
	mux.Handle("GET /agent/v1/status", s.requireBearerAuth(http.HandlerFunc(s.handleStatus)))
	mux.Handle("POST /agent/v1/lg/route", s.requireBearerAuth(http.HandlerFunc(s.handleLGRoute)))
	mux.Handle("GET /agent/v1/lg/stream", s.requireBearerAuth(http.HandlerFunc(s.handleLGStream)))
	return mux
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
	now := s.nowFn().UTC()

	var errs []string

	statusInfo, statusErr := s.bird.ShowStatus(ctx)
	if statusErr != nil {
		errs = append(errs, fmt.Sprintf("show status: %v", statusErr))
	}

	protoInfo, protoErr := s.bird.ShowProtocolsAll(ctx, s.cfg.OwnASN, s.cfg.Bird.IBGPPeerMap)
	if protoErr != nil {
		errs = append(errs, fmt.Sprintf("show protocols: %v", protoErr))
	}

	if statusErr != nil && protoErr != nil {
		s.logger.Error("bird status collection failed", "error", strings.Join(errs, "; "))
		model.WriteAPIError(w, http.StatusServiceUnavailable, model.ErrCodeUpstreamError, "failed to query BIRD control socket")
		return
	}

	v4Routes, err := s.bird.ShowRouteCount(ctx, s.cfg.Bird.Master4Table)
	if err != nil && !bird.IsNotInTable(err) {
		errs = append(errs, fmt.Sprintf("master4 count: %v", err))
	}

	v6Routes, err := s.bird.ShowRouteCount(ctx, s.cfg.Bird.Master6Table)
	if err != nil && !bird.IsNotInTable(err) {
		errs = append(errs, fmt.Sprintf("master6 count: %v", err))
	}

	roaV4 := protoInfo.ROAV4
	if roaV4 == 0 && strings.TrimSpace(s.cfg.Bird.ROA4Table) != "" {
		if count, roaErr := s.bird.ShowRouteCount(ctx, s.cfg.Bird.ROA4Table); roaErr == nil {
			roaV4 = count
		}
	}

	roaV6 := protoInfo.ROAV6
	if roaV6 == 0 && strings.TrimSpace(s.cfg.Bird.ROA6Table) != "" {
		if count, roaErr := s.bird.ShowRouteCount(ctx, s.cfg.Bird.ROA6Table); roaErr == nil {
			roaV6 = count
		}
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
			UpdatedAt: now.Format(time.RFC3339),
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

	routes, raw, err := s.bird.ShowRouteFor(r.Context(), table, resolved.QueryTarget)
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
			Message: runErr.Error(),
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
