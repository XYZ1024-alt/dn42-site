package bird

import (
	"bufio"
	"context"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/model"
)

func newMockPipeClient(t *testing.T, responder func(cmd string) string) *SocketClient {
	t.Helper()
	return NewSocketClientWithDialer(func(_ context.Context) (net.Conn, error) {
		clientConn, serverConn := net.Pipe()
		go func() {
			defer func() { _ = serverConn.Close() }()
			_, _ = serverConn.Write([]byte("0001 BIRD 2.17.5 ready.\n"))
			scanner := bufio.NewScanner(serverConn)
			if scanner.Scan() {
				cmd := scanner.Text()
				_, _ = serverConn.Write([]byte(responder(cmd)))
			}
		}()
		return clientConn, nil
	}, 2*time.Second)
}

func TestSocketClient_ShowStatus(t *testing.T) {
	c := newMockPipeClient(t, func(cmd string) string {
		if cmd != "show status" {
			return "9001 Unexpected command\n"
		}
		return strings.Join([]string{
			"1000-BIRD 2.17.5",
			"1011-Router ID is 172.20.17.65",
			" Hostname is us-sjc",
			" Current server time is 2026-12-10 11:30:00.000",
			" Last reboot on 2026-12-09 11:30:00.000",
			" Last reconfiguration on 2026-12-10 01:00:00.000",
			"0013 Daemon is up and running",
			"",
		}, "\n")
	})

	info, err := c.ShowStatus(context.Background())
	if err != nil {
		t.Fatalf("ShowStatus() error = %v", err)
	}
	if info.BirdVersion != "2.17.5" {
		t.Errorf("BirdVersion = %q, want 2.17.5", info.BirdVersion)
	}
	if info.RouterID != "172.20.17.65" {
		t.Errorf("RouterID = %q, want 172.20.17.65", info.RouterID)
	}
	if info.UptimeSeconds != 86400 {
		t.Errorf("UptimeSeconds = %d, want 86400", info.UptimeSeconds)
	}
	wantReconfig := time.Date(2026, 12, 10, 1, 0, 0, 0, time.Local).UTC().Format(time.RFC3339)
	if info.LastReconfig != wantReconfig {
		t.Errorf("LastReconfig = %q, want %s", info.LastReconfig, wantReconfig)
	}
}

func TestParseBirdTime_LocalAndZoned(t *testing.T) {
	// Time without timezone must be parsed in time.Local.
	localTS, ok := parseBirdTime("2026-12-10 01:00:00.000")
	if !ok {
		t.Fatalf("parseBirdTime(local) failed")
	}
	wantLocal := time.Date(2026, 12, 10, 1, 0, 0, 0, time.Local)
	if !localTS.Equal(wantLocal) {
		t.Errorf("local parsed = %v, want %v", localTS, wantLocal)
	}

	// Zoned RFC3339 timestamps must preserve their explicit offset.
	zonedTS, ok := parseBirdTime("2026-12-10T01:00:00+02:00")
	if !ok {
		t.Fatalf("parseBirdTime(RFC3339) failed")
	}
	if got := zonedTS.UTC().Format(time.RFC3339); got != "2026-12-09T23:00:00Z" {
		t.Errorf("zoned parsed UTC = %q, want 2026-12-09T23:00:00Z", got)
	}

	if _, ok := parseBirdTime("   "); ok {
		t.Errorf("expected empty timestamp to fail parsing")
	}
}

func TestSocketClient_ShowProtocolsAll_AndNoEndpointLeak(t *testing.T) {
	const sample = `2002-Name       Proto      Table      State  Since         Info
1002-device1    Device     ---        up     2026-12-01 00:00:00
1006-
1002-dn42_roa4  Static     roa_v4     up     2026-12-01 00:00:01
1006-  Channel roa4
   State:          UP
   Table:          roa_v4
   Routes:         4820 imported, 0 exported, 4820 preferred
1002-dn42_roa6  Static     roa_v6     up     2026-12-01 00:00:01
1006-  Channel roa6
   State:          UP
   Table:          roa_v6
   Routes:         4390 imported, 0 exported, 4390 preferred
1002-dn42_peer1 BGP        ---        up     2026-12-05 10:20:30  Established
1006-  BGP state:          Established
   Neighbor address: 203.0.113.99
   Neighbor AS:      4242423914
   Local AS:         4242423367
   Source address:   198.51.100.10
   Channel ipv4
     State:          UP
     Table:          master4
     Routes:         1350 imported, 12 filtered, 1 exported, 1300 preferred
   Channel ipv6
     State:          UP
     Table:          master6
     Routes:         1180 imported, 1 exported, 1140 preferred
1002-dn42_peer2 BGP        ---        start  2026-12-09 08:00:00  Active        Socket: Connection refused
1006-  BGP state:          Active
   Neighbor address: fe80::9999%wg_peer2
   Neighbor AS:      4242421234
   Local AS:         4242423367
1002-ibgp_hk    BGP        ---        up     2026-12-01 01:00:00  Established
1006-  BGP state:          Established
   Neighbor address: fdb2:ccc1:c5d1:2::1
   Neighbor AS:      4242423367
   Local AS:         4242423367
   Channel ipv4
     State:          UP
     Table:          master4
     Routes:         920 imported, 1350 exported, 900 preferred
   Channel ipv6
     State:          UP
     Table:          master6
     Routes:         840 imported, 1180 exported, 820 preferred
1002-peer_same_as BGP      ---        down   2026-12-08 12:00:00
1006-  BGP state:          Down
   Neighbor AS:      4242423367
   Local AS:         4242423367
0000 
`

	c := newMockPipeClient(t, func(cmd string) string {
		if cmd != "show protocols all" {
			return "9001 Unexpected command\n"
		}
		return sample
	})

	info, err := c.ShowProtocolsAll(context.Background(), 4242423367, map[string]string{
		"ibgp_hk": "hk",
	})
	if err != nil {
		t.Fatalf("ShowProtocolsAll() error = %v", err)
	}
	if info.ROAV4 != 4820 || info.ROAV6 != 4390 {
		t.Errorf("ROA counts = (%d, %d), want (4820, 4390)", info.ROAV4, info.ROAV6)
	}
	wantROAUpdated := time.Date(2026, 12, 1, 0, 0, 1, 0, time.Local).UTC().Format(time.RFC3339)
	if info.ROAUpdatedAt != wantROAUpdated {
		t.Errorf("ROAUpdatedAt = %q, want %s", info.ROAUpdatedAt, wantROAUpdated)
	}
	if len(info.EbgpPeers) != 2 {
		t.Fatalf("len(EbgpPeers) = %d, want 2", len(info.EbgpPeers))
	}
	if len(info.IbgpPeers) != 2 {
		t.Fatalf("len(IbgpPeers) = %d, want 2", len(info.IbgpPeers))
	}

	p1 := info.EbgpPeers[0]
	if p1.Name != "dn42_peer1" || p1.ASN != 4242423914 || p1.State != model.PeerStateEstablished {
		t.Errorf("unexpected eBGP peer1: %+v", p1)
	}
	if p1.IPv4Imported != 1350 || p1.IPv4Exported != 1 || p1.IPv6Imported != 1180 || p1.IPv6Exported != 1 {
		t.Errorf("unexpected peer1 route counts: %+v", p1)
	}
	if strings.Contains(p1.Info, "203.0.113.99") || strings.Contains(p1.Name, "203.0.113.99") {
		t.Errorf("peer public endpoint IP leaked into peer1: %+v", p1)
	}

	p2 := info.EbgpPeers[1]
	if p2.State != model.PeerStateActive {
		t.Errorf("peer2 state = %q, want active", p2.State)
	}

	ibgp1 := info.IbgpPeers[0]
	if ibgp1.Name != "ibgp_hk" || ibgp1.PeerNodeID != "hk" || ibgp1.State != model.PeerStateEstablished {
		t.Errorf("unexpected ibgp1: %+v", ibgp1)
	}
	if ibgp1.IPv4Imported != 920 || ibgp1.IPv6Exported != 1180 {
		t.Errorf("unexpected ibgp1 counts: %+v", ibgp1)
	}
	ibgp2 := info.IbgpPeers[1]
	if ibgp2.State != model.PeerStateDown {
		t.Errorf("ibgp2 state = %q, want down", ibgp2.State)
	}
}

func TestSocketClient_ShowRouteCount(t *testing.T) {
	c := newMockPipeClient(t, func(cmd string) string {
		if cmd == "show route table master4 count" {
			return "0014 2840 of 2840 routes for 1420 networks in table master4\n"
		}
		return "1007-1205 of 2410 routes for 1205 networks in table master6\n0000 \n"
	})

	v4, err := c.ShowRouteCount(context.Background(), "master4")
	if err != nil || v4 != 1420 {
		t.Fatalf("master4 count = (%d, %v), want (1420, nil)", v4, err)
	}

	v6, err := c.ShowRouteCount(context.Background(), "master6")
	if err != nil || v6 != 1205 {
		t.Fatalf("master6 count = (%d, %v), want (1205, nil)", v6, err)
	}
}

func TestSocketClient_ShowRouteFor(t *testing.T) {
	const routeSample = `1007-Table master4:
 172.20.0.0/24        unicast [dn42_kioubit 2026-12-01 04:12:00 from fe80::3914] * (100) [AS4242420001i]
 	via fe80::3914 on wg_kioubit
1008-	Type: BGP univ
1012-	BGP.origin: IGP
 	BGP.as_path: 4242423914 4242420001
 	BGP.next_hop: fe80::3914
 	BGP.local_pref: 100
 	BGP.med: 15
 	BGP.community: (64511,21) (64511,41)
 	BGP.large_community: (4242423914, 100, 1)
1007-                     unicast [ibgp_hk 2026-12-02 09:00:00 from fdb2:ccc1:c5d1:2::1] (100/10) [AS4242420001i]
 	via 172.20.17.67 on wg_hk
1008-	Type: BGP univ
1012-	BGP.origin: IGP
 	BGP.as_path: 4242421818 4242420001
 	BGP.local_pref: 90
0000 
`

	c := newMockPipeClient(t, func(cmd string) string {
		if cmd == "show route table master4 for 172.20.0.53 all" {
			return routeSample
		}
		return "8001 Network not in table\n"
	})

	routes, raw, err := c.ShowRouteFor(context.Background(), "master4", "172.20.0.53")
	if err != nil {
		t.Fatalf("ShowRouteFor() error = %v", err)
	}
	if len(routes) != 2 {
		t.Fatalf("len(routes) = %d, want 2", len(routes))
	}
	if !strings.Contains(raw, "BGP.as_path: 4242423914 4242420001") {
		t.Errorf("raw output missing expected content: %q", raw)
	}

	r0 := routes[0]
	if r0.Prefix != "172.20.0.0/24" || !r0.Primary || r0.Protocol != "dn42_kioubit" || r0.Preference != 100 {
		t.Errorf("unexpected primary route: %+v", r0)
	}
	if r0.Via != "fe80::3914" || r0.Interface != "wg_kioubit" || r0.From != "fe80::3914" {
		t.Errorf("unexpected nexthop fields: %+v", r0)
	}
	if len(r0.ASPath) != 2 || r0.ASPath[0] != 4242423914 || r0.ASPath[1] != 4242420001 {
		t.Errorf("unexpected ASPath: %v", r0.ASPath)
	}
	if len(r0.Communities) != 2 || len(r0.LargeCommunities) != 1 || r0.LocalPref != 100 || r0.MED != 15 || r0.Origin != "IGP" {
		t.Errorf("unexpected BGP attributes: %+v", r0)
	}

	r1 := routes[1]
	if r1.Prefix != "172.20.0.0/24" || r1.Primary || r1.Protocol != "ibgp_hk" || r1.Preference != 100 || r1.LocalPref != 90 {
		t.Errorf("unexpected secondary route: %+v", r1)
	}

	// 8001 Network not in table should return empty slice without error.
	emptyRoutes, emptyRaw, err := c.ShowRouteFor(context.Background(), "master4", "172.20.99.99")
	if err != nil {
		t.Fatalf("ShowRouteFor(not found) unexpected error = %v", err)
	}
	if len(emptyRoutes) != 0 || emptyRaw != "Network not in table" {
		t.Errorf("unexpected not-found result: routes=%v raw=%q", emptyRoutes, emptyRaw)
	}
}

func TestSocketClient_RejectsCommandInjection(t *testing.T) {
	c := newMockPipeClient(t, func(cmd string) string { return "0000 \n" })
	if _, err := c.Command(context.Background(), "show status\nconfigure"); err == nil {
		t.Fatalf("expected error for command with newline")
	}
}

func TestParseProtocolsAll_ROAUpdatedAtLatestAndRPKI(t *testing.T) {
	lines := []string{
		"Name       Proto      Table      State  Since         Info",
		"dn42_roa4  Static     roa_v4     up     2026-12-01 00:00:01",
		"  Channel roa4",
		"    Table: roa_v4",
		"    Routes: 100 imported, 0 exported, 100 preferred",
		"rpki_main  RPKI       ---        up     2026-12-10 09:15:00  Established",
		"  Channel roa6",
		"    Table: roa_v6",
		"    Routes: 200 imported, 0 exported, 200 preferred",
	}

	info := ParseProtocolsAll(lines, 4242423367, nil)
	if info.ROAV4 != 100 || info.ROAV6 != 200 {
		t.Errorf("ROA counts = (%d, %d), want (100, 200)", info.ROAV4, info.ROAV6)
	}
	wantLatest := time.Date(2026, 12, 10, 9, 15, 0, 0, time.Local).UTC().Format(time.RFC3339)
	if info.ROAUpdatedAt != wantLatest {
		t.Errorf("ROAUpdatedAt = %q, want %s", info.ROAUpdatedAt, wantLatest)
	}

	// No ROA/RPKI protocol present leaves ROAUpdatedAt empty.
	bgpOnly := ParseProtocolsAll([]string{
		"dn42_peer  BGP  ---  up  2026-12-10 09:15:00  Established",
		"  Neighbor AS: 4242421234",
	}, 4242423367, nil)
	if bgpOnly.ROAUpdatedAt != "" {
		t.Errorf("expected empty ROAUpdatedAt for BGP-only protocols, got %q", bgpOnly.ROAUpdatedAt)
	}
}

func TestSocketClient_ShowRouteForDetail(t *testing.T) {
	var seenCmds []string
	c := newMockPipeClient(t, func(cmd string) string {
		seenCmds = append(seenCmds, cmd)
		return "1007-Table master4:\n 172.20.0.0/24 unicast [dn42_peer 2026-12-01 04:12:00] * (100)\n0000 \n"
	})

	if _, _, err := c.ShowRouteForDetail(context.Background(), "master4", "172.20.0.53", false); err != nil {
		t.Fatalf("ShowRouteForDetail(false) error = %v", err)
	}
	if _, _, err := c.ShowRouteForDetail(context.Background(), "master4", "172.20.0.53", true); err != nil {
		t.Fatalf("ShowRouteForDetail(true) error = %v", err)
	}
	if len(seenCmds) != 2 {
		t.Fatalf("seenCmds = %v", seenCmds)
	}
	if seenCmds[0] != "show route table master4 for 172.20.0.53" {
		t.Errorf("detail=false cmd = %q, want without 'all'", seenCmds[0])
	}
	if seenCmds[1] != "show route table master4 for 172.20.0.53 all" {
		t.Errorf("detail=true cmd = %q, want with 'all'", seenCmds[1])
	}
}
