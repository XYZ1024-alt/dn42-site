import type { ComponentType } from "react";
import {
  FlagBr,
  FlagCn,
  FlagFr,
  FlagHk,
  FlagJp,
  FlagKr,
  FlagRu,
  FlagTw,
  FlagUs,
} from "@sankyu/react-circle-flags";
import { Check, Languages, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLocale } from "@/context/use-locale";
import { LOCALES, type FlagAlpha2Code } from "@/i18n/config";
import { preloadMessages } from "@/i18n/loader";
import { cn } from "@/lib/utils";

interface FlagIconProps {
  readonly width?: number;
  readonly height?: number;
  readonly className?: string;
  readonly "aria-hidden"?: boolean;
}

const FLAG_COMPONENTS: Record<FlagAlpha2Code, ComponentType<FlagIconProps>> = {
  BR: FlagBr,
  CN: FlagCn,
  TW: FlagTw,
  HK: FlagHk,
  US: FlagUs,
  JP: FlagJp,
  KR: FlagKr,
  RU: FlagRu,
  FR: FlagFr,
};

export function I18nSwitch() {
  const { locale, messages, isPending, setLocale } = useLocale();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={messages.nav.switchLanguage}
          title={messages.nav.switchLanguage}
        >
          {isPending ? (
            <Loader2
              className="size-4 animate-spin [animation-duration:0.4s]"
              aria-hidden="true"
            />
          ) : (
            <Languages className="size-4" aria-hidden="true" />
          )}
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="end"
        aria-label={messages.nav.switchLanguage}
        className="min-w-48"
      >
        {LOCALES.map((item) => {
          const FlagComponent = FLAG_COMPONENTS[item.alpha2Code];
          const isActive = locale === item.key;

          return (
            <DropdownMenuItem
              key={item.key}
              onSelect={() => setLocale(item.key)}
              onPointerEnter={() => preloadMessages(item.key)}
              onFocus={() => preloadMessages(item.key)}
              className={cn(
                "flex cursor-pointer items-center gap-2.5",
                isActive && "bg-accent/70 font-medium text-foreground",
              )}
            >
              <FlagComponent
                width={20}
                height={20}
                className="size-5 shrink-0"
                aria-hidden={true}
              />
              <span className="flex-1 truncate">{item.name}</span>
              {isActive ? (
                <Check
                  className="size-3.5 shrink-0 text-foreground"
                  aria-hidden="true"
                />
              ) : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
