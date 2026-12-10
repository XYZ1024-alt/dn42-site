package server

import (
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/model"
	"github.com/XYZ1024-alt/dn42-site/internal/security"
	"github.com/XYZ1024-alt/dn42-site/internal/webui"
)

// Server serves the public portal SPA, REST API, and SSE Looking Glass endpoints.
type Server struct {
	cfg         Config
	infoResp    model.InfoResponse
	nodesByID   map[string]NodeConfig
	provider    NodeProvider
	aggregator  *StatusAggregator
	validator   *security.TargetValidator
	ipExtractor *security.ClientIPExtractor
	rateLimiter *security.RateLimiter
	concurrency *security.ConcurrencyLimiter
	staticFS    fs.FS
	logger      *slog.Logger
	nowFn       func() time.Time
}

// Options configures optional dependencies for constructing a Server (primarily for testing).
type Options struct {
	Provider NodeProvider
	Resolver security.DNSResolver
	StaticFS fs.FS
	Logger   *slog.Logger
}

// New constructs a Server from Config and optional overrides.
func New(cfg Config, opts Options) (*Server, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}

	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}

	statusTTL, err := cfg.StatusTTL()
	if err != nil {
		return nil, err
	}
	nodeTimeout, err := cfg.NodeTimeout()
	if err != nil {
		return nil, err
	}

	ipExtractor, err := security.NewClientIPExtractor(cfg.TrustedProxies)
	if err != nil {
		return nil, fmt.Errorf("configure trusted proxies: %w", err)
	}

	provider := opts.Provider
	if provider == nil {
		if cfg.Mock {
			provider = NewMockNodeProvider()
		} else {
			provider = NewHTTPNodeProvider(nodeTimeout)
		}
	}

	resolver := opts.Resolver
	if resolver == nil && cfg.Mock {
		resolver = NewMockDN42Resolver()
	}

	staticFS := opts.StaticFS
	if staticFS == nil {
		distFS, err := webui.DistFS()
		if err != nil {
			return nil, fmt.Errorf("load embedded webui dist: %w", err)
		}
		staticFS = distFS
	}

	nodesByID := make(map[string]NodeConfig, len(cfg.Nodes))
	for _, n := range cfg.Nodes {
		nodesByID[n.ID] = n
	}

	aggregator := NewStatusAggregator(cfg.Nodes, provider, statusTTL, nodeTimeout, logger)

	return &Server{
		cfg:         cfg,
		infoResp:    cfg.ToInfoResponse(),
		nodesByID:   nodesByID,
		provider:    provider,
		aggregator:  aggregator,
		validator:   security.NewTargetValidator(resolver),
		ipExtractor: ipExtractor,
		rateLimiter: security.NewRateLimiter(cfg.RateLimit.RequestsPerMinute, cfg.RateLimit.Burst),
		concurrency: security.NewConcurrencyLimiter(cfg.RateLimit.MaxGlobalConcurrentLG, cfg.RateLimit.MaxNodeConcurrentLG),
		staticFS:    staticFS,
		logger:      logger,
		nowFn:       time.Now,
	}, nil
}

// Handler returns the root http.Handler serving API routes and the embedded SPA.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.handleHealthz)
	mux.HandleFunc("GET /api/v1/info", s.handleInfo)
	mux.HandleFunc("GET /api/v1/status", s.handleStatus)
	mux.HandleFunc("POST /api/v1/lg/route", s.handleLGRoute)
	mux.HandleFunc("GET /api/v1/lg/stream", s.handleLGStream)
	mux.HandleFunc("/api/", s.handleAPINotFound)
	mux.Handle("/", webui.SPAHandler(s.staticFS))
	return mux
}

func (s *Server) handleHealthz(w http.ResponseWriter, _ *http.Request) {
	_ = model.WriteJSON(w, http.StatusOK, model.HealthResponse{Status: "ok"})
}

func (s *Server) handleInfo(w http.ResponseWriter, _ *http.Request) {
	if err := model.WriteJSON(w, http.StatusOK, s.infoResp); err != nil {
		s.logger.Error("write info response", "error", err)
	}
}

func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	refreshParam := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("refresh")))
	forceRefresh := refreshParam == "1" || refreshParam == "true"

	status, err := s.aggregator.Get(r.Context(), forceRefresh)
	if err != nil {
		model.WriteAPIError(w, http.StatusServiceUnavailable, model.ErrCodeUpstreamError, "status request canceled")
		return
	}
	if err := model.WriteJSON(w, http.StatusOK, status); err != nil {
		s.logger.Error("write status response", "error", err)
	}
}

func (s *Server) handleLGRoute(w http.ResponseWriter, r *http.Request) {
	clientIP := s.ipExtractor.Extract(r)
	if !s.rateLimiter.Allow(clientIP) {
		model.WriteAPIError(w, http.StatusTooManyRequests, model.ErrCodeRateLimited, "rate limit exceeded; please retry shortly")
		return
	}

	var req model.LGRouteRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req); err != nil {
		model.WriteAPIError(w, http.StatusBadRequest, model.ErrCodeInvalidTarget, "invalid JSON request body")
		return
	}

	node, ok := s.nodesByID[strings.TrimSpace(req.NodeID)]
	if !ok {
		model.WriteAPIError(w, http.StatusBadRequest, model.ErrCodeInvalidTarget, "unknown nodeId")
		return
	}

	resolved, err := s.validator.ValidateAndResolve(r.Context(), req.Target, true)
	if err != nil {
		writeTargetError(w, err)
		return
	}

	release, acquired := s.concurrency.Acquire(node.ID)
	if !acquired {
		model.WriteAPIError(w, http.StatusTooManyRequests, model.ErrCodeRateLimited, "too many concurrent looking glass queries; please retry shortly")
		return
	}
	defer release()

	agentResp, preErr := s.provider.QueryRoute(r.Context(), node, resolved.QueryTarget, resolved.Family, req.Detail)
	if preErr != nil {
		model.WriteAPIError(w, preErr.HTTPStatus, preErr.Code, preErr.Message)
		return
	}

	routes := agentResp.Routes
	if routes == nil {
		routes = []model.RouteEntry{}
	}

	resp := model.LGRouteResponse{
		NodeID:     node.ID,
		Target:     resolved.Original,
		Family:     resolved.Family,
		ResolvedIP: resolved.ResolvedIP,
		QueriedAt:  s.nowFn().UTC().Format(time.RFC3339),
		Routes:     routes,
		Raw:        agentResp.Raw,
	}
	if err := model.WriteJSON(w, http.StatusOK, resp); err != nil {
		s.logger.Error("write lg route response", "error", err)
	}
}

func (s *Server) handleLGStream(w http.ResponseWriter, r *http.Request) {
	clientIP := s.ipExtractor.Extract(r)
	if !s.rateLimiter.Allow(clientIP) {
		model.WriteAPIError(w, http.StatusTooManyRequests, model.ErrCodeRateLimited, "rate limit exceeded; please retry shortly")
		return
	}

	q := r.URL.Query()
	nodeID := strings.TrimSpace(q.Get("nodeId"))
	tool := strings.TrimSpace(q.Get("tool"))
	target := strings.TrimSpace(q.Get("target"))

	node, ok := s.nodesByID[nodeID]
	if !ok {
		model.WriteAPIError(w, http.StatusBadRequest, model.ErrCodeInvalidTarget, "unknown nodeId")
		return
	}
	if tool != model.ToolPing && tool != model.ToolMTR {
		model.WriteAPIError(w, http.StatusBadRequest, model.ErrCodeInvalidTarget, "tool must be ping or mtr")
		return
	}

	resolved, err := s.validator.ValidateAndResolve(r.Context(), target, false)
	if err != nil {
		writeTargetError(w, err)
		return
	}

	release, acquired := s.concurrency.Acquire(node.ID)
	if !acquired {
		model.WriteAPIError(w, http.StatusTooManyRequests, model.ErrCodeRateLimited, "too many concurrent looking glass queries; please retry shortly")
		return
	}
	defer release()

	if preErr := s.provider.StreamLG(r.Context(), node, tool, resolved, w); preErr != nil {
		model.WriteAPIError(w, preErr.HTTPStatus, preErr.Code, preErr.Message)
	}
}

func (s *Server) handleAPINotFound(w http.ResponseWriter, _ *http.Request) {
	model.WriteAPIError(w, http.StatusNotFound, model.ErrCodeInvalidTarget, "API endpoint not found")
}

func writeTargetError(w http.ResponseWriter, err error) {
	if targetErr, ok := security.AsTargetError(err); ok {
		model.WriteAPIError(w, targetErr.HTTPStatus, targetErr.Code, targetErr.Message)
		return
	}
	model.WriteAPIError(w, http.StatusBadRequest, model.ErrCodeInvalidTarget, err.Error())
}
