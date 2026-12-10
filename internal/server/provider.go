package server

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/model"
	"github.com/XYZ1024-alt/dn42-site/internal/security"
)

const (
	maxSSEScannerBytes          = 4*1024*1024 + 64*1024
	defaultSSEKeepaliveInterval = 5 * time.Second
)

// PreStreamError describes an error encountered before SSE response headers are sent.
type PreStreamError struct {
	HTTPStatus int
	Code       string
	Message    string
}

func (e *PreStreamError) Error() string {
	return fmt.Sprintf("%s (%d): %s", e.Code, e.HTTPStatus, e.Message)
}

// NodeProvider abstracts communication with node agents (real HTTP or in-memory mock).
type NodeProvider interface {
	FetchStatus(ctx context.Context, node NodeConfig) (model.AgentStatusResponse, int64, error)
	QueryRoute(ctx context.Context, node NodeConfig, target, family string, detail bool) (model.AgentRouteResponse, *PreStreamError)
	StreamLG(ctx context.Context, node NodeConfig, tool string, resolved security.ResolvedTarget, w http.ResponseWriter) *PreStreamError
}

// HTTPNodeProvider communicates with remote dn42-agent instances over HTTP.
type HTTPNodeProvider struct {
	apiClient            *http.Client
	streamClient         *http.Client
	sseKeepaliveInterval time.Duration
}

// NewHTTPNodeProvider constructs an HTTPNodeProvider with separate timeouts for RPC vs SSE streams.
func NewHTTPNodeProvider(nodeTimeout time.Duration) *HTTPNodeProvider {
	if nodeTimeout <= 0 {
		nodeTimeout = 3 * time.Second
	}
	dialer := &net.Dialer{
		Timeout:   nodeTimeout,
		KeepAlive: 30 * time.Second,
	}
	baseTransport := &http.Transport{
		DialContext:           dialer.DialContext,
		MaxIdleConns:          32,
		MaxIdleConnsPerHost:   8,
		IdleConnTimeout:       60 * time.Second,
		ResponseHeaderTimeout: nodeTimeout,
	}
	streamTransport := &http.Transport{
		DialContext:           dialer.DialContext,
		MaxIdleConns:          32,
		MaxIdleConnsPerHost:   8,
		IdleConnTimeout:       60 * time.Second,
		ResponseHeaderTimeout: 10 * time.Second,
	}
	return &HTTPNodeProvider{
		apiClient: &http.Client{
			Transport: baseTransport,
			Timeout:   nodeTimeout + 2*time.Second,
		},
		streamClient: &http.Client{
			Transport: streamTransport,
			Timeout:   0, // Never impose total body timeout on SSE streams; request ctx controls lifetime.
		},
		sseKeepaliveInterval: defaultSSEKeepaliveInterval,
	}
}

// FetchStatus queries GET /agent/v1/status on the target node agent.
func (p *HTTPNodeProvider) FetchStatus(ctx context.Context, node NodeConfig) (model.AgentStatusResponse, int64, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, node.AgentURL+"/agent/v1/status", nil)
	if err != nil {
		return model.AgentStatusResponse{}, 0, fmt.Errorf("create agent status request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+node.AgentToken)
	req.Header.Set("Accept", "application/json")

	start := time.Now()
	resp, err := p.apiClient.Do(req)
	latencyMs := time.Since(start).Milliseconds()
	if err != nil {
		return model.AgentStatusResponse{}, latencyMs, fmt.Errorf("request agent %q status: %w", node.ID, err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		apiErr := decodeUpstreamError(resp.Body)
		if apiErr.Message != "" {
			return model.AgentStatusResponse{}, latencyMs, fmt.Errorf("agent %q returned HTTP %d: %s", node.ID, resp.StatusCode, apiErr.Message)
		}
		return model.AgentStatusResponse{}, latencyMs, fmt.Errorf("agent %q returned HTTP %d", node.ID, resp.StatusCode)
	}

	var status model.AgentStatusResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4*1024*1024)).Decode(&status); err != nil {
		return model.AgentStatusResponse{}, latencyMs, fmt.Errorf("decode agent %q status: %w", node.ID, err)
	}
	if status.EbgpPeers == nil {
		status.EbgpPeers = []model.EbgpPeer{}
	}
	if status.IbgpPeers == nil {
		status.IbgpPeers = []model.IbgpPeer{}
	}
	return status, latencyMs, nil
}

// QueryRoute forwards POST /agent/v1/lg/route to the target node agent.
func (p *HTTPNodeProvider) QueryRoute(ctx context.Context, node NodeConfig, target, family string, detail bool) (model.AgentRouteResponse, *PreStreamError) {
	payload, err := json.Marshal(model.AgentRouteRequest{
		Target: target,
		Family: family,
		Detail: detail,
	})
	if err != nil {
		return model.AgentRouteResponse{}, &PreStreamError{
			HTTPStatus: http.StatusInternalServerError,
			Code:       model.ErrCodeUpstreamError,
			Message:    "failed to encode agent route request",
		}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, node.AgentURL+"/agent/v1/lg/route", bytes.NewReader(payload))
	if err != nil {
		return model.AgentRouteResponse{}, &PreStreamError{
			HTTPStatus: http.StatusInternalServerError,
			Code:       model.ErrCodeUpstreamError,
			Message:    "failed to build agent route request",
		}
	}
	req.Header.Set("Authorization", "Bearer "+node.AgentToken)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	resp, err := p.apiClient.Do(req)
	if err != nil {
		return model.AgentRouteResponse{}, classifyDialError(node.ID, err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		return model.AgentRouteResponse{}, upstreamStatusToError(node.ID, resp.StatusCode, resp.Body)
	}

	var out model.AgentRouteResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4*1024*1024)).Decode(&out); err != nil {
		return model.AgentRouteResponse{}, &PreStreamError{
			HTTPStatus: http.StatusBadGateway,
			Code:       model.ErrCodeUpstreamError,
			Message:    fmt.Sprintf("failed to decode route response from node %q", node.ID),
		}
	}
	if out.Routes == nil {
		out.Routes = []model.RouteEntry{}
	}
	return out, nil
}

// StreamLG connects to GET /agent/v1/lg/stream on the node agent and proxies SSE events to w.
func (p *HTTPNodeProvider) StreamLG(ctx context.Context, node NodeConfig, tool string, resolved security.ResolvedTarget, w http.ResponseWriter) *PreStreamError {
	params := url.Values{}
	params.Set("tool", tool)
	params.Set("target", resolved.ResolvedIP)
	params.Set("family", resolved.Family)

	endpoint := node.AgentURL + "/agent/v1/lg/stream?" + params.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return &PreStreamError{
			HTTPStatus: http.StatusInternalServerError,
			Code:       model.ErrCodeUpstreamError,
			Message:    "failed to build agent stream request",
		}
	}
	req.Header.Set("Authorization", "Bearer "+node.AgentToken)
	req.Header.Set("Accept", "text/event-stream")

	resp, err := p.streamClient.Do(req)
	if err != nil {
		return classifyDialError(node.ID, err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		return upstreamStatusToError(node.ID, resp.StatusCode, resp.Body)
	}

	sse, err := model.NewSSEWriter(w)
	if err != nil {
		return &PreStreamError{
			HTTPStatus: http.StatusInternalServerError,
			Code:       model.ErrCodeUpstreamError,
			Message:    "streaming unsupported by response writer",
		}
	}

	proxySSEStream(ctx, resp.Body, sse, node, resolved, p.sseKeepaliveInterval)
	return nil
}

func proxySSEStream(ctx context.Context, src io.Reader, sse *model.SSEWriter, node NodeConfig, resolved security.ResolvedTarget, keepaliveInterval time.Duration) {
	nodeID := node.ID
	if keepaliveInterval <= 0 {
		keepaliveInterval = defaultSSEKeepaliveInterval
	}

	var eventName string
	var dataLines []string
	terminalSent := false

	flushEvent := func() (sent bool, ok bool) {
		if len(dataLines) == 0 {
			eventName = ""
			return false, true
		}
		if eventName == "" {
			eventName = "message"
		}
		rawData := []byte(strings.Join(dataLines, "\n"))
		dataLines = dataLines[:0]
		ev := eventName
		eventName = ""

		if ev == "meta" {
			var meta model.LGStreamMeta
			if err := json.Unmarshal(rawData, &meta); err == nil {
				meta.NodeID = nodeID
				meta.Target = resolved.Original
				meta.ResolvedIP = resolved.ResolvedIP
				meta.Family = resolved.Family
				if err := sse.SendEvent("meta", meta); err != nil {
					return false, false
				}
				return true, true
			}
		}

		if ev == "mtr" {
			var mtr model.LGStreamMTR
			if err := json.Unmarshal(rawData, &mtr); err == nil {
				mtr.NodeID = nodeID
				mtr.Target = resolved.Original
				mtr.ResolvedIP = resolved.ResolvedIP
				mtr.Family = resolved.Family
				if origin := node.OriginGeo(); origin != nil {
					mtr.Origin = origin
				}
				if mtr.Hops == nil {
					mtr.Hops = []model.LGStreamMTRHop{}
				}
				for i := range mtr.Hops {
					if mtr.Hops[i].Hosts == nil {
						mtr.Hops[i].Hosts = []model.LGStreamMTRHost{}
					}
					for j := range mtr.Hops[i].Hosts {
						if mtr.Hops[i].Hosts[j].MPLS == nil {
							mtr.Hops[i].Hosts[j].MPLS = []model.MTRMPLSLabel{}
						}
					}
				}
				if err := sse.SendEvent("mtr", mtr); err != nil {
					return false, false
				}
				return true, true
			}
		}

		if ev == "done" || ev == "error" {
			terminalSent = true
		}
		if err := sse.SendRawEvent(ev, rawData); err != nil {
			return false, false
		}
		return true, true
	}

	type scanItem struct {
		line string
		err  error
	}
	lineCh := make(chan scanItem, 32)
	stopRead := make(chan struct{})
	defer close(stopRead)

	go func() {
		defer close(lineCh)
		scanner := bufio.NewScanner(src)
		scanner.Buffer(make([]byte, 0, 16*1024), maxSSEScannerBytes)
		for scanner.Scan() {
			select {
			case lineCh <- scanItem{line: strings.TrimRight(scanner.Text(), "\r")}:
			case <-stopRead:
				return
			}
		}
		if err := scanner.Err(); err != nil {
			select {
			case lineCh <- scanItem{err: err}:
			case <-stopRead:
			}
		}
	}()

	idleTimer := time.NewTimer(keepaliveInterval)
	defer idleTimer.Stop()

	var scanErr error
	for {
		select {
		case <-ctx.Done():
			return
		case <-idleTimer.C:
			if err := sse.SendComment("keepalive"); err != nil {
				return
			}
			idleTimer.Reset(keepaliveInterval)
		case item, ok := <-lineCh:
			if !ok {
				goto finish
			}
			if item.err != nil {
				scanErr = item.err
				continue
			}
			line := item.line
			if line == "" {
				sent, ok := flushEvent()
				if !ok {
					return
				}
				if sent {
					idleTimer.Reset(keepaliveInterval)
				}
				continue
			}
			if strings.HasPrefix(line, ":") {
				continue
			}
			if strings.HasPrefix(line, "event:") {
				eventName = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
				continue
			}
			if strings.HasPrefix(line, "data:") {
				dataLines = append(dataLines, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
			}
		}
	}

finish:
	if len(dataLines) > 0 {
		_, _ = flushEvent()
	}

	if !terminalSent && ctx.Err() == nil {
		msg := "upstream node stream closed unexpectedly"
		if scanErr != nil {
			if errors.Is(scanErr, bufio.ErrTooLong) {
				msg = "upstream stream event exceeded maximum buffer size"
			} else {
				msg = "upstream stream read failed"
			}
		}
		_ = sse.SendEvent("error", model.APIErrorDetail{
			Code:    model.ErrCodeUpstreamError,
			Message: msg,
		})
	}
}

func classifyDialError(nodeID string, err error) *PreStreamError {
	if errors.Is(err, context.Canceled) {
		return &PreStreamError{
			HTTPStatus: http.StatusServiceUnavailable,
			Code:       model.ErrCodeNodeOffline,
			Message:    fmt.Sprintf("request to node %q was canceled", nodeID),
		}
	}
	return &PreStreamError{
		HTTPStatus: http.StatusServiceUnavailable,
		Code:       model.ErrCodeNodeOffline,
		Message:    fmt.Sprintf("node %q is unreachable", nodeID),
	}
}

func upstreamStatusToError(nodeID string, status int, body io.Reader) *PreStreamError {
	apiErr := decodeUpstreamError(body)
	code := apiErr.Code
	msg := apiErr.Message

	switch status {
	case http.StatusBadRequest:
		if code == "" {
			code = model.ErrCodeInvalidTarget
		}
		if msg == "" {
			msg = "invalid target rejected by node agent"
		}
		return &PreStreamError{HTTPStatus: http.StatusBadRequest, Code: code, Message: msg}
	case http.StatusForbidden:
		if code == "" {
			code = model.ErrCodeTargetNotAllowed
		}
		if msg == "" {
			msg = "target not allowed by node agent"
		}
		return &PreStreamError{HTTPStatus: http.StatusForbidden, Code: code, Message: msg}
	case http.StatusTooManyRequests:
		if code == "" {
			code = model.ErrCodeRateLimited
		}
		if msg == "" {
			msg = fmt.Sprintf("node %q is busy; try again shortly", nodeID)
		}
		return &PreStreamError{HTTPStatus: http.StatusTooManyRequests, Code: code, Message: msg}
	case http.StatusServiceUnavailable:
		if code == "" {
			code = model.ErrCodeNodeOffline
		}
		if msg == "" {
			msg = fmt.Sprintf("node %q BIRD service unavailable", nodeID)
		}
		return &PreStreamError{HTTPStatus: http.StatusServiceUnavailable, Code: code, Message: msg}
	default:
		if code == "" {
			code = model.ErrCodeUpstreamError
		}
		if msg == "" {
			msg = fmt.Sprintf("node %q returned HTTP %d", nodeID, status)
		}
		return &PreStreamError{HTTPStatus: http.StatusBadGateway, Code: code, Message: msg}
	}
}

func decodeUpstreamError(body io.Reader) model.APIErrorDetail {
	var wrapper model.APIErrorResponse
	if err := json.NewDecoder(io.LimitReader(body, 8192)).Decode(&wrapper); err == nil {
		return wrapper.Error
	}
	return model.APIErrorDetail{}
}
