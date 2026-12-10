import { ExternalLink, Network } from "lucide-react";
import type { ContactInfo } from "@/api/schemas";
import { useLocale } from "@/context/use-locale";

interface SiteFooterProps {
  readonly networkName: string;
  readonly asn: number;
  readonly contacts: readonly ContactInfo[];
}

export function SiteFooter({ networkName, asn, contacts }: SiteFooterProps) {
  const { messages } = useLocale();
  const telegram = contacts.find((c) => c.type === "telegram") ?? contacts[0];

  return (
    <footer className="mt-auto border-t border-border/80 bg-card/40">
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-6 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <Network className="size-3.5 text-foreground/70" aria-hidden="true" />
          <span className="font-medium text-foreground">{networkName}</span>
          <span className="font-mono tabular-nums">AS{asn}</span>
        </div>

        {telegram ? (
          <a
            href={telegram.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 font-mono text-muted-foreground transition-colors hover:text-foreground"
          >
            <span>{messages.footer.telegramLabel}</span>
            <span className="text-foreground">{telegram.label}</span>
            <ExternalLink className="size-3" aria-hidden="true" />
          </a>
        ) : null}
      </div>
    </footer>
  );
}
