package server

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/XYZ1024-alt/dn42-site/internal/model"
)

type inflightFetch struct {
	done chan struct{}
	res  model.StatusResponse
}

// StatusAggregator polls all configured nodes in parallel with per-node timeouts,
// caches results for StatusTTL, and deduplicates concurrent refreshes.
type StatusAggregator struct {
	nodes       []NodeConfig
	provider    NodeProvider
	ttl         time.Duration
	nodeTimeout time.Duration
	logger      *slog.Logger
	nowFn       func() time.Time

	mu       sync.Mutex
	hasCache bool
	cached   model.StatusResponse
	expires  time.Time
	inflight *inflightFetch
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
		nodes:       nodesCopy,
		provider:    provider,
		ttl:         ttl,
		nodeTimeout: nodeTimeout,
		logger:      logger,
		nowFn:       time.Now,
	}
}

// Get returns the aggregated multi-node status, serving cached data when fresh
// or deduplicating concurrent refreshes.
func (a *StatusAggregator) Get(ctx context.Context, forceRefresh bool) (model.StatusResponse, error) {
	a.mu.Lock()
	now := a.nowFn()
	if !forceRefresh && a.hasCache && now.Before(a.expires) {
		res := a.cached
		a.mu.Unlock()
		return res, nil
	}

	if a.inflight != nil {
		flight := a.inflight
		a.mu.Unlock()
		select {
		case <-flight.done:
			return flight.res, nil
		case <-ctx.Done():
			return model.StatusResponse{}, ctx.Err()
		}
	}

	flight := &inflightFetch{done: make(chan struct{})}
	a.inflight = flight
	a.mu.Unlock()

	// Run aggregation detached from a single caller's cancellation so shared waiters
	// still complete cleanly within nodeTimeout.
	aggCtx, cancel := context.WithTimeout(context.Background(), a.nodeTimeout+500*time.Millisecond)
	res := a.collect(aggCtx)
	cancel()

	a.mu.Lock()
	a.cached = res
	a.hasCache = true
	a.expires = a.nowFn().Add(a.ttl)
	flight.res = res
	a.inflight = nil
	close(flight.done)
	a.mu.Unlock()

	return res, nil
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
		ID:        node.ID,
		Name:      node.Name,
		Region:    node.Region,
		Role:      node.Role,
		EbgpPeers: []model.EbgpPeer{},
		IbgpPeers: []model.IbgpPeer{},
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
