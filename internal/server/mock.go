package server

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/model"
	"github.com/XYZ1024-alt/dn42-site/internal/security"
)

// MockDN42Resolver resolves well-known .dn42 test hostnames in --mock mode while
// still delegating unknown names to the system resolver. All results still pass
// through security.TargetValidator CIDR checks.
type MockDN42Resolver struct {
	records  map[string][]netip.Addr
	fallback security.DNSResolver
}

// NewMockDN42Resolver returns a resolver with realistic DN42 fixtures for local mock testing.
func NewMockDN42Resolver() *MockDN42Resolver {
	return &MockDN42Resolver{
		records: map[string][]netip.Addr{
			"wiki.dn42":    {netip.MustParseAddr("172.20.0.53"), netip.MustParseAddr("fd42:d42:d42:54::1")},
			"dns.dn42":     {netip.MustParseAddr("172.20.0.53")},
			"burble.dn42":  {netip.MustParseAddr("172.20.129.1"), netip.MustParseAddr("fd42:4242:2601::1")},
			"anycast.dn42": {netip.MustParseAddr("fd42:d42:d42:54::1")},
			"xyz1024.dn42": {netip.MustParseAddr("172.20.17.65"), netip.MustParseAddr("fdb2:ccc1:c5d1::1")},
		},
		fallback: net.DefaultResolver,
	}
}

// LookupNetIP resolves host from mock DN42 fixtures first, then system DNS.
func (r *MockDN42Resolver) LookupNetIP(ctx context.Context, network, host string) ([]netip.Addr, error) {
	key := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), "."))
	if addrs, ok := r.records[key]; ok {
		cp := make([]netip.Addr, len(addrs))
		copy(cp, addrs)
		return cp, nil
	}
	return r.fallback.LookupNetIP(ctx, network, host)
}

// MockNodeProvider serves realistic in-memory BGP telemetry and streaming Looking Glass output
// for local development and automated verification without live BIRD sockets.
type MockNodeProvider struct {
	stepDelay time.Duration
}

// NewMockNodeProvider constructs a MockNodeProvider with natural streaming pacing.
func NewMockNodeProvider() *MockNodeProvider {
	return &MockNodeProvider{
		stepDelay: 220 * time.Millisecond,
	}
}

// FetchStatus returns realistic mock BIRD telemetry for us-sjc and hk nodes.
func (m *MockNodeProvider) FetchStatus(_ context.Context, node NodeConfig) (model.AgentStatusResponse, int64, error) {
	now := time.Now().UTC()
	roaUpdated := now.Add(-4 * time.Minute).Format(time.RFC3339)

	switch node.ID {
	case "us-sjc":
		return model.AgentStatusResponse{
			BirdVersion:   "2.17.5",
			RouterID:      "172.20.17.65",
			UptimeSeconds: 1842310,
			LastReconfig:  now.Add(-36 * time.Hour).Format(time.RFC3339),
			ROA: model.ROAStatus{
				V4Count:   4826,
				V6Count:   4412,
				UpdatedAt: roaUpdated,
			},
			Routes: model.RouteCounts{
				IPv4: 1428,
				IPv6: 1216,
			},
			EbgpPeers: []model.EbgpPeer{
				{
					Name:         "dn42_kioubit",
					ASN:          4242423914,
					State:        model.PeerStateEstablished,
					Info:         "Established",
					Since:        now.Add(-18 * 24 * time.Hour).Format(time.RFC3339),
					IPv4Imported: 1384,
					IPv4Exported: 1,
					IPv6Imported: 1188,
					IPv6Exported: 1,
				},
				{
					Name:         "dn42_burble",
					ASN:          4242422601,
					State:        model.PeerStateEstablished,
					Info:         "Established",
					Since:        now.Add(-14 * 24 * time.Hour).Format(time.RFC3339),
					IPv4Imported: 1362,
					IPv4Exported: 1,
					IPv6Imported: 1170,
					IPv6Exported: 1,
				},
				{
					Name:         "dn42_potaroo",
					ASN:          4242421024,
					State:        model.PeerStateEstablished,
					Info:         "Established",
					Since:        now.Add(-9 * 24 * time.Hour).Format(time.RFC3339),
					IPv4Imported: 1310,
					IPv4Exported: 1,
					IPv6Imported: 1124,
					IPv6Exported: 1,
				},
				{
					Name:         "dn42_nixnodes",
					ASN:          4242422189,
					State:        model.PeerStateEstablished,
					Info:         "Established",
					Since:        now.Add(-5 * 24 * time.Hour).Format(time.RFC3339),
					IPv4Imported: 1295,
					IPv4Exported: 1,
					IPv6Imported: 1098,
					IPv6Exported: 1,
				},
				{
					Name:         "dn42_lab_west",
					ASN:          4242423777,
					State:        model.PeerStateActive,
					Info:         "Active",
					Since:        now.Add(-3 * time.Hour).Format(time.RFC3339),
					IPv4Imported: 0,
					IPv4Exported: 0,
					IPv6Imported: 0,
					IPv6Exported: 0,
				},
			},
			IbgpPeers: []model.IbgpPeer{
				{
					Name:         "ibgp_hk",
					PeerNodeID:   "hk",
					State:        model.PeerStateEstablished,
					Info:         "Established",
					Since:        now.Add(-21 * 24 * time.Hour).Format(time.RFC3339),
					IPv4Imported: 940,
					IPv4Exported: 1384,
					IPv6Imported: 865,
					IPv6Exported: 1188,
				},
			},
		}, 14, nil

	case "hk":
		return model.AgentStatusResponse{
			BirdVersion:   "2.18",
			RouterID:      "172.20.17.67",
			UptimeSeconds: 1296420,
			LastReconfig:  now.Add(-22 * time.Hour).Format(time.RFC3339),
			ROA: model.ROAStatus{
				V4Count:   4826,
				V6Count:   4412,
				UpdatedAt: roaUpdated,
			},
			Routes: model.RouteCounts{
				IPv4: 1419,
				IPv6: 1208,
			},
			EbgpPeers: []model.EbgpPeer{
				{
					Name:         "dn42_apac_ix",
					ASN:          4242421818,
					State:        model.PeerStateEstablished,
					Info:         "Established",
					Since:        now.Add(-15 * 24 * time.Hour).Format(time.RFC3339),
					IPv4Imported: 1375,
					IPv4Exported: 1,
					IPv6Imported: 1179,
					IPv6Exported: 1,
				},
				{
					Name:         "dn42_moe_hk",
					ASN:          4242422048,
					State:        model.PeerStateEstablished,
					Info:         "Established",
					Since:        now.Add(-11 * 24 * time.Hour).Format(time.RFC3339),
					IPv4Imported: 1344,
					IPv4Exported: 1,
					IPv6Imported: 1152,
					IPv6Exported: 1,
				},
				{
					Name:         "dn42_tyo_core",
					ASN:          4242423100,
					State:        model.PeerStateEstablished,
					Info:         "Established",
					Since:        now.Add(-7 * 24 * time.Hour).Format(time.RFC3339),
					IPv4Imported: 1320,
					IPv4Exported: 1,
					IPv6Imported: 1138,
					IPv6Exported: 1,
				},
				{
					Name:         "dn42_sg_test",
					ASN:          4242423555,
					State:        model.PeerStateIdle,
					Info:         "Idle",
					Since:        now.Add(-6 * time.Hour).Format(time.RFC3339),
					IPv4Imported: 0,
					IPv4Exported: 0,
					IPv6Imported: 0,
					IPv6Exported: 0,
				},
			},
			IbgpPeers: []model.IbgpPeer{
				{
					Name:         "ibgp_us_sjc",
					PeerNodeID:   "us-sjc",
					State:        model.PeerStateEstablished,
					Info:         "Established",
					Since:        now.Add(-21 * 24 * time.Hour).Format(time.RFC3339),
					IPv4Imported: 1384,
					IPv4Exported: 940,
					IPv6Imported: 1188,
					IPv6Exported: 865,
				},
			},
		}, 3, nil

	default:
		return model.AgentStatusResponse{
			BirdVersion:   "2.18",
			RouterID:      node.DN42IPv4,
			UptimeSeconds: 86400,
			LastReconfig:  now.Add(-12 * time.Hour).Format(time.RFC3339),
			ROA: model.ROAStatus{
				V4Count:   4800,
				V6Count:   4400,
				UpdatedAt: roaUpdated,
			},
			Routes: model.RouteCounts{
				IPv4: 1400,
				IPv6: 1200,
			},
			EbgpPeers: []model.EbgpPeer{},
			IbgpPeers: []model.IbgpPeer{},
		}, 5, nil
	}
}

// QueryRoute returns realistic mock BIRD 2 structured route entries and raw output.
func (m *MockNodeProvider) QueryRoute(_ context.Context, node NodeConfig, target, family string, _ bool) (model.AgentRouteResponse, *PreStreamError) {
	prefix := mockPrefixForTarget(target, family)
	table := "master4"
	if family == model.FamilyIPv6 {
		table = "master6"
	}

	primaryProto := "dn42_kioubit"
	primaryVia := "fe80::3914"
	primaryIface := "wg_kioubit"
	primaryPath := []uint32{4242423914, 4242420001}
	primaryComm := []string{"(64511, 21)", "(64511, 41)"}
	primaryLarge := []string{"(4242423914, 100, 1)"}
	backupProto := "ibgp_hk"
	backupVia := "172.20.17.67"
	backupIface := "wg_hk"
	backupFrom := "fdb2:ccc1:c5d1:2::1"
	backupPath := []uint32{4242421818, 4242420001}

	if node.ID == "hk" {
		primaryProto = "dn42_apac_ix"
		primaryVia = "fe80::1818"
		primaryIface = "wg_apac_ix"
		primaryPath = []uint32{4242421818, 4242420001}
		primaryComm = []string{"(64511, 22)", "(64511, 44)"}
		primaryLarge = []string{"(4242421818, 200, 1)"}
		backupProto = "ibgp_us_sjc"
		backupVia = "172.20.17.65"
		backupIface = "wg_us_sjc"
		backupFrom = "fdb2:ccc1:c5d1::1"
		backupPath = []uint32{4242423914, 4242420001}
	}

	if family == model.FamilyIPv6 {
		if node.ID == "hk" {
			backupVia = "fdb2:ccc1:c5d1::1"
		} else {
			backupVia = "fdb2:ccc1:c5d1:2::1"
		}
	}

	age1 := "2026-12-01 04:12:00"
	age2 := "2026-12-02 09:05:30"

	routes := []model.RouteEntry{
		{
			Prefix:           prefix,
			Protocol:         primaryProto,
			Primary:          true,
			Preference:       100,
			Via:              primaryVia,
			Interface:        primaryIface,
			From:             primaryVia,
			Age:              age1,
			ASPath:           primaryPath,
			Communities:      primaryComm,
			LargeCommunities: primaryLarge,
			Origin:           "IGP",
			LocalPref:        100,
			MED:              10,
		},
		{
			Prefix:           prefix,
			Protocol:         backupProto,
			Primary:          false,
			Preference:       100,
			Via:              backupVia,
			Interface:        backupIface,
			From:             backupFrom,
			Age:              age2,
			ASPath:           backupPath,
			Communities:      []string{"(64511, 25)"},
			LargeCommunities: []string{},
			Origin:           "IGP",
			LocalPref:        90,
			MED:              20,
		},
	}

	raw := fmt.Sprintf(`Table %s:
%s unicast [%s %s from %s] * (100) [AS%di]
	via %s on %s
	Type: BGP univ
	BGP.origin: IGP
	BGP.as_path: %d %d
	BGP.next_hop: %s
	BGP.local_pref: 100
	BGP.med: 10
	BGP.community: %s
	BGP.large_community: %s
                     unicast [%s %s from %s] (100) [AS%di]
	via %s on %s
	Type: BGP univ
	BGP.origin: IGP
	BGP.as_path: %d %d
	BGP.next_hop: %s
	BGP.local_pref: 90
	BGP.med: 20
	BGP.community: (64511, 25)`,
		table,
		prefix, primaryProto, age1, primaryVia, primaryPath[len(primaryPath)-1],
		primaryVia, primaryIface,
		primaryPath[0], primaryPath[1],
		primaryVia,
		strings.Join(primaryComm, " "),
		strings.Join(primaryLarge, " "),
		backupProto, age2, backupFrom, backupPath[len(backupPath)-1],
		backupVia, backupIface,
		backupPath[0], backupPath[1],
		backupVia,
	)

	return model.AgentRouteResponse{
		Target: target,
		Family: family,
		Routes: routes,
		Raw:    raw,
	}, nil
}

// StreamLG emits simulated line-by-line ping or DN42 xmtr MTR output over SSE, honoring ctx cancellation.
func (m *MockNodeProvider) StreamLG(ctx context.Context, node NodeConfig, tool string, resolved security.ResolvedTarget, w http.ResponseWriter) *PreStreamError {
	sse, err := model.NewSSEWriter(w)
	if err != nil {
		return &PreStreamError{
			HTTPStatus: http.StatusInternalServerError,
			Code:       model.ErrCodeUpstreamError,
			Message:    "streaming unsupported by response writer",
		}
	}

	startedAt := time.Now().UTC()
	if err := sse.SendEvent("meta", model.LGStreamMeta{
		NodeID:     node.ID,
		Tool:       tool,
		Target:     resolved.Original,
		ResolvedIP: resolved.ResolvedIP,
		Family:     resolved.Family,
		StartedAt:  startedAt.Format(time.RFC3339),
	}); err != nil {
		return nil
	}

	if tool == model.ToolMTR {
		const mockTimeLimitMs int64 = 15000
		baseDelay := m.stepDelay
		if baseDelay > 0 {
			if node.ID == "hk" {
				baseDelay = 340 * time.Millisecond
			} else {
				baseDelay = 300 * time.Millisecond
			}
		}

		steps := buildMockMTRSteps(node, resolved, mockTimeLimitMs)
		seq := 0
		for i, st := range steps {
			if i > 0 && baseDelay > 0 {
				timer := time.NewTimer(baseDelay)
				select {
				case <-ctx.Done():
					timer.Stop()
					return nil
				case <-timer.C:
				}
			}
			if st.line != "" {
				seq++
				if err := sse.SendEvent("line", model.LGStreamLine{
					Seq:  seq,
					Text: st.line,
				}); err != nil {
					return nil
				}
			}
			prog := st.progress
			if baseDelay > 0 {
				if elapsed := time.Since(startedAt).Milliseconds(); elapsed > prog.ElapsedMs {
					prog.ElapsedMs = elapsed
				}
			}
			if err := sse.SendEvent("progress", prog); err != nil {
				return nil
			}
		}

		mtrPayload := buildMockMTRPayload(node, resolved, startedAt)
		if err := sse.SendEvent("mtr", mtrPayload); err != nil {
			return nil
		}

		_ = sse.SendEvent("done", model.LGStreamDone{
			ExitCode:   0,
			DurationMs: time.Since(startedAt).Milliseconds(),
		})
		return nil
	}

	lines := buildMockPingLines(node, resolved)
	for i, line := range lines {
		if i > 0 && m.stepDelay > 0 {
			timer := time.NewTimer(m.stepDelay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil
			case <-timer.C:
			}
		}
		if err := sse.SendEvent("line", model.LGStreamLine{
			Seq:  i + 1,
			Text: line,
		}); err != nil {
			return nil
		}
	}

	_ = sse.SendEvent("done", model.LGStreamDone{
		ExitCode:   0,
		DurationMs: time.Since(startedAt).Milliseconds(),
	})
	return nil
}

func mockPrefixForTarget(target, family string) string {
	if strings.Contains(target, "/") {
		return target
	}
	addr, err := netip.ParseAddr(target)
	if err != nil {
		if family == model.FamilyIPv6 {
			return "fd42:d42:d42::/48"
		}
		return "172.20.0.0/24"
	}
	if addr.Is4() {
		return netip.PrefixFrom(addr, 24).Masked().String()
	}
	return netip.PrefixFrom(addr, 48).Masked().String()
}

func buildMockPingLines(node NodeConfig, resolved security.ResolvedTarget) []string {
	baseRTT := 12.4
	if node.ID == "hk" {
		baseRTT = 28.6
	}
	return []string{
		fmt.Sprintf("PING %s (%s) 56(84) bytes of data.", resolved.ResolvedIP, resolved.ResolvedIP),
		fmt.Sprintf("64 bytes from %s: icmp_seq=1 ttl=59 time=%.2f ms", resolved.ResolvedIP, baseRTT),
		fmt.Sprintf("64 bytes from %s: icmp_seq=2 ttl=59 time=%.2f ms", resolved.ResolvedIP, baseRTT+0.42),
		fmt.Sprintf("64 bytes from %s: icmp_seq=3 ttl=59 time=%.2f ms", resolved.ResolvedIP, baseRTT-0.18),
		fmt.Sprintf("64 bytes from %s: icmp_seq=4 ttl=59 time=%.2f ms", resolved.ResolvedIP, baseRTT+0.15),
		fmt.Sprintf("--- %s ping statistics ---", resolved.ResolvedIP),
		"4 packets transmitted, 4 received, 0% packet loss, time 3005ms",
		fmt.Sprintf("rtt min/avg/max/mdev = %.2f/%.2f/%.2f/0.22 ms", baseRTT-0.18, baseRTT+0.10, baseRTT+0.42),
	}
}

type mockMTRStep struct {
	line     string
	progress model.LGStreamProgress
}

func buildMockMTRSteps(node NodeConfig, resolved security.ResolvedTarget, timeLimitMs int64) []mockMTRStep {
	familyTag := "v4"
	if resolved.Family == model.FamilyIPv6 {
		familyTag = "v6"
	}
	return []mockMTRStep{
		{
			line: fmt.Sprintf("[1/4] Resolve: %s -> %s (%s ICMP, node=%s)", resolved.Original, resolved.ResolvedIP, familyTag, node.ID),
			progress: model.LGStreamProgress{
				Phase:       "resolve",
				Step:        1,
				TotalSteps:  4,
				Detail:      fmt.Sprintf("Resolve: %s (%s ICMP)", resolved.ResolvedIP, familyTag),
				ElapsedMs:   120,
				TimeLimitMs: timeLimitMs,
			},
		},
		{
			line: fmt.Sprintf("[2/4] Trace: 0/1 done, 1 tracing (%s round 1/5)", resolved.ResolvedIP),
			progress: model.LGStreamProgress{
				Phase:       "trace",
				Step:        2,
				TotalSteps:  4,
				Detail:      "Trace: 0/1 done, 1 tracing",
				ElapsedMs:   480,
				TimeLimitMs: timeLimitMs,
			},
		},
		{
			line: "",
			progress: model.LGStreamProgress{
				Phase:       "trace",
				Step:        2,
				TotalSteps:  4,
				Detail:      "Trace: 0/1 done, 1 tracing",
				ElapsedMs:   920,
				TimeLimitMs: timeLimitMs,
			},
		},
		{
			line: fmt.Sprintf("[2/4] Trace: 1/1 done (%s reached in 5 rounds)", resolved.ResolvedIP),
			progress: model.LGStreamProgress{
				Phase:       "trace",
				Step:        2,
				TotalSteps:  4,
				Detail:      "Trace: 1/1 done, 0 tracing",
				ElapsedMs:   1360,
				TimeLimitMs: timeLimitMs,
			},
		},
		{
			line: "[3/4] Lookup: 4/4 answered (DN42 IPDB offline cache)",
			progress: model.LGStreamProgress{
				Phase:       "lookup",
				Step:        3,
				TotalSteps:  4,
				Detail:      "Lookup: 4/4 answered",
				ElapsedMs:   1620,
				TimeLimitMs: timeLimitMs,
			},
		},
		{
			line: "[4/4] Result",
			progress: model.LGStreamProgress{
				Phase:       "result",
				Step:        4,
				TotalSteps:  4,
				Detail:      "Result: route ready",
				ElapsedMs:   1850,
				TimeLimitMs: timeLimitMs,
			},
		},
	}
}

func buildMockMTRPayload(node NodeConfig, resolved security.ResolvedTarget, startedAt time.Time) model.LGStreamMTR {
	f64 := func(v float64) *float64 { return &v }
	strPtr := func(v string) *string { return &v }
	u32Ptr := func(v uint32) *uint32 { return &v }
	geo := func(city, country, cc string, lat, lon float64) *model.GeoPoint {
		return &model.GeoPoint{
			City:        city,
			Country:     country,
			CountryCode: cc,
			Latitude:    lat,
			Longitude:   lon,
		}
	}

	isV6 := resolved.Family == model.FamilyIPv6
	destHost := "anycast.dn42"
	if strings.HasSuffix(strings.ToLower(resolved.Original), ".dn42") {
		destHost = strings.ToLower(resolved.Original)
	}

	origin := node.OriginGeo()
	var hops []model.LGStreamMTRHop

	if node.ID == "hk" {
		if origin == nil {
			origin = geo("Hong Kong", "Hong Kong", "HK", 22.3193, 114.1694)
		}
		hop1IP, hop2IP, hop3IP, hop4IP := "172.20.17.67", "172.20.88.1", "172.23.69.161", "172.20.145.9"
		if isV6 {
			hop1IP, hop2IP, hop3IP, hop4IP = "fdb2:ccc1:c5d1:2::1", "fd42:1818:852::1", "fd42:2333:65::1", "fd42:3100:ff::9"
		}
		hops = []model.LGStreamMTRHop{
			{
				TTL:     1,
				Sent:    5,
				Recv:    5,
				LossPct: 0.0,
				LastMs:  f64(0.5),
				AvgMs:   f64(0.5),
				BestMs:  f64(0.4),
				WorstMs: f64(0.7),
				StdevMs: f64(0.1),
				Hosts: []model.LGStreamMTRHost{
					{
						IP:       hop1IP,
						Hostname: strPtr("hk.xyz1024.dn42"),
						ASN:      u32Ptr(4242423367),
						ASNOrg:   "XYZ1024 DN42",
						Replies:  5,
						BestMs:   f64(0.4),
						MPLS:     []model.MTRMPLSLabel{},
						Geo:      geo("Hong Kong", "Hong Kong", "HK", 22.3193, 114.1694),
					},
				},
			},
			{
				TTL:     2,
				Sent:    5,
				Recv:    5,
				LossPct: 0.0,
				LastMs:  f64(44.2),
				AvgMs:   f64(43.8),
				BestMs:  f64(42.9),
				WorstMs: f64(45.1),
				StdevMs: f64(0.8),
				Hosts: []model.LGStreamMTRHost{
					{
						IP:       hop2IP,
						Hostname: strPtr("tyo1.agou.dn42"),
						ASN:      u32Ptr(4242421818),
						ASNOrg:   "Agou Network",
						Replies:  5,
						BestMs:   f64(42.9),
						MPLS: []model.MTRMPLSLabel{
							{Label: 24001, TC: 0, Bottom: true, TTL: 1},
						},
						Geo: geo("Tokyo", "Japan", "JP", 35.6762, 139.6503),
					},
				},
			},
			{
				TTL:     3,
				Sent:    5,
				Recv:    5,
				LossPct: 0.0,
				LastMs:  f64(78.4),
				AvgMs:   f64(77.9),
				BestMs:  f64(76.8),
				WorstMs: f64(79.3),
				StdevMs: f64(0.9),
				Hosts: []model.LGStreamMTRHost{
					{
						IP:       hop3IP,
						Hostname: strPtr("sin1.moe233.dn42"),
						ASN:      u32Ptr(4242422333),
						ASNOrg:   "Moe233 Network",
						Replies:  5,
						BestMs:   f64(76.8),
						MPLS:     []model.MTRMPLSLabel{},
						Geo:      geo("Singapore", "Singapore", "SG", 1.3521, 103.8198),
					},
				},
			},
			{
				// Hop with IP and ASN but intentionally no GeoFeed coordinates (dashed skip-hop arc test).
				TTL:     4,
				Sent:    5,
				Recv:    4,
				LossPct: 20.0,
				LastMs:  f64(152.3),
				AvgMs:   f64(151.6),
				BestMs:  f64(150.1),
				WorstMs: f64(153.4),
				StdevMs: f64(1.3),
				Hosts: []model.LGStreamMTRHost{
					{
						IP:       hop4IP,
						Hostname: strPtr("core-transit.dn42"),
						ASN:      u32Ptr(4242423100),
						ASNOrg:   "Core Transit DN42",
						Replies:  4,
						BestMs:   f64(150.1),
						MPLS:     []model.MTRMPLSLabel{},
						Geo:      nil,
					},
				},
			},
			{
				TTL:     5,
				Sent:    5,
				Recv:    5,
				LossPct: 0.0,
				LastMs:  f64(198.6),
				AvgMs:   f64(198.2),
				BestMs:  f64(197.1),
				WorstMs: f64(199.8),
				StdevMs: f64(0.9),
				Hosts: []model.LGStreamMTRHost{
					{
						IP:       resolved.ResolvedIP,
						Hostname: strPtr(destHost),
						ASN:      u32Ptr(4242420001),
						ASNOrg:   "DN42 Anycast",
						Replies:  5,
						BestMs:   f64(197.1),
						MPLS:     []model.MTRMPLSLabel{},
						Geo:      geo("Amsterdam", "Netherlands", "NL", 52.3676, 4.9041),
					},
				},
			},
		}
	} else {
		if origin == nil {
			origin = geo("San Jose", "United States", "US", 37.3382, -121.8863)
		}
		hop1IP, hop2IP, hop3IP := "172.20.17.65", "172.20.14.34", "172.20.129.1"
		if isV6 {
			hop1IP, hop2IP, hop3IP = "fdb2:ccc1:c5d1::1", "fd42:3914:1::1", "fd42:4242:2601::1"
		}
		hops = []model.LGStreamMTRHop{
			{
				TTL:     1,
				Sent:    5,
				Recv:    5,
				LossPct: 0.0,
				LastMs:  f64(0.4),
				AvgMs:   f64(0.4),
				BestMs:  f64(0.3),
				WorstMs: f64(0.6),
				StdevMs: f64(0.1),
				Hosts: []model.LGStreamMTRHost{
					{
						IP:       hop1IP,
						Hostname: strPtr("us-sjc.xyz1024.dn42"),
						ASN:      u32Ptr(4242423367),
						ASNOrg:   "XYZ1024 DN42",
						Replies:  5,
						BestMs:   f64(0.3),
						MPLS:     []model.MTRMPLSLabel{},
						Geo:      geo("San Jose", "United States", "US", 37.3382, -121.8863),
					},
				},
			},
			{
				TTL:     2,
				Sent:    5,
				Recv:    5,
				LossPct: 0.0,
				LastMs:  f64(10.8),
				AvgMs:   f64(10.5),
				BestMs:  f64(10.1),
				WorstMs: f64(11.2),
				StdevMs: f64(0.4),
				Hosts: []model.LGStreamMTRHost{
					{
						IP:       hop2IP,
						Hostname: strPtr("lax1.kioubit.dn42"),
						ASN:      u32Ptr(4242423914),
						ASNOrg:   "Kioubit Network",
						Replies:  5,
						BestMs:   f64(10.1),
						MPLS: []model.MTRMPLSLabel{
							{Label: 24001, TC: 0, Bottom: true, TTL: 1},
						},
						Geo: geo("Los Angeles", "United States", "US", 34.0522, -118.2437),
					},
				},
			},
			{
				TTL:     3,
				Sent:    5,
				Recv:    4,
				LossPct: 20.0,
				LastMs:  f64(134.2),
				AvgMs:   f64(133.6),
				BestMs:  f64(132.4),
				WorstMs: f64(135.1),
				StdevMs: f64(1.1),
				Hosts: []model.LGStreamMTRHost{
					{
						IP:       hop3IP,
						Hostname: strPtr("fra1.burble.dn42"),
						ASN:      u32Ptr(4242422601),
						ASNOrg:   "Burble Network",
						Replies:  4,
						BestMs:   f64(132.4),
						MPLS:     []model.MTRMPLSLabel{},
						Geo:      geo("Frankfurt", "Germany", "DE", 50.1109, 8.6821),
					},
				},
			},
			{
				// Silent hop with no responses (tests ??? row and dashed skip-hop arc).
				TTL:     4,
				Sent:    5,
				Recv:    0,
				LossPct: 100.0,
				Hosts:   []model.LGStreamMTRHost{},
			},
			{
				TTL:     5,
				Sent:    5,
				Recv:    5,
				LossPct: 0.0,
				LastMs:  f64(142.8),
				AvgMs:   f64(142.4),
				BestMs:  f64(141.7),
				WorstMs: f64(143.5),
				StdevMs: f64(0.6),
				Hosts: []model.LGStreamMTRHost{
					{
						IP:       resolved.ResolvedIP,
						Hostname: strPtr(destHost),
						ASN:      u32Ptr(4242420001),
						ASNOrg:   "DN42 Anycast",
						Replies:  5,
						BestMs:   f64(141.7),
						MPLS:     []model.MTRMPLSLabel{},
						Geo:      geo("Amsterdam", "Netherlands", "NL", 52.3676, 4.9041),
					},
				},
			},
		}
	}

	durationMs := time.Since(startedAt).Milliseconds()
	if durationMs < 1800 {
		durationMs = 2640
	}

	return model.LGStreamMTR{
		NodeID:     node.ID,
		Target:     resolved.Original,
		ResolvedIP: resolved.ResolvedIP,
		Family:     resolved.Family,
		Protocol:   "icmp",
		StartedAt:  startedAt.Format(time.RFC3339),
		DurationMs: durationMs,
		Rounds:     5,
		Reached:    true,
		Origin:     origin,
		Hops:       hops,
	}
}
