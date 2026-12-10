package bird

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/model"
)

const (
	DefaultSocketPath = "/run/bird/bird.ctl"
	DefaultTimeout    = 3 * time.Second
)

// StatusInfo holds structured information parsed from `show status`.
type StatusInfo struct {
	BirdVersion   string
	RouterID      string
	ServerTime    time.Time
	LastReboot    time.Time
	UptimeSeconds int64
	LastReconfig  string
}

// ProtocolsInfo holds structured protocol telemetry parsed from `show protocols all`.
type ProtocolsInfo struct {
	EbgpPeers    []model.EbgpPeer
	IbgpPeers    []model.IbgpPeer
	ROAV4        int
	ROAV6        int
	ROAUpdatedAt string
}

// Client abstracts BIRD 2 control socket queries.
type Client interface {
	ShowStatus(ctx context.Context) (StatusInfo, error)
	ShowProtocolsAll(ctx context.Context, ownASN uint32, ibgpPeerMap map[string]string) (ProtocolsInfo, error)
	ShowRouteCount(ctx context.Context, table string) (int, error)
	ShowRouteFor(ctx context.Context, table, target string) ([]model.RouteEntry, string, error)
}

// RouteDetailClient is an optional extension of Client allowing callers to toggle BIRD `all` route details.
type RouteDetailClient interface {
	ShowRouteForDetail(ctx context.Context, table, target string, detail bool) ([]model.RouteEntry, string, error)
}

// Response represents a framed reply from BIRD's control socket.
type Response struct {
	Code         int
	FinalMessage string
	Lines        []string
}

// ProtocolError is returned when BIRD replies with an 8xxx or 9xxx status code.
type ProtocolError struct {
	Code    int
	Message string
}

func (e *ProtocolError) Error() string {
	return fmt.Sprintf("bird protocol error %04d: %s", e.Code, e.Message)
}

// IsNotInTable reports whether err is BIRD's 8001 "Network not in table" / not found error.
func IsNotInTable(err error) bool {
	var protoErr *ProtocolError
	return errors.As(err, &protoErr) && protoErr.Code == 8001
}

// DialFunc dials a connection to a BIRD control socket.
type DialFunc func(ctx context.Context) (net.Conn, error)

// SocketClient talks directly to BIRD 2 over its Unix control socket.
type SocketClient struct {
	socketPath string
	timeout    time.Duration
	dialFn     DialFunc
}

// NewSocketClient creates a native BIRD 2 Unix socket client.
func NewSocketClient(socketPath string, timeout time.Duration) *SocketClient {
	if strings.TrimSpace(socketPath) == "" {
		socketPath = DefaultSocketPath
	}
	if timeout <= 0 {
		timeout = DefaultTimeout
	}
	return &SocketClient{
		socketPath: socketPath,
		timeout:    timeout,
		dialFn: func(ctx context.Context) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", socketPath)
		},
	}
}

// NewSocketClientWithDialer creates a SocketClient using a custom dialer (useful for tests).
func NewSocketClientWithDialer(dialFn DialFunc, timeout time.Duration) *SocketClient {
	if timeout <= 0 {
		timeout = DefaultTimeout
	}
	return &SocketClient{
		timeout: timeout,
		dialFn:  dialFn,
	}
}

// Command executes a single BIRD CLI command over the control socket and returns the parsed response.
func (c *SocketClient) Command(ctx context.Context, cmd string) (Response, error) {
	if strings.ContainsAny(cmd, "\r\n\x00") {
		return Response{}, fmt.Errorf("invalid bird command containing control characters")
	}

	opCtx := ctx
	var cancel context.CancelFunc
	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		opCtx, cancel = context.WithTimeout(ctx, c.timeout)
		defer cancel()
	}

	conn, err := c.dialFn(opCtx)
	if err != nil {
		return Response{}, fmt.Errorf("dial bird control socket %q: %w", c.socketPath, err)
	}
	defer func() { _ = conn.Close() }()

	if deadline, ok := opCtx.Deadline(); ok {
		if err := conn.SetDeadline(deadline); err != nil {
			return Response{}, fmt.Errorf("set bird socket deadline: %w", err)
		}
	}

	reader := bufio.NewReaderSize(conn, 64*1024)

	// Read initial BIRD welcome banner (e.g. "0001 BIRD 2.17.5 ready.").
	welcome, err := readResponse(reader)
	if err != nil {
		return Response{}, fmt.Errorf("read bird welcome banner: %w", err)
	}
	if welcome.Code >= 8000 {
		return welcome, &ProtocolError{Code: welcome.Code, Message: welcome.FinalMessage}
	}

	if _, err := io.WriteString(conn, cmd+"\n"); err != nil {
		return Response{}, fmt.Errorf("write bird command %q: %w", cmd, err)
	}

	resp, err := readResponse(reader)
	if err != nil {
		return Response{}, fmt.Errorf("read bird response for %q: %w", cmd, err)
	}
	if resp.Code >= 8000 {
		return resp, &ProtocolError{Code: resp.Code, Message: resp.FinalMessage}
	}
	return resp, nil
}

// ShowStatus runs `show status` and returns structured daemon status.
func (c *SocketClient) ShowStatus(ctx context.Context) (StatusInfo, error) {
	resp, err := c.Command(ctx, "show status")
	if err != nil {
		return StatusInfo{}, fmt.Errorf("bird show status: %w", err)
	}
	return ParseStatus(resp.Lines), nil
}

// ShowProtocolsAll runs `show protocols all` and parses eBGP, iBGP, and ROA counts.
func (c *SocketClient) ShowProtocolsAll(ctx context.Context, ownASN uint32, ibgpPeerMap map[string]string) (ProtocolsInfo, error) {
	resp, err := c.Command(ctx, "show protocols all")
	if err != nil {
		return ProtocolsInfo{}, fmt.Errorf("bird show protocols all: %w", err)
	}
	return ParseProtocolsAll(resp.Lines, ownASN, ibgpPeerMap), nil
}

// ShowRouteCount runs `show route table <table> count` and returns the route count.
func (c *SocketClient) ShowRouteCount(ctx context.Context, table string) (int, error) {
	if !isSafeTableName(table) {
		return 0, fmt.Errorf("invalid bird table name %q", table)
	}
	resp, err := c.Command(ctx, fmt.Sprintf("show route table %s count", table))
	if err != nil {
		return 0, fmt.Errorf("bird show route count for table %q: %w", table, err)
	}
	count, err := ParseRouteCount(resp.Lines)
	if err != nil {
		return 0, fmt.Errorf("parse route count for table %q: %w", table, err)
	}
	return count, nil
}

// ShowRouteFor runs `show route [table <table>] for <target> all`.
// If BIRD reports 8001 (Network not in table), it returns an empty slice and the message with nil error.
func (c *SocketClient) ShowRouteFor(ctx context.Context, table, target string) ([]model.RouteEntry, string, error) {
	return c.ShowRouteForDetail(ctx, table, target, true)
}

// ShowRouteForDetail runs `show route [table <table>] for <target> [all]`.
// When detail is true, BIRD's `all` modifier is appended to return full BGP attributes.
// If BIRD reports 8001 (Network not in table), it returns an empty slice and the message with nil error.
func (c *SocketClient) ShowRouteForDetail(ctx context.Context, table, target string, detail bool) ([]model.RouteEntry, string, error) {
	if strings.ContainsAny(target, " \t\r\n\x00;\"'") {
		return nil, "", fmt.Errorf("invalid bird route target %q", target)
	}
	suffix := ""
	if detail {
		suffix = " all"
	}
	cmd := fmt.Sprintf("show route for %s%s", target, suffix)
	if strings.TrimSpace(table) != "" {
		if !isSafeTableName(table) {
			return nil, "", fmt.Errorf("invalid bird table name %q", table)
		}
		cmd = fmt.Sprintf("show route table %s for %s%s", table, target, suffix)
	}
	resp, err := c.Command(ctx, cmd)
	if err != nil {
		if IsNotInTable(err) {
			rawMsg := resp.FinalMessage
			if rawMsg == "" {
				rawMsg = "Network not in table"
			}
			return []model.RouteEntry{}, rawMsg, nil
		}
		return nil, "", fmt.Errorf("bird show route for %q: %w", target, err)
	}
	raw := strings.Join(resp.Lines, "\n")
	routes := ParseRoutes(resp.Lines)
	return routes, raw, nil
}

func readResponse(r *bufio.Reader) (Response, error) {
	var resp Response
	for {
		line, err := readLine(r)
		if err != nil {
			return resp, err
		}

		// Continuation line of a multi-line reply starts with a single leading space.
		if strings.HasPrefix(line, " ") {
			resp.Lines = append(resp.Lines, line[1:])
			continue
		}

		code, sep, body, ok := parseControlLine(line)
		if !ok {
			// Fallback: preserve unexpected non-empty content lines.
			if line != "" {
				resp.Lines = append(resp.Lines, line)
			}
			continue
		}

		// Multi-line block start: "DDDD-body".
		if sep == '-' {
			resp.Lines = append(resp.Lines, body)
			continue
		}

		// Space-separated code line: "DDDD body".
		if code < 1000 || code >= 8000 {
			resp.Code = code
			resp.FinalMessage = strings.TrimSpace(body)
			if code != 0 && code != 1 && code < 8000 && strings.TrimSpace(body) != "" {
				resp.Lines = append(resp.Lines, body)
			}
			return resp, nil
		}

		// Non-final single-line info/header (1000..7999).
		resp.Lines = append(resp.Lines, body)
	}
}

func readLine(r *bufio.Reader) (string, error) {
	line, err := r.ReadString('\n')
	if err != nil {
		if errors.Is(err, io.EOF) && len(line) > 0 {
			return strings.TrimRight(line, "\r\n"), nil
		}
		return "", err
	}
	return strings.TrimRight(line, "\r\n"), nil
}

func parseControlLine(line string) (code int, sep byte, body string, ok bool) {
	if len(line) < 4 {
		return 0, 0, "", false
	}
	for i := 0; i < 4; i++ {
		if line[i] < '0' || line[i] > '9' {
			return 0, 0, "", false
		}
	}
	n, err := strconv.Atoi(line[:4])
	if err != nil {
		return 0, 0, "", false
	}
	if len(line) == 4 {
		return n, ' ', "", true
	}
	sep = line[4]
	if sep != ' ' && sep != '-' {
		return 0, 0, "", false
	}
	return n, sep, line[5:], true
}

func isSafeTableName(name string) bool {
	if name == "" || len(name) > 64 {
		return false
	}
	for i := 0; i < len(name); i++ {
		c := name[i]
		if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-') {
			return false
		}
	}
	return true
}
