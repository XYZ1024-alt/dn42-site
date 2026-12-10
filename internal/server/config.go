package server

import (
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/model"
	"gopkg.in/yaml.v3"
)

// Config holds the runtime configuration for dn42-server.
type Config struct {
	Listen         string          `yaml:"listen"`
	Mock           bool            `yaml:"mock"`
	TrustedProxies []string        `yaml:"trusted_proxies"`
	Cache          CacheConfig     `yaml:"cache"`
	RateLimit      RateLimitConfig `yaml:"rate_limit"`
	Network        NetworkConfig   `yaml:"network"`
	Nodes          []NodeConfig    `yaml:"nodes"`
}

// CacheConfig configures status caching and per-node query timeout.
type CacheConfig struct {
	StatusTTL   string `yaml:"status_ttl"`
	NodeTimeout string `yaml:"node_timeout"`
}

// RateLimitConfig configures LG request rate limiting and concurrency limits.
type RateLimitConfig struct {
	RequestsPerMinute     int `yaml:"requests_per_minute"`
	Burst                 int `yaml:"burst"`
	MaxGlobalConcurrentLG int `yaml:"max_global_concurrent_lg"`
	MaxNodeConcurrentLG   int `yaml:"max_node_concurrent_lg"`
}

// NetworkConfig defines static network metadata exposed by /api/v1/info.
type NetworkConfig struct {
	Name     string          `yaml:"name"`
	ASN      uint32          `yaml:"asn"`
	IPv4CIDR string          `yaml:"ipv4_cidr"`
	IPv6CIDR string          `yaml:"ipv6_cidr"`
	Policy   PolicyConfig    `yaml:"policy"`
	Contacts []ContactConfig `yaml:"contacts"`
}

// PolicyConfig defines peering policy attributes.
type PolicyConfig struct {
	MPBGP           bool   `yaml:"mp_bgp"`
	ExtendedNextHop bool   `yaml:"extended_next_hop"`
	IPv6LinkLocal   bool   `yaml:"ipv6_link_local"`
	ROAEnforced     bool   `yaml:"roa_enforced"`
	NonTransit      bool   `yaml:"non_transit"`
	ImportLimit     int    `yaml:"import_limit"`
	TunnelType      string `yaml:"tunnel_type"`
}

// ContactConfig defines a network contact channel.
type ContactConfig struct {
	Type  string `yaml:"type"`
	Label string `yaml:"label"`
	URL   string `yaml:"url"`
}

// NodeConfig defines both public peering metadata and private agent connection settings.
type NodeConfig struct {
	ID          string   `yaml:"id"`
	Name        string   `yaml:"name"`
	Region      string   `yaml:"region"`
	CountryCode string   `yaml:"country_code"`
	Latitude    *float64 `yaml:"latitude"`
	Longitude   *float64 `yaml:"longitude"`
	Role        string   `yaml:"role"`
	PeeringOpen bool     `yaml:"peering_open"`
	IPStack     string   `yaml:"ip_stack"`
	Endpoint    string   `yaml:"endpoint"`
	WGPublicKey string   `yaml:"wg_public_key"`
	DN42IPv4    string   `yaml:"dn42_ipv4"`
	DN42IPv6    string   `yaml:"dn42_ipv6"`
	LinkLocal   string   `yaml:"link_local"`
	PortHint    string   `yaml:"port_hint"`
	AgentURL    string   `yaml:"agent_url"`
	AgentToken  string   `yaml:"agent_token"`
}

// OriginGeo constructs a GeoPoint for this node if valid non-zero coordinates are configured.
func (n NodeConfig) OriginGeo() *model.GeoPoint {
	if n.Latitude == nil || n.Longitude == nil {
		return nil
	}
	lat, lon := *n.Latitude, *n.Longitude
	if (lat == 0 && lon == 0) || lat < -90 || lat > 90 || lon < -180 || lon > 180 {
		return nil
	}
	city := strings.TrimSpace(n.Region)
	if idx := strings.Index(city, ","); idx > 0 {
		city = strings.TrimSpace(city[:idx])
	}
	cc := strings.ToUpper(strings.TrimSpace(n.CountryCode))
	return &model.GeoPoint{
		City:        city,
		Country:     countryNameForCode(cc),
		CountryCode: cc,
		Latitude:    lat,
		Longitude:   lon,
	}
}

func countryNameForCode(code string) string {
	switch code {
	case "US":
		return "United States"
	case "HK":
		return "Hong Kong"
	case "JP":
		return "Japan"
	case "SG":
		return "Singapore"
	case "DE":
		return "Germany"
	case "NL":
		return "Netherlands"
	case "GB":
		return "United Kingdom"
	default:
		return code
	}
}

func floatPtr(v float64) *float64 { return &v }

// DefaultConfig returns the built-in XYZ1024 DN42 configuration (usable directly with --mock).
func DefaultConfig() Config {
	return Config{
		Listen: "127.0.0.1:8080",
		Mock:   false,
		TrustedProxies: []string{
			"127.0.0.1/32",
			"::1/128",
		},
		Cache: CacheConfig{
			StatusTTL:   "10s",
			NodeTimeout: "3s",
		},
		RateLimit: RateLimitConfig{
			RequestsPerMinute:     30,
			Burst:                 10,
			MaxGlobalConcurrentLG: 8,
			MaxNodeConcurrentLG:   4,
		},
		Network: NetworkConfig{
			Name:     "XYZ1024 DN42",
			ASN:      4242423367,
			IPv4CIDR: "172.20.17.64/27",
			IPv6CIDR: "fdb2:ccc1:c5d1::/48",
			Policy: PolicyConfig{
				MPBGP:           true,
				ExtendedNextHop: true,
				IPv6LinkLocal:   true,
				ROAEnforced:     true,
				NonTransit:      true,
				ImportLimit:     9000,
				TunnelType:      "WireGuard",
			},
			Contacts: []ContactConfig{
				{
					Type:  "telegram",
					Label: "@xyz1024bot",
					URL:   "https://t.me/xyz1024bot",
				},
			},
		},
		Nodes: []NodeConfig{
			{
				ID:          "us-sjc",
				Name:        "US · San Jose",
				Region:      "San Jose, US",
				CountryCode: "US",
				Latitude:    floatPtr(37.3382),
				Longitude:   floatPtr(-121.8863),
				Role:        "primary",
				PeeringOpen: true,
				IPStack:     "ipv4",
				Endpoint:    "us.dn42.skyw.dev",
				WGPublicKey: "sYtZx7c4B62qkwydf2+hs8aqtznhJDR92FTVpJ6DJmU=",
				DN42IPv4:    "172.20.17.65",
				DN42IPv6:    "fdb2:ccc1:c5d1::1",
				LinkLocal:   "fe80::3367",
				PortHint:    "20000 + last 4 digits of ASN",
				AgentURL:    "http://172.20.17.65:9367",
			},
			{
				ID:          "hk",
				Name:        "HK · Hong Kong",
				Region:      "Hong Kong",
				CountryCode: "HK",
				Latitude:    floatPtr(22.3193),
				Longitude:   floatPtr(114.1694),
				Role:        "edge",
				PeeringOpen: true,
				IPStack:     "dual-stack",
				Endpoint:    "hk.dn42.skyw.dev",
				WGPublicKey: "ZupjWDBLik3qpWljIFRlolR+LNt/OSgPTu/s+lS/zxw=",
				DN42IPv4:    "172.20.17.67",
				DN42IPv6:    "fdb2:ccc1:c5d1:2::1",
				LinkLocal:   "fe80::3367",
				PortHint:    "20000 + last 4 digits of ASN",
				AgentURL:    "http://127.0.0.1:9367",
			},
		},
	}
}

// LoadConfig loads server configuration from YAML (if provided), applies env overrides, and validates it.
func LoadConfig(path string, mockFlag bool) (Config, error) {
	cfg := DefaultConfig()

	if strings.TrimSpace(path) != "" {
		data, err := os.ReadFile(path)
		if err != nil {
			return Config{}, fmt.Errorf("read server config %q: %w", path, err)
		}
		// Reset default slices when loading an explicit config file so YAML replaces them cleanly.
		cfg.TrustedProxies = nil
		cfg.Network.Contacts = nil
		cfg.Nodes = nil
		if err := yaml.Unmarshal(data, &cfg); err != nil {
			return Config{}, fmt.Errorf("parse server config %q: %w", path, err)
		}
	}

	if v := strings.TrimSpace(os.Getenv("DN42_SERVER_LISTEN")); v != "" {
		cfg.Listen = v
	}
	if v := strings.TrimSpace(os.Getenv("DN42_MOCK")); v != "" {
		switch strings.ToLower(v) {
		case "1", "true", "yes":
			cfg.Mock = true
		case "0", "false", "no":
			cfg.Mock = false
		default:
			return Config{}, fmt.Errorf("parse DN42_MOCK %q: expected boolean", v)
		}
	}
	if mockFlag {
		cfg.Mock = true
	}

	for i := range cfg.Nodes {
		envKey := nodeTokenEnvKey(cfg.Nodes[i].ID)
		if tok := strings.TrimSpace(os.Getenv(envKey)); tok != "" {
			cfg.Nodes[i].AgentToken = tok
		}
	}

	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// Validate validates server configuration and applies safe defaults where appropriate.
func (c *Config) Validate() error {
	if strings.TrimSpace(c.Listen) == "" {
		c.Listen = "127.0.0.1:8080"
	}
	if len(c.TrustedProxies) == 0 {
		c.TrustedProxies = []string{"127.0.0.1/32", "::1/128"}
	}
	if _, err := c.StatusTTL(); err != nil {
		return fmt.Errorf("server config: invalid cache.status_ttl: %w", err)
	}
	if _, err := c.NodeTimeout(); err != nil {
		return fmt.Errorf("server config: invalid cache.node_timeout: %w", err)
	}
	if c.RateLimit.RequestsPerMinute <= 0 {
		c.RateLimit.RequestsPerMinute = 30
	}
	if c.RateLimit.Burst <= 0 {
		c.RateLimit.Burst = 10
	}
	if c.RateLimit.MaxGlobalConcurrentLG <= 0 {
		c.RateLimit.MaxGlobalConcurrentLG = 8
	}
	if c.RateLimit.MaxNodeConcurrentLG <= 0 {
		c.RateLimit.MaxNodeConcurrentLG = 4
	}
	if len(c.Nodes) == 0 {
		return fmt.Errorf("server config: at least one node must be configured")
	}

	seen := make(map[string]struct{}, len(c.Nodes))
	for i := range c.Nodes {
		n := &c.Nodes[i]
		n.ID = strings.TrimSpace(n.ID)
		if n.ID == "" {
			return fmt.Errorf("server config: node[%d].id must not be empty", i)
		}
		if _, dup := seen[n.ID]; dup {
			return fmt.Errorf("server config: duplicate node id %q", n.ID)
		}
		seen[n.ID] = struct{}{}
		n.AgentURL = strings.TrimRight(strings.TrimSpace(n.AgentURL), "/")
		if !c.Mock {
			if n.AgentURL == "" {
				return fmt.Errorf("server config: node %q requires agent_url when mock is false", n.ID)
			}
			if strings.TrimSpace(n.AgentToken) == "" {
				return fmt.Errorf("server config: node %q requires agent_token (or %s) when mock is false", n.ID, nodeTokenEnvKey(n.ID))
			}
		}
	}
	return nil
}

func (c Config) StatusTTL() (time.Duration, error) {
	return parsePositiveDuration(c.Cache.StatusTTL, 10*time.Second)
}

func (c Config) NodeTimeout() (time.Duration, error) {
	return parsePositiveDuration(c.Cache.NodeTimeout, 3*time.Second)
}

// ToInfoResponse converts static config into the public /api/v1/info payload without leaking agent secrets.
func (c Config) ToInfoResponse() model.InfoResponse {
	contacts := make([]model.ContactInfo, 0, len(c.Network.Contacts))
	for _, ct := range c.Network.Contacts {
		contacts = append(contacts, model.ContactInfo{
			Type:  ct.Type,
			Label: ct.Label,
			URL:   ct.URL,
		})
	}

	nodes := make([]model.NodeInfo, 0, len(c.Nodes))
	for _, n := range c.Nodes {
		nodes = append(nodes, model.NodeInfo{
			ID:          n.ID,
			Name:        n.Name,
			Region:      n.Region,
			CountryCode: n.CountryCode,
			Latitude:    n.Latitude,
			Longitude:   n.Longitude,
			Role:        n.Role,
			PeeringOpen: n.PeeringOpen,
			IPStack:     n.IPStack,
			Endpoint:    n.Endpoint,
			WGPublicKey: n.WGPublicKey,
			DN42IPv4:    n.DN42IPv4,
			DN42IPv6:    n.DN42IPv6,
			LinkLocal:   n.LinkLocal,
			PortHint:    n.PortHint,
		})
	}

	return model.InfoResponse{
		Network: model.NetworkInfo{
			Name:     c.Network.Name,
			ASN:      c.Network.ASN,
			IPv4CIDR: c.Network.IPv4CIDR,
			IPv6CIDR: c.Network.IPv6CIDR,
			Policy: model.NetworkPolicy{
				MPBGP:           c.Network.Policy.MPBGP,
				ExtendedNextHop: c.Network.Policy.ExtendedNextHop,
				IPv6LinkLocal:   c.Network.Policy.IPv6LinkLocal,
				ROAEnforced:     c.Network.Policy.ROAEnforced,
				NonTransit:      c.Network.Policy.NonTransit,
				ImportLimit:     c.Network.Policy.ImportLimit,
				TunnelType:      c.Network.Policy.TunnelType,
			},
			Contacts: contacts,
		},
		Nodes: nodes,
	}
}

func nodeTokenEnvKey(nodeID string) string {
	norm := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(nodeID), "-", "_"))
	return "DN42_NODE_" + norm + "_TOKEN"
}

func parsePositiveDuration(raw string, fallback time.Duration) (time.Duration, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return fallback, nil
	}
	d, err := time.ParseDuration(s)
	if err != nil {
		return 0, err
	}
	if d <= 0 {
		return 0, fmt.Errorf("duration must be positive: %s", s)
	}
	return d, nil
}
