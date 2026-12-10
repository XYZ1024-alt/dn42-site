package security

import (
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"
)

// ClientIPExtractor extracts the real client IP while trusting proxy headers
// only when the immediate peer belongs to configured trusted proxy prefixes.
type ClientIPExtractor struct {
	trusted []netip.Prefix
}

// NewClientIPExtractor parses trusted proxy CIDRs or single IP addresses.
func NewClientIPExtractor(cidrs []string) (*ClientIPExtractor, error) {
	prefixes := make([]netip.Prefix, 0, len(cidrs))
	for _, raw := range cidrs {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		if strings.Contains(s, "/") {
			p, err := netip.ParsePrefix(s)
			if err != nil {
				return nil, fmt.Errorf("parse trusted proxy CIDR %q: %w", s, err)
			}
			prefixes = append(prefixes, p.Masked())
			continue
		}
		addr, err := netip.ParseAddr(s)
		if err != nil {
			return nil, fmt.Errorf("parse trusted proxy IP %q: %w", s, err)
		}
		addr = addr.Unmap()
		prefixes = append(prefixes, netip.PrefixFrom(addr, addr.BitLen()))
	}
	return &ClientIPExtractor{trusted: prefixes}, nil
}

// Extract returns the canonical client IP for the given HTTP request.
func (e *ClientIPExtractor) Extract(r *http.Request) string {
	remoteIP, ok := parseRemoteIP(r.RemoteAddr)
	if !ok {
		return r.RemoteAddr
	}
	if !e.isTrusted(remoteIP) {
		return remoteIP.String()
	}

	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		parts := strings.Split(xff, ",")
		// Walk right-to-left skipping trusted hops to find the untrusted client IP.
		var fallback netip.Addr
		for i := len(parts) - 1; i >= 0; i-- {
			candidate, err := netip.ParseAddr(strings.TrimSpace(parts[i]))
			if err != nil {
				continue
			}
			candidate = candidate.Unmap()
			if !fallback.IsValid() {
				fallback = candidate
			}
			if !e.isTrusted(candidate) {
				return candidate.String()
			}
		}
		if fallback.IsValid() {
			return fallback.String()
		}
	}

	if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
		if candidate, err := netip.ParseAddr(xri); err == nil {
			return candidate.Unmap().String()
		}
	}

	return remoteIP.String()
}

func (e *ClientIPExtractor) isTrusted(addr netip.Addr) bool {
	addr = addr.Unmap()
	for _, p := range e.trusted {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

func parseRemoteIP(remoteAddr string) (netip.Addr, bool) {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	addr, err := netip.ParseAddr(strings.TrimSpace(host))
	if err != nil {
		return netip.Addr{}, false
	}
	return addr.Unmap(), true
}

type tokenBucket struct {
	tokens   float64
	lastSeen time.Time
}

// RateLimiter implements a per-client-IP token bucket limiter.
type RateLimiter struct {
	mu           sync.Mutex
	ratePerSec   float64
	burst        float64
	buckets      map[string]*tokenBucket
	lastCleanup  time.Time
	nowFn        func() time.Time
	staleTimeout time.Duration
}

// NewRateLimiter creates a token bucket limiter with the given requests-per-minute and burst size.
func NewRateLimiter(requestsPerMinute int, burst int) *RateLimiter {
	if requestsPerMinute <= 0 {
		requestsPerMinute = 30
	}
	if burst <= 0 {
		burst = 10
	}
	now := time.Now
	return &RateLimiter{
		ratePerSec:   float64(requestsPerMinute) / 60.0,
		burst:        float64(burst),
		buckets:      make(map[string]*tokenBucket),
		lastCleanup:  now(),
		nowFn:        now,
		staleTimeout: 10 * time.Minute,
	}
}

// Allow reports whether a request from clientIP is permitted and consumes one token if so.
func (l *RateLimiter) Allow(clientIP string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.nowFn()
	if now.Sub(l.lastCleanup) >= 2*time.Minute && len(l.buckets) > 256 {
		for ip, b := range l.buckets {
			if now.Sub(b.lastSeen) > l.staleTimeout {
				delete(l.buckets, ip)
			}
		}
		l.lastCleanup = now
	}

	b, exists := l.buckets[clientIP]
	if !exists {
		b = &tokenBucket{
			tokens:   l.burst,
			lastSeen: now,
		}
		l.buckets[clientIP] = b
	} else {
		elapsed := now.Sub(b.lastSeen).Seconds()
		if elapsed > 0 {
			b.tokens += elapsed * l.ratePerSec
			if b.tokens > l.burst {
				b.tokens = l.burst
			}
		}
		b.lastSeen = now
	}

	if b.tokens < 1.0 {
		return false
	}
	b.tokens -= 1.0
	return true
}

// ConcurrencyLimiter enforces global and per-node concurrency caps for Looking Glass operations.
type ConcurrencyLimiter struct {
	mu           sync.Mutex
	maxGlobal    int
	maxPerNode   int
	activeGlobal int
	activeByNode map[string]int
}

// NewConcurrencyLimiter creates a ConcurrencyLimiter. Zero or negative limits disable that cap.
func NewConcurrencyLimiter(maxGlobal, maxPerNode int) *ConcurrencyLimiter {
	return &ConcurrencyLimiter{
		maxGlobal:    maxGlobal,
		maxPerNode:   maxPerNode,
		activeByNode: make(map[string]int),
	}
}

// Acquire tries to reserve one slot globally and one slot for nodeID.
// When ok is true, the caller must invoke the returned release function.
func (c *ConcurrencyLimiter) Acquire(nodeID string) (func(), bool) {
	c.mu.Lock()
	defer c.mu.Unlock()

	if c.maxGlobal > 0 && c.activeGlobal >= c.maxGlobal {
		return nil, false
	}
	if c.maxPerNode > 0 && nodeID != "" && c.activeByNode[nodeID] >= c.maxPerNode {
		return nil, false
	}

	c.activeGlobal++
	if nodeID != "" {
		c.activeByNode[nodeID]++
	}

	var once sync.Once
	release := func() {
		once.Do(func() {
			c.mu.Lock()
			defer c.mu.Unlock()
			if c.activeGlobal > 0 {
				c.activeGlobal--
			}
			if nodeID != "" {
				if c.activeByNode[nodeID] > 1 {
					c.activeByNode[nodeID]--
				} else {
					delete(c.activeByNode, nodeID)
				}
			}
		})
	}
	return release, true
}
