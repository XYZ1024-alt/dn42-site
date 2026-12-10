package agent

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/security"
	"gopkg.in/yaml.v3"
)

// Config holds the runtime configuration for dn42-agent.
type Config struct {
	Listen    string     `yaml:"listen"`
	NodeID    string     `yaml:"node_id"`
	OwnASN    uint32     `yaml:"own_asn"`
	AuthToken string     `yaml:"auth_token"`
	Bird      BirdConfig `yaml:"bird"`
	LG        LGConfig   `yaml:"lg"`
}

// BirdConfig configures BIRD 2 control socket queries.
type BirdConfig struct {
	SocketPath   string            `yaml:"socket_path"`
	Timeout      string            `yaml:"timeout"`
	Master4Table string            `yaml:"master4_table"`
	Master6Table string            `yaml:"master6_table"`
	ROA4Table    string            `yaml:"roa4_table"`
	ROA6Table    string            `yaml:"roa6_table"`
	IBGPPeerMap  map[string]string `yaml:"ibgp_peer_map"`
}

// LGConfig configures agent-side Looking Glass execution limits.
type LGConfig struct {
	MaxConcurrent int        `yaml:"max_concurrent"`
	PingBin       string     `yaml:"ping_bin"`
	PingTimeout   string     `yaml:"ping_timeout"`
	Xmtr          XmtrConfig `yaml:"xmtr"`
}

// XmtrConfig configures Alice39s/xmtr execution for DN42 MTR diagnostics.
type XmtrConfig struct {
	Bin       string `yaml:"bin"`
	CacheDir  string `yaml:"cache_dir"`
	DN42DB    string `yaml:"dn42_db"`
	Protocol  string `yaml:"protocol"`
	MinRounds int    `yaml:"min_rounds"`
	MaxRounds int    `yaml:"max_rounds"`
	Interval  string `yaml:"interval"`
	TimeLimit string `yaml:"time_limit"`
	MaxTTL    int    `yaml:"max_ttl"`
}

// DefaultConfig returns a Config populated with safe defaults.
func DefaultConfig() Config {
	return Config{
		Listen: "127.0.0.1:9367",
		OwnASN: 4242423367,
		Bird: BirdConfig{
			SocketPath:   "/run/bird/bird.ctl",
			Timeout:      "3s",
			Master4Table: "master4",
			Master6Table: "master6",
			ROA4Table:    "roa_v4",
			ROA6Table:    "roa_v6",
			IBGPPeerMap: map[string]string{
				"ibgp_us_sjc": "us-sjc",
				"ibgp_us":     "us-sjc",
				"ibgp_hk":     "hk",
			},
		},
		LG: LGConfig{
			MaxConcurrent: 4,
			PingBin:       "ping",
			PingTimeout:   "15s",
			Xmtr: XmtrConfig{
				Bin:       "xmtr",
				CacheDir:  "/var/cache/dn42-agent",
				DN42DB:    "",
				Protocol:  "icmp",
				MinRounds: 5,
				MaxRounds: 10,
				Interval:  "500ms",
				TimeLimit: "15s",
				MaxTTL:    20,
			},
		},
	}
}

// LoadConfig reads an optional YAML config file, applies environment overrides, and validates it.
func LoadConfig(path string) (Config, error) {
	cfg := DefaultConfig()

	if strings.TrimSpace(path) != "" {
		data, err := os.ReadFile(path)
		if err != nil {
			return Config{}, fmt.Errorf("read agent config %q: %w", path, err)
		}
		dec := yaml.NewDecoder(bytes.NewReader(data))
		dec.KnownFields(true)
		if err := dec.Decode(&cfg); err != nil && !errors.Is(err, io.EOF) {
			return Config{}, fmt.Errorf("parse agent config %q: %w", path, err)
		}
	}

	if v := strings.TrimSpace(os.Getenv("DN42_AGENT_LISTEN")); v != "" {
		cfg.Listen = v
	}
	if v := strings.TrimSpace(os.Getenv("DN42_AGENT_NODE_ID")); v != "" {
		cfg.NodeID = v
	}
	if v := strings.TrimSpace(os.Getenv("DN42_AGENT_TOKEN")); v != "" {
		cfg.AuthToken = v
	}
	if v := strings.TrimSpace(os.Getenv("DN42_AGENT_BIRD_SOCKET")); v != "" {
		cfg.Bird.SocketPath = v
	}
	if v := strings.TrimSpace(os.Getenv("DN42_AGENT_OWN_ASN")); v != "" {
		asn, err := strconv.ParseUint(v, 10, 32)
		if err != nil {
			return Config{}, fmt.Errorf("parse DN42_AGENT_OWN_ASN %q: %w", v, err)
		}
		cfg.OwnASN = uint32(asn)
	}
	if v := strings.TrimSpace(os.Getenv("DN42_AGENT_XMTR_BIN")); v != "" {
		cfg.LG.Xmtr.Bin = v
	}
	if v, ok := os.LookupEnv("DN42_AGENT_XMTR_CACHE_DIR"); ok {
		cfg.LG.Xmtr.CacheDir = strings.TrimSpace(v)
	}
	if v, ok := os.LookupEnv("DN42_AGENT_XMTR_DN42_DB"); ok {
		cfg.LG.Xmtr.DN42DB = strings.TrimSpace(v)
	}
	if v := strings.TrimSpace(os.Getenv("DN42_AGENT_XMTR_PROTOCOL")); v != "" {
		cfg.LG.Xmtr.Protocol = v
	}

	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// Validate checks required fields, xmtr constraints, and duration formats.
func (c *Config) Validate() error {
	if strings.TrimSpace(c.Listen) == "" {
		return fmt.Errorf("agent config: listen address must not be empty")
	}
	c.NodeID = strings.TrimSpace(c.NodeID)
	if c.NodeID == "" {
		return fmt.Errorf("agent config: node_id (or DN42_AGENT_NODE_ID) must not be empty")
	}
	if err := security.ValidateAuthToken(c.AuthToken); err != nil {
		return fmt.Errorf("agent config: invalid auth_token (or DN42_AGENT_TOKEN): %w", err)
	}
	if _, err := c.BirdTimeout(); err != nil {
		return fmt.Errorf("agent config: invalid bird.timeout: %w", err)
	}
	if _, err := c.PingTimeout(); err != nil {
		return fmt.Errorf("agent config: invalid lg.ping_timeout: %w", err)
	}
	if c.LG.MaxConcurrent <= 0 {
		c.LG.MaxConcurrent = 4
	}
	if strings.TrimSpace(c.LG.PingBin) == "" {
		c.LG.PingBin = "ping"
	}
	if strings.TrimSpace(c.Bird.SocketPath) == "" {
		c.Bird.SocketPath = "/run/bird/bird.ctl"
	}
	if strings.TrimSpace(c.Bird.Master4Table) == "" {
		c.Bird.Master4Table = "master4"
	}
	if strings.TrimSpace(c.Bird.Master6Table) == "" {
		c.Bird.Master6Table = "master6"
	}

	x := &c.LG.Xmtr
	if strings.TrimSpace(x.Bin) == "" {
		x.Bin = "xmtr"
	}
	x.CacheDir = strings.TrimSpace(x.CacheDir)
	x.DN42DB = strings.TrimSpace(x.DN42DB)
	if strings.TrimSpace(x.Protocol) == "" {
		x.Protocol = "icmp"
	}
	x.Protocol = strings.ToLower(strings.TrimSpace(x.Protocol))
	switch x.Protocol {
	case "icmp", "udp", "tcp", "auto":
	default:
		return fmt.Errorf("agent config: invalid lg.xmtr.protocol %q (must be icmp|udp|tcp|auto)", x.Protocol)
	}
	if x.MinRounds <= 0 {
		x.MinRounds = 5
	}
	if x.MaxRounds <= 0 {
		x.MaxRounds = 10
	}
	if x.MaxRounds < x.MinRounds {
		return fmt.Errorf("agent config: lg.xmtr.max_rounds (%d) must be >= min_rounds (%d)", x.MaxRounds, x.MinRounds)
	}
	if x.MaxTTL <= 0 {
		x.MaxTTL = 20
	}
	if x.MaxTTL > 254 {
		return fmt.Errorf("agent config: lg.xmtr.max_ttl (%d) must be between 1 and 254", x.MaxTTL)
	}
	if strings.TrimSpace(x.Interval) == "" {
		x.Interval = "500ms"
	}
	if strings.TrimSpace(x.TimeLimit) == "" {
		x.TimeLimit = "15s"
	}
	intervalDur, err := c.XmtrInterval()
	if err != nil {
		return fmt.Errorf("agent config: invalid lg.xmtr.interval: %w", err)
	}
	if intervalDur < 100*time.Millisecond {
		return fmt.Errorf("agent config: lg.xmtr.interval (%s) must be >= 100ms", intervalDur)
	}
	timeLimitDur, err := c.XmtrTimeLimit()
	if err != nil {
		return fmt.Errorf("agent config: invalid lg.xmtr.time_limit: %w", err)
	}
	if timeLimitDur < time.Second {
		return fmt.Errorf("agent config: lg.xmtr.time_limit (%s) must be >= 1s", timeLimitDur)
	}
	if timeLimitDur <= intervalDur {
		return fmt.Errorf("agent config: lg.xmtr.time_limit (%s) must be greater than interval (%s)", timeLimitDur, intervalDur)
	}
	return nil
}

func (c Config) BirdTimeout() (time.Duration, error) {
	return parseDurationOrDefault(c.Bird.Timeout, 3*time.Second)
}

func (c Config) PingTimeout() (time.Duration, error) {
	return parseDurationOrDefault(c.LG.PingTimeout, 15*time.Second)
}

func (c Config) XmtrInterval() (time.Duration, error) {
	return parseDurationOrDefault(c.LG.Xmtr.Interval, 500*time.Millisecond)
}

func (c Config) XmtrTimeLimit() (time.Duration, error) {
	return parseDurationOrDefault(c.LG.Xmtr.TimeLimit, 15*time.Second)
}

func parseDurationOrDefault(raw string, fallback time.Duration) (time.Duration, error) {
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
