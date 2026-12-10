package model

const (
	NodeStatusOnline   = "online"
	NodeStatusDegraded = "degraded"
	NodeStatusOffline  = "offline"

	PeerStateEstablished = "established"
	PeerStateActive      = "active"
	PeerStateConnect     = "connect"
	PeerStateIdle        = "idle"
	PeerStateDown        = "down"
	PeerStateUnknown     = "unknown"

	FamilyIPv4 = "ipv4"
	FamilyIPv6 = "ipv6"

	ToolPing = "ping"
	ToolMTR  = "mtr"

	ErrCodeInvalidTarget    = "INVALID_TARGET"
	ErrCodeTargetNotAllowed = "TARGET_NOT_ALLOWED"
	ErrCodeRateLimited      = "RATE_LIMITED"
	ErrCodeNodeOffline      = "NODE_OFFLINE"
	ErrCodeUpstreamError    = "UPSTREAM_ERROR"
)

type HealthResponse struct {
	Status string `json:"status"`
}

type APIErrorDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type APIErrorResponse struct {
	Error APIErrorDetail `json:"error"`
}

type InfoResponse struct {
	Network NetworkInfo `json:"network"`
	Nodes   []NodeInfo  `json:"nodes"`
}

type NetworkInfo struct {
	Name     string        `json:"name"`
	ASN      uint32        `json:"asn"`
	IPv4CIDR string        `json:"ipv4Cidr"`
	IPv6CIDR string        `json:"ipv6Cidr"`
	Policy   NetworkPolicy `json:"policy"`
	Contacts []ContactInfo `json:"contacts"`
}

type NetworkPolicy struct {
	MPBGP           bool   `json:"mpBgp"`
	ExtendedNextHop bool   `json:"extendedNextHop"`
	IPv6LinkLocal   bool   `json:"ipv6LinkLocal"`
	ROAEnforced     bool   `json:"roaEnforced"`
	NonTransit      bool   `json:"nonTransit"`
	ImportLimit     int    `json:"importLimit"`
	TunnelType      string `json:"tunnelType"`
}

type ContactInfo struct {
	Type  string `json:"type"`
	Label string `json:"label"`
	URL   string `json:"url"`
}

type NodeInfo struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Region      string   `json:"region"`
	CountryCode string   `json:"countryCode"`
	Latitude    *float64 `json:"latitude,omitempty"`
	Longitude   *float64 `json:"longitude,omitempty"`
	Role        string   `json:"role"`
	PeeringOpen bool     `json:"peeringOpen"`
	IPStack     string   `json:"ipStack"`
	Endpoint    string   `json:"endpoint"`
	WGPublicKey string   `json:"wgPublicKey"`
	DN42IPv4    string   `json:"dn42Ipv4"`
	DN42IPv6    string   `json:"dn42Ipv6"`
	LinkLocal   string   `json:"linkLocal"`
	PortHint    string   `json:"portHint"`
}

type StatusResponse struct {
	UpdatedAt string        `json:"updatedAt"`
	Summary   StatusSummary `json:"summary"`
	Nodes     []NodeStatus  `json:"nodes"`
}

type StatusSummary struct {
	TotalNodes           int `json:"totalNodes"`
	OnlineNodes          int `json:"onlineNodes"`
	TotalEbgpPeers       int `json:"totalEbgpPeers"`
	EstablishedEbgpPeers int `json:"establishedEbgpPeers"`
	TotalIPv4Routes      int `json:"totalIpv4Routes"`
	TotalIPv6Routes      int `json:"totalIpv6Routes"`
}

type NodeStatus struct {
	ID            string      `json:"id"`
	Name          string      `json:"name"`
	Region        string      `json:"region"`
	CountryCode   string      `json:"countryCode"`
	Role          string      `json:"role"`
	Status        string      `json:"status"`
	Error         string      `json:"error"`
	LatencyMs     int64       `json:"latencyMs"`
	BirdVersion   string      `json:"birdVersion"`
	RouterID      string      `json:"routerId"`
	UptimeSeconds int64       `json:"uptimeSeconds"`
	LastReconfig  string      `json:"lastReconfig"`
	ROA           ROAStatus   `json:"roa"`
	Routes        RouteCounts `json:"routes"`
	EbgpPeers     []EbgpPeer  `json:"ebgpPeers"`
	IbgpPeers     []IbgpPeer  `json:"ibgpPeers"`
}

type ROAStatus struct {
	V4Count   int    `json:"v4Count"`
	V6Count   int    `json:"v6Count"`
	UpdatedAt string `json:"updatedAt"`
}

type RouteCounts struct {
	IPv4 int `json:"ipv4"`
	IPv6 int `json:"ipv6"`
}

type EbgpPeer struct {
	Name         string `json:"name"`
	ASN          uint32 `json:"asn"`
	State        string `json:"state"`
	Info         string `json:"info"`
	Since        string `json:"since"`
	IPv4Imported int    `json:"ipv4Imported"`
	IPv4Exported int    `json:"ipv4Exported"`
	IPv6Imported int    `json:"ipv6Imported"`
	IPv6Exported int    `json:"ipv6Exported"`
}

type IbgpPeer struct {
	Name         string `json:"name"`
	PeerNodeID   string `json:"peerNodeId"`
	State        string `json:"state"`
	Info         string `json:"info"`
	Since        string `json:"since"`
	IPv4Imported int    `json:"ipv4Imported"`
	IPv4Exported int    `json:"ipv4Exported"`
	IPv6Imported int    `json:"ipv6Imported"`
	IPv6Exported int    `json:"ipv6Exported"`
}

type LGRouteRequest struct {
	NodeID string `json:"nodeId"`
	Target string `json:"target"`
	Detail bool   `json:"detail"`
}

type LGRouteResponse struct {
	NodeID     string       `json:"nodeId"`
	Target     string       `json:"target"`
	Family     string       `json:"family"`
	ResolvedIP string       `json:"resolvedIp"`
	QueriedAt  string       `json:"queriedAt"`
	Routes     []RouteEntry `json:"routes"`
	Raw        string       `json:"raw"`
}

type RouteEntry struct {
	Prefix           string   `json:"prefix"`
	Protocol         string   `json:"protocol"`
	Primary          bool     `json:"primary"`
	Preference       int      `json:"preference"`
	Via              string   `json:"via"`
	Interface        string   `json:"interface"`
	From             string   `json:"from"`
	Age              string   `json:"age"`
	ASPath           []uint32 `json:"asPath"`
	Communities      []string `json:"communities"`
	LargeCommunities []string `json:"largeCommunities"`
	Origin           string   `json:"origin"`
	LocalPref        int      `json:"localPref"`
	MED              int      `json:"med"`
}

type LGStreamMeta struct {
	NodeID     string `json:"nodeId"`
	Tool       string `json:"tool"`
	Target     string `json:"target"`
	ResolvedIP string `json:"resolvedIp"`
	Family     string `json:"family"`
	StartedAt  string `json:"startedAt"`
}

type LGStreamLine struct {
	Seq  int    `json:"seq"`
	Text string `json:"text"`
}

type LGStreamDone struct {
	ExitCode   int   `json:"exitCode"`
	DurationMs int64 `json:"durationMs"`
}

type LGStreamProgress struct {
	Phase       string `json:"phase"`
	Step        int    `json:"step"`
	TotalSteps  int    `json:"totalSteps"`
	Detail      string `json:"detail"`
	ElapsedMs   int64  `json:"elapsedMs"`
	TimeLimitMs int64  `json:"timeLimitMs"`
}

type GeoPoint struct {
	City        string  `json:"city,omitempty"`
	Country     string  `json:"country,omitempty"`
	CountryCode string  `json:"countryCode,omitempty"`
	Latitude    float64 `json:"latitude"`
	Longitude   float64 `json:"longitude"`
}

type LGStreamMTR struct {
	NodeID     string           `json:"nodeId"`
	Target     string           `json:"target"`
	ResolvedIP string           `json:"resolvedIp"`
	Family     string           `json:"family"`
	Protocol   string           `json:"protocol"`
	StartedAt  string           `json:"startedAt"`
	DurationMs int64            `json:"durationMs"`
	Rounds     int              `json:"rounds"`
	Reached    bool             `json:"reached"`
	Origin     *GeoPoint        `json:"origin,omitempty"`
	Hops       []LGStreamMTRHop `json:"hops"`
}

type LGStreamMTRHop struct {
	TTL     int               `json:"ttl"`
	Sent    int               `json:"sent"`
	Recv    int               `json:"recv"`
	LossPct float64           `json:"lossPct"`
	LastMs  *float64          `json:"lastMs,omitempty"`
	AvgMs   *float64          `json:"avgMs,omitempty"`
	BestMs  *float64          `json:"bestMs,omitempty"`
	WorstMs *float64          `json:"worstMs,omitempty"`
	StdevMs *float64          `json:"stdevMs,omitempty"`
	Hosts   []LGStreamMTRHost `json:"hosts"`
}

type LGStreamMTRHost struct {
	IP       string         `json:"ip"`
	Hostname *string        `json:"hostname,omitempty"`
	ASN      *uint32        `json:"asn,omitempty"`
	ASNOrg   string         `json:"asnOrg,omitempty"`
	Replies  int            `json:"replies"`
	BestMs   *float64       `json:"bestMs,omitempty"`
	MPLS     []MTRMPLSLabel `json:"mpls"`
	Geo      *GeoPoint      `json:"geo,omitempty"`
}

type MTRMPLSLabel struct {
	Label  uint32 `json:"label"`
	TC     int    `json:"tc"`
	Bottom bool   `json:"bottom"`
	TTL    int    `json:"ttl"`
}

// AgentStatusResponse is returned by GET /agent/v1/status on each node agent.
type AgentStatusResponse struct {
	BirdVersion   string      `json:"birdVersion"`
	RouterID      string      `json:"routerId"`
	UptimeSeconds int64       `json:"uptimeSeconds"`
	LastReconfig  string      `json:"lastReconfig"`
	ROA           ROAStatus   `json:"roa"`
	Routes        RouteCounts `json:"routes"`
	EbgpPeers     []EbgpPeer  `json:"ebgpPeers"`
	IbgpPeers     []IbgpPeer  `json:"ibgpPeers"`
	Error         string      `json:"error"`
}

// AgentRouteRequest is sent to POST /agent/v1/lg/route.
type AgentRouteRequest struct {
	Target string `json:"target"`
	Family string `json:"family"`
	Detail bool   `json:"detail"`
}

// AgentRouteResponse is returned by POST /agent/v1/lg/route.
type AgentRouteResponse struct {
	Target string       `json:"target"`
	Family string       `json:"family"`
	Routes []RouteEntry `json:"routes"`
	Raw    string       `json:"raw"`
}
