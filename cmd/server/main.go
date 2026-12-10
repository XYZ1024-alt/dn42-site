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

	"github.com/XYZ1024-alt/dn42-site/internal/server"
)

var version = "dev"

func main() {
	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "dn42-server: %v\n", err)
		os.Exit(1)
	}
}

func run() error {
	var (
		configPath  string
		listenAddr  string
		mockMode    bool
		showVersion bool
	)

	flag.StringVar(&configPath, "config", strings.TrimSpace(os.Getenv("DN42_SERVER_CONFIG")), "path to server YAML config file")
	flag.StringVar(&listenAddr, "listen", "", "override HTTP listen address (e.g. 127.0.0.1:8080)")
	flag.BoolVar(&mockMode, "mock", false, "run with in-memory mock nodes and simulated streaming LG")
	flag.BoolVar(&showVersion, "version", false, "print version and exit")
	flag.Parse()

	if showVersion {
		fmt.Printf("dn42-server %s\n", version)
		return nil
	}

	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))

	cfg, err := server.LoadConfig(configPath, mockMode)
	if err != nil {
		return err
	}
	if strings.TrimSpace(listenAddr) != "" {
		cfg.Listen = strings.TrimSpace(listenAddr)
	}

	srv, err := server.New(cfg, server.Options{Logger: logger})
	if err != nil {
		return err
	}

	httpServer := &http.Server{
		Addr:              cfg.Listen,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
		WriteTimeout:      0, // Required for long-lived SSE streams.
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func() {
		logger.Info("dn42-server listening", "addr", cfg.Listen, "mock", cfg.Mock, "nodes", len(cfg.Nodes))
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case err := <-errCh:
		if err != nil {
			return fmt.Errorf("http server: %w", err)
		}
	case <-ctx.Done():
		logger.Info("dn42-server shutting down")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := httpServer.Shutdown(shutdownCtx); err != nil {
			return fmt.Errorf("shutdown http server: %w", err)
		}
	}

	return nil
}
