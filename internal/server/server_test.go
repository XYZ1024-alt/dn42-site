package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/agent"
	"github.com/XYZ1024-alt/dn42-site/internal/bird"
	"github.com/XYZ1024-alt/dn42-site/internal/model"
)

func TestExampleConfigsLoadCleanly(t *testing.T) {
	serverCfgPath := filepath.Join("..", "..", "configs", "server.example.yaml")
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

	agentCfgPath := filepath.Join("..", "..", "configs", "agent.example.yaml")
	aCfg, err := agent.LoadConfig(agentCfgPath)
	if err != nil {
		t.Fatalf("agent.LoadConfig(%s) error = %v", agentCfgPath, err)
	}
	if aCfg.OwnASN != 4242423367 || aCfg.Bird.SocketPath != "/run/bird/bird.ctl" {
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
			AgentToken: "unused-token",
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
