"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/Button/Button";
import { ListedIcon, UnlistedIcon } from "@/components/ui/icons/lucideIcons";
import type { OverlayLayerChip } from "./OverlayLayerRow";
import { cn } from "@/lib/cn";

/** 群の中で一覧に並べる項目を選ぶ。地図に出すチェックと見分けるため、チェックではなく目の絵で並べる・外すを切り替える。 */
export default function ItemChooser({
  members,
  isListed,
  onToggleListed,
  onDone,
}: {
  members: readonly OverlayLayerChip[];
  isListed: (member: OverlayLayerChip) => boolean;
  onToggleListed: (member: OverlayLayerChip) => void;
  onDone: () => void;
}) {
  const t = useTranslations("map.itemChooser");
  return (
    <div className={cn("my-0.5 px-2 py-1", "bg-surface-hover", "rounded-sm")}>
      <p className={cn("text-caption", "m-0", "text-muted")}>{t("hint")}</p>
      <ul className="m-0 flex list-none flex-col p-0">
        {members.map((member) => {
          const listed = isListed(member);
          const Icon = listed ? ListedIcon : UnlistedIcon;
          return (
            <li key={member.id} className={cn("text-body", "flex items-center gap-1.5 py-0.5")}>
              <Button
                variant="ghost"
                size="bare"
                aria-pressed={listed}
                aria-label={t("listItem", { label: member.label })}
                className={listed ? `text-accent-text` : undefined}
                onClick={() => onToggleListed(member)}
                usage={t("listItemUsage")}
              >
                <Icon size={16} />
              </Button>
              <span aria-hidden="true" className="inline-flex w-5 flex-shrink-0 justify-center">
                <member.icon size={16} />
              </span>
              <span className={listed ? "min-w-0 flex-1" : `min-w-0 flex-1 text-muted`}>{member.label}</span>
            </li>
          );
        })}
      </ul>
      <div className="flex justify-end">
        <Button onClick={onDone} usage={t("doneUsage")}>
          {t("done")}
        </Button>
      </div>
    </div>
  );
}
