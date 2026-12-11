import { Icon } from "@/components/icon";
import { getT } from "@/i18n/server";
import { findingKind } from "@/lib/finding-kinds";

/**
 * The icon tile of a finding: what it is about at a glance, read from its title and endpoint
 * (src/lib/finding-kinds.ts). It sits next to the title, which says the same in words, so the
 * icon itself is hidden from screen readers; the name of the kind shows as a tooltip.
 */
export async function FindingIcon({
  title,
  endpoint,
  size = "md",
}: {
  title?: string | null;
  endpoint?: string | null;
  size?: "sm" | "md";
}) {
  const kind = findingKind({ title, endpoint });
  const t = await getT("findingKinds");
  const box = size === "sm" ? "h-7 w-7" : "h-10 w-10";
  return (
    <span
      title={t(kind.id)}
      data-finding-kind={kind.id}
      className={`inline-flex ${box} shrink-0 items-center justify-center rounded-[2px] border border-slate-200 bg-slate-50 text-slate-600`}
    >
      <Icon name={kind.icon} size={size === "sm" ? 16 : 20} />
    </span>
  );
}
