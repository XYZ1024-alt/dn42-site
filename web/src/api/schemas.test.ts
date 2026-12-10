import { describe, expect, it } from "vitest";
import {
  apiErrorDetailSchema,
  infoResponseSchema,
  lgRouteRequestSchema,
  lgRouteResponseSchema,
  lgStreamMtrSchema,
  statusResponseSchema,
} from "./schemas";

describe("apiErrorDetailSchema", () => {
  it("keeps recognized error codes", () => {
    const parsed = apiErrorDetailSchema.parse({
      code: "RATE_LIMITED",
      message: "Too many requests",
    });
    expect(parsed).toEqual({
      code: "RATE_LIMITED",
      message: "Too many requests",
    });
  });

  it("falls back to UPSTREAM_ERROR for unrecognized codes", () => {
    const parsed = apiErrorDetailSchema.parse({
      code: "SOME_FUTURE_CODE",
      message: "Unexpected failure",
    });
    expect(parsed.code).toBe("UPSTREAM_ERROR");
  });
});

describe("infoResponseSchema", () => {
  it("normalizes null arrays and null/missing coordinates", () => {
    const parsed = infoResponseSchema.parse({
      network: {
        name: "XYZ1024 DN42",
        asn: 4242423367,
        ipv4Cidr: "172.20.17.64/27",
        ipv6Cidr: "fdb2:ccc1:c5d1::/48",
        policy: {
          mpBgp: true,
          extendedNextHop: true,
          ipv6LinkLocal: true,
          roaEnforced: true,
          nonTransit: true,
          importLimit: 1000,
          tunnelType: "WireGuard",
        },
        contacts: null,
      },
      nodes: [
        {
          id: "hk",
          name: "Hong Kong",
          region: "APAC",
          countryCode: "HK",
          role: "primary",
          peeringOpen: true,
          ipStack: "dual-stack",
          endpoint: "hk.example.net",
          wgPublicKey: "pubkey-hk",
          dn42Ipv4: "172.20.17.65",
          dn42Ipv6: "fdb2:ccc1:c5d1::1",
          linkLocal: "fe80::3367",
          portHint: "2 + last 4 digits of ASN",
          latitude: null,
        },
      ],
    });

    expect(parsed.network.contacts).toEqual([]);
    expect(parsed.nodes).toHaveLength(1);
    expect(parsed.nodes[0]?.latitude).toBeUndefined();
    expect(parsed.nodes[0]?.longitude).toBeUndefined();
  });

  it("normalizes missing nodes field to empty array", () => {
    const parsed = infoResponseSchema.parse({
      network: {
        name: "XYZ1024 DN42",
        asn: 4242423367,
        ipv4Cidr: "172.20.17.64/27",
        ipv6Cidr: "fdb2:ccc1:c5d1::/48",
        policy: {
          mpBgp: true,
          extendedNextHop: true,
          ipv6LinkLocal: true,
          roaEnforced: true,
          nonTransit: true,
          importLimit: 1000,
          tunnelType: "WireGuard",
        },
      },
    });

    expect(parsed.network.contacts).toEqual([]);
    expect(parsed.nodes).toEqual([]);
  });
});

describe("statusResponseSchema", () => {
  it("normalizes null peer arrays and catches unknown health/peer states", () => {
    const parsed = statusResponseSchema.parse({
      updatedAt: "2026-04-01T12:00:00Z",
      summary: {
        totalNodes: 1,
        onlineNodes: 0,
        totalEbgpPeers: 1,
        establishedEbgpPeers: 0,
        totalIpv4Routes: 1200,
        totalIpv6Routes: 900,
      },
      nodes: [
        {
          id: "sg",
          name: "Singapore",
          region: "APAC",
          countryCode: "SG",
          role: "edge",
          status: "maintenance",
          error: "",
          latencyMs: 24.5,
          birdVersion: "2.15",
          routerId: "172.20.17.66",
          uptimeSeconds: 7200,
          lastReconfig: "2026-04-01T10:00:00Z",
          roa: { v4Count: 500, v6Count: 400, updatedAt: "2026-04-01T11:30:00Z" },
          routes: { ipv4: 1200, ipv6: 900 },
          ebgpPeers: [
            {
              name: "peer_a",
              asn: 4242420001,
              state: "mystery",
              info: "OpenSent",
              since: "2026-04-01T09:00:00Z",
              ipv4Imported: 10,
              ipv4Exported: 20,
              ipv6Imported: 30,
              ipv6Exported: 40,
            },
          ],
          ibgpPeers: null,
        },
      ],
    });

    expect(parsed.nodes[0]?.countryCode).toBe("SG");
    expect(parsed.nodes[0]?.status).toBe("offline");
    expect(parsed.nodes[0]?.ebgpPeers[0]?.state).toBe("unknown");
    expect(parsed.nodes[0]?.ibgpPeers).toEqual([]);
  });

  it("handles null nodes array gracefully", () => {
    const parsed = statusResponseSchema.parse({
      updatedAt: "2026-04-01T12:00:00Z",
      summary: {
        totalNodes: 0,
        onlineNodes: 0,
        totalEbgpPeers: 0,
        establishedEbgpPeers: 0,
        totalIpv4Routes: 0,
        totalIpv6Routes: 0,
      },
      nodes: null,
    });
    expect(parsed.nodes).toEqual([]);
  });
});

describe("lgRouteRequestSchema and lgRouteResponseSchema", () => {
  it("trims valid targets and rejects blank target or nodeId", () => {
    const valid = lgRouteRequestSchema.parse({
      nodeId: "hk",
      target: "  172.20.0.53  ",
      detail: true,
    });
    expect(valid.target).toBe("172.20.0.53");

    expect(
      lgRouteRequestSchema.safeParse({
        nodeId: "hk",
        target: "   ",
        detail: false,
      }).success,
    ).toBe(false);

    expect(
      lgRouteRequestSchema.safeParse({
        nodeId: "",
        target: "wiki.dn42",
        detail: false,
      }).success,
    ).toBe(false);
  });

  it("normalizes null route nested arrays to empty arrays", () => {
    const parsed = lgRouteResponseSchema.parse({
      nodeId: "hk",
      target: "172.20.0.53",
      family: "ipv4",
      resolvedIp: "172.20.0.53",
      queriedAt: "2026-04-01T12:00:00Z",
      routes: [
        {
          prefix: "172.20.0.0/24",
          protocol: "dn42_peer",
          primary: true,
          preference: 100,
          via: "fe80::1",
          interface: "wg0",
          from: "fe80::1",
          age: "1d",
          asPath: null,
          communities: null,
          largeCommunities: undefined,
          origin: "IGP",
          localPref: 100,
          med: 0,
        },
      ],
      raw: "BIRD output",
    });

    expect(parsed.routes[0]?.asPath).toEqual([]);
    expect(parsed.routes[0]?.communities).toEqual([]);
    expect(parsed.routes[0]?.largeCommunities).toEqual([]);
  });
});

describe("lgStreamMtrSchema", () => {
  it("handles nullable geo, hosts, mpls, empty strings, and optional metrics", () => {
    const parsed = lgStreamMtrSchema.parse({
      nodeId: "hk",
      target: "wiki.dn42",
      resolvedIp: "172.20.0.53",
      family: "ipv4",
      protocol: "icmp",
      startedAt: "2026-04-01T12:00:00Z",
      durationMs: 1234,
      rounds: 5,
      reached: true,
      origin: null,
      hops: [
        {
          ttl: 1,
          sent: 5,
          recv: 5,
          lossPct: 0,
          lastMs: null,
          avgMs: 2.5,
          bestMs: undefined,
          worstMs: null,
          stdevMs: null,
          hosts: [
            {
              ip: "172.20.17.65",
              hostname: "",
              asn: null,
              asnOrg: null,
              replies: 5,
              bestMs: null,
              geo: {
                city: "",
                country: "Hong Kong",
                countryCode: "HK",
                latitude: 22.3193,
                longitude: 114.1694,
              },
              mpls: null,
            },
          ],
        },
      ],
    });

    expect(parsed.origin).toBeUndefined();
    const hop = parsed.hops[0];
    expect(hop?.lastMs).toBeUndefined();
    expect(hop?.avgMs).toBe(2.5);
    expect(hop?.bestMs).toBeUndefined();

    const host = hop?.hosts[0];
    expect(host?.hostname).toBeUndefined();
    expect(host?.asn).toBeUndefined();
    expect(host?.asnOrg).toBeUndefined();
    expect(host?.bestMs).toBeUndefined();
    expect(host?.mpls).toEqual([]);
    expect(host?.geo).toEqual({
      city: undefined,
      country: "Hong Kong",
      countryCode: "HK",
      latitude: 22.3193,
      longitude: 114.1694,
    });
  });
});
