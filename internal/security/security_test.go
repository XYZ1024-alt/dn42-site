package security

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/model"
)

type stubResolver struct {
	records map[string][]netip.Addr
}

func (s stubResolver) LookupNetIP(_ context.Context, _, host string) ([]netip.Addr, error) {
	if addrs, ok := s.records[host]; ok {
		return addrs, nil
	}
	return nil, errors.New("nxdomain")
}

func TestTargetValidator_DN42Whitelist(t *testing.T) {
	v := NewTargetValidator(stubResolver{
		records: map[string][]netip.Addr{
			"wiki.dn42":  {netip.MustParseAddr("172.20.0.53"), netip.MustParseAddr("fd42:d42:d42:54::1")},
			"v6.dn42":    {netip.MustParseAddr("fdb2:ccc1:c5d1::1")},
			"mixed.dn42": {netip.MustParseAddr("172.20.0.53"), netip.MustParseAddr("8.8.8.8")},
			"pub.dn42":   {netip.MustParseAddr("1.1.1.1")},
		},
	})

	allowedCases := []struct {
		target      string
		allowPrefix bool
		wantIP      string
		wantFamily  string
	}{
		{"172.20.0.53", false, "172.20.0.53", model.FamilyIPv4},
		{"172.23.255.254", false, "172.23.255.254", model.FamilyIPv4},
		{"172.31.1.1", false, "172.31.1.1", model.FamilyIPv4},
		{"10.100.0.1", false, "10.100.0.1", model.FamilyIPv4},
		{"10.103.255.254", false, "10.103.255.254", model.FamilyIPv4},
		{"10.127.1.2", false, "10.127.1.2", model.FamilyIPv4},
		{"fdb2:ccc1:c5d1::1", false, "fdb2:ccc1:c5d1::1", model.FamilyIPv6},
		{"172.20.17.64/27", true, "172.20.17.64", model.FamilyIPv4},
		{"fdb2:ccc1:c5d1::/48", true, "fdb2:ccc1:c5d1::", model.FamilyIPv6},
		{"wiki.dn42", false, "172.20.0.53", model.FamilyIPv4},
		{"V6.DN42.", false, "fdb2:ccc1:c5d1::1", model.FamilyIPv6},
	}

	for _, tc := range allowedCases {
		got, err := v.ValidateAndResolve(context.Background(), tc.target, tc.allowPrefix)
		if err != nil {
			t.Errorf("ValidateAndResolve(%q, %v) unexpected error: %v", tc.target, tc.allowPrefix, err)
			continue
		}
		if got.ResolvedIP != tc.wantIP || got.Family != tc.wantFamily {
			t.Errorf("ValidateAndResolve(%q) = (%s, %s), want (%s, %s)", tc.target, got.ResolvedIP, got.Family, tc.wantIP, tc.wantFamily)
		}
	}

	rejectedCases := []struct {
		target      string
		allowPrefix bool
		wantCode    string
	}{
		{"", false, model.ErrCodeInvalidTarget},
		{"-c", false, model.ErrCodeInvalidTarget},
		{"-4 172.20.0.53", false, model.ErrCodeInvalidTarget},
		{"172.20.0.53;id", false, model.ErrCodeInvalidTarget},
		{"172.20.17.64/27", false, model.ErrCodeInvalidTarget}, // prefix disallowed for ping/mtr
		{"8.8.8.8", false, model.ErrCodeTargetNotAllowed},
		{"1.1.1.1", true, model.ErrCodeTargetNotAllowed},
		{"192.168.1.1", false, model.ErrCodeTargetNotAllowed},
		{"127.0.0.1", false, model.ErrCodeTargetNotAllowed},
		{"10.0.0.1", false, model.ErrCodeTargetNotAllowed},
		{"172.16.0.1", false, model.ErrCodeTargetNotAllowed},
		{"172.24.0.1", false, model.ErrCodeTargetNotAllowed},
		{"10.104.0.1", false, model.ErrCodeTargetNotAllowed},
		{"::1", false, model.ErrCodeTargetNotAllowed},
		{"fc00::1", false, model.ErrCodeTargetNotAllowed},
		{"fe80::1", false, model.ErrCodeTargetNotAllowed},
		{"fe80::1%eth0", false, model.ErrCodeInvalidTarget},
		{"::ffff:172.20.0.53", false, model.ErrCodeInvalidTarget},
		{"172.20.0.0/12", true, model.ErrCodeTargetNotAllowed}, // wider than /14
		{"google.com", false, model.ErrCodeTargetNotAllowed},
		{"dn42", false, model.ErrCodeInvalidTarget},
		{"mixed.dn42", false, model.ErrCodeTargetNotAllowed}, // one IP is public
		{"pub.dn42", false, model.ErrCodeTargetNotAllowed},
		{"missing.dn42", false, model.ErrCodeInvalidTarget},
	}

	for _, tc := range rejectedCases {
		_, err := v.ValidateAndResolve(context.Background(), tc.target, tc.allowPrefix)
		if err == nil {
			t.Errorf("ValidateAndResolve(%q, %v) succeeded, want error %s", tc.target, tc.allowPrefix, tc.wantCode)
			continue
		}
		targetErr, ok := AsTargetError(err)
		if !ok {
			t.Errorf("ValidateAndResolve(%q) error type = %T, want *TargetError", tc.target, err)
			continue
		}
		if targetErr.Code != tc.wantCode {
			t.Errorf("ValidateAndResolve(%q) code = %s, want %s (msg=%s)", tc.target, targetErr.Code, tc.wantCode, targetErr.Message)
		}
	}
}

func TestClientIPExtractor_TrustedProxiesOnly(t *testing.T) {
	ext, err := NewClientIPExtractor([]string{"127.0.0.1/32", "::1/128"})
	if err != nil {
		t.Fatalf("NewClientIPExtractor() error = %v", err)
	}

	// Trusted proxy with X-Forwarded-For chain.
	r1 := httptest.NewRequest(http.MethodGet, "/", nil)
	r1.RemoteAddr = "127.0.0.1:54321"
	r1.Header.Set("X-Forwarded-For", "198.51.100.7, 203.0.113.42")
	if got := ext.Extract(r1); got != "203.0.113.42" {
		t.Errorf("trusted XFF = %q, want 203.0.113.42", got)
	}

	// Trusted proxy with X-Real-IP.
	r2 := httptest.NewRequest(http.MethodGet, "/", nil)
	r2.RemoteAddr = "[::1]:12345"
	r2.Header.Set("X-Real-IP", "203.0.113.88")
	if got := ext.Extract(r2); got != "203.0.113.88" {
		t.Errorf("trusted X-Real-IP = %q, want 203.0.113.88", got)
	}

	// Untrusted peer attempting to spoof X-Forwarded-For.
	r3 := httptest.NewRequest(http.MethodGet, "/", nil)
	r3.RemoteAddr = "198.51.100.99:4444"
	r3.Header.Set("X-Forwarded-For", "172.20.0.1")
	r3.Header.Set("X-Real-IP", "172.20.0.2")
	if got := ext.Extract(r3); got != "198.51.100.99" {
		t.Errorf("untrusted peer = %q, want 198.51.100.99", got)
	}
}

func TestRateLimiterAndConcurrencyLimiter(t *testing.T) {
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	rl := NewRateLimiter(60, 2) // 1 req/sec, burst 2
	rl.nowFn = func() time.Time { return now }

	if !rl.Allow("203.0.113.1") || !rl.Allow("203.0.113.1") {
		t.Fatalf("expected initial burst of 2 to succeed")
	}
	if rl.Allow("203.0.113.1") {
		t.Fatalf("expected 3rd immediate request to be rate limited")
	}
	if !rl.Allow("203.0.113.2") {
		t.Fatalf("expected different client IP to have independent bucket")
	}

	now = now.Add(1500 * time.Millisecond)
	if !rl.Allow("203.0.113.1") {
		t.Fatalf("expected token refill after 1.5s")
	}

	cl := NewConcurrencyLimiter(3, 2)
	rel1, ok := cl.Acquire("us-sjc")
	if !ok {
		t.Fatalf("Acquire 1 failed")
	}
	rel2, ok := cl.Acquire("us-sjc")
	if !ok {
		t.Fatalf("Acquire 2 failed")
	}
	if _, ok := cl.Acquire("us-sjc"); ok {
		t.Fatalf("expected per-node limit of 2 to block 3rd acquire")
	}
	rel3, ok := cl.Acquire("hk")
	if !ok {
		t.Fatalf("expected hk acquire to succeed within global limit 3")
	}
	if _, ok := cl.Acquire("hk"); ok {
		t.Fatalf("expected global limit of 3 to block 4th acquire")
	}
	// Idempotent release check.
	rel1()
	rel1()
	rel2()
	rel3()
	if _, ok := cl.Acquire("us-sjc"); !ok {
		t.Fatalf("expected acquire to succeed after release")
	}
}
