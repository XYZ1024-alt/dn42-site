package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/agent"
	"github.com/XYZ1024-alt/dn42-site/internal/bird"
	"github.com/XYZ1024-alt/dn42-site/internal/model"
	"github.com/XYZ1024-alt/dn42-site/internal/security"
)

func TestExampleConfigsLoadCleanly(t *testing.T) {
	serverCfgPath := filepath.Join("..", "..", "configs", "server.example.yaml")
	prodCfgPath := filepath.Join("..", "..", "configs", "server.production.yaml")
	agentCfgPath := filepath.Join("..", "..", "configs", "agent.example.yaml")

	// Unmodified placeholder CHANGE_ME tokens must be rejected in non-mock mode.
	if _, err := LoadConfig(serverCfgPath, false); err == nil {
		t.Fatalf("expected LoadConfig(%s, false) to reject CHANGE_ME placeholder token", serverCfgPath)
	}
	if _, err := agent.LoadConfig(agentCfgPath); err == nil {
		t.Fatalf("expected agent.LoadConfig(%s) to reject CHANGE_ME placeholder token", agentCfgPath)
	}

	// Mock mode allows loading server example config without replacing agent tokens.
	if _, err := LoadConfig(serverCfgPath, true); err != nil {
		t.Fatalf("LoadConfig(%s, true) error = %v", serverCfgPath, err)
	}

	// With strong env tokens supplied, all example and production configs load cleanly under strict YAML decoding.
	t.Setenv("DN42_NODE_US_SJC_TOKEN", "strong-test-token-us-sjc-01")
	t.Setenv("DN42_NODE_HK_TOKEN", "strong-test-token-hk-000001")
	t.Setenv("DN42_AGENT_TOKEN", "strong-test-agent-token-001")

	cfg, err := LoadConfig(serverCfgPath, false)
	if err != nil {
		t.Fatalf("LoadConfig(%s) error = %v", serverCfgPath, err)
	}
	if cfg.Network.ASN != 4242423367 || cfg.Network.Name != "XYZ1024 DN42" || len(cfg.Nodes) != 2 {
		t.Fatalf("unexpected server example config: %+v", cfg)
	}
	if cfg.Nodes[0].Latitude == nil || *cfg.Nodes[0].Latitude != 37.3382 || cfg.Nodes[0].Longitude == nil || *cfg.Nodes[0].Longitude != -121.8863 {
		t.Fatalf("unexpected us-sjc coordinates: %+v", cfg.Nodes[0])
	}
	if cfg.Nodes[1].Latitude == nil || *cfg.Nodes[1].Latitude != 22.3193 || cfg.Nodes[1].Longitude == nil || *cfg.Nodes[1].Longitude != 114.1694 {
		t.Fatalf("unexpected hk coordinates: %+v", cfg.Nodes[1])
	}

	if _, err := LoadConfig(prodCfgPath, false); err != nil {
		t.Fatalf("LoadConfig(%s) error = %v", prodCfgPath, err)
	}

	aCfg, err := agent.LoadConfig(agentCfgPath)
	if err != nil {
		t.Fatalf("agent.LoadConfig(%s) error = %v", agentCfgPath, err)
	}
	if aCfg.NodeID != "hk" || aCfg.OwnASN != 4242423367 || aCfg.Bird.SocketPath != "/run/bird/bird.ctl" {
		t.Fatalf("unexpected agent example config: %+v", aCfg)
	}
	if aCfg.LG.Xmtr.Bin != "xmtr" || aCfg.LG.Xmtr.CacheDir != "/var/cache/dn42-agent" || aCfg.LG.Xmtr.Protocol != "icmp" || aCfg.LG.Xmtr.MinRounds != 5 || aCfg.LG.Xmtr.MaxRounds != 10 || aCfg.LG.Xmtr.MaxTTL != 20 {
		t.Fatalf("unexpected agent xmtr config: %+v", aCfg.LG.Xmtr)
	}
}

func TestMockServerEndToEnd(t *testing.T) {
	cfg := DefaultConfig()
	cfg.Mock = true
	mockProvider := NewMockNodeProvider()
	mockProvider.stepDelay = 0 // fast deterministic test

	srv, err := New(cfg, Options{Provider: mockProvider})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	h := srv.Handler()

	// 1. /healthz
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /healthz = %d", rec.Code)
	}

	// 2. /api/v1/info includes node latitude/longitude
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/info", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/info = %d %s", rec.Code, rec.Body.String())
	}
	var info model.InfoResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &info); err != nil {
		t.Fatalf("unmarshal info: %v", err)
	}
	if info.Network.Name != "XYZ1024 DN42" || info.Network.ASN != 4242423367 || len(info.Nodes) != 2 {
		t.Errorf("unexpected info payload: %+v", info)
	}
	if info.Nodes[0].Latitude == nil || info.Nodes[1].Longitude == nil {
		t.Errorf("expected node coordinates in /api/v1/info: %+v", info.Nodes)
	}
	if len(info.Network.Contacts) != 1 || info.Network.Contacts[0].Label != "@xyz1024bot" {
		t.Errorf("unexpected contacts: %+v", info.Network.Contacts)
	}

	// 3. /api/v1/status
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/status", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/status = %d %s", rec.Code, rec.Body.String())
	}
	var status model.StatusResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil {
		t.Fatalf("unmarshal status: %v", err)
	}
	if status.Summary.TotalNodes != 2 || status.Summary.OnlineNodes != 2 || len(status.Nodes) != 2 {
		t.Errorf("unexpected status summary: %+v", status.Summary)
	}
	if status.Nodes[0].ID != "us-sjc" || status.Nodes[1].ID != "hk" {
		t.Errorf("unexpected node ordering: %s, %s", status.Nodes[0].ID, status.Nodes[1].ID)
	}
	if status.Nodes[0].CountryCode != "US" || status.Nodes[1].CountryCode != "HK" {
		t.Errorf("unexpected node country codes: %q, %q", status.Nodes[0].CountryCode, status.Nodes[1].CountryCode)
	}

	// 4. POST /api/v1/lg/route with .dn42 domain
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/lg/route", bytes.NewBufferString(`{"nodeId":"us-sjc","target":"wiki.dn42","detail":true}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/v1/lg/route(wiki.dn42) = %d %s", rec.Code, rec.Body.String())
	}
	var routeResp model.LGRouteResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &routeResp); err != nil {
		t.Fatalf("unmarshal routeResp: %v", err)
	}
	if routeResp.ResolvedIP != "172.20.0.53" || routeResp.Family != model.FamilyIPv4 || len(routeResp.Routes) == 0 {
		t.Errorf("unexpected routeResp: %+v", routeResp)
	}

	// 5. Public IP rejection returns HTTP 403 + TARGET_NOT_ALLOWED.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/lg/route", bytes.NewBufferString(`{"nodeId":"us-sjc","target":"8.8.8.8","detail":true}`)))
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), model.ErrCodeTargetNotAllowed) {
		t.Errorf("POST /api/v1/lg/route(8.8.8.8) = %d %s, want 403 TARGET_NOT_ALLOWED", rec.Code, rec.Body.String())
	}

	// 6. Removed traceroute tool returns HTTP 400 + INVALID_TARGET.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/lg/stream?nodeId=us-sjc&tool=traceroute&target=172.20.0.53", nil))
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), model.ErrCodeInvalidTarget) {
		t.Errorf("GET /api/v1/lg/stream(traceroute) = %d %s, want 400 INVALID_TARGET", rec.Code, rec.Body.String())
	}

	// 7. GET /api/v1/lg/stream rejects public IP before starting SSE.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/lg/stream?nodeId=hk&tool=mtr&target=8.8.8.8", nil))
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), model.ErrCodeTargetNotAllowed) {
		t.Errorf("GET /api/v1/lg/stream(8.8.8.8) = %d %s, want 403 TARGET_NOT_ALLOWED", rec.Code, rec.Body.String())
	}

	// 8. GET /api/v1/lg/stream with tool=mtr on us-sjc emits meta -> progress -> line -> mtr (with geo & origin) -> done.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/lg/stream?nodeId=us-sjc&tool=mtr&target=172.20.0.53", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/lg/stream?nodeId=us-sjc&tool=mtr = %d %s", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		t.Errorf("Content-Type = %q, want text/event-stream", ct)
	}
	usBody := rec.Body.String()
	for _, want := range []string{"event: meta\n", "event: progress\n", `"phase":"resolve"`, `"phase":"trace"`, `"phase":"lookup"`, `"phase":"result"`, "event: line\n", "event: mtr\n", `"label":24001`, `"hosts":[]`, "event: done\n"} {
		if !strings.Contains(usBody, want) {
			t.Errorf("us-sjc MTR stream body missing %q:\n%s", want, usBody)
		}
	}
	if strings.Contains(usBody, ":null") {
		t.Errorf("us-sjc MTR stream body must not contain null arrays:\n%s", usBody)
	}
	var usMTR model.LGStreamMTR
	if err := json.Unmarshal([]byte(extractSSEEventData(t, usBody, "mtr")), &usMTR); err != nil {
		t.Fatalf("unmarshal us-sjc mtr: %v", err)
	}
	if usMTR.Origin == nil || usMTR.Origin.City != "San Jose" || len(usMTR.Hops) != 5 {
		t.Errorf("unexpected us-sjc MTR origin/hops: %+v", usMTR)
	}
	if usMTR.Hops[1].Hosts[0].Geo == nil || usMTR.Hops[1].Hosts[0].Geo.City != "Los Angeles" || usMTR.Hops[1].Hosts[0].ASNOrg != "Kioubit Network" {
		t.Errorf("unexpected us-sjc hop 2 geo/org: %+v", usMTR.Hops[1].Hosts[0])
	}
	if len(usMTR.Hops[3].Hosts) != 0 {
		t.Errorf("expected silent hop 4 on us-sjc, got %+v", usMTR.Hops[3])
	}

	// 9. GET /api/v1/lg/stream with tool=mtr on hk (IPv6) includes unlocated hop 4 (geo == nil) for dashed skip-hop rendering.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/lg/stream?nodeId=hk&tool=mtr&target=fd42:d42:d42:54::1", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/lg/stream?nodeId=hk&tool=mtr = %d %s", rec.Code, rec.Body.String())
	}
	var hkMTR model.LGStreamMTR
	if err := json.Unmarshal([]byte(extractSSEEventData(t, rec.Body.String(), "mtr")), &hkMTR); err != nil {
		t.Fatalf("unmarshal hk mtr: %v", err)
	}
	if hkMTR.NodeID != "hk" || hkMTR.Family != model.FamilyIPv6 || hkMTR.Origin == nil || hkMTR.Origin.City != "Hong Kong" || len(hkMTR.Hops) != 5 {
		t.Errorf("unexpected hk MTR payload: %+v", hkMTR)
	}
	if hkMTR.Hops[3].Hosts[0].Geo != nil || hkMTR.Hops[3].Hosts[0].ASN == nil {
		t.Errorf("expected hk hop 4 to have ASN without Geo, got %+v", hkMTR.Hops[3].Hosts[0])
	}

	// 10. SPA fallback & API 404 separation.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/peering", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Header().Get("Content-Type"), "text/html") {
		t.Errorf("SPA fallback /peering = %d %q", rec.Code, rec.Header().Get("Content-Type"))
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/does-not-exist", nil))
	if rec.Code != http.StatusNotFound || !strings.Contains(rec.Header().Get("Content-Type"), "application/json") {
		t.Errorf("unknown API path = %d %q", rec.Code, rec.Header().Get("Content-Type"))
	}
}

func extractSSEEventData(t *testing.T, body, targetEvent string) string {
	t.Helper()
	blocks := strings.Split(body, "\n\n")
	for _, block := range blocks {
		var ev, data string
		for _, line := range strings.Split(block, "\n") {
			if strings.HasPrefix(line, "event:") {
				ev = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
			} else if strings.HasPrefix(line, "data:") {
				data = strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			}
		}
		if ev == targetEvent {
			return data
		}
	}
	t.Fatalf("SSE event %q not found in body:\n%s", targetEvent, body)
	return ""
}

type testBirdClient struct {
	calls *atomic.Int32
}

func (b testBirdClient) ShowStatus(_ context.Context) (bird.StatusInfo, error) {
	b.calls.Add(1)
	time.Sleep(30 * time.Millisecond)
	return bird.StatusInfo{
		BirdVersion:   "2.18",
		RouterID:      "172.20.17.67",
		UptimeSeconds: 3600,
		LastReconfig:  "2026-12-10T01:00:00Z",
	}, nil
}

func (b testBirdClient) ShowProtocolsAll(_ context.Context, _ uint32, _ map[string]string) (bird.ProtocolsInfo, error) {
	return bird.ProtocolsInfo{
		EbgpPeers: []model.EbgpPeer{
			{Name: "dn42_test", ASN: 4242429999, State: model.PeerStateEstablished, IPv4Imported: 1400, IPv4Exported: 1},
		},
		IbgpPeers: []model.IbgpPeer{},
		ROAV4:     4800,
		ROAV6:     4400,
	}, nil
}

func (b testBirdClient) ShowRouteCount(_ context.Context, table string) (int, error) {
	if table == "master4" {
		return 1400, nil
	}
	return 1200, nil
}

func (b testBirdClient) ShowRouteFor(_ context.Context, _, target string) ([]model.RouteEntry, string, error) {
	return []model.RouteEntry{
		{
			Prefix:           target + "/32",
			Protocol:         "dn42_test",
			Primary:          true,
			Preference:       100,
			ASPath:           []uint32{4242429999},
			Communities:      []string{},
			LargeCommunities: []string{},
		},
	}, "Table master4:\n" + target + "/32 unicast [dn42_test] * (100)", nil
}

type testRunner struct{}

func (testRunner) Run(_ context.Context, tool, targetIP, family string, cb agent.StreamCallbacks) (agent.RunResult, error) {
	if tool == model.ToolMTR {
		if cb.OnProgress != nil {
			_ = cb.OnProgress(model.LGStreamProgress{
				Phase:       "trace",
				Step:        2,
				TotalSteps:  4,
				Detail:      "Trace: 0/1 done, 1 tracing",
				ElapsedMs:   400,
				TimeLimitMs: 15000,
			})
		}
		if cb.OnLine != nil {
			_ = cb.OnLine("[2/4] Trace: 0/1 done, 1 tracing")
		}
		avg := 2.1
		asn := uint32(4242422333)
		return agent.RunResult{
			ExitCode: 0,
			MTR: &model.LGStreamMTR{
				Target:     targetIP,
				ResolvedIP: targetIP,
				Family:     family,
				Protocol:   "icmp",
				DurationMs: 1200,
				Rounds:     5,
				Reached:    true,
				Hops: []model.LGStreamMTRHop{
					{
						TTL:     1,
						Sent:    5,
						Recv:    5,
						LossPct: 0,
						AvgMs:   &avg,
						Hosts: []model.LGStreamMTRHost{
							{
								IP:      targetIP,
								ASN:     &asn,
								ASNOrg:  "Moe233 Network",
								Replies: 5,
								BestMs:  &avg,
								MPLS:    []model.MTRMPLSLabel{},
								Geo: &model.GeoPoint{
									City:        "Tokyo",
									Country:     "Japan",
									CountryCode: "JP",
									Latitude:    35.6762,
									Longitude:   139.6503,
								},
							},
						},
					},
				},
			},
		}, nil
	}
	if cb.OnLine != nil {
		_ = cb.OnLine("PING " + targetIP)
		_ = cb.OnLine("64 bytes from " + targetIP + ": icmp_seq=1 time=2.1 ms")
	}
	return agent.RunResult{ExitCode: 0}, nil
}

func TestServerToAgentIntegrationAndCaching(t *testing.T) {
	var statusCalls atomic.Int32

	agentCfg := agent.DefaultConfig()
	agentCfg.NodeID = "" // intentionally blank so we verify server injects nodeId & origin on SSE events
	agentCfg.AuthToken = "integration-token"
	agentHTTP := httptest.NewServer(agent.NewServer(agentCfg, testBirdClient{calls: &statusCalls}, testRunner{}, nil).Handler())
	defer agentHTTP.Close()

	cfg := DefaultConfig()
	cfg.Mock = false
	cfg.Cache.StatusTTL = "10s"
	cfg.Cache.NodeTimeout = "500ms"
	cfg.Nodes = []NodeConfig{
		{
			ID:          "hk",
			Name:        "HK · Hong Kong",
			Region:      "Hong Kong",
			CountryCode: "HK",
			Latitude:    floatPtr(22.3193),
			Longitude:   floatPtr(114.1694),
			Role:        "edge",
			AgentURL:    agentHTTP.URL,
			AgentToken:  "integration-token",
		},
		{
			ID:         "us-sjc",
			Name:       "US · San Jose",
			Region:     "San Jose, US",
			Role:       "primary",
			AgentURL:   "http://127.0.0.1:1", // unreachable -> graceful degradation to offline
			AgentToken: "unused-node-test-token",
		},
	}

	srv, err := New(cfg, Options{Resolver: NewMockDN42Resolver()})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	h := srv.Handler()

	// Fire 6 concurrent /api/v1/status requests and verify singleflight deduplication + TTL cache.
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/status", nil))
			if rec.Code != http.StatusOK {
				t.Errorf("concurrent GET /api/v1/status = %d", rec.Code)
			}
		}()
	}
	wg.Wait()

	// Another sequential request should hit the 10s TTL cache.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/status", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("cached GET /api/v1/status = %d", rec.Code)
	}
	if got := statusCalls.Load(); got != 1 {
		t.Errorf("upstream agent ShowStatus called %d times, want 1 (singleflight + TTL cache)", got)
	}

	var status model.StatusResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil {
		t.Fatalf("unmarshal status: %v", err)
	}
	if status.Summary.TotalNodes != 2 || status.Summary.OnlineNodes != 1 {
		t.Errorf("unexpected summary with 1 offline node: %+v", status.Summary)
	}
	if status.Nodes[0].Status != model.NodeStatusOnline || status.Nodes[1].Status != model.NodeStatusOffline {
		t.Errorf("unexpected node statuses: %s, %s", status.Nodes[0].Status, status.Nodes[1].Status)
	}

	// Proxy ping SSE stream through HTTPNodeProvider -> real agent httptest server.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/lg/stream?nodeId=hk&tool=ping&target=wiki.dn42", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("proxied ping stream = %d %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	for _, want := range []string{
		"event: meta\n",
		`"nodeId":"hk"`,
		`"target":"wiki.dn42"`,
		`"resolvedIp":"172.20.0.53"`,
		"event: line\n",
		"64 bytes from 172.20.0.53",
		"event: done\n",
	} {
		if !strings.Contains(body, want) {
			t.Errorf("proxied ping SSE body missing %q:\n%s", want, body)
		}
	}

	// Proxy MTR SSE stream and verify progress forwarding + nodeId/origin/target injection into event: mtr.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/lg/stream?nodeId=hk&tool=mtr&target=wiki.dn42", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("proxied mtr stream = %d %s", rec.Code, rec.Body.String())
	}
	mtrBody := rec.Body.String()
	if !strings.Contains(mtrBody, "event: progress\n") || !strings.Contains(mtrBody, `"phase":"trace"`) {
		t.Errorf("proxied MTR stream did not forward progress event:\n%s", mtrBody)
	}
	mtrJSON := extractSSEEventData(t, mtrBody, "mtr")
	var proxiedMTR model.LGStreamMTR
	if err := json.Unmarshal([]byte(mtrJSON), &proxiedMTR); err != nil {
		t.Fatalf("unmarshal proxied mtr: %v", err)
	}
	if proxiedMTR.NodeID != "hk" || proxiedMTR.Target != "wiki.dn42" || proxiedMTR.ResolvedIP != "172.20.0.53" || len(proxiedMTR.Hops) != 1 {
		t.Errorf("unexpected proxied MTR payload: %+v", proxiedMTR)
	}
	if proxiedMTR.Origin == nil || proxiedMTR.Origin.City != "Hong Kong" || proxiedMTR.Origin.Latitude != 22.3193 || proxiedMTR.Origin.Longitude != 114.1694 {
		t.Errorf("expected server to inject hk origin GeoPoint, got: %+v", proxiedMTR.Origin)
	}

	// Offline node returns HTTP 503 NODE_OFFLINE before starting SSE.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/lg/stream?nodeId=us-sjc&tool=mtr&target=172.20.0.53", nil))
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), model.ErrCodeNodeOffline) {
		t.Errorf("offline node stream = %d %s, want 503 NODE_OFFLINE", rec.Code, rec.Body.String())
	}
}

func TestServerConfig_StrictYAMLValidationAndOriginGeo(t *testing.T) {
	tmp := t.TempDir()

	// 1. Unknown YAML field must be rejected.
	unknownPath := filepath.Join(tmp, "unknown.yaml")
	if err := os.WriteFile(unknownPath, []byte("mock: true\nunknown_setting: 123\nnodes:\n  - id: hk\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadConfig(unknownPath, false); err == nil {
		t.Fatalf("expected error for unknown YAML field")
	}

	// 2. Comment-only / empty file must not fail with YAML EOF error (fails only on empty nodes validation).
	emptyPath := filepath.Join(tmp, "empty.yaml")
	if err := os.WriteFile(emptyPath, []byte("# comments only\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadConfig(emptyPath, true); err == nil || !strings.Contains(err.Error(), "at least one node") {
		t.Fatalf("LoadConfig(empty) error = %v, want nodes validation error (not EOF)", err)
	}

	// 3. Non-mock mode rejects short or CHANGE_ME tokens; mock mode permits missing tokens.
	cfg := DefaultConfig()
	cfg.Mock = false
	cfg.Nodes = []NodeConfig{{ID: "hk", AgentURL: "http://127.0.0.1:9367", AgentToken: "short-token"}}
	if err := cfg.Validate(); err == nil {
		t.Errorf("expected Validate() to reject short agent_token")
	}
	cfg.Nodes[0].AgentToken = "prefix_change_me_suffix_0001"
	if err := cfg.Validate(); err == nil {
		t.Errorf("expected Validate() to reject CHANGE_ME agent_token")
	}
	cfg.Nodes[0].AgentToken = "valid-strong-token-012345"
	if err := cfg.Validate(); err != nil {
		t.Errorf("Validate() unexpected error for valid token: %v", err)
	}

	// 4. OriginGeo uses shared geo.CountryName for 70+ countries (not just 7 hardcoded codes).
	chNode := NodeConfig{
		Region:      "Zurich, CH",
		CountryCode: "CH",
		Latitude:    floatPtr(47.3769),
		Longitude:   floatPtr(8.5417),
	}
	origin := chNode.OriginGeo()
	if origin == nil || origin.City != "Zurich" || origin.Country != "Switzerland" || origin.CountryCode != "CH" {
		t.Errorf("OriginGeo(CH) = %+v, want Zurich / Switzerland", origin)
	}
}

type blockingStatusProvider struct {
	calls   atomic.Int32
	started chan struct{}
	release chan struct{}
}

func (p *blockingStatusProvider) FetchStatus(_ context.Context, node NodeConfig) (model.AgentStatusResponse, int64, error) {
	n := p.calls.Add(1)
	if p.started != nil && n == 1 {
		close(p.started)
	}
	if p.release != nil && n == 1 {
		<-p.release
	}
	return model.AgentStatusResponse{
		BirdVersion: "2.18",
		RouterID:    node.ID,
		Routes:      model.RouteCounts{IPv4: int(n) * 100, IPv6: int(n) * 50},
		EbgpPeers:   []model.EbgpPeer{},
		IbgpPeers:   []model.IbgpPeer{},
	}, 5, nil
}

func (p *blockingStatusProvider) QueryRoute(context.Context, NodeConfig, string, string, bool) (model.AgentRouteResponse, *PreStreamError) {
	return model.AgentRouteResponse{}, nil
}

func (p *blockingStatusProvider) StreamLG(context.Context, NodeConfig, string, security.ResolvedTarget, http.ResponseWriter) *PreStreamError {
	return nil
}

func TestStatusAggregator_RefreshCooldownAndInitiatorCancel(t *testing.T) {
	nodes := []NodeConfig{{ID: "hk", Name: "HK"}}

	// 1. Verify ?refresh=1 cooldown prevents cache stampede within 3s and refreshes after >= 3s.
	var clockMu sync.Mutex
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	provider := &blockingStatusProvider{}
	agg := NewStatusAggregator(nodes, provider, 10*time.Second, time.Second, nil)
	agg.nowFn = func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return now
	}

	res1, err := agg.Get(context.Background(), false)
	if err != nil {
		t.Fatalf("initial Get() error = %v", err)
	}
	if provider.calls.Load() != 1 || res1.Summary.TotalIPv4Routes != 100 {
		t.Fatalf("unexpected initial fetch: calls=%d routes=%d", provider.calls.Load(), res1.Summary.TotalIPv4Routes)
	}

	// Within 3s cooldown, forceRefresh=true must return cached result without re-polling.
	clockMu.Lock()
	now = now.Add(2 * time.Second)
	clockMu.Unlock()
	res2, err := agg.Get(context.Background(), true)
	if err != nil {
		t.Fatalf("cooldown Get(forceRefresh=true) error = %v", err)
	}
	if provider.calls.Load() != 1 || res2.Summary.TotalIPv4Routes != 100 {
		t.Fatalf("expected cooldown hit without re-polling: calls=%d routes=%d", provider.calls.Load(), res2.Summary.TotalIPv4Routes)
	}

	// Once elapsed >= 3s, forceRefresh=true triggers a fresh collection.
	clockMu.Lock()
	now = now.Add(2 * time.Second) // t+4s
	clockMu.Unlock()
	res3, err := agg.Get(context.Background(), true)
	if err != nil {
		t.Fatalf("post-cooldown Get(forceRefresh=true) error = %v", err)
	}
	if provider.calls.Load() != 2 || res3.Summary.TotalIPv4Routes != 200 {
		t.Fatalf("expected refresh after cooldown: calls=%d routes=%d", provider.calls.Load(), res3.Summary.TotalIPv4Routes)
	}

	// 2. Verify initiator cancellation unblocks immediately while shared waiter still receives result.
	blockProv := &blockingStatusProvider{
		started: make(chan struct{}),
		release: make(chan struct{}),
	}
	agg2 := NewStatusAggregator(nodes, blockProv, 10*time.Second, 2*time.Second, nil)

	ctxInitiator, cancelInitiator := context.WithCancel(context.Background())
	initErrCh := make(chan error, 1)
	go func() {
		_, err := agg2.Get(ctxInitiator, false)
		initErrCh <- err
	}()

	<-blockProv.started

	waiterResCh := make(chan model.StatusResponse, 1)
	waiterErrCh := make(chan error, 1)
	go func() {
		res, err := agg2.Get(context.Background(), false)
		if err != nil {
			waiterErrCh <- err
			return
		}
		waiterResCh <- res
	}()

	// Give waiter a moment to join inflight, then cancel initiator.
	time.Sleep(20 * time.Millisecond)
	cancelInitiator()

	select {
	case err := <-initErrCh:
		if err != context.Canceled {
			t.Fatalf("initiator err = %v, want context.Canceled", err)
		}
	case <-time.After(time.Second):
		t.Fatalf("initiator did not return promptly after context cancellation")
	}

	close(blockProv.release)

	select {
	case err := <-waiterErrCh:
		t.Fatalf("waiter returned error: %v", err)
	case res := <-waiterResCh:
		if res.Summary.TotalIPv4Routes != 100 {
			t.Errorf("waiter got unexpected routes: %d", res.Summary.TotalIPv4Routes)
		}
	case <-time.After(time.Second):
		t.Fatalf("waiter did not receive completed aggregation result")
	}
}

func TestServer_InfoETagAndRateLimitRetryAfter(t *testing.T) {
	cfg := DefaultConfig()
	cfg.Mock = true
	cfg.RateLimit.RequestsPerMinute = 30 // 2s per token
	cfg.RateLimit.Burst = 1

	mockProvider := NewMockNodeProvider()
	mockProvider.stepDelay = 0
	srv, err := New(cfg, Options{Provider: mockProvider})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	h := srv.Handler()

	// 1. /api/v1/info sets Cache-Control: public, max-age=60, ETag, and supports 304 Not Modified.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/info", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/info = %d", rec.Code)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "public, max-age=60" {
		t.Errorf("Cache-Control = %q, want public, max-age=60", cc)
	}
	etag := rec.Header().Get("ETag")
	if etag == "" {
		t.Fatalf("expected non-empty ETag on /api/v1/info")
	}

	req304 := httptest.NewRequest(http.MethodGet, "/api/v1/info", nil)
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	h.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified || rec304.Body.Len() != 0 {
		t.Errorf("GET /api/v1/info with If-None-Match = %d body=%d, want 304 empty", rec304.Code, rec304.Body.Len())
	}

	// 2. IPv6 /64 shared bucket + Retry-After header on HTTP 429.
	req1 := httptest.NewRequest(http.MethodPost, "/api/v1/lg/route", strings.NewReader(`{"nodeId":"us-sjc","target":"172.20.0.53","detail":true}`))
	req1.RemoteAddr = "127.0.0.1:40000"
	req1.Header.Set("X-Forwarded-For", "2001:db8:42:1::1")
	rec1 := httptest.NewRecorder()
	h.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("1st IPv6 LG route = %d %s", rec1.Code, rec1.Body.String())
	}

	req2 := httptest.NewRequest(http.MethodPost, "/api/v1/lg/route", strings.NewReader(`{"nodeId":"us-sjc","target":"172.20.0.53","detail":true}`))
	req2.RemoteAddr = "127.0.0.1:40001"
	req2.Header.Set("X-Forwarded-For", "2001:db8:42:1::9999")
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusTooManyRequests {
		t.Fatalf("2nd IPv6 /64 LG route = %d, want 429", rec2.Code)
	}
	ra := rec2.Header().Get("Retry-After")
	raSecs, err := strconv.Atoi(ra)
	if err != nil || raSecs < 1 {
		t.Errorf("Retry-After = %q, want integer >= 1", ra)
	}
}

func TestProxySSEStream_LargeLineAndKeepalive(t *testing.T) {
	if maxSSEScannerBytes != 4*1024*1024+64*1024 {
		t.Fatalf("maxSSEScannerBytes = %d, want %d", maxSSEScannerBytes, 4*1024*1024+64*1024)
	}

	pr, pw := io.Pipe()
	rec := httptest.NewRecorder()
	sse, err := model.NewSSEWriter(rec)
	if err != nil {
		t.Fatalf("NewSSEWriter() error = %v", err)
	}

	// Build a >300KB single-line SSE data payload (exceeding the legacy 256KB scanner cap).
	largeText := strings.Repeat("A", 320*1024)
	largePayload, err := json.Marshal(model.LGStreamLine{Seq: 1, Text: largeText})
	if err != nil {
		t.Fatal(err)
	}

	go func() {
		defer func() { _ = pw.Close() }()
		// Stay idle long enough to trigger at least one keepalive heartbeat.
		time.Sleep(110 * time.Millisecond)
		_, _ = pw.Write([]byte("event: line\ndata: "))
		_, _ = pw.Write(largePayload)
		_, _ = pw.Write([]byte("\n\n"))
		_, _ = pw.Write([]byte("event: done\ndata: {\"exitCode\":0,\"durationMs\":120}\n\n"))
	}()

	proxySSEStream(
		context.Background(),
		pr,
		sse,
		NodeConfig{ID: "hk"},
		security.ResolvedTarget{Original: "172.20.0.53", ResolvedIP: "172.20.0.53", Family: model.FamilyIPv4},
		35*time.Millisecond,
	)

	body := rec.Body.String()
	if !strings.Contains(body, ": keepalive\n\n") {
		t.Errorf("expected keepalive comment during idle period, body len=%d", len(body))
	}
	if !strings.Contains(body, largeText) {
		t.Errorf("expected >300KB SSE payload to be forwarded intact")
	}
	if !strings.Contains(body, "event: done\n") {
		t.Errorf("expected terminal done event in proxied SSE stream")
	}
}
