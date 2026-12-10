package server

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/model"
)

const defaultRefreshCooldown = 3 * time.Second

type inflightFetch struct {
	done chan struct{}
	res  model.StatusResponse
}

// StatusAggregator polls all configured nodes in parallel with per-node timeouts,
// caches results for StatusTTL, rate-limits forced refreshes, and deduplicates concurrent refreshes.
type StatusAggregator struct {
	nodes           []NodeConfig
	provider        NodeProvider
	ttl             time.Duration
	nodeTimeout     time.Duration
	refreshCooldown time.Duration
	logger          *slog.Logger
	nowFn           func() time.Time

	mu            sync.Mutex
	hasCache      bool
	cached        model.StatusResponse
	lastCollected time.Time
	expires       time.Time
	inflight      *inflightFetch
}

// NewStatusAggregator creates a StatusAggregator.
func NewStatusAggregator(nodes []NodeConfig, provider NodeProvider, ttl, nodeTimeout time.Duration, logger *slog.Logger) *StatusAggregator {
	if ttl <= 0 {
		ttl = 10 * time.Second
	}
	if nodeTimeout <= 0 {
		nodeTimeout = 3 * time.Second
	}
	if logger == nil {
		logger = slog.Default()
	}
	nodesCopy := make([]NodeConfig, len(nodes))
	copy(nodesCopy, nodes)

	return &StatusAggregator{
		nodes:           nodesCopy,
		provider:        provider,
		ttl:             ttl,
		nodeTimeout:     nodeTimeout,
		refreshCooldown: defaultRefreshCooldown,
		logger:          logger,
		nowFn:           time.Now,
	}
}

// Get returns the aggregated multi-node status, serving cached data when fresh
// or within the forced-refresh cooldown window, and deduplicating concurrent refreshes.
func (a *StatusAggregator) Get(ctx context.Context, forceRefresh bool) (model.StatusResponse, error) {
	a.mu.Lock()
	now := a.nowFn()
	if a.hasCache {
		if !forceRefresh && now.Before(a.expires) {
			res := a.cached
			a.mu.Unlock()
			return res, nil
		}
		if forceRefresh && a.refreshCooldown > 0 && !a.lastCollected.IsZero() && now.Sub(a.lastCollected) < a.refreshCooldown {
			res := a.cached
			a.mu.Unlock()
			return res, nil
		}
	}

	flight := a.inflight
	if flight == nil {
		flight = &inflightFetch{done: make(chan struct{})}
		a.inflight = flight
		// Run aggregation detached from any single caller's cancellation so shared waiters
		// still complete cleanly within nodeTimeout while callers can cancel promptly.
		go func(f *inflightFetch) {
			aggCtx, cancel := context.WithTimeout(context.Background(), a.nodeTimeout+500*time.Millisecond)
			defer cancel()
			res := a.collect(aggCtx)
			collectedAt := a.nowFn()

			a.mu.Lock()
			a.cached = res
			a.hasCache = true
			a.lastCollected = collectedAt
			a.expires = collectedAt.Add(a.ttl)
			f.res = res
			a.inflight = nil
			close(f.done)
			a.mu.Unlock()
		}(flight)
	}
	a.mu.Unlock()

	select {
	case <-flight.done:
		return flight.res, nil
	case <-ctx.Done():
		return model.StatusResponse{}, ctx.Err()
	}
}

func (a *StatusAggregator) collect(parentCtx context.Context) model.StatusResponse {
	results := make([]model.NodeStatus, len(a.nodes))
	var wg sync.WaitGroup

	for i, node := range a.nodes {
		wg.Add(1)
		go func(idx int, n NodeConfig) {
			defer wg.Done()
			nodeCtx, cancel := context.WithTimeout(parentCtx, a.nodeTimeout)
			defer cancel()

			results[idx] = a.fetchSingleNode(nodeCtx, n)
		}(i, node)
	}
	wg.Wait()

	summary := model.StatusSummary{
		TotalNodes: len(results),
	}
	for _, ns := range results {
		if ns.Status == model.NodeStatusOnline {
			summary.OnlineNodes++
		}
		summary.TotalEbgpPeers += len(ns.EbgpPeers)
		for _, peer := range ns.EbgpPeers {
			if peer.State == model.PeerStateEstablished {
				summary.EstablishedEbgpPeers++
			}
		}
		if ns.Status != model.NodeStatusOffline {
			if ns.Routes.IPv4 > summary.TotalIPv4Routes {
				summary.TotalIPv4Routes = ns.Routes.IPv4
			}
			if ns.Routes.IPv6 > summary.TotalIPv6Routes {
				summary.TotalIPv6Routes = ns.Routes.IPv6
			}
		}
	}

	return model.StatusResponse{
		UpdatedAt: a.nowFn().UTC().Format(time.RFC3339),
		Summary:   summary,
		Nodes:     results,
	}
}

func (a *StatusAggregator) fetchSingleNode(ctx context.Context, node NodeConfig) model.NodeStatus {
	base := model.NodeStatus{
		ID:          node.ID,
		Name:        node.Name,
		Region:      node.Region,
		CountryCode: node.CountryCode,
		Role:        node.Role,
		EbgpPeers:   []model.EbgpPeer{},
		IbgpPeers:   []model.IbgpPeer{},
	}

	agentResp, latencyMs, err := a.provider.FetchStatus(ctx, node)
	base.LatencyMs = latencyMs
	if err != nil {
		a.logger.Warn("node status fetch failed", "node", node.ID, "error", err)
		base.Status = model.NodeStatusOffline
		base.Error = "node agent unreachable"
		return base
	}

	base.BirdVersion = agentResp.BirdVersion
	base.RouterID = agentResp.RouterID
	base.UptimeSeconds = agentResp.UptimeSeconds
	base.LastReconfig = agentResp.LastReconfig
	base.ROA = agentResp.ROA
	base.Routes = agentResp.Routes
	if agentResp.EbgpPeers != nil {
		base.EbgpPeers = agentResp.EbgpPeers
	}
	if agentResp.IbgpPeers != nil {
		base.IbgpPeers = agentResp.IbgpPeers
	}

	if agentResp.Error != "" {
		base.Status = model.NodeStatusDegraded
		base.Error = agentResp.Error
	} else {
		base.Status = model.NodeStatusOnline
	}
	return base
}
