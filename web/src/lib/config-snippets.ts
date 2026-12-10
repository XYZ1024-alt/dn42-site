import type { NetworkInfo, NodeInfo } from "@/api/schemas";

export interface PeerSnippetInput {
  readonly peerAsn: string;
  readonly peerLinkLocal: string;
  readonly peerWgPrivateKey: string;
  readonly peerListenPort: string;
}

function extractAsnDigits(raw: string): string {
  return raw.replace(/\D/g, "");
}

function sanitizeInterfaceName(nodeId: string): string {
  const safe = nodeId.replace(/[^a-zA-Z0-9]/g, "_").slice(0, 10);
  return `dn42_xyz_${safe}`;
}

export function buildWireGuardSnippet(
  node: NodeInfo,
  input: PeerSnippetInput,
): string {
  const iface = sanitizeInterfaceName(node.id);
  const rawDigits = extractAsnDigits(input.peerAsn);
  const listenPort = input.peerListenPort.trim() || "23367";
  const remotePort =
    rawDigits.length >= 4 ? `2${rawDigits.slice(-4)}` : "2XXXX";
  const peerLinkLocal =
    input.peerLinkLocal.trim() ||
    (rawDigits.length >= 4 ? `fe80::${rawDigits.slice(-4)}` : "fe80::XXXX");
  const privateKey =
    input.peerWgPrivateKey.trim() || "<YOUR_WIREGUARD_PRIVATE_KEY>";

  return `# /etc/wireguard/${iface}.conf
[Interface]
PrivateKey = ${privateKey}
ListenPort = ${listenPort}
Table = off
PostUp = ip addr add ${peerLinkLocal}/64 dev %i
PostUp = sysctl -w net.ipv6.conf.%i.autoconf=0 net.ipv6.conf.%i.accept_ra=0

[Peer]
# XYZ1024 DN42 - ${node.name} (${node.region})
PublicKey = ${node.wgPublicKey}
Endpoint = ${node.endpoint}:${remotePort}
AllowedIPs = 172.20.0.0/14, 172.31.0.0/16, 10.100.0.0/14, 10.127.0.0/16, fd00::/8, fe80::/64
PersistentKeepalive = 25`;
}

export function buildBird2Snippet(
  network: NetworkInfo,
  node: NodeInfo,
  input: PeerSnippetInput,
): string {
  const iface = sanitizeInterfaceName(node.id);
  const rawDigits = extractAsnDigits(input.peerAsn);
  const asnDisplay = rawDigits.length > 0 ? rawDigits : "424242XXXX";
  const protoName = `dn42_xyz1024_${node.id.replace(/[^a-zA-Z0-9]/g, "_")}`;

  return `# /etc/bird/peers/${protoName}.conf
protocol bgp ${protoName} from dnpeers {
    # XYZ1024 DN42 - ${node.name} (${node.region})
    neighbor ${node.linkLocal} % '${iface}' as ${network.asn};
    # Your ASN: AS${asnDisplay}
    # MP-BGP + Extended Next Hop + Strict ROA (import limit ${network.policy.importLimit})
    ipv4 {
        extended next hop on;
        import limit ${network.policy.importLimit} action block;
    };
    ipv6 {
        import limit ${network.policy.importLimit} action block;
    };
}`;
}
