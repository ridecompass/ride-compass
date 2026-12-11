"use client";

import { useTranslations } from "next-intl";
import type { PointerEvent } from "react";

import { Button } from "@/components/ui/Button/Button";
import { LocateIcon } from "@/components/ui/icons/icons";
import { ReorderHandleIcon } from "@/components/ui/icons/lucideIcons";
import { RemoveMark } from "@/components/ui/icons/marks";
import type { PointTarget } from "@/types/route";

import type { useReorderDrag } from "./useReorderDrag";

/** 出発地の行の「出発地を現在地に戻す」。 */
export function OriginResetButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const t = useTranslations("route.pointList");
  return (
    <Button
      variant="ghost"
      size="iconSm"
      className="flex-none"
      aria-label={t("resetOrigin")}
      disabled={disabled}
      onClick={onClick}
      usage={t("resetOriginUsage")}
    >
      <LocateIcon />
    </Button>
  );
}

/** 経由地・目的地の行の✕（置いていなければ押せない）。 */
export function RemovePointButton({
  target,
  title,
  disabled,
  onClick,
}: {
  target: PointTarget;
  title: string;
  disabled: boolean;
  onClick: () => void;
}) {
  const t = useTranslations("route.pointList");
  return (
    <Button
      variant="ghost"
      size="iconSm"
      className="flex-none"
      aria-label={t("remove", { title })}
      disabled={disabled}
      onClick={onClick}
      usage={t("removeUsage", { title, waypoint: String(target.role === "waypoint") })}
    >
      <RemoveMark />
    </Button>
  );
}

/** 並べ替えのつまみ。押さえて上下へ動かすと、行の通る順を入れ替える。 */
export function ReorderHandle({
  title,
  disabled,
  drag,
  onPress,
}: {
  title: string;
  disabled: boolean;
  drag: Pick<ReturnType<typeof useReorderDrag>, "move" | "release" | "cancel">;
  onPress: (event: PointerEvent<HTMLElement>) => void;
}) {
  const t = useTranslations("route.pointList");
  return (
    <Button
      variant="ghost"
      size="iconSm"
      className="flex-none touch-none select-none [-webkit-touch-callout:none]"
      aria-label={t("move", { title })}
      disabled={disabled}
      onPointerDown={onPress}
      onPointerMove={drag.move}
      onPointerUp={drag.release}
      onPointerCancel={drag.cancel}
      usage={t("moveUsage")}
    >
      <ReorderHandleIcon />
    </Button>
  );
}
