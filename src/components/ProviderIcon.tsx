import ClaudeSvg from "@/icons/extracted/claude.svg?url";
import OpenAISvg from "@/icons/extracted/openai.svg?url";
import { cn } from "@/lib/utils";

interface ProviderIconProps {
  icon?: string;
  name: string;
  color?: string;
  size?: number | string;
  className?: string;
  showFallback?: boolean;
}

const ICON_URLS: Record<string, string> = {
  anthropic: ClaudeSvg,
  claude: ClaudeSvg,
  codex: OpenAISvg,
  openai: OpenAISvg,
};

export function ProviderIcon({
  icon,
  name,
  color,
  size = 32,
  className,
  showFallback = true,
}: ProviderIconProps) {
  const sizeValue = typeof size === "number" ? `${size}px` : size;
  const iconUrl = icon ? ICON_URLS[icon] : undefined;

  if (iconUrl) {
    return (
      <img
        alt={name}
        className={cn(
          "inline-flex shrink-0 items-center justify-center object-contain",
          icon === "openai" || icon === "codex"
            ? "dark:brightness-0 dark:invert"
            : "",
          className,
        )}
        height={sizeValue}
        loading="lazy"
        src={iconUrl}
        style={{ width: sizeValue, height: sizeValue }}
        title={name}
        width={sizeValue}
      />
    );
  }

  if (!showFallback) return null;

  const initials = name
    .split(/\s+/)
    .map((word) => word[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-lg bg-muted font-semibold text-muted-foreground",
        className,
      )}
      style={{
        width: sizeValue,
        height: sizeValue,
        color,
        fontSize:
          typeof size === "number" ? `${Math.max(size * 0.5, 12)}px` : "0.5em",
      }}
      title={name}
    >
      {initials}
    </span>
  );
}
