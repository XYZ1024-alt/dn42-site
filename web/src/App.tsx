import { useCallback, useState } from "react";
import { useNetworkInfo, useNetworkStatus } from "@/api/client";
import { SiteFooter } from "@/components/layout/site-footer";
import { SiteHeader } from "@/components/layout/site-header";
import { BgpStatusSection } from "@/components/sections/bgp-status-section";
import { LookingGlassSection } from "@/components/sections/looking-glass-section";
import { OverviewSection } from "@/components/sections/overview-section";
import { PeeringSection } from "@/components/sections/peering-section";
import { LocaleProvider } from "@/context/locale-context";
import { ThemeProvider } from "@/context/theme-context";

function PortalContent() {
  const {
    data: info,
    error: infoError,
    isLoading: infoLoading,
    mutate: refreshInfo,
  } = useNetworkInfo();
  const {
    data: status,
    error: statusError,
    isLoading: statusLoading,
    isValidating: statusValidating,
    mutate: refreshStatus,
  } = useNetworkStatus();

  const [selectedStatusNodeId, setSelectedStatusNodeId] = useState("all");

  const handleJumpToNodeStatus = useCallback((nodeId: string) => {
    setSelectedStatusNodeId(nodeId);
    const section = document.getElementById("status");
    section?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const networkName = info?.network.name ?? "XYZ1024 DN42";
  const asn = info?.network.asn ?? 4242423367;
  const contacts = info?.network.contacts ?? [];

  return (
    <div className="min-h-screen bg-background text-foreground">
      <SiteHeader networkName={networkName} asn={asn} />

      <main>
        <OverviewSection
          info={info}
          status={status}
          infoLoading={infoLoading}
          statusLoading={statusLoading}
          infoError={infoError}
          onRetryInfo={() => {
            void refreshInfo();
          }}
          onSelectNode={handleJumpToNodeStatus}
        />

        <BgpStatusSection
          status={status}
          isLoading={statusLoading}
          isValidating={statusValidating}
          error={statusError}
          selectedNodeId={selectedStatusNodeId}
          onSelectNodeId={setSelectedStatusNodeId}
          onRefresh={() => {
            void refreshStatus();
          }}
        />

        <PeeringSection info={info} isLoading={infoLoading} />

        <LookingGlassSection
          nodes={info?.nodes ?? []}
          nodeStatuses={status?.nodes ?? []}
        />
      </main>

      <SiteFooter networkName={networkName} asn={asn} contacts={contacts} />
    </div>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <LocaleProvider>
        <PortalContent />
      </LocaleProvider>
    </ThemeProvider>
  );
}
