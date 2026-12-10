package security

import (
	"fmt"
	"strings"
)

// MinAuthTokenLength enforces a minimum length for server-to-agent shared secrets.
const MinAuthTokenLength = 16

// ValidateAuthToken rejects empty tokens, default CHANGE_ME placeholders (case-insensitive),
// and tokens shorter than MinAuthTokenLength.
func ValidateAuthToken(token string) error {
	trimmed := strings.TrimSpace(token)
	if trimmed == "" {
		return fmt.Errorf("must not be empty")
	}
	if strings.Contains(strings.ToUpper(trimmed), "CHANGE_ME") {
		return fmt.Errorf("must not contain default placeholder CHANGE_ME")
	}
	if len(trimmed) < MinAuthTokenLength {
		return fmt.Errorf("must be at least %d characters long", MinAuthTokenLength)
	}
	return nil
}
