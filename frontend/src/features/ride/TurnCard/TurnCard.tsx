import { TurnArrow, turnLabel } from "@/components/TurnArrow/TurnArrow";
import { FootpathIcon } from "@/components/ui/icons/lucideIcons";
import { formatAlongDistance } from "@/lib/geoDistance";
import type { TurnShape } from "@/components/TurnArrow/turnShape";
import type { RouteTurn } from "@/types/route";
import { useTranslations } from "next-intl";

interface TurnCardProps {
  direction: RouteTurn["direction"];
  distanceM: number;
  shape: TurnShape;
  /** 曲がった先が押して歩く道か。そうなら距離の横に足あとの印を添える。 */
  onFoot: boolean;
}

/** 走行モードの間、地図の上に出す次に曲がる所。曲がる所の絵と距離だけを出し、向きの言葉は読み上げの名前で伝える。 */
export default function TurnCard({ direction, distanceM, shape, onFoot }: TurnCardProps) {
  const t = useTranslations("ride");
  const label = turnLabel(direction);
  const distance = formatAlongDistance(distanceM);
  return (
    <div
      role="status"
      aria-label={t("turnCard", { distance, label, onFoot: String(onFoot) })}
      className="flex items-center gap-2 px-3 py-2 bg-accent rounded-lg shadow-float text-white"
    >
      <TurnArrow shape={shape} size={52} />
      <span className="text-glance-sm tabular-nums leading-none font-bold">{distance}</span>
      {onFoot && (
        <span role="img" aria-label={t("onFoot")}>
          <FootpathIcon size={32} />
        </span>
      )}
    </div>
  );
}
