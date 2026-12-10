package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/agent"
	"github.com/XYZ1024-alt/dn42-site/internal/bird"
)

var version = "dev"

func main() {
	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "dn42-agent: %v\n", err)
		os.Exit(1)
	}
}

func run() error {
	var (
		configPath  string
		listenAddr  string
		showVersion bool
	)

	flag.StringVar(&configPath, "config", strings.TrimSpace(os.Getenv("DN42_AGENT_CONFIG")), "path to agent YAML config file")
	flag.StringVar(&listenAddr, "listen", "", "override HTTP listen address")
	flag.BoolVar(&showVersion, "version", false, "print version and exit")
	flag.Parse()

	if showVersion {
		fmt.Printf("dn42-agent %s\n", version)
		return nil
	}

	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))

	cfg, err := agent.LoadConfig(configPath)
	if err != nil {
		return err
	}
	if strings.TrimSpace(listenAddr) != "" {
		cfg.Listen = strings.TrimSpace(listenAddr)
	}

	birdTimeout, err := cfg.BirdTimeout()
	if err != nil {
		return err
	}
	pingTimeout, err := cfg.PingTimeout()
	if err != nil {
		return err
	}

	birdClient := bird.NewSocketClient(cfg.Bird.SocketPath, birdTimeout)
	enricher := agent.NewIPDBEnricher(cfg.LG.Xmtr, logger)
	defer func() { _ = enricher.Close() }()

	runner := &agent.ExecCommandRunner{
		PingBin:     cfg.LG.PingBin,
		PingTimeout: pingTimeout,
		Xmtr:        cfg.LG.Xmtr,
		Enricher:    enricher,
	}

	agentSrv := agent.NewServer(cfg, birdClient, runner, logger)

	httpServer := &http.Server{
		Addr:              cfg.Listen,
		Handler:           agentSrv.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
		WriteTimeout:      0, // Required for long-lived SSE streams.
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func() {
		logger.Info("dn42-agent listening", "addr", cfg.Listen, "node_id", cfg.NodeID, "bird_socket", cfg.Bird.SocketPath)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case err := <-errCh:
		if err != nil {
			return fmt.Errorf("agent http server: %w", err)
		}
	case <-ctx.Done():
		logger.Info("dn42-agent shutting down")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := httpServer.Shutdown(shutdownCtx); err != nil {
			return fmt.Errorf("shutdown agent http server: %w", err)
		}
	}

	return nil
}
