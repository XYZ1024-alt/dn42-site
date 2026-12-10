package agent

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/model"
)

const (
	maxXmtrStdoutBytes     = 4 * 1024 * 1024
	progressTickInterval   = 400 * time.Millisecond
	xmtrProgressTotalSteps = 4
	subprocessWaitDelay    = 2 * time.Second
)

var (
	errToolNotFound        = errors.New("diagnostic tool unavailable")
	errCommandTimeout      = errors.New("diagnostic command timed out")
	errOutputLimitExceeded = errors.New("diagnostic output exceeded safety limit")
)

var reXmtrProgressLine = regexp.MustCompile(`^\[(\d+)/(\d+)\]\s*(.*)$`)

// RunResult holds the outcome of a Looking Glass command execution.
type RunResult struct {
	ExitCode int
	MTR      *model.LGStreamMTR
}

// StreamCallbacks receives real-time output and progress events during command execution.
// Callbacks are always invoked sequentially from a single goroutine.
type StreamCallbacks struct {
	OnLine     func(line string) error
	OnProgress func(progress model.LGStreamProgress) error
}

// CommandRunner executes safe Looking Glass network diagnostics and streams output lines.
type CommandRunner interface {
	Run(ctx context.Context, tool, targetIP, family string, cb StreamCallbacks) (RunResult, error)
}

// ExecCommandRunner executes ping and xmtr directly via exec.CommandContext (never via a shell).
type ExecCommandRunner struct {
	PingBin     string
	PingTimeout time.Duration
	Xmtr        XmtrConfig
	Enricher    MTREnricher
}

// BuildPingArgs builds the strictly sanitized argument list for ping.
func BuildPingArgs(targetIP, family string) ([]string, error) {
	familyFlag, err := familyToFlag(family)
	if err != nil {
		return nil, err
	}
	return []string{familyFlag, "-c", "4", "-W", "2", "-n", "--", targetIP}, nil
}

// BuildXmtrArgs builds the strictly sanitized argument list for Alice39s/xmtr in DN42 mode.
func BuildXmtrArgs(cfg XmtrConfig, targetIP, family string) ([]string, error) {
	familyFlag, err := familyToFlag(family)
	if err != nil {
		return nil, err
	}

	proto := strings.ToLower(strings.TrimSpace(cfg.Protocol))
	if proto == "" {
		proto = "icmp"
	}
	switch proto {
	case "icmp", "udp", "tcp", "auto":
	default:
		return nil, fmt.Errorf("unsupported xmtr protocol %q", cfg.Protocol)
	}

	minRounds := cfg.MinRounds
	if minRounds <= 0 {
		minRounds = 5
	}
	maxRounds := cfg.MaxRounds
	if maxRounds <= 0 {
		maxRounds = 10
	}
	interval := strings.TrimSpace(cfg.Interval)
	if interval == "" {
		interval = "500ms"
	}
	timeLimit := strings.TrimSpace(cfg.TimeLimit)
	if timeLimit == "" {
		timeLimit = "15s"
	}
	maxTTL := cfg.MaxTTL
	if maxTTL <= 0 {
		maxTTL = 20
	}

	args := []string{
		"--mode", "dn42",
		"--no-upload",
		"--json",
		"--progress", "plain",
		"-p", proto,
		familyFlag,
		"--min-rounds", strconv.Itoa(minRounds),
		"-c", strconv.Itoa(maxRounds),
		"-i", interval,
		"-t", timeLimit,
		"-m", strconv.Itoa(maxTTL),
	}
	if dn42DB := strings.TrimSpace(cfg.DN42DB); dn42DB != "" {
		args = append(args, "--dn42-db", dn42DB)
	}
	args = append(args, "--", targetIP)
	return args, nil
}

// BuildXmtrEnv produces the subprocess environment with telemetry disabled and optional XDG_CACHE_HOME.
func BuildXmtrEnv(baseEnv []string, cacheDir string) []string {
	cacheDir = strings.TrimSpace(cacheDir)
	env := make([]string, 0, len(baseEnv)+2)
	for _, entry := range baseEnv {
		if strings.HasPrefix(entry, "DO_NOT_TRACK=") {
			continue
		}
		if cacheDir != "" && strings.HasPrefix(entry, "XDG_CACHE_HOME=") {
			continue
		}
		env = append(env, entry)
	}
	env = append(env, "DO_NOT_TRACK=1")
	if cacheDir != "" {
		env = append(env, "XDG_CACHE_HOME="+cacheDir)
	}
	return env
}

// ParseXmtrProgressLine parses an `xmtr --progress plain` stderr line such as `[2/4] Trace: ...`.
func ParseXmtrProgressLine(line string, elapsedMs, timeLimitMs int64) (model.LGStreamProgress, bool) {
	trimmed := strings.TrimSpace(line)
	m := reXmtrProgressLine.FindStringSubmatch(trimmed)
	if m == nil {
		return model.LGStreamProgress{}, false
	}

	stepNum, err1 := strconv.Atoi(m[1])
	totalNum, err2 := strconv.Atoi(m[2])
	if err1 != nil || err2 != nil || stepNum < 1 || totalNum < 1 {
		return model.LGStreamProgress{}, false
	}

	detail := strings.TrimSpace(m[3])
	phase, normalizedStep := classifyXmtrPhase(stepNum, detail)

	return model.LGStreamProgress{
		Phase:       phase,
		Step:        normalizedStep,
		TotalSteps:  xmtrProgressTotalSteps,
		Detail:      detail,
		ElapsedMs:   maxInt64(elapsedMs, 0),
		TimeLimitMs: maxInt64(timeLimitMs, 0),
	}, true
}

func classifyXmtrPhase(rawStep int, detail string) (phase string, step int) {
	lower := strings.ToLower(strings.TrimSpace(detail))
	switch {
	case strings.HasPrefix(lower, "resolve"):
		return "resolve", 1
	case strings.HasPrefix(lower, "trace"):
		return "trace", 2
	case strings.HasPrefix(lower, "lookup"):
		return "lookup", 3
	case strings.HasPrefix(lower, "result"):
		return "result", 4
	}

	switch {
	case rawStep <= 1:
		return "resolve", 1
	case rawStep == 2:
		return "trace", 2
	case rawStep == 3:
		return "lookup", 3
	default:
		return "result", 4
	}
}

// Run executes ping or xmtr directly with strict timeouts and line-by-line streaming.
func (r *ExecCommandRunner) Run(ctx context.Context, tool, targetIP, family string, cb StreamCallbacks) (RunResult, error) {
	switch tool {
	case model.ToolPing:
		return r.runPing(ctx, targetIP, family, cb)
	case model.ToolMTR:
		return r.runXmtr(ctx, targetIP, family, cb)
	default:
		return RunResult{ExitCode: -1}, fmt.Errorf("unsupported diagnostic tool %q", tool)
	}
}

func (r *ExecCommandRunner) runPing(ctx context.Context, targetIP, family string, cb StreamCallbacks) (RunResult, error) {
	args, err := BuildPingArgs(targetIP, family)
	if err != nil {
		return RunResult{ExitCode: -1}, err
	}

	bin := strings.TrimSpace(r.PingBin)
	if bin == "" {
		bin = "ping"
	}
	timeout := r.PingTimeout
	if timeout <= 0 {
		timeout = 15 * time.Second
	}

	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	cmd := exec.CommandContext(runCtx, bin, args...)
	configureCommandProcess(cmd)

	pr, pw := io.Pipe()
	cmd.Stdout = pw
	cmd.Stderr = pw

	if err := cmd.Start(); err != nil {
		_ = pw.Close()
		_ = pr.Close()
		if errors.Is(err, exec.ErrNotFound) || os.IsNotExist(err) {
			return RunResult{ExitCode: -1}, fmt.Errorf("%w: ping binary %q not found on node: %w", errToolNotFound, bin, err)
		}
		return RunResult{ExitCode: -1}, fmt.Errorf("start ping: %w", err)
	}

	waitCh := make(chan error, 1)
	go func() {
		waitErr := cmd.Wait()
		_ = pw.Close()
		waitCh <- waitErr
	}()

	scanner := bufio.NewScanner(pr)
	scanner.Buffer(make([]byte, 0, 16*1024), 128*1024)

	var callbackErr error
	for scanner.Scan() {
		line := strings.TrimRight(scanner.Text(), "\r")
		if cb.OnLine != nil {
			if err := cb.OnLine(line); err != nil {
				callbackErr = err
				cancel()
				break
			}
		}
	}
	scanErr := scanner.Err()
	_ = pr.Close()

	waitErr := <-waitCh

	if callbackErr != nil {
		return RunResult{ExitCode: -1}, fmt.Errorf("stream output callback: %w", callbackErr)
	}
	if scanErr != nil && !errors.Is(scanErr, io.ErrClosedPipe) {
		return RunResult{ExitCode: -1}, fmt.Errorf("read ping output: %w", scanErr)
	}
	if waitErr != nil {
		if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
			return RunResult{ExitCode: 124}, fmt.Errorf("%w: ping timed out after %s", errCommandTimeout, timeout)
		}
		if errors.Is(runCtx.Err(), context.Canceled) {
			return RunResult{ExitCode: -1}, fmt.Errorf("ping canceled: %w", runCtx.Err())
		}
		var exitErr *exec.ExitError
		if errors.As(waitErr, &exitErr) {
			return RunResult{ExitCode: exitErr.ExitCode()}, nil
		}
		return RunResult{ExitCode: -1}, fmt.Errorf("wait ping: %w", waitErr)
	}

	return RunResult{ExitCode: 0}, nil
}

func (r *ExecCommandRunner) runXmtr(ctx context.Context, targetIP, family string, cb StreamCallbacks) (RunResult, error) {
	args, err := BuildXmtrArgs(r.Xmtr, targetIP, family)
	if err != nil {
		return RunResult{ExitCode: -1}, err
	}

	bin := strings.TrimSpace(r.Xmtr.Bin)
	if bin == "" {
		bin = "xmtr"
	}

	timeLimit, err := parseDurationOrDefault(r.Xmtr.TimeLimit, 15*time.Second)
	if err != nil {
		timeLimit = 15 * time.Second
	}
	timeLimitMs := timeLimit.Milliseconds()
	// Give xmtr extra headroom beyond its internal time_limit for IPDB loading and final JSON flush.
	hardTimeout := timeLimit + 10*time.Second

	runCtx, cancel := context.WithTimeout(ctx, hardTimeout)
	defer cancel()

	cmd := exec.CommandContext(runCtx, bin, args...)
	configureCommandProcess(cmd)
	cmd.Env = BuildXmtrEnv(os.Environ(), r.Xmtr.CacheDir)

	stdoutBuf := &limitedBuffer{max: maxXmtrStdoutBytes}
	cmd.Stdout = stdoutBuf

	stderrPipe, err := cmd.StderrPipe()
	if err != nil {
		return RunResult{ExitCode: -1}, fmt.Errorf("create xmtr stderr pipe: %w", err)
	}

	startedAt := time.Now()
	if err := cmd.Start(); err != nil {
		if errors.Is(err, exec.ErrNotFound) || os.IsNotExist(err) {
			return RunResult{ExitCode: -1}, fmt.Errorf("%w: xmtr binary %q not found on node: %w", errToolNotFound, bin, err)
		}
		return RunResult{ExitCode: -1}, fmt.Errorf("start xmtr: %w", err)
	}

	curProgress := model.LGStreamProgress{
		Phase:       "resolve",
		Step:        1,
		TotalSteps:  xmtrProgressTotalSteps,
		Detail:      fmt.Sprintf("Resolve: preparing %s trace", targetIP),
		ElapsedMs:   0,
		TimeLimitMs: timeLimitMs,
	}
	if cb.OnProgress != nil {
		if err := cb.OnProgress(curProgress); err != nil {
			cancel()
			_ = stderrPipe.Close()
			_ = cmd.Wait()
			return RunResult{ExitCode: -1}, fmt.Errorf("stream xmtr initial progress: %w", err)
		}
	}

	type stderrLine struct {
		text string
		err  error
	}
	lineCh := make(chan stderrLine, 32)
	go func() {
		defer close(lineCh)
		scanner := bufio.NewScanner(stderrPipe)
		scanner.Buffer(make([]byte, 0, 16*1024), 128*1024)
		for scanner.Scan() {
			text := strings.TrimRight(scanner.Text(), "\r")
			if strings.TrimSpace(text) == "" {
				continue
			}
			lineCh <- stderrLine{text: text}
		}
		if err := scanner.Err(); err != nil {
			lineCh <- stderrLine{err: err}
		}
	}()

	ticker := time.NewTicker(progressTickInterval)
	defer ticker.Stop()

	var callbackErr error
	var scanErr error
	var lastStderrLine string
	lastProgressSent := startedAt

	for {
		select {
		case item, ok := <-lineCh:
			if !ok {
				goto waitProcess
			}
			if item.err != nil {
				scanErr = item.err
				continue
			}
			lastStderrLine = item.text
			if cb.OnLine != nil {
				if err := cb.OnLine(item.text); err != nil {
					callbackErr = err
					cancel()
					goto drainStderr
				}
			}
			now := time.Now()
			if prog, matched := ParseXmtrProgressLine(item.text, now.Sub(startedAt).Milliseconds(), timeLimitMs); matched {
				curProgress = prog
				lastProgressSent = now
				if cb.OnProgress != nil {
					if err := cb.OnProgress(curProgress); err != nil {
						callbackErr = err
						cancel()
						goto drainStderr
					}
				}
			}
		case now := <-ticker.C:
			if cb.OnProgress != nil && curProgress.Phase == "trace" && now.Sub(lastProgressSent) >= progressTickInterval-20*time.Millisecond {
				curProgress.ElapsedMs = now.Sub(startedAt).Milliseconds()
				lastProgressSent = now
				if err := cb.OnProgress(curProgress); err != nil {
					callbackErr = err
					cancel()
					goto drainStderr
				}
			}
		}
	}

drainStderr:
	for range lineCh {
	}

waitProcess:
	waitErr := cmd.Wait()

	if callbackErr != nil {
		return RunResult{ExitCode: -1}, fmt.Errorf("stream xmtr progress callback: %w", callbackErr)
	}
	if scanErr != nil && !errors.Is(scanErr, io.ErrClosedPipe) {
		return RunResult{ExitCode: -1}, fmt.Errorf("read xmtr progress output: %w", scanErr)
	}
	if waitErr != nil {
		if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
			return RunResult{ExitCode: 124}, fmt.Errorf("%w: xmtr timed out after %s", errCommandTimeout, hardTimeout)
		}
		if errors.Is(runCtx.Err(), context.Canceled) {
			return RunResult{ExitCode: -1}, fmt.Errorf("xmtr canceled: %w", runCtx.Err())
		}
		var exitErr *exec.ExitError
		if errors.As(waitErr, &exitErr) {
			if lastStderrLine != "" {
				return RunResult{ExitCode: exitErr.ExitCode()}, fmt.Errorf("xmtr exited with code %d: %s", exitErr.ExitCode(), lastStderrLine)
			}
			return RunResult{ExitCode: exitErr.ExitCode()}, fmt.Errorf("xmtr exited with code %d", exitErr.ExitCode())
		}
		return RunResult{ExitCode: -1}, fmt.Errorf("wait xmtr: %w", waitErr)
	}
	if stdoutBuf.overflow {
		return RunResult{ExitCode: -1}, fmt.Errorf("%w: xmtr JSON output exceeded %d bytes", errOutputLimitExceeded, maxXmtrStdoutBytes)
	}

	mtr, err := ParseXmtrUpload(stdoutBuf.Bytes(), targetIP, family)
	if err != nil {
		return RunResult{ExitCode: -1}, err
	}

	if r.Enricher != nil {
		r.Enricher.EnrichMTR(mtr)
	}

	if cb.OnProgress != nil {
		_ = cb.OnProgress(model.LGStreamProgress{
			Phase:       "result",
			Step:        4,
			TotalSteps:  xmtrProgressTotalSteps,
			Detail:      "Result: route ready",
			ElapsedMs:   time.Since(startedAt).Milliseconds(),
			TimeLimitMs: timeLimitMs,
		})
	}

	return RunResult{ExitCode: 0, MTR: mtr}, nil
}

type xmtrUploadPayload struct {
	Routes []xmtrRoutePayload `json:"routes"`
}

type xmtrRoutePayload struct {
	Protocol   string           `json:"protocol"`
	Family     json.RawMessage  `json:"family"`
	StartedAt  string           `json:"startedAt"`
	DurationMs int64            `json:"durationMs"`
	Rounds     int              `json:"rounds"`
	Reached    bool             `json:"reached"`
	Hops       []xmtrHopPayload `json:"hops"`
}

type xmtrHopPayload struct {
	TTL     int               `json:"ttl"`
	Sent    int               `json:"sent"`
	Recv    int               `json:"recv"`
	LossPct float64           `json:"lossPct"`
	LastMs  *float64          `json:"lastMs"`
	AvgMs   *float64          `json:"avgMs"`
	BestMs  *float64          `json:"bestMs"`
	WorstMs *float64          `json:"worstMs"`
	StdevMs *float64          `json:"stdevMs"`
	Hosts   []xmtrHostPayload `json:"hosts"`
}

type xmtrHostPayload struct {
	IP       string               `json:"ip"`
	Hostname *string              `json:"hostname"`
	ASN      *uint32              `json:"asn"`
	Replies  int                  `json:"replies"`
	BestMs   *float64             `json:"bestMs"`
	MPLS     []model.MTRMPLSLabel `json:"mpls"`
}

// ParseXmtrUpload parses `xmtr --json` stdout into a normalized LGStreamMTR payload.
// Target and ResolvedIP are always overridden with the real unmasked DN42 IP.
func ParseXmtrUpload(data []byte, targetIP, expectedFamily string) (*model.LGStreamMTR, error) {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return nil, fmt.Errorf("xmtr produced empty JSON output")
	}

	var upload xmtrUploadPayload
	if err := json.Unmarshal(trimmed, &upload); err != nil {
		return nil, fmt.Errorf("parse xmtr JSON output: %w", err)
	}
	if len(upload.Routes) == 0 {
		return nil, fmt.Errorf("xmtr JSON output contained no routes")
	}

	route := upload.Routes[0]
	family := normalizeXmtrFamily(route.Family, expectedFamily)
	protocol := strings.ToLower(strings.TrimSpace(route.Protocol))
	if protocol == "" {
		protocol = "icmp"
	}

	hops := make([]model.LGStreamMTRHop, 0, len(route.Hops))
	for _, h := range route.Hops {
		hosts := make([]model.LGStreamMTRHost, 0, len(h.Hosts))
		for _, host := range h.Hosts {
			mpls := host.MPLS
			if mpls == nil {
				mpls = []model.MTRMPLSLabel{}
			}
			hosts = append(hosts, model.LGStreamMTRHost{
				IP:       host.IP,
				Hostname: host.Hostname,
				ASN:      host.ASN,
				Replies:  host.Replies,
				BestMs:   host.BestMs,
				MPLS:     mpls,
			})
		}
		hops = append(hops, model.LGStreamMTRHop{
			TTL:     h.TTL,
			Sent:    h.Sent,
			Recv:    h.Recv,
			LossPct: h.LossPct,
			LastMs:  h.LastMs,
			AvgMs:   h.AvgMs,
			BestMs:  h.BestMs,
			WorstMs: h.WorstMs,
			StdevMs: h.StdevMs,
			Hosts:   hosts,
		})
	}

	return &model.LGStreamMTR{
		NodeID:     "",
		Target:     targetIP,
		ResolvedIP: targetIP,
		Family:     family,
		Protocol:   protocol,
		StartedAt:  strings.TrimSpace(route.StartedAt),
		DurationMs: route.DurationMs,
		Rounds:     route.Rounds,
		Reached:    route.Reached,
		Hops:       hops,
	}, nil
}

func normalizeXmtrFamily(raw json.RawMessage, fallback string) string {
	if len(raw) > 0 {
		var num int
		if err := json.Unmarshal(raw, &num); err == nil {
			switch num {
			case 4:
				return model.FamilyIPv4
			case 6:
				return model.FamilyIPv6
			}
		}
		var str string
		if err := json.Unmarshal(raw, &str); err == nil {
			switch strings.ToLower(strings.TrimSpace(str)) {
			case "4", "v4", "ipv4":
				return model.FamilyIPv4
			case "6", "v6", "ipv6":
				return model.FamilyIPv6
			}
		}
	}
	if fallback == model.FamilyIPv6 {
		return model.FamilyIPv6
	}
	return model.FamilyIPv4
}

func familyToFlag(family string) (string, error) {
	switch family {
	case model.FamilyIPv4:
		return "-4", nil
	case model.FamilyIPv6:
		return "-6", nil
	default:
		return "", fmt.Errorf("unsupported address family %q", family)
	}
}

func maxInt64(v, floor int64) int64 {
	if v < floor {
		return floor
	}
	return v
}

type limitedBuffer struct {
	buf      bytes.Buffer
	max      int
	overflow bool
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	if l.buf.Len()+len(p) > l.max {
		l.overflow = true
		rem := l.max - l.buf.Len()
		if rem > 0 {
			_, _ = l.buf.Write(p[:rem])
		}
		return len(p), nil
	}
	return l.buf.Write(p)
}

func (l *limitedBuffer) Bytes() []byte {
	return l.buf.Bytes()
}
