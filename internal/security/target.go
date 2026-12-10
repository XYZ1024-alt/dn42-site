package security

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/model"
)

var allowedDN42Prefixes = []netip.Prefix{
	netip.MustParsePrefix("172.20.0.0/14"),
	netip.MustParsePrefix("172.31.0.0/16"),
	netip.MustParsePrefix("10.100.0.0/14"),
	netip.MustParsePrefix("10.127.0.0/16"),
	netip.MustParsePrefix("fd00::/8"),
}

// DNSResolver abstracts DNS lookups for deterministic testing.
type DNSResolver interface {
	LookupNetIP(ctx context.Context, network, host string) ([]netip.Addr, error)
}

// TargetError represents a target validation or authorization failure with API metadata.
type TargetError struct {
	Code       string
	HTTPStatus int
	Message    string
}

func (e *TargetError) Error() string {
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

// ResolvedTarget holds the validated target details safe to pass to BIRD or ping/mtr.
type ResolvedTarget struct {
	Original    string
	QueryTarget string // Canonical IP or CIDR (only CIDR when AllowPrefix is true)
	ResolvedIP  string // Canonical single IP
	Family      string // "ipv4" or "ipv6"
}

// TargetValidator enforces strict DN42 IP/CIDR and .dn42 hostname whitelisting.
type TargetValidator struct {
	resolver   DNSResolver
	dnsTimeout time.Duration
}

// NewTargetValidator creates a TargetValidator. If resolver is nil, net.DefaultResolver is used.
func NewTargetValidator(resolver DNSResolver) *TargetValidator {
	if resolver == nil {
		resolver = net.DefaultResolver
	}
	return &TargetValidator{
		resolver:   resolver,
		dnsTimeout: 3 * time.Second,
	}
}

// IsAllowedIP reports whether addr falls within the DN42 allowed CIDR ranges.
func IsAllowedIP(addr netip.Addr) bool {
	if !addr.IsValid() || addr.Zone() != "" {
		return false
	}
	addr = addr.Unmap()
	for _, prefix := range allowedDN42Prefixes {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

// IsAllowedPrefix reports whether p is completely contained inside one of the DN42 allowed CIDRs.
func IsAllowedPrefix(p netip.Prefix) bool {
	if !p.IsValid() || p.Addr().Zone() != "" {
		return false
	}
	unmapped := p.Addr().Unmap()
	bits := p.Bits()
	if p.Addr().Is4In6() {
		// Reject IPv4-in-IPv6 prefix representations.
		return false
	}
	canonical := netip.PrefixFrom(unmapped, bits).Masked()
	for _, allowed := range allowedDN42Prefixes {
		if allowed.Addr().Is4() != canonical.Addr().Is4() {
			continue
		}
		if allowed.Contains(canonical.Addr()) && canonical.Bits() >= allowed.Bits() {
			return true
		}
	}
	return false
}

// FamilyOf returns "ipv4" or "ipv6" for a valid netip.Addr.
func FamilyOf(addr netip.Addr) string {
	if addr.Unmap().Is4() {
		return model.FamilyIPv4
	}
	return model.FamilyIPv6
}

// ValidateLiteralIP validates that raw is strictly a single IPv4/IPv6 literal inside DN42 CIDRs.
// Used by the agent before executing ping/mtr.
func ValidateLiteralIP(raw string) (netip.Addr, string, error) {
	clean, err := sanitizeRawTarget(raw)
	if err != nil {
		return netip.Addr{}, "", err
	}
	addr, err := netip.ParseAddr(clean)
	if err != nil {
		return netip.Addr{}, "", &TargetError{
			Code:       model.ErrCodeInvalidTarget,
			HTTPStatus: http.StatusBadRequest,
			Message:    "target must be a valid IPv4 or IPv6 address",
		}
	}
	if addr.Zone() != "" || addr.Is4In6() {
		return netip.Addr{}, "", &TargetError{
			Code:       model.ErrCodeInvalidTarget,
			HTTPStatus: http.StatusBadRequest,
			Message:    "scoped or IPv4-mapped IPv6 addresses are not allowed",
		}
	}
	if !IsAllowedIP(addr) {
		return netip.Addr{}, "", &TargetError{
			Code:       model.ErrCodeTargetNotAllowed,
			HTTPStatus: http.StatusForbidden,
			Message:    "target IP is outside allowed DN42 address ranges",
		}
	}
	return addr, FamilyOf(addr), nil
}

// ValidateLiteralIPOrPrefix validates a single DN42 IP or DN42 CIDR prefix (no DNS resolution).
// Used by the agent before querying BIRD routes.
func ValidateLiteralIPOrPrefix(raw string) (ResolvedTarget, error) {
	clean, err := sanitizeRawTarget(raw)
	if err != nil {
		return ResolvedTarget{}, err
	}
	if strings.Contains(clean, "/") {
		prefix, err := netip.ParsePrefix(clean)
		if err != nil {
			return ResolvedTarget{}, &TargetError{
				Code:       model.ErrCodeInvalidTarget,
				HTTPStatus: http.StatusBadRequest,
				Message:    "target must be a valid IP address or CIDR prefix",
			}
		}
		if prefix.Addr().Zone() != "" || prefix.Addr().Is4In6() {
			return ResolvedTarget{}, &TargetError{
				Code:       model.ErrCodeInvalidTarget,
				HTTPStatus: http.StatusBadRequest,
				Message:    "scoped or IPv4-mapped prefixes are not allowed",
			}
		}
		if !IsAllowedPrefix(prefix) {
			return ResolvedTarget{}, &TargetError{
				Code:       model.ErrCodeTargetNotAllowed,
				HTTPStatus: http.StatusForbidden,
				Message:    "target CIDR is outside allowed DN42 address ranges",
			}
		}
		masked := prefix.Masked()
		return ResolvedTarget{
			Original:    clean,
			QueryTarget: masked.String(),
			ResolvedIP:  masked.Addr().String(),
			Family:      FamilyOf(masked.Addr()),
		}, nil
	}

	addr, family, err := ValidateLiteralIP(clean)
	if err != nil {
		return ResolvedTarget{}, err
	}
	return ResolvedTarget{
		Original:    clean,
		QueryTarget: addr.String(),
		ResolvedIP:  addr.String(),
		Family:      family,
	}, nil
}

// ValidateAndResolve validates an IP literal, optional DN42 CIDR prefix, or .dn42 hostname.
// When a .dn42 hostname is provided, EVERY resolved IP must fall within the allowed DN42 CIDRs.
func (v *TargetValidator) ValidateAndResolve(ctx context.Context, raw string, allowPrefix bool) (ResolvedTarget, error) {
	clean, err := sanitizeRawTarget(raw)
	if err != nil {
		return ResolvedTarget{}, err
	}

	if strings.Contains(clean, "/") {
		if !allowPrefix {
			return ResolvedTarget{}, &TargetError{
				Code:       model.ErrCodeInvalidTarget,
				HTTPStatus: http.StatusBadRequest,
				Message:    "CIDR prefixes are not allowed for this tool; specify a single IP or .dn42 hostname",
			}
		}
		return ValidateLiteralIPOrPrefix(clean)
	}

	// Try IP literal first.
	if addr, parseErr := netip.ParseAddr(clean); parseErr == nil {
		if addr.Zone() != "" || addr.Is4In6() {
			return ResolvedTarget{}, &TargetError{
				Code:       model.ErrCodeInvalidTarget,
				HTTPStatus: http.StatusBadRequest,
				Message:    "scoped or IPv4-mapped IPv6 addresses are not allowed",
			}
		}
		if !IsAllowedIP(addr) {
			return ResolvedTarget{}, &TargetError{
				Code:       model.ErrCodeTargetNotAllowed,
				HTTPStatus: http.StatusForbidden,
				Message:    "target IP is outside allowed DN42 address ranges",
			}
		}
		return ResolvedTarget{
			Original:    clean,
			QueryTarget: addr.String(),
			ResolvedIP:  addr.String(),
			Family:      FamilyOf(addr),
		}, nil
	}

	// Must be a valid hostname.
	host, err := validateHostname(clean)
	if err != nil {
		return ResolvedTarget{}, err
	}

	if !strings.HasSuffix(host, ".dn42") || host == ".dn42" {
		return ResolvedTarget{}, &TargetError{
			Code:       model.ErrCodeTargetNotAllowed,
			HTTPStatus: http.StatusForbidden,
			Message:    "only DN42 IP addresses and .dn42 hostnames are allowed",
		}
	}

	lookupCtx, cancel := context.WithTimeout(ctx, v.dnsTimeout)
	defer cancel()

	addrs, err := v.resolver.LookupNetIP(lookupCtx, "ip", host)
	if err != nil || len(addrs) == 0 {
		return ResolvedTarget{}, &TargetError{
			Code:       model.ErrCodeInvalidTarget,
			HTTPStatus: http.StatusBadRequest,
			Message:    fmt.Sprintf("failed to resolve .dn42 hostname %q", host),
		}
	}

	var chosen netip.Addr
	for _, rawAddr := range addrs {
		if rawAddr.Zone() != "" {
			return ResolvedTarget{}, &TargetError{
				Code:       model.ErrCodeTargetNotAllowed,
				HTTPStatus: http.StatusForbidden,
				Message:    "resolved address contains a forbidden zone identifier",
			}
		}
		addr := rawAddr.Unmap()
		if !IsAllowedIP(addr) {
			return ResolvedTarget{}, &TargetError{
				Code:       model.ErrCodeTargetNotAllowed,
				HTTPStatus: http.StatusForbidden,
				Message:    fmt.Sprintf("hostname %q resolved to non-DN42 address %s", host, addr.String()),
			}
		}
		// Prefer first IPv4 address; otherwise keep first valid IPv6.
		if !chosen.IsValid() || (chosen.Is6() && addr.Is4()) {
			chosen = addr
		}
	}

	return ResolvedTarget{
		Original:    clean,
		QueryTarget: chosen.String(),
		ResolvedIP:  chosen.String(),
		Family:      FamilyOf(chosen),
	}, nil
}

// AsTargetError extracts a *TargetError if err wraps one.
func AsTargetError(err error) (*TargetError, bool) {
	var targetErr *TargetError
	if errors.As(err, &targetErr) {
		return targetErr, true
	}
	return nil, false
}

func sanitizeRawTarget(raw string) (string, error) {
	clean := strings.TrimSpace(raw)
	if clean == "" {
		return "", &TargetError{
			Code:       model.ErrCodeInvalidTarget,
			HTTPStatus: http.StatusBadRequest,
			Message:    "target must not be empty",
		}
	}
	if len(clean) > 253 {
		return "", &TargetError{
			Code:       model.ErrCodeInvalidTarget,
			HTTPStatus: http.StatusBadRequest,
			Message:    "target exceeds maximum length",
		}
	}
	if strings.HasPrefix(clean, "-") {
		return "", &TargetError{
			Code:       model.ErrCodeInvalidTarget,
			HTTPStatus: http.StatusBadRequest,
			Message:    "target must not start with '-'",
		}
	}
	for i := 0; i < len(clean); i++ {
		c := clean[i]
		if !isAllowedTargetChar(c) {
			return "", &TargetError{
				Code:       model.ErrCodeInvalidTarget,
				HTTPStatus: http.StatusBadRequest,
				Message:    "target contains invalid characters",
			}
		}
	}
	return clean, nil
}

func isAllowedTargetChar(c byte) bool {
	return (c >= 'a' && c <= 'z') ||
		(c >= 'A' && c <= 'Z') ||
		(c >= '0' && c <= '9') ||
		c == '.' || c == '-' || c == ':' || c == '/'
}

func validateHostname(raw string) (string, error) {
	host := strings.ToLower(strings.TrimSuffix(raw, "."))
	if host == "" || strings.ContainsAny(host, ":/") {
		return "", &TargetError{
			Code:       model.ErrCodeInvalidTarget,
			HTTPStatus: http.StatusBadRequest,
			Message:    "target is neither a valid IP address nor a valid hostname",
		}
	}
	labels := strings.Split(host, ".")
	if len(labels) < 2 {
		return "", &TargetError{
			Code:       model.ErrCodeInvalidTarget,
			HTTPStatus: http.StatusBadRequest,
			Message:    "hostname must include a top-level domain",
		}
	}
	for _, label := range labels {
		if len(label) == 0 || len(label) > 63 {
			return "", &TargetError{
				Code:       model.ErrCodeInvalidTarget,
				HTTPStatus: http.StatusBadRequest,
				Message:    "hostname contains an invalid label",
			}
		}
		if label[0] == '-' || label[len(label)-1] == '-' {
			return "", &TargetError{
				Code:       model.ErrCodeInvalidTarget,
				HTTPStatus: http.StatusBadRequest,
				Message:    "hostname label cannot start or end with '-'",
			}
		}
		for i := 0; i < len(label); i++ {
			c := label[i]
			if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-') {
				return "", &TargetError{
					Code:       model.ErrCodeInvalidTarget,
					HTTPStatus: http.StatusBadRequest,
					Message:    "hostname contains invalid characters",
				}
			}
		}
	}
	return host, nil
}
