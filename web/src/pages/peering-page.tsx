import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  ExternalLink,
  Lock,
  RefreshCw,
  Send,
} from "lucide-react";
import { useNetworkInfo } from "@/api/client";
import type { NetworkInfo, NodeInfo } from "@/api/schemas";
import { CopyButton } from "@/components/common/copy-button";
import { HighlightedCode } from "@/components/common/highlighted-code";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useLocale } from "@/context/use-locale";
import {
  buildBird2Snippet,
  buildWireGuardSnippet,
  type PeerSnippetInput,
} from "@/lib/config-snippets";
import { preloadHighlighter } from "@/lib/shiki";

interface FieldRowProps {
  readonly label: string;
  readonly value: string;
  readonly copyLabel: string;
  readonly mono?: boolean;
}

function FieldRow({ label, value, copyLabel, mono = true }: FieldRowProps) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5 text-sm">
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          className={
            mono
              ? "truncate font-mono text-xs text-foreground tabular-nums sm:text-[13px]"
              : "truncate text-xs text-foreground sm:text-[13px]"
          }
          title={value}
        >
          {value}
        </span>
        <CopyButton value={value} ariaLabel={copyLabel} />
      </div>
    </div>
  );
}

interface NodePeeringCardProps {
  readonly network: NetworkInfo;
  readonly node: NodeInfo;
}

function NodePeeringCard({ network, node }: NodePeeringCardProps) {
  const { messages } = useLocale();
  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [snippetInput, setSnippetInput] = useState<PeerSnippetInput>({
    peerAsn: "",
    peerLinkLocal: "",
    peerListenPort: "",
    peerWgPrivateKey: "",
  });

  const wgSnippet = buildWireGuardSnippet(node, snippetInput);
  const birdSnippet = buildBird2Snippet(network, node, snippetInput);

  const stackLabel =
    node.ipStack === "dual-stack"
      ? messages.common.dualStack
      : messages.common.ipv4Only;

  return (
    <Card className="gap-0 overflow-hidden py-0 shadow-2xs">
      <CardHeader className="border-b border-border bg-muted/25 px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-5 items-center rounded border border-border bg-background px-1.5 font-mono text-[11px] font-semibold text-foreground">
                {node.countryCode}
              </span>
              <CardTitle className="text-base font-semibold tracking-tight">
                {node.name}
              </CardTitle>
              {node.role === "primary" ? (
                <Badge
                  variant="outline"
                  className="h-5 px-1.5 text-[10px] uppercase"
                >
                  {messages.common.primary}
                </Badge>
              ) : null}
            </div>
            <p className="font-mono text-xs text-muted-foreground">
              {stackLabel}
            </p>
          </div>

          <span
            className={
              node.peeringOpen
                ? "inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400"
                : "inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground"
            }
          >
            <span
              className={
                node.peeringOpen
                  ? "size-1.5 rounded-full bg-emerald-500"
                  : "size-1.5 rounded-full bg-zinc-400"
              }
              aria-hidden="true"
            />
            {node.peeringOpen
              ? messages.common.peeringOpen
              : messages.common.peeringClosed}
          </span>
        </div>
      </CardHeader>

      <CardContent className="px-5 py-3">
        <div className="divide-y divide-border/70">
          <FieldRow
            label={messages.peering.endpoint}
            value={node.endpoint}
            copyLabel={`${messages.common.copy} ${node.name} ${messages.peering.endpoint}`}
          />
          <FieldRow
            label={messages.peering.wgPublicKey}
            value={node.wgPublicKey}
            copyLabel={`${messages.common.copy} ${node.name} ${messages.peering.wgPublicKey}`}
          />
          <FieldRow
            label={messages.peering.dn42Ipv4}
            value={node.dn42Ipv4}
            copyLabel={`${messages.common.copy} ${node.name} ${messages.peering.dn42Ipv4}`}
          />
          <FieldRow
            label={messages.peering.dn42Ipv6}
            value={node.dn42Ipv6}
            copyLabel={`${messages.common.copy} ${node.name} ${messages.peering.dn42Ipv6}`}
          />
          <FieldRow
            label={messages.peering.linkLocal}
            value={node.linkLocal}
            copyLabel={`${messages.common.copy} ${node.name} ${messages.peering.linkLocal}`}
          />
          <FieldRow
            label={messages.peering.portHint}
            value={node.portHint}
            copyLabel={`${messages.common.copy} ${node.name} ${messages.peering.portHint}`}
            mono={false}
          />
        </div>

        <div className="mt-3 border-t border-border/70 pt-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setGeneratorOpen((open) => !open)}
            onPointerEnter={preloadHighlighter}
            onFocus={preloadHighlighter}
            aria-expanded={generatorOpen}
            className="w-full justify-between"
          >
            <span className="inline-flex items-center gap-2">
              <Code2 className="size-3.5" aria-hidden="true" />
              <span>
                {generatorOpen
                  ? messages.peering.hideGenerator
                  : messages.peering.configGenerator}
              </span>
            </span>
            {generatorOpen ? (
              <ChevronUp className="size-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="size-3.5" aria-hidden="true" />
            )}
          </Button>

          {generatorOpen ? (
            <div className="mt-3 space-y-3">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="block text-[11px] font-medium text-muted-foreground">
                    {messages.peering.peerAsnLabel}
                  </span>
                  <Input
                    value={snippetInput.peerAsn}
                    onChange={(event) =>
                      setSnippetInput((prev) => ({
                        ...prev,
                        peerAsn: event.target.value,
                      }))
                    }
                    placeholder="4242421234"
                    className="h-8 font-mono text-xs"
                  />
                </label>

                <label className="space-y-1">
                  <span className="block text-[11px] font-medium text-muted-foreground">
                    {messages.peering.peerLinkLocalLabel}
                  </span>
                  <Input
                    value={snippetInput.peerLinkLocal}
                    onChange={(event) =>
                      setSnippetInput((prev) => ({
                        ...prev,
                        peerLinkLocal: event.target.value,
                      }))
                    }
                    placeholder="fe80::1234"
                    className="h-8 font-mono text-xs"
                  />
                </label>

                <label className="space-y-1">
                  <span className="block text-[11px] font-medium text-muted-foreground">
                    {messages.peering.peerListenPortLabel}
                  </span>
                  <Input
                    value={snippetInput.peerListenPort}
                    onChange={(event) =>
                      setSnippetInput((prev) => ({
                        ...prev,
                        peerListenPort: event.target.value,
                      }))
                    }
                    placeholder="23367"
                    className="h-8 font-mono text-xs"
                  />
                </label>

                <label className="space-y-1">
                  <span className="block text-[11px] font-medium text-muted-foreground">
                    {messages.peering.peerPrivateKeyLabel}
                  </span>
                  <Input
                    value={snippetInput.peerWgPrivateKey}
                    onChange={(event) =>
                      setSnippetInput((prev) => ({
                        ...prev,
                        peerWgPrivateKey: event.target.value,
                      }))
                    }
                    placeholder="<YOUR_WIREGUARD_PRIVATE_KEY>"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-8 font-mono text-xs"
                  />
                </label>
              </div>

              <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <Lock className="size-3 shrink-0" aria-hidden="true" />
                <span>{messages.peering.localOnlyNotice}</span>
              </p>

              <Tabs defaultValue="wireguard" className="gap-2">
                <div className="flex items-center justify-between gap-2">
                  <TabsList className="h-8">
                    <TabsTrigger value="wireguard" className="text-xs">
                      {messages.peering.wireguardTab}
                    </TabsTrigger>
                    <TabsTrigger value="bird2" className="text-xs">
                      {messages.peering.bird2Tab}
                    </TabsTrigger>
                  </TabsList>
                </div>

                <TabsContent value="wireguard" className="mt-0">
                  <div className="terminal-surface relative rounded-md border border-border/80">
                    <div className="flex items-center justify-between border-b border-white/10 px-3 py-1.5">
                      <span className="font-mono text-[11px] text-zinc-400">
                        WireGuard
                      </span>
                      <CopyButton
                        value={wgSnippet}
                        ariaLabel={`${messages.peering.copyConfig} WireGuard`}
                        label={messages.peering.copyConfig}
                        variant="ghost"
                        size="xs"
                        className="text-zinc-300 hover:bg-white/10 hover:text-white"
                      />
                    </div>
                    <HighlightedCode code={wgSnippet} lang="ini" />
                  </div>
                </TabsContent>

                <TabsContent value="bird2" className="mt-0">
                  <div className="terminal-surface relative rounded-md border border-border/80">
                    <div className="flex items-center justify-between border-b border-white/10 px-3 py-1.5">
                      <span className="font-mono text-[11px] text-zinc-400">
                        BIRD 2
                      </span>
                      <CopyButton
                        value={birdSnippet}
                        ariaLabel={`${messages.peering.copyConfig} BIRD 2`}
                        label={messages.peering.copyConfig}
                        variant="ghost"
                        size="xs"
                        className="text-zinc-300 hover:bg-white/10 hover:text-white"
                      />
                    </div>
                    <HighlightedCode code={birdSnippet} lang="bird2" />
                  </div>
                </TabsContent>
              </Tabs>
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

export function PeeringPage() {
  const { messages } = useLocale();
  const {
    data: info,
    error: infoError,
    isLoading,
    mutate: refreshInfo,
  } = useNetworkInfo();
  const network = info?.network;
  const telegramContact =
    network?.contacts.find((c) => c.type === "telegram") ??
    network?.contacts[0];

  return (
    <section
      aria-labelledby="peering-heading"
      className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10"
    >
      <h1
        id="peering-heading"
        className="text-2xl font-semibold tracking-tight text-foreground"
      >
        {messages.peering.title}
      </h1>

      {infoError && !info ? (
        <div
          role="alert"
          className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
            <span>{messages.peering.loadError}</span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => {
              void refreshInfo();
            }}
          >
            <RefreshCw className="size-3" aria-hidden="true" />
            {messages.common.retry}
          </Button>
        </div>
      ) : null}

      <div className="mt-5 grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        {isLoading && !info ? (
          <>
            <Skeleton className="h-72 rounded-xl" />
            <Skeleton className="h-72 rounded-xl" />
          </>
        ) : network ? (
          info.nodes.map((node) => (
            <NodePeeringCard key={node.id} network={network} node={node} />
          ))
        ) : null}
      </div>

      {/* Contact Card */}
      {telegramContact ? (
        <Card className="mt-4 gap-0 py-0 shadow-2xs">
          <CardContent className="flex flex-col justify-between gap-4 p-5 md:flex-row md:items-center">
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <Send
                  className="size-4 text-foreground"
                  aria-hidden="true"
                />
                <h3 className="text-sm font-semibold text-foreground">
                  {messages.peering.contactTitle}
                </h3>
              </div>
              <ul className="space-y-1 text-xs text-muted-foreground">
                {messages.peering.contactItems.map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <CheckCircle2
                      className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                      aria-hidden="true"
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="flex shrink-0 items-center">
              <Button asChild size="sm">
                <a
                  href={telegramContact.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Send className="size-3.5" aria-hidden="true" />
                  <span>{messages.footer.telegramLabel}</span>
                  <span className="font-mono">{telegramContact.label}</span>
                  <ExternalLink className="size-3" aria-hidden="true" />
                </a>
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </section>
  );
}
