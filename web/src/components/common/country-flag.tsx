import type { ComponentType, SVGProps } from "react";
import {
  FlagAe,
  FlagAo,
  FlagAq,
  FlagAr,
  FlagAt,
  FlagAu,
  FlagBe,
  FlagBg,
  FlagBr,
  FlagBy,
  FlagCa,
  FlagCh,
  FlagCl,
  FlagCn,
  FlagCo,
  FlagCy,
  FlagCz,
  FlagDe,
  FlagDk,
  FlagEe,
  FlagEg,
  FlagEs,
  FlagEu,
  FlagFi,
  FlagFr,
  FlagGb,
  FlagGe,
  FlagGr,
  FlagHk,
  FlagHr,
  FlagHu,
  FlagId,
  FlagIe,
  FlagIl,
  FlagIn,
  FlagIr,
  FlagIs,
  FlagIt,
  FlagJp,
  FlagKe,
  FlagKh,
  FlagKm,
  FlagKr,
  FlagKz,
  FlagLt,
  FlagLu,
  FlagLv,
  FlagMa,
  FlagMd,
  FlagMo,
  FlagMx,
  FlagMy,
  FlagNg,
  FlagNl,
  FlagNo,
  FlagNz,
  FlagPe,
  FlagPh,
  FlagPk,
  FlagPl,
  FlagPt,
  FlagRo,
  FlagRs,
  FlagRu,
  FlagSa,
  FlagSe,
  FlagSg,
  FlagSi,
  FlagSk,
  FlagTh,
  FlagTr,
  FlagTw,
  FlagUa,
  FlagUs,
  FlagVn,
  FlagZa,
} from "@sankyu/react-circle-flags";
import { Globe } from "lucide-react";
import { cn } from "@/lib/utils";

type FlagIconComponent = ComponentType<
  SVGProps<SVGSVGElement> & {
    readonly width?: number | string;
    readonly height?: number | string;
    readonly className?: string;
    readonly title?: string;
  }
>;

// Named imports keep @sankyu/react-circle-flags tree-shakable while covering
// every ISO-3166 alpha-2 code tracked by the backend geo table plus EU.
const COUNTRY_FLAGS: Readonly<Record<string, FlagIconComponent>> = {
  AE: FlagAe,
  AO: FlagAo,
  AQ: FlagAq,
  AR: FlagAr,
  AT: FlagAt,
  AU: FlagAu,
  BE: FlagBe,
  BG: FlagBg,
  BR: FlagBr,
  BY: FlagBy,
  CA: FlagCa,
  CH: FlagCh,
  CL: FlagCl,
  CN: FlagCn,
  CO: FlagCo,
  CY: FlagCy,
  CZ: FlagCz,
  DE: FlagDe,
  DK: FlagDk,
  EE: FlagEe,
  EG: FlagEg,
  ES: FlagEs,
  EU: FlagEu,
  FI: FlagFi,
  FR: FlagFr,
  GB: FlagGb,
  GE: FlagGe,
  GR: FlagGr,
  HK: FlagHk,
  HR: FlagHr,
  HU: FlagHu,
  ID: FlagId,
  IE: FlagIe,
  IL: FlagIl,
  IN: FlagIn,
  IR: FlagIr,
  IS: FlagIs,
  IT: FlagIt,
  JP: FlagJp,
  KE: FlagKe,
  KH: FlagKh,
  KM: FlagKm,
  KR: FlagKr,
  KZ: FlagKz,
  LT: FlagLt,
  LU: FlagLu,
  LV: FlagLv,
  MA: FlagMa,
  MD: FlagMd,
  MO: FlagMo,
  MX: FlagMx,
  MY: FlagMy,
  NG: FlagNg,
  NL: FlagNl,
  NO: FlagNo,
  NZ: FlagNz,
  PE: FlagPe,
  PH: FlagPh,
  PK: FlagPk,
  PL: FlagPl,
  PT: FlagPt,
  RO: FlagRo,
  RS: FlagRs,
  RU: FlagRu,
  SA: FlagSa,
  SE: FlagSe,
  SG: FlagSg,
  SI: FlagSi,
  SK: FlagSk,
  TH: FlagTh,
  TR: FlagTr,
  TW: FlagTw,
  UA: FlagUa,
  US: FlagUs,
  VN: FlagVn,
  ZA: FlagZa,
};

const CODE_ALIASES: Readonly<Record<string, string>> = {
  UK: "GB",
};

function normalizeCountryCode(code: string): string {
  const normalized = code.trim().toUpperCase();
  return CODE_ALIASES[normalized] ?? normalized;
}

export interface CountryFlagProps {
  readonly countryCode: string;
  readonly size?: number;
  readonly className?: string;
  readonly decorative?: boolean;
  readonly title?: string;
}

export function CountryFlag({
  countryCode,
  size = 20,
  className,
  decorative = true,
  title,
}: CountryFlagProps) {
  const normalized = normalizeCountryCode(countryCode);
  const FlagComponent = COUNTRY_FLAGS[normalized];

  if (!FlagComponent) {
    return (
      <Globe
        width={size}
        height={size}
        className={cn("shrink-0 text-muted-foreground", className)}
        aria-hidden={decorative ? true : undefined}
        role={decorative ? undefined : "img"}
        aria-label={decorative ? undefined : (title ?? (normalized || "Region"))}
      />
    );
  }

  return (
    <FlagComponent
      width={size}
      height={size}
      className={cn(
        "shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/15",
        className,
      )}
      title={decorative ? "" : (title ?? normalized)}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : (title ?? normalized)}
      aria-hidden={decorative ? true : undefined}
    />
  );
}
