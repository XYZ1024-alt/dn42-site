package bird

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/model"
)

var (
	reBirdVersion    = regexp.MustCompile(`^BIRD\s+(\S+)`)
	reRouterID       = regexp.MustCompile(`^Router ID is\s+(\S+)`)
	reServerTime     = regexp.MustCompile(`^Current server time is\s+(.+)$`)
	reLastReboot     = regexp.MustCompile(`^Last reboot on\s+(.+)$`)
	reLastReconfig   = regexp.MustCompile(`^Last reconfiguration on\s+(.+)$`)
	reRouteNetworks  = regexp.MustCompile(`(\d+)\s+of\s+(\d+)\s+routes\s+for\s+(\d+)\s+networks`)
	reRouteOnly      = regexp.MustCompile(`(\d+)\s+routes`)
	reImportedCount  = regexp.MustCompile(`(\d+)\s+imported`)
	reExportedCount  = regexp.MustCompile(`(\d+)\s+exported`)
	reRouteHeader    = regexp.MustCompile(`^(?:(\S+)\s+)?(unicast|blackhole|unreachable|prohibited)\s+\[(\S+)\s+([^\]]+?)(?:\s+from\s+(\S+))?\]\s*(\*)?\s*\((\d+)(?:/\d+)?\)`)
	reViaOn          = regexp.MustCompile(`^via\s+(\S+)\s+on\s+(\S+)`)
	reViaOnly        = regexp.MustCompile(`^via\s+(\S+)$`)
	reDevOnly        = regexp.MustCompile(`^dev\s+(\S+)`)
	reCommunityTuple = regexp.MustCompile(`\([^)]+\)`)
	reDateToken      = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	reTimeToken      = regexp.MustCompile(`^\d{2}:\d{2}:\d{2}(?:\.\d+)?$`)
)

var (
	birdZonedTimeLayouts = []string{
		time.RFC3339,
		time.RFC3339Nano,
	}
	birdLocalTimeLayouts = []string{
		"2006-01-02 15:04:05.000",
		"2006-01-02 15:04:05.000000",
		"2006-01-02 15:04:05",
		"02-01-2006 15:04:05",
	}
)

// ParseStatus parses the output lines of BIRD `show status`.
func ParseStatus(lines []string) StatusInfo {
	var info StatusInfo
	for _, raw := range lines {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		if m := reBirdVersion.FindStringSubmatch(line); m != nil && info.BirdVersion == "" {
			info.BirdVersion = m[1]
			continue
		}
		if m := reRouterID.FindStringSubmatch(line); m != nil {
			info.RouterID = m[1]
			continue
		}
		if m := reServerTime.FindStringSubmatch(line); m != nil {
			if ts, ok := parseBirdTime(m[1]); ok {
				info.ServerTime = ts
			}
			continue
		}
		if m := reLastReboot.FindStringSubmatch(line); m != nil {
			if ts, ok := parseBirdTime(m[1]); ok {
				info.LastReboot = ts
			}
			continue
		}
		if m := reLastReconfig.FindStringSubmatch(line); m != nil {
			val := strings.TrimSpace(m[1])
			if ts, ok := parseBirdTime(val); ok {
				info.LastReconfig = ts.UTC().Format(time.RFC3339)
			} else {
				info.LastReconfig = val
			}
			continue
		}
	}

	if !info.LastReboot.IsZero() {
		ref := info.ServerTime
		if ref.IsZero() {
			ref = time.Now().UTC()
		}
		uptime := int64(ref.Sub(info.LastReboot).Seconds())
		if uptime < 0 {
			uptime = 0
		}
		info.UptimeSeconds = uptime
	}
	return info
}

type protocolDraft struct {
	name          string
	proto         string
	headerTable   string
	headerState   string
	since         string
	headerInfo    string
	bgpState      string
	neighborASN   uint32
	localASN      uint32
	ipv4Imported  int
	ipv4Exported  int
	ipv6Imported  int
	ipv6Exported  int
	roa4Imported  int
	roa6Imported  int
	hasROAChannel bool
	activeChannel string
	activeTable   string
}

// ParseProtocolsAll parses `show protocols all` into eBGP peers, iBGP peers, and ROA counts.
// Peer public endpoint IPs (Neighbor address / Source address) are intentionally ignored.
func ParseProtocolsAll(lines []string, ownASN uint32, ibgpPeerMap map[string]string) ProtocolsInfo {
	result := ProtocolsInfo{
		EbgpPeers: []model.EbgpPeer{},
		IbgpPeers: []model.IbgpPeer{},
	}

	var drafts []*protocolDraft
	var cur *protocolDraft

	for _, raw := range lines {
		if strings.TrimSpace(raw) == "" {
			continue
		}

		// Protocol summary header line has no leading whitespace.
		if !strings.HasPrefix(raw, " ") && !strings.HasPrefix(raw, "\t") {
			trimmed := strings.TrimSpace(raw)
			if strings.HasPrefix(trimmed, "Name ") && strings.Contains(trimmed, "Proto") {
				continue
			}
			if d, ok := parseProtocolHeaderLine(trimmed); ok {
				cur = d
				drafts = append(drafts, cur)
				continue
			}
		}

		if cur == nil {
			continue
		}

		trimmed := strings.TrimSpace(raw)
		switch {
		case strings.HasPrefix(trimmed, "Channel "):
			cur.activeChannel = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(trimmed, "Channel ")))
			cur.activeTable = ""
			if cur.activeChannel == "roa4" || cur.activeChannel == "roa6" {
				cur.hasROAChannel = true
			}
		case strings.HasPrefix(trimmed, "Table:"):
			cur.activeTable = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(trimmed, "Table:")))
			if strings.Contains(cur.activeTable, "roa") {
				cur.hasROAChannel = true
			}
		case strings.HasPrefix(trimmed, "BGP state:"):
			cur.bgpState = strings.TrimSpace(strings.TrimPrefix(trimmed, "BGP state:"))
		case strings.HasPrefix(trimmed, "Neighbor AS:"):
			val := strings.TrimSpace(strings.TrimPrefix(trimmed, "Neighbor AS:"))
			if asn, err := strconv.ParseUint(val, 10, 32); err == nil {
				cur.neighborASN = uint32(asn)
			}
		case strings.HasPrefix(trimmed, "Local AS:"):
			val := strings.TrimSpace(strings.TrimPrefix(trimmed, "Local AS:"))
			if asn, err := strconv.ParseUint(val, 10, 32); err == nil {
				cur.localASN = uint32(asn)
			}
		case strings.HasPrefix(trimmed, "Routes:"):
			imp, exp := parseChannelRoutes(trimmed)
			switch {
			case cur.activeChannel == "ipv4":
				cur.ipv4Imported = imp
				cur.ipv4Exported = exp
			case cur.activeChannel == "ipv6":
				cur.ipv6Imported = imp
				cur.ipv6Exported = exp
			case cur.activeChannel == "roa4" || strings.Contains(cur.activeTable, "roa_v4") || cur.activeTable == "roa4":
				cur.roa4Imported += imp
			case cur.activeChannel == "roa6" || strings.Contains(cur.activeTable, "roa_v6") || cur.activeTable == "roa6":
				cur.roa6Imported += imp
			}
		}
	}

	var latestROATime time.Time
	var fallbackROASince string

	for _, d := range drafts {
		result.ROAV4 += d.roa4Imported
		result.ROAV6 += d.roa6Imported

		if isROAProtocol(d) && strings.TrimSpace(d.since) != "" {
			if ts, ok := parseBirdTime(d.since); ok {
				if latestROATime.IsZero() || ts.After(latestROATime) {
					latestROATime = ts
				}
			} else if fallbackROASince == "" {
				fallbackROASince = strings.TrimSpace(d.since)
			}
		}

		if !strings.EqualFold(d.proto, "BGP") {
			continue
		}

		effectiveOwnASN := ownASN
		if effectiveOwnASN == 0 {
			effectiveOwnASN = d.localASN
		}

		normalizedState := normalizeBGPState(d.headerState, d.bgpState, d.headerInfo)
		infoText := d.bgpState
		if infoText == "" {
			infoText = d.headerInfo
		}
		if infoText == "" {
			infoText = d.headerState
		}

		isIBGP := (effectiveOwnASN > 0 && d.neighborASN == effectiveOwnASN) ||
			strings.HasPrefix(strings.ToLower(d.name), "ibgp")

		if isIBGP {
			result.IbgpPeers = append(result.IbgpPeers, model.IbgpPeer{
				Name:         d.name,
				PeerNodeID:   resolveIBGPPeerNodeID(d.name, ibgpPeerMap),
				State:        normalizedState,
				Info:         infoText,
				Since:        formatSinceTimestamp(d.since),
				IPv4Imported: d.ipv4Imported,
				IPv4Exported: d.ipv4Exported,
				IPv6Imported: d.ipv6Imported,
				IPv6Exported: d.ipv6Exported,
			})
			continue
		}

		result.EbgpPeers = append(result.EbgpPeers, model.EbgpPeer{
			Name:         d.name,
			ASN:          d.neighborASN,
			State:        normalizedState,
			Info:         infoText,
			Since:        formatSinceTimestamp(d.since),
			IPv4Imported: d.ipv4Imported,
			IPv4Exported: d.ipv4Exported,
			IPv6Imported: d.ipv6Imported,
			IPv6Exported: d.ipv6Exported,
		})
	}

	if !latestROATime.IsZero() {
		result.ROAUpdatedAt = latestROATime.UTC().Format(time.RFC3339)
	} else if fallbackROASince != "" {
		result.ROAUpdatedAt = fallbackROASince
	}

	return result
}

func isROAProtocol(d *protocolDraft) bool {
	if strings.EqualFold(d.proto, "BGP") {
		return false
	}
	if d.hasROAChannel || d.roa4Imported > 0 || d.roa6Imported > 0 {
		return true
	}
	if strings.EqualFold(d.proto, "RPKI") {
		return true
	}
	if strings.Contains(strings.ToLower(d.headerTable), "roa") {
		return true
	}
	lowerName := strings.ToLower(d.name)
	return strings.Contains(lowerName, "roa") || strings.Contains(lowerName, "rpki")
}

func parseProtocolHeaderLine(line string) (*protocolDraft, bool) {
	fields := strings.Fields(line)
	if len(fields) < 5 {
		return nil, false
	}
	name := fields[0]
	proto := fields[1]
	// Table is fields[2], State is fields[3].
	state := fields[3]
	switch strings.ToLower(state) {
	case "up", "down", "start", "flush", "stop":
	default:
		return nil, false
	}

	sinceIdx := 4
	since := fields[sinceIdx]
	infoStart := sinceIdx + 1
	if infoStart < len(fields) && reDateToken.MatchString(since) && reTimeToken.MatchString(fields[infoStart]) {
		since = since + " " + fields[infoStart]
		infoStart++
	}
	info := ""
	if infoStart < len(fields) {
		info = strings.Join(fields[infoStart:], " ")
	}

	return &protocolDraft{
		name:        name,
		proto:       proto,
		headerTable: fields[2],
		headerState: state,
		since:       since,
		headerInfo:  info,
	}, true
}

func parseChannelRoutes(line string) (imported, exported int) {
	if m := reImportedCount.FindStringSubmatch(line); m != nil {
		if n, err := strconv.Atoi(m[1]); err == nil {
			imported = n
		}
	}
	if m := reExportedCount.FindStringSubmatch(line); m != nil {
		if n, err := strconv.Atoi(m[1]); err == nil {
			exported = n
		}
	}
	return imported, exported
}

func normalizeBGPState(protoState, bgpState, headerInfo string) string {
	candidates := []string{bgpState, headerInfo}
	for _, raw := range candidates {
		s := strings.ToLower(strings.TrimSpace(raw))
		if s == "" {
			continue
		}
		switch {
		case strings.Contains(s, "established"):
			return model.PeerStateEstablished
		case strings.Contains(s, "active") || strings.Contains(s, "passive"):
			return model.PeerStateActive
		case strings.Contains(s, "connect") || strings.Contains(s, "opensent") || strings.Contains(s, "openconfirm"):
			return model.PeerStateConnect
		case strings.Contains(s, "idle"):
			return model.PeerStateIdle
		case strings.Contains(s, "down") || strings.Contains(s, "shutdown") || strings.Contains(s, "close"):
			return model.PeerStateDown
		}
	}

	switch strings.ToLower(strings.TrimSpace(protoState)) {
	case "down", "stop":
		return model.PeerStateDown
	case "start":
		return model.PeerStateConnect
	default:
		return model.PeerStateUnknown
	}
}

func resolveIBGPPeerNodeID(protoName string, peerMap map[string]string) string {
	if len(peerMap) > 0 {
		if id, ok := peerMap[protoName]; ok && id != "" {
			return id
		}
		lower := strings.ToLower(protoName)
		for k, v := range peerMap {
			if strings.ToLower(k) == lower && v != "" {
				return v
			}
		}
	}

	cleaned := strings.ToLower(protoName)
	cleaned = strings.TrimPrefix(cleaned, "ibgp_")
	cleaned = strings.TrimPrefix(cleaned, "ibgp-")
	cleaned = strings.TrimPrefix(cleaned, "ibgp")
	cleaned = strings.TrimLeft(cleaned, "_-")
	cleaned = strings.ReplaceAll(cleaned, "_", "-")
	if cleaned == "" {
		return protoName
	}
	return cleaned
}

// ParseRouteCount extracts the total network/route count from `show route table <t> count`.
func ParseRouteCount(lines []string) (int, error) {
	for _, raw := range lines {
		line := strings.TrimSpace(raw)
		if m := reRouteNetworks.FindStringSubmatch(line); m != nil {
			n, err := strconv.Atoi(m[3])
			if err == nil {
				return n, nil
			}
		}
		if m := reRouteOnly.FindStringSubmatch(line); m != nil {
			n, err := strconv.Atoi(m[1])
			if err == nil {
				return n, nil
			}
		}
	}
	return 0, fmt.Errorf("route count not found in bird output")
}

// ParseRoutes parses `show route ... all` output into structured RouteEntry records.
func ParseRoutes(lines []string) []model.RouteEntry {
	routes := []model.RouteEntry{}
	var current *model.RouteEntry
	currentPrefix := ""

	for _, raw := range lines {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" || strings.HasPrefix(trimmed, "Table ") {
			continue
		}

		if m := reRouteHeader.FindStringSubmatch(trimmed); m != nil {
			prefix := strings.TrimSpace(m[1])
			if prefix != "" {
				currentPrefix = prefix
			} else {
				prefix = currentPrefix
			}
			pref, _ := strconv.Atoi(m[7])
			entry := model.RouteEntry{
				Prefix:           prefix,
				Protocol:         m[3],
				Primary:          m[6] == "*",
				Preference:       pref,
				From:             strings.TrimSpace(m[5]),
				Age:              strings.TrimSpace(m[4]),
				ASPath:           []uint32{},
				Communities:      []string{},
				LargeCommunities: []string{},
			}
			routes = append(routes, entry)
			current = &routes[len(routes)-1]
			continue
		}

		if current == nil {
			continue
		}

		switch {
		case reViaOn.MatchString(trimmed):
			m := reViaOn.FindStringSubmatch(trimmed)
			current.Via = m[1]
			current.Interface = m[2]
		case reViaOnly.MatchString(trimmed):
			m := reViaOnly.FindStringSubmatch(trimmed)
			current.Via = m[1]
		case reDevOnly.MatchString(trimmed):
			m := reDevOnly.FindStringSubmatch(trimmed)
			current.Interface = m[1]
		case strings.HasPrefix(trimmed, "BGP.origin:"):
			current.Origin = strings.TrimSpace(strings.TrimPrefix(trimmed, "BGP.origin:"))
		case strings.HasPrefix(trimmed, "BGP.as_path:"):
			current.ASPath = parseASPath(strings.TrimPrefix(trimmed, "BGP.as_path:"))
		case strings.HasPrefix(trimmed, "BGP.local_pref:"):
			val := strings.TrimSpace(strings.TrimPrefix(trimmed, "BGP.local_pref:"))
			if n, err := strconv.Atoi(val); err == nil {
				current.LocalPref = n
			}
		case strings.HasPrefix(trimmed, "BGP.med:"):
			val := strings.TrimSpace(strings.TrimPrefix(trimmed, "BGP.med:"))
			if n, err := strconv.Atoi(val); err == nil {
				current.MED = n
			}
		case strings.HasPrefix(trimmed, "BGP.community:"):
			current.Communities = parseCommunityTuples(strings.TrimPrefix(trimmed, "BGP.community:"))
		case strings.HasPrefix(trimmed, "BGP.large_community:"):
			current.LargeCommunities = parseCommunityTuples(strings.TrimPrefix(trimmed, "BGP.large_community:"))
		case strings.HasPrefix(trimmed, "BGP.next_hop:") && current.Via == "":
			hops := strings.Fields(strings.TrimPrefix(trimmed, "BGP.next_hop:"))
			if len(hops) > 0 {
				current.Via = hops[0]
			}
		}
	}

	return routes
}

func parseASPath(raw string) []uint32 {
	out := []uint32{}
	cleaned := strings.NewReplacer("{", " ", "}", " ", ",", " ", "(", " ", ")", " ").Replace(raw)
	for _, tok := range strings.Fields(cleaned) {
		n, err := strconv.ParseUint(tok, 10, 32)
		if err != nil {
			continue
		}
		out = append(out, uint32(n))
	}
	return out
}

func parseCommunityTuples(raw string) []string {
	matches := reCommunityTuple.FindAllString(raw, -1)
	if len(matches) == 0 {
		return []string{}
	}
	out := make([]string, 0, len(matches))
	for _, m := range matches {
		out = append(out, strings.TrimSpace(m))
	}
	return out
}

func parseBirdTime(raw string) (time.Time, bool) {
	val := strings.TrimSpace(raw)
	if val == "" {
		return time.Time{}, false
	}
	for _, layout := range birdZonedTimeLayouts {
		if ts, err := time.Parse(layout, val); err == nil {
			return ts, true
		}
	}
	for _, layout := range birdLocalTimeLayouts {
		if ts, err := time.ParseInLocation(layout, val, time.Local); err == nil {
			return ts, true
		}
	}
	return time.Time{}, false
}

func formatSinceTimestamp(raw string) string {
	val := strings.TrimSpace(raw)
	if ts, ok := parseBirdTime(val); ok {
		return ts.UTC().Format(time.RFC3339)
	}
	return val
}
