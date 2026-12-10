import { z } from "zod";

const nullableArray = <T extends z.ZodType>(item: T) =>
  z
    .array(item)
    .nullish()
    .transform((items) => items ?? []);

const optionalNumber = z
  .number()
  .nullish()
  .transform((value) => (value === null ? undefined : value));

const optionalInt = z
  .number()
  .int()
  .nullish()
  .transform((value) => (value === null ? undefined : value));

const optionalNonEmptyString = z
  .string()
  .nullish()
  .transform((value) => (value && value.length > 0 ? value : undefined));

export const apiErrorCodeSchema = z.enum([
  "INVALID_TARGET",
  "TARGET_NOT_ALLOWED",
  "RATE_LIMITED",
  "NODE_OFFLINE",
  "UPSTREAM_ERROR",
]);

export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;

export const apiErrorDetailSchema = z.object({
  code: apiErrorCodeSchema.catch("UPSTREAM_ERROR"),
  message: z.string(),
});

export type ApiErrorDetail = z.infer<typeof apiErrorDetailSchema>;

export const apiErrorResponseSchema = z.object({
  error: apiErrorDetailSchema,
});

export const networkPolicySchema = z.object({
  mpBgp: z.boolean(),
  extendedNextHop: z.boolean(),
  ipv6LinkLocal: z.boolean(),
  roaEnforced: z.boolean(),
  nonTransit: z.boolean(),
  importLimit: z.number().int(),
  tunnelType: z.string(),
});

export type NetworkPolicy = z.infer<typeof networkPolicySchema>;

export const contactInfoSchema = z.object({
  type: z.string(),
  label: z.string(),
  url: z.string(),
});

export type ContactInfo = z.infer<typeof contactInfoSchema>;

export const networkInfoSchema = z.object({
  name: z.string(),
  asn: z.number().int(),
  ipv4Cidr: z.string(),
  ipv6Cidr: z.string(),
  policy: networkPolicySchema,
  contacts: nullableArray(contactInfoSchema),
});

export type NetworkInfo = z.infer<typeof networkInfoSchema>;

export const nodeInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  region: z.string(),
  countryCode: z.string(),
  role: z.string(),
  peeringOpen: z.boolean(),
  ipStack: z.string(),
  endpoint: z.string(),
  wgPublicKey: z.string(),
  dn42Ipv4: z.string(),
  dn42Ipv6: z.string(),
  linkLocal: z.string(),
  portHint: z.string(),
  latitude: optionalNumber,
  longitude: optionalNumber,
});

export type NodeInfo = z.infer<typeof nodeInfoSchema>;

export const infoResponseSchema = z.object({
  network: networkInfoSchema,
  nodes: nullableArray(nodeInfoSchema),
});

export type InfoResponse = z.infer<typeof infoResponseSchema>;

export const nodeHealthSchema = z.enum(["online", "degraded", "offline"]);

export type NodeHealth = z.infer<typeof nodeHealthSchema>;

export const peerStateSchema = z.enum([
  "established",
  "active",
  "connect",
  "idle",
  "down",
  "unknown",
]);

export type PeerState = z.infer<typeof peerStateSchema>;

export const roaStatusSchema = z.object({
  v4Count: z.number().int(),
  v6Count: z.number().int(),
  updatedAt: z.string(),
});

export type RoaStatus = z.infer<typeof roaStatusSchema>;

export const routeCountsSchema = z.object({
  ipv4: z.number().int(),
  ipv6: z.number().int(),
});

export type RouteCounts = z.infer<typeof routeCountsSchema>;

export const ebgpPeerSchema = z.object({
  name: z.string(),
  asn: z.number().int(),
  state: peerStateSchema.catch("unknown"),
  info: z.string(),
  since: z.string(),
  ipv4Imported: z.number().int(),
  ipv4Exported: z.number().int(),
  ipv6Imported: z.number().int(),
  ipv6Exported: z.number().int(),
});

export type EbgpPeer = z.infer<typeof ebgpPeerSchema>;

export const ibgpPeerSchema = z.object({
  name: z.string(),
  peerNodeId: z.string(),
  state: peerStateSchema.catch("unknown"),
  info: z.string(),
  since: z.string(),
  ipv4Imported: z.number().int(),
  ipv4Exported: z.number().int(),
  ipv6Imported: z.number().int(),
  ipv6Exported: z.number().int(),
});

export type IbgpPeer = z.infer<typeof ibgpPeerSchema>;

export const nodeStatusSchema = z.object({
  id: z.string(),
  name: z.string(),
  region: z.string(),
  countryCode: z.string(),
  role: z.string(),
  status: nodeHealthSchema.catch("offline"),
  error: z.string(),
  latencyMs: z.number(),
  birdVersion: z.string(),
  routerId: z.string(),
  uptimeSeconds: z.number(),
  lastReconfig: z.string(),
  roa: roaStatusSchema,
  routes: routeCountsSchema,
  ebgpPeers: nullableArray(ebgpPeerSchema),
  ibgpPeers: nullableArray(ibgpPeerSchema),
});

export type NodeStatus = z.infer<typeof nodeStatusSchema>;

export const statusSummarySchema = z.object({
  totalNodes: z.number().int(),
  onlineNodes: z.number().int(),
  totalEbgpPeers: z.number().int(),
  establishedEbgpPeers: z.number().int(),
  totalIpv4Routes: z.number().int(),
  totalIpv6Routes: z.number().int(),
});

export type StatusSummary = z.infer<typeof statusSummarySchema>;

export const statusResponseSchema = z.object({
  updatedAt: z.string(),
  summary: statusSummarySchema,
  nodes: nullableArray(nodeStatusSchema),
});

export type StatusResponse = z.infer<typeof statusResponseSchema>;

export const addressFamilySchema = z.enum(["ipv4", "ipv6"]);

export type AddressFamily = z.infer<typeof addressFamilySchema>;

export const lgToolSchema = z.enum(["bgp", "ping", "mtr"]);

export type LgTool = z.infer<typeof lgToolSchema>;

export const lgStreamToolSchema = z.enum(["ping", "mtr"]);

export type LgStreamTool = z.infer<typeof lgStreamToolSchema>;

export const routeEntrySchema = z.object({
  prefix: z.string(),
  protocol: z.string(),
  primary: z.boolean(),
  preference: z.number().int(),
  via: z.string(),
  interface: z.string(),
  from: z.string(),
  age: z.string(),
  asPath: nullableArray(z.number().int()),
  communities: nullableArray(z.string()),
  largeCommunities: nullableArray(z.string()),
  origin: z.string(),
  localPref: z.number().int(),
  med: z.number().int(),
});

export type RouteEntry = z.infer<typeof routeEntrySchema>;

export const lgRouteRequestSchema = z.object({
  nodeId: z.string().min(1),
  target: z.string().trim().min(1),
  detail: z.boolean(),
});

export type LgRouteRequest = z.infer<typeof lgRouteRequestSchema>;

export const lgRouteResponseSchema = z.object({
  nodeId: z.string(),
  target: z.string(),
  family: addressFamilySchema,
  resolvedIp: z.string(),
  queriedAt: z.string(),
  routes: nullableArray(routeEntrySchema),
  raw: z.string(),
});

export type LgRouteResponse = z.infer<typeof lgRouteResponseSchema>;

export const lgStreamMetaSchema = z.object({
  nodeId: z.string(),
  tool: lgStreamToolSchema,
  target: z.string(),
  resolvedIp: z.string(),
  family: addressFamilySchema,
  startedAt: z.string(),
});

export type LgStreamMeta = z.infer<typeof lgStreamMetaSchema>;

export const lgStreamLineSchema = z.object({
  seq: z.number().int(),
  text: z.string(),
});

export type LgStreamLine = z.infer<typeof lgStreamLineSchema>;

export const lgStreamDoneSchema = z.object({
  exitCode: z.number().int(),
  durationMs: z.number(),
});

export type LgStreamDone = z.infer<typeof lgStreamDoneSchema>;

export const lgStreamProgressPhaseSchema = z.enum([
  "resolve",
  "trace",
  "lookup",
  "result",
]);

export type LgStreamProgressPhase = z.infer<typeof lgStreamProgressPhaseSchema>;

export const lgStreamProgressSchema = z.object({
  phase: lgStreamProgressPhaseSchema,
  step: z.number().int(),
  totalSteps: z.number().int(),
  detail: z.string(),
  elapsedMs: z.number(),
  timeLimitMs: z.number(),
});

export type LgStreamProgress = z.infer<typeof lgStreamProgressSchema>;

export const geoPointSchema = z.object({
  city: optionalNonEmptyString,
  country: optionalNonEmptyString,
  countryCode: optionalNonEmptyString,
  latitude: z.number(),
  longitude: z.number(),
});

export type GeoPoint = z.infer<typeof geoPointSchema>;

const optionalGeoPoint = geoPointSchema
  .nullish()
  .transform((value) => (value === null ? undefined : value));

export const mtrMplsLabelSchema = z.object({
  label: z.number().int(),
  tc: z.number().int(),
  bottom: z.boolean(),
  ttl: z.number().int(),
});

export type MtrMplsLabel = z.infer<typeof mtrMplsLabelSchema>;

export const mtrHostSchema = z.object({
  ip: z.string(),
  hostname: optionalNonEmptyString,
  asn: optionalInt,
  asnOrg: optionalNonEmptyString,
  replies: z.number().int(),
  bestMs: optionalNumber,
  geo: optionalGeoPoint,
  mpls: nullableArray(mtrMplsLabelSchema),
});

export type MtrHost = z.infer<typeof mtrHostSchema>;

export const mtrHopSchema = z.object({
  ttl: z.number().int(),
  sent: z.number().int(),
  recv: z.number().int(),
  lossPct: z.number(),
  lastMs: optionalNumber,
  avgMs: optionalNumber,
  bestMs: optionalNumber,
  worstMs: optionalNumber,
  stdevMs: optionalNumber,
  hosts: nullableArray(mtrHostSchema),
});

export type MtrHop = z.infer<typeof mtrHopSchema>;

export const lgStreamMtrSchema = z.object({
  nodeId: z.string(),
  target: z.string(),
  resolvedIp: z.string(),
  family: addressFamilySchema,
  protocol: z.string(),
  startedAt: z.string(),
  durationMs: z.number(),
  rounds: z.number().int(),
  reached: z.boolean(),
  origin: optionalGeoPoint,
  hops: nullableArray(mtrHopSchema),
});

export type LgStreamMtr = z.infer<typeof lgStreamMtrSchema>;
