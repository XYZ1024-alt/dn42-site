import { describe, expect, it } from "vitest";
import type { NetworkInfo, NodeInfo } from "@/api/schemas";
import { buildBird2Snippet, buildWireGuardSnippet } from "./config-snippets";

const SAMPLE_NETWORK: NetworkInfo = {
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
  contacts: [],
};

const SAMPLE_NODE: NodeInfo = {
  id: "hk-01",
  name: "Hong Kong",
  region: "APAC",
  countryCode: "HK",
  role: "primary",
  peeringOpen: true,
  ipStack: "dual-stack",
  endpoint: "hk.dn42.example.net",
  wgPublicKey: "WG_PUBLIC_KEY_SAMPLE==",
  dn42Ipv4: "172.20.17.65",
  dn42Ipv6: "fdb2:ccc1:c5d1::1",
  linkLocal: "fe80::3367",
  portHint: "2 + last 4 digits of ASN",
  latitude: 22.3193,
  longitude: 114.1694,
};

describe("buildWireGuardSnippet", () => {
  it("uses sensible defaults when optional inputs are blank", () => {
    const snippet = buildWireGuardSnippet(SAMPLE_NODE, {
      peerAsn: "",
      peerLinkLocal: "",
      peerWgPrivateKey: "",
      peerListenPort: "",
    });

    expect(snippet).toContain("# /etc/wireguard/dn42_xyz_hk_01.conf");
    expect(snippet).toContain("PrivateKey = <YOUR_WIREGUARD_PRIVATE_KEY>");
    expect(snippet).toContain("ListenPort = 23367");
    expect(snippet).toContain("PostUp = ip addr add fe80::XXXX/64 dev %i");
    expect(snippet).toContain("PublicKey = WG_PUBLIC_KEY_SAMPLE==");
    expect(snippet).toContain("Endpoint = hk.dn42.example.net:2XXXX");
  });

  it("derives remote port and link-local from peer ASN and respects custom fields", () => {
    const snippet = buildWireGuardSnippet(SAMPLE_NODE, {
      peerAsn: "AS4242421234",
      peerLinkLocal: "fe80::cafe",
      peerWgPrivateKey: "SECRET_PRIVATE_KEY==",
      peerListenPort: "51820",
    });

    expect(snippet).toContain("PrivateKey = SECRET_PRIVATE_KEY==");
    expect(snippet).toContain("ListenPort = 51820");
    expect(snippet).toContain("PostUp = ip addr add fe80::cafe/64 dev %i");
    expect(snippet).toContain("Endpoint = hk.dn42.example.net:21234");
  });

  it("derives default peer link-local from last 4 ASN digits and truncates long interface names", () => {
    const longNode: NodeInfo = {
      ...SAMPLE_NODE,
      id: "eu-central-frankfurt-01",
    };
    const snippet = buildWireGuardSnippet(longNode, {
      peerAsn: "4242429876",
      peerLinkLocal: "   ",
      peerWgPrivateKey: "",
      peerListenPort: "",
    });

    expect(snippet).toContain("# /etc/wireguard/dn42_xyz_eu_central.conf");
    expect(snippet).toContain("PostUp = ip addr add fe80::9876/64 dev %i");
    expect(snippet).toContain("Endpoint = hk.dn42.example.net:29876");
  });
});

describe("buildBird2Snippet", () => {
  it("renders BIRD 2 BGP protocol snippet with sanitized names and policy limits", () => {
    const snippet = buildBird2Snippet(SAMPLE_NETWORK, SAMPLE_NODE, {
      peerAsn: "AS4242421234",
      peerLinkLocal: "",
      peerWgPrivateKey: "",
      peerListenPort: "",
    });

    expect(snippet).toContain("# /etc/bird/peers/dn42_xyz1024_hk_01.conf");
    expect(snippet).toContain("protocol bgp dn42_xyz1024_hk_01 from dnpeers {");
    expect(snippet).toContain(
      "neighbor fe80::3367 % 'dn42_xyz_hk_01' as 4242423367;",
    );
    expect(snippet).toContain("# Your ASN: AS4242421234");
    expect(snippet).toContain("import limit 1000 action block;");
  });

  it("uses placeholder ASN when peerAsn has no digits", () => {
    const snippet = buildBird2Snippet(SAMPLE_NETWORK, SAMPLE_NODE, {
      peerAsn: "AS",
      peerLinkLocal: "",
      peerWgPrivateKey: "",
      peerListenPort: "",
    });

    expect(snippet).toContain("# Your ASN: AS424242XXXX");
  });
});
