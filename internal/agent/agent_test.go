package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	ipdb "github.com/bird-chinese-community/DN42-IPDB-SDK/go"

	"github.com/XYZ1024-alt/dn42-site/internal/bird"
	"github.com/XYZ1024-alt/dn42-site/internal/model"
)

type fakeBirdClient struct {
	status    bird.StatusInfo
	protocols bird.ProtocolsInfo
	counts    map[string]int
	routes    []model.RouteEntry
	raw       string
}

func (f *fakeBirdClient) ShowStatus(_ context.Context) (bird.StatusInfo, error) {
	return f.status, nil
}

func (f *fakeBirdClient) ShowProtocolsAll(_ context.Context, _ uint32, _ map[string]string) (bird.ProtocolsInfo, error) {
	return f.protocols, nil
}

func (f *fakeBirdClient) ShowRouteCount(_ context.Context, table string) (int, error) {
	return f.counts[table], nil
}

func (f *fakeBirdClient) ShowRouteFor(_ context.Context, _, _ string) ([]model.RouteEntry, string, error) {
	return f.routes, f.raw, nil
}

type fakeRunner struct {
	lines    []string
	progress []model.LGStreamProgress
	result   RunResult
	err      error
	lastTool string
	lastIP   string
	lastFam  string
}

func (f *fakeRunner) Run(_ context.Context, tool, targetIP, family string, cb StreamCallbacks) (RunResult, error) {
	f.lastTool = tool
	f.lastIP = targetIP
	f.lastFam = family
	for _, p := range f.progress {
		if cb.OnProgress != nil {
			if err := cb.OnProgress(p); err != nil {
				return RunResult{ExitCode: -1}, err
			}
		}
	}
	for _, line := range f.lines {
		if cb.OnLine != nil {
			if err := cb.OnLine(line); err != nil {
				return RunResult{ExitCode: -1}, err
			}
		}
	}
	return f.result, f.err
}

func TestAgentAuthAndEndpoints(t *testing.T) {
	cfg := DefaultConfig()
	cfg.NodeID = "hk"
	cfg.AuthToken = "super-secret-token"

	fb := &fakeBirdClient{
		status: bird.StatusInfo{
			BirdVersion:   "2.18",
			RouterID:      "172.20.17.67",
			UptimeSeconds: 7200,
			LastReconfig:  "2026-12-10T01:00:00Z",
		},
		protocols: bird.ProtocolsInfo{
			EbgpPeers: []model.EbgpPeer{
				{Name: "dn42_apac", ASN: 4242421818, State: model.PeerStateEstablished, IPv4Imported: 1300, IPv4Exported: 1},
			},
			IbgpPeers: []model.IbgpPeer{
				{Name: "ibgp_us_sjc", PeerNodeID: "us-sjc", State: model.PeerStateEstablished},
			},
		},
		counts: map[string]int{
			"master4": 1410,
			"master6": 1200,
			"roa_v4":  4810,
			"roa_v6":  4380,
		},
		routes: []model.RouteEntry{
			{
				Prefix:           "172.20.0.0/24",
				Protocol:         "dn42_apac",
				Primary:          true,
				Preference:       100,
				ASPath:           []uint32{4242421818},
				Communities:      []string{"(64511, 21)"},
				LargeCommunities: []string{},
			},
		},
		raw: "Table master4:\n172.20.0.0/24 unicast [dn42_apac] * (100)",
	}
	runner := &fakeRunner{
		lines:  []string{"PING 172.20.0.53 (172.20.0.53) 56(84) bytes of data.", "64 bytes from 172.20.0.53: icmp_seq=1 ttl=60 time=10.1 ms"},
		result: RunResult{ExitCode: 0},
	}

	h := NewServer(cfg, fb, runner, nil).Handler()

	// 1. /healthz needs no auth.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"status":"ok"`) {
		t.Fatalf("GET /healthz = %d %s", rec.Code, rec.Body.String())
	}

	// 2. /agent/v1/status rejects missing or wrong token.
	for _, auth := range []string{"", "Bearer wrong", "Basic abc"} {
		rec = httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/agent/v1/status", nil)
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("GET /agent/v1/status with auth=%q returned %d, want 401", auth, rec.Code)
		}
	}

	// 3. /agent/v1/status succeeds with valid Bearer token and falls back to roa tables.
	rec = httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/agent/v1/status", nil)
	req.Header.Set("Authorization", "Bearer super-secret-token")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /agent/v1/status = %d %s", rec.Code, rec.Body.String())
	}
	var st model.AgentStatusResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil {
		t.Fatalf("unmarshal status: %v", err)
	}
	if st.BirdVersion != "2.18" || st.Routes.IPv4 != 1410 || st.ROA.V4Count != 4810 || st.ROA.V6Count != 4380 {
		t.Errorf("unexpected agent status: %+v", st)
	}

	// 4. POST /agent/v1/lg/route rejects non-DN42 IP even with valid token.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/agent/v1/lg/route", bytes.NewBufferString(`{"target":"8.8.8.8","family":"ipv4","detail":true}`))
	req.Header.Set("Authorization", "Bearer super-secret-token")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Errorf("POST /agent/v1/lg/route(8.8.8.8) = %d, want 403", rec.Code)
	}

	// 5. POST /agent/v1/lg/route succeeds for valid DN42 IP.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/agent/v1/lg/route", bytes.NewBufferString(`{"target":"172.20.0.53","family":"ipv4","detail":true}`))
	req.Header.Set("Authorization", "Bearer super-secret-token")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /agent/v1/lg/route(172.20.0.53) = %d %s", rec.Code, rec.Body.String())
	}

	// 6. GET /agent/v1/lg/stream rejects removed tool=traceroute with 400 INVALID_TARGET.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/agent/v1/lg/stream?tool=traceroute&target=172.20.0.53&family=ipv4", nil)
	req.Header.Set("Authorization", "Bearer super-secret-token")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), model.ErrCodeInvalidTarget) {
		t.Errorf("GET /agent/v1/lg/stream?tool=traceroute = %d %s, want 400 INVALID_TARGET", rec.Code, rec.Body.String())
	}

	// 7. GET /agent/v1/lg/stream rejects public IP and hostnames on agent side.
	for _, bad := range []string{"8.8.8.8", "wiki.dn42", "172.20.17.64/27", "-4"} {
		rec = httptest.NewRecorder()
		req = httptest.NewRequest(http.MethodGet, "/agent/v1/lg/stream?tool=ping&target="+bad, nil)
		req.Header.Set("Authorization", "Bearer super-secret-token")
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest && rec.Code != http.StatusForbidden {
			t.Errorf("GET /agent/v1/lg/stream?target=%s = %d, want 400 or 403", bad, rec.Code)
		}
	}

	// 8. GET /agent/v1/lg/stream streams meta, line, done for ping.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/agent/v1/lg/stream?tool=ping&target=172.20.0.53&family=ipv4", nil)
	req.Header.Set("Authorization", "Bearer super-secret-token")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /agent/v1/lg/stream = %d %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	for _, want := range []string{"event: meta\n", "event: line\n", "event: done\n", `"seq":2`, `"exitCode":0`} {
		if !strings.Contains(body, want) {
			t.Errorf("SSE output missing %q:\n%s", want, body)
		}
	}
	if runner.lastTool != model.ToolPing || runner.lastIP != "172.20.0.53" || runner.lastFam != "ipv4" {
		t.Errorf("runner received unexpected args: %+v", runner)
	}

	// 9. GET /agent/v1/lg/stream streams meta, progress, line, mtr, done for mtr.
	avg := 1.3
	asn := uint32(4242422333)
	host := "lv.moe233.dn42"
	runner.progress = []model.LGStreamProgress{
		{Phase: "resolve", Step: 1, TotalSteps: 4, Detail: "Resolve: 172.20.0.53", ElapsedMs: 50, TimeLimitMs: 15000},
		{Phase: "trace", Step: 2, TotalSteps: 4, Detail: "Trace: 0/1 done, 1 tracing", ElapsedMs: 420, TimeLimitMs: 15000},
	}
	runner.lines = []string{"[2/4] Trace: 0/1 done, 1 tracing"}
	runner.result = RunResult{
		ExitCode: 0,
		MTR: &model.LGStreamMTR{
			Target:     "172.20.0.53",
			ResolvedIP: "172.20.0.53",
			Family:     model.FamilyIPv4,
			Protocol:   "icmp",
			DurationMs: 2200,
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
							IP:       "172.23.69.161",
							Hostname: &host,
							ASN:      &asn,
							ASNOrg:   "Moe233 Network",
							Replies:  5,
							BestMs:   &avg,
							MPLS:     []model.MTRMPLSLabel{{Label: 24001, TC: 0, Bottom: true, TTL: 1}},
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
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/agent/v1/lg/stream?tool=mtr&target=172.20.0.53&family=ipv4", nil)
	req.Header.Set("Authorization", "Bearer super-secret-token")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /agent/v1/lg/stream?tool=mtr = %d %s", rec.Code, rec.Body.String())
	}
	mtrBody := rec.Body.String()
	for _, want := range []string{"event: meta\n", "event: progress\n", `"phase":"trace"`, "event: line\n", "event: mtr\n", `"nodeId":"hk"`, `"asnOrg":"Moe233 Network"`, `"label":24001`, "event: done\n"} {
		if !strings.Contains(mtrBody, want) {
			t.Errorf("MTR SSE output missing %q:\n%s", want, mtrBody)
		}
	}

	// 10. Runner failure emits SSE error event with UPSTREAM_ERROR.
	runner.progress = nil
	runner.err = errors.New("xmtr binary not found")
	runner.result = RunResult{ExitCode: -1}
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/agent/v1/lg/stream?tool=mtr&target=172.20.0.53&family=ipv4", nil)
	req.Header.Set("Authorization", "Bearer super-secret-token")
	h.ServeHTTP(rec, req)
	if !strings.Contains(rec.Body.String(), "event: error\n") || !strings.Contains(rec.Body.String(), model.ErrCodeUpstreamError) {
		t.Errorf("expected SSE error event on runner failure, got:\n%s", rec.Body.String())
	}
}

func TestBuildPingAndXmtrArgsAndEnv(t *testing.T) {
	pingArgs, err := BuildPingArgs("172.20.0.53", model.FamilyIPv4)
	if err != nil {
		t.Fatalf("BuildPingArgs error = %v", err)
	}
	wantPing := []string{"-4", "-c", "4", "-W", "2", "-n", "--", "172.20.0.53"}
	if strings.Join(pingArgs, " ") != strings.Join(wantPing, " ") {
		t.Errorf("ping args = %v, want %v", pingArgs, wantPing)
	}

	cfg := DefaultConfig().LG.Xmtr
	argsV4, err := BuildXmtrArgs(cfg, "172.20.0.53", model.FamilyIPv4)
	if err != nil {
		t.Fatalf("BuildXmtrArgs(v4) error = %v", err)
	}
	wantV4 := []string{
		"--mode", "dn42", "--no-upload", "--json", "--progress", "plain",
		"-p", "icmp", "-4", "--min-rounds", "5", "-c", "10", "-i", "500ms", "-t", "15s", "-m", "20",
		"--", "172.20.0.53",
	}
	if strings.Join(argsV4, " ") != strings.Join(wantV4, " ") {
		t.Errorf("xmtr v4 args = %v, want %v", argsV4, wantV4)
	}

	cfg.DN42DB = "/var/lib/dn42-ipdb"
	argsV6, err := BuildXmtrArgs(cfg, "fd42:d42:d42:54::1", model.FamilyIPv6)
	if err != nil {
		t.Fatalf("BuildXmtrArgs(v6) error = %v", err)
	}
	wantV6 := []string{
		"--mode", "dn42", "--no-upload", "--json", "--progress", "plain",
		"-p", "icmp", "-6", "--min-rounds", "5", "-c", "10", "-i", "500ms", "-t", "15s", "-m", "20",
		"--dn42-db", "/var/lib/dn42-ipdb", "--", "fd42:d42:d42:54::1",
	}
	if strings.Join(argsV6, " ") != strings.Join(wantV6, " ") {
		t.Errorf("xmtr v6 args = %v, want %v", argsV6, wantV6)
	}

	env := BuildXmtrEnv([]string{"PATH=/usr/bin", "DO_NOT_TRACK=0", "XDG_CACHE_HOME=/tmp/old"}, "/var/cache/dn42-agent")
	joined := strings.Join(env, "\n")
	if !strings.Contains(joined, "DO_NOT_TRACK=1") || strings.Contains(joined, "DO_NOT_TRACK=0") {
		t.Errorf("BuildXmtrEnv did not enforce DO_NOT_TRACK=1: %v", env)
	}
	if !strings.Contains(joined, "XDG_CACHE_HOME=/var/cache/dn42-agent") || strings.Contains(joined, "/tmp/old") {
		t.Errorf("BuildXmtrEnv did not override XDG_CACHE_HOME: %v", env)
	}
}

func TestParseXmtrProgressLine(t *testing.T) {
	cases := []struct {
		line       string
		wantMatch  bool
		wantPhase  string
		wantStep   int
		wantDetail string
	}{
		{"[1/4] Resolve: 172.20.0.53", true, "resolve", 1, "Resolve: 172.20.0.53"},
		{"[2/4] Trace: 0/1 done, 1 tracing (5s)", true, "trace", 2, "Trace: 0/1 done, 1 tracing (5s)"},
		{"[3/4] Lookup: 3/5 answered", true, "lookup", 3, "Lookup: 3/5 answered"},
		{"[4/4] Result", true, "result", 4, "Result"},
		{"[2/4] 172.20.0.53 (v4 ICMP): reached in 5 rounds", true, "trace", 2, "172.20.0.53 (v4 ICMP): reached in 5 rounds"},
		{"plain log without step tag", false, "", 0, ""},
	}

	for _, tc := range cases {
		got, ok := ParseXmtrProgressLine(tc.line, 850, 15000)
		if ok != tc.wantMatch {
			t.Errorf("ParseXmtrProgressLine(%q) matched=%v, want %v", tc.line, ok, tc.wantMatch)
			continue
		}
		if !ok {
			continue
		}
		if got.Phase != tc.wantPhase || got.Step != tc.wantStep || got.TotalSteps != 4 || got.Detail != tc.wantDetail || got.ElapsedMs != 850 || got.TimeLimitMs != 15000 {
			t.Errorf("ParseXmtrProgressLine(%q) = %+v", tc.line, got)
		}
	}
}

func TestExtractHostEnrichment_GeoSafety(t *testing.T) {
	validRes := ipdb.Result{
		IP: "172.20.14.34",
		Records: map[string]ipdb.Match{
			"asn": {
				Data: ipdb.Record{
					"autonomous_system_number":       uint64(4242423914),
					"autonomous_system_organization": "Kioubit Network",
				},
			},
			"city": {
				Data: ipdb.Record{
					"city": map[string]any{
						"names": map[string]any{"en": "Los Angeles"},
					},
					"country": map[string]any{
						"iso_code": "US",
						"names":    map[string]any{"en": "United States"},
					},
					"location": map[string]any{
						"latitude":  34.0522,
						"longitude": -118.2437,
					},
				},
			},
		},
	}

	got := ExtractHostEnrichment(validRes)
	if got.ASN == nil || *got.ASN != 4242423914 || got.ASNOrg != "Kioubit Network" {
		t.Fatalf("unexpected ASN enrichment: %+v", got)
	}
	if got.Geo == nil || got.Geo.City != "Los Angeles" || got.Geo.Country != "United States" || got.Geo.CountryCode != "US" || got.Geo.Latitude != 34.0522 || got.Geo.Longitude != -118.2437 {
		t.Fatalf("unexpected Geo enrichment: %+v", got.Geo)
	}

	// Zero (0,0), missing longitude, NaN, and out-of-range coordinates must produce nil Geo.
	badLocations := []map[string]any{
		{"latitude": 0.0, "longitude": 0.0},
		{"latitude": 37.3382},
		{"latitude": math.NaN(), "longitude": 10.0},
		{"latitude": 95.0, "longitude": 10.0},
		{"latitude": 10.0, "longitude": -190.0},
	}
	for i, loc := range badLocations {
		badRes := ipdb.Result{
			IP: "172.20.0.1",
			Records: map[string]ipdb.Match{
				"city": {Data: ipdb.Record{"location": loc}},
			},
		}
		if res := ExtractHostEnrichment(badRes); res.Geo != nil {
			t.Errorf("badLocations[%d] (%v) returned non-nil Geo: %+v", i, loc, res.Geo)
		}
	}
}

func TestIPDBEnricher_GracefulMissingAndPointerValidation(t *testing.T) {
	tmp := t.TempDir()
	enricher := NewIPDBEnricher(XmtrConfig{CacheDir: tmp}, nil)
	defer func() { _ = enricher.Close() }()

	mtr := &model.LGStreamMTR{
		Hops: []model.LGStreamMTRHop{
			{TTL: 1, Hosts: []model.LGStreamMTRHost{{IP: "172.20.0.53", MPLS: []model.MTRMPLSLabel{}}}},
		},
	}
	// Missing cache must not panic or modify valid fields into fake geo points.
	enricher.EnrichMTR(mtr)
	if mtr.Hops[0].Hosts[0].Geo != nil {
		t.Fatalf("expected nil Geo when IPDB cache is missing")
	}

	// Valid 64-hex version pointer resolves to sibling directory.
	validVer := strings.Repeat("a", 64)
	ptrPath := filepath.Join(tmp, "current.json")
	if err := os.WriteFile(ptrPath, []byte(`{"version":"`+validVer+`"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	resolvedDir, err := resolveVersionPointer(ptrPath)
	if err != nil || resolvedDir != filepath.Join(tmp, validVer) {
		t.Fatalf("resolveVersionPointer(valid) = (%q, %v)", resolvedDir, err)
	}

	// Path traversal pointer must be rejected.
	if err := os.WriteFile(ptrPath, []byte(`{"version":"../../etc"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := resolveVersionPointer(ptrPath); err == nil {
		t.Fatalf("expected resolveVersionPointer to reject traversal version")
	}
}

func TestGeoFallbackPriorityAndAnycastProtection(t *testing.T) {
	strPtr := func(s string) *string { return &s }

	// 1. Deployed country fallback when IPDB lacks exact location.
	countryRes := ipdb.Result{
		IP: "172.20.17.65",
		Records: map[string]ipdb.Match{
			"city": {
				Data: ipdb.Record{
					"country": map[string]any{
						"iso_code": "US",
						"names":    map[string]any{"en": "United States"},
					},
					"registered_country": map[string]any{
						"iso_code": "CN",
						"names":    map[string]any{"en": "China"},
					},
				},
			},
		},
	}
	enr := ExtractHostEnrichment(countryRes)
	if enr.Geo != nil {
		t.Fatalf("expected nil exact Geo when location is absent, got %+v", enr.Geo)
	}
	host := &model.LGStreamMTRHost{IP: "172.20.17.65"}
	resolved := resolveBestHostGeo(host, enr, nil)
	if resolved == nil || resolved.CountryCode != "US" {
		t.Fatalf("expected deployed country US fallback, got %+v", resolved)
	}

	// 2. Hostname PoP/IATA code takes precedence over coarse country/registered_country.
	hostWithPop := &model.LGStreamMTRHost{
		IP:       "172.20.129.1",
		Hostname: strPtr("fra1.burble.dn42"),
	}
	regOnly := ExtractHostEnrichment(ipdb.Result{
		IP: "172.20.129.1",
		Records: map[string]ipdb.Match{
			"city": {
				Data: ipdb.Record{
					"registered_country": map[string]any{
						"iso_code": "GB",
						"names":    map[string]any{"en": "United Kingdom"},
					},
				},
			},
		},
	})
	popResolved := resolveBestHostGeo(hostWithPop, regOnly, nil)
	if popResolved == nil || popResolved.City != "Frankfurt" || popResolved.CountryCode != "DE" {
		t.Fatalf("expected hostname PoP Frankfurt/DE, got %+v", popResolved)
	}

	// 3. Non-anycast host without hostname or deployed country falls back to registered_country.
	hostNoName := &model.LGStreamMTRHost{IP: "172.20.129.1"}
	regResolved := resolveBestHostGeo(hostNoName, regOnly, nil)
	if regResolved == nil || regResolved.CountryCode != "GB" {
		t.Fatalf("expected registered_country GB fallback, got %+v", regResolved)
	}

	// 4. Anycast record must NOT fabricate a single registered_country location.
	anycastEnr := ExtractHostEnrichment(ipdb.Result{
		IP: "172.20.0.53",
		Records: map[string]ipdb.Match{
			"city": {
				Data: ipdb.Record{
					"dn42": map[string]any{
						"anycast": "published",
					},
					"registered_country": map[string]any{
						"iso_code": "DE",
						"names":    map[string]any{"en": "Germany"},
					},
				},
			},
		},
	})
	if got := resolveBestHostGeo(&model.LGStreamMTRHost{IP: "172.20.0.53", Hostname: strPtr("anycast.dn42")}, anycastEnr, nil); got != nil {
		t.Fatalf("expected nil geo for anycast without exact location or PoP hostname, got %+v", got)
	}

	// 5. Hostname PoP parser handles real DN42 hostnames and rejects generic words.
	if g := inferGeoFromHostname("us-sjc.xyz1024.dn42"); g == nil || g.City != "San Jose" {
		t.Fatalf("inferGeoFromHostname(us-sjc.xyz1024.dn42) = %+v, want San Jose", g)
	}
	if g := inferGeoFromHostname("hk.xyz1024.dn42"); g == nil || g.City != "Hong Kong" {
		t.Fatalf("inferGeoFromHostname(hk.xyz1024.dn42) = %+v, want Hong Kong", g)
	}
	for _, nonPop := range []string{"anycast.dn42", "dns1.example.dn42", "core-transit.dn42", "router.dn42"} {
		if g := inferGeoFromHostname(nonPop); g != nil {
			t.Errorf("inferGeoFromHostname(%q) = %+v, want nil", nonPop, g)
		}
	}
}

func TestParseXmtrUpload(t *testing.T) {
	// Realistic Alice39s/xmtr --json fixture: target/destination masked to /24, family as integer 4,
	// hop 1 omits mpls (skip_serializing_if = Vec::is_empty), hop 2 has MPLS stack, hop 3 is silent.
	const fixture = `{
  "schema": 1,
  "client": {"name": "xmtr", "version": "0.3.0", "os": "linux", "arch": "x86_64"},
  "shareOrigin": false,
  "routes": [
    {
      "target": "172.20.0.0",
      "destination": "172.20.0.0",
      "protocol": "icmp",
      "family": 4,
      "startedAt": "2026-12-10T11:30:00Z",
      "durationMs": 3240,
      "rounds": 5,
      "reached": true,
      "hops": [
        {
          "ttl": 1,
          "sent": 5,
          "recv": 5,
          "lossPct": 0.0,
          "lastMs": 1.4,
          "avgMs": 1.3,
          "bestMs": 1.2,
          "worstMs": 1.6,
          "stdevMs": 0.1,
          "hosts": [
            {
              "ip": "172.23.69.161",
              "hostname": "lv.moe233.dn42",
              "asn": 4242422333,
              "replies": 5,
              "bestMs": 1.2
            }
          ]
        },
        {
          "ttl": 2,
          "sent": 5,
          "recv": 4,
          "lossPct": 20.0,
          "lastMs": 12.1,
          "avgMs": 11.8,
          "bestMs": 11.2,
          "worstMs": 12.5,
          "stdevMs": 0.5,
          "hosts": [
            {
              "ip": "172.20.14.34",
              "asn": 4242423914,
              "replies": 4,
              "bestMs": 11.2,
              "mpls": [{"label": 24001, "tc": 0, "bottom": true, "ttl": 1}]
            }
          ]
        },
        {
          "ttl": 3,
          "sent": 5,
          "recv": 0,
          "lossPct": 100.0,
          "hosts": []
        }
      ]
    }
  ]
}`

	parsed, err := ParseXmtrUpload([]byte(fixture), "172.20.0.53", model.FamilyIPv4)
	if err != nil {
		t.Fatalf("ParseXmtrUpload() error = %v", err)
	}
	if parsed.Target != "172.20.0.53" || parsed.ResolvedIP != "172.20.0.53" {
		t.Errorf("masked target was not overridden: target=%q resolvedIp=%q", parsed.Target, parsed.ResolvedIP)
	}
	if parsed.Family != model.FamilyIPv4 || parsed.Protocol != "icmp" || parsed.Rounds != 5 || !parsed.Reached || parsed.DurationMs != 3240 {
		t.Errorf("unexpected route metadata: %+v", parsed)
	}
	if len(parsed.Hops) != 3 {
		t.Fatalf("len(Hops) = %d, want 3", len(parsed.Hops))
	}
	if parsed.Hops[0].Hosts[0].MPLS == nil || len(parsed.Hops[0].Hosts[0].MPLS) != 0 {
		t.Errorf("expected empty non-nil MPLS slice on hop 1, got %#v", parsed.Hops[0].Hosts[0].MPLS)
	}
	if len(parsed.Hops[1].Hosts[0].MPLS) != 1 || parsed.Hops[1].Hosts[0].MPLS[0].Label != 24001 {
		t.Errorf("unexpected MPLS stack on hop 2: %+v", parsed.Hops[1].Hosts[0].MPLS)
	}
	if parsed.Hops[2].Hosts == nil || len(parsed.Hops[2].Hosts) != 0 || parsed.Hops[2].AvgMs != nil {
		t.Errorf("unexpected silent hop 3: %+v", parsed.Hops[2])
	}

	encoded, err := json.Marshal(parsed)
	if err != nil {
		t.Fatalf("marshal parsed MTR: %v", err)
	}
	if strings.Contains(string(encoded), ":null") {
		t.Errorf("serialized MTR must not contain null arrays/fields: %s", string(encoded))
	}

	if _, err := ParseXmtrUpload([]byte(`{"routes":[]}`), "172.20.0.53", model.FamilyIPv4); err == nil {
		t.Errorf("expected error for empty routes array")
	}
	if _, err := ParseXmtrUpload([]byte(`not-json`), "172.20.0.53", model.FamilyIPv4); err == nil {
		t.Errorf("expected error for invalid JSON")
	}
}

func TestExecCommandRunner_MissingXmtrBinary(t *testing.T) {
	cfg := DefaultConfig().LG.Xmtr
	cfg.Bin = "definitely-nonexistent-xmtr-binary-xyz1024"
	runner := &ExecCommandRunner{Xmtr: cfg}

	_, err := runner.Run(context.Background(), model.ToolMTR, "172.20.0.53", model.FamilyIPv4, StreamCallbacks{})
	if err == nil || !strings.Contains(strings.ToLower(err.Error()), "not found") {
		t.Fatalf("expected missing binary error, got: %v", err)
	}
}
