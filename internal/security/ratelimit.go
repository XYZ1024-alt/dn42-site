package security

import (
	"fmt"
	"math"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"
)

const defaultMaxBuckets = 10000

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
// IPv6 clients are normalized to /64 prefixes to prevent suffix-rotation bypasses and memory growth.
type RateLimiter struct {
	mu           sync.Mutex
	ratePerSec   float64
	burst        float64
	maxBuckets   int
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
		maxBuckets:   defaultMaxBuckets,
		buckets:      make(map[string]*tokenBucket),
		lastCleanup:  now(),
		nowFn:        now,
		staleTimeout: 10 * time.Minute,
	}
}

// Allow reports whether a request from clientIP is permitted and consumes one token if so.
func (l *RateLimiter) Allow(clientIP string) bool {
	allowed, _ := l.AllowStatus(clientIP)
	return allowed
}

// AllowStatus reports whether a request from clientIP is permitted. When denied, retryAfter
// indicates the time until the next token becomes available.
func (l *RateLimiter) AllowStatus(clientIP string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.nowFn()
	if now.Sub(l.lastCleanup) >= 2*time.Minute && len(l.buckets) > 256 {
		l.evictExpiredLocked(now)
	}

	key := normalizeRateLimitKey(clientIP)
	b, exists := l.buckets[key]
	if !exists {
		if l.maxBuckets > 0 && len(l.buckets) >= l.maxBuckets {
			l.evictExpiredLocked(now)
			for len(l.buckets) >= l.maxBuckets {
				l.evictOldestLocked()
			}
		}
		b = &tokenBucket{
			tokens:   l.burst,
			lastSeen: now,
		}
		l.buckets[key] = b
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
		needed := 1.0 - b.tokens
		waitSec := needed / l.ratePerSec
		retryAfter := time.Duration(math.Ceil(waitSec * float64(time.Second)))
		if retryAfter <= 0 {
			retryAfter = time.Second
		}
		return false, retryAfter
	}
	b.tokens -= 1.0
	return true, 0
}

func (l *RateLimiter) evictExpiredLocked(now time.Time) {
	for key, b := range l.buckets {
		if now.Sub(b.lastSeen) > l.staleTimeout {
			delete(l.buckets, key)
		}
	}
	l.lastCleanup = now
}

func (l *RateLimiter) evictOldestLocked() {
	var oldestKey string
	var oldestTime time.Time
	first := true
	for key, b := range l.buckets {
		if first || b.lastSeen.Before(oldestTime) {
			oldestKey = key
			oldestTime = b.lastSeen
			first = false
		}
	}
	if !first {
		delete(l.buckets, oldestKey)
	}
}

func normalizeRateLimitKey(clientIP string) string {
	raw := strings.TrimSpace(clientIP)
	if raw == "" {
		return ""
	}
	addr, err := netip.ParseAddr(raw)
	if err != nil {
		if host, _, splitErr := net.SplitHostPort(raw); splitErr == nil {
			addr, err = netip.ParseAddr(strings.TrimSpace(host))
		}
		if err != nil {
			return raw
		}
	}
	addr = addr.Unmap()
	if addr.Is6() {
		return netip.PrefixFrom(addr.WithZone(""), 64).Masked().String()
	}
	return addr.String()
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
