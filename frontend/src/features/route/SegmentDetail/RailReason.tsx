import { useTranslations } from "next-intl";

import { Dot } from "@/components/ui/Dot/Dot";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { List } from "@/components/ui/List/List";
import { textVariants } from "@/components/ui/Text/Text";
import { useClientConfig } from "@/hooks/useClientConfig";
import { cn } from "@/lib/cn";
import { reachesMinute } from "@/lib/duration";
import { formatAlongDistance } from "@/lib/geoDistance";
import { formatPenalty } from "@/lib/routePenalty";
import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";
import type { RouteSegmentDetail } from "@/types/route";

const RAIL = mapDisplay.avoidanceRail;
const MARK_WIDTH_PX = 22;

/** 地図のルートの両脇の線と同じ色・刻みの短い線（避ける道は点線、好む道は実線）。 */
function RailMark({ avoided }: { avoided: boolean }) {
  const stroke = RAIL.widthPx + 1;
  return (
    <svg aria-hidden="true" width={MARK_WIDTH_PX} height={stroke} className="flex-none self-center">
      <line
        x1={0}
        y1={stroke / 2}
        x2={MARK_WIDTH_PX}
        y2={stroke / 2}
        stroke={avoided ? palette.semantic.avoidance_avoided : palette.semantic.avoidance_preferred}
        strokeWidth={stroke}
        strokeDasharray={avoided ? RAIL.avoidedDash.map((length) => length * stroke).join(" ") : undefined}
      />
    </svg>
  );
}

/**
 * 区間の小窓の、地図のルートの両脇の線（避ける・好むにした道を通る区間）の理由: 避け方の倍率が秒を足し引きした道を、倍率を決めた
 * 行ごとに（応答の`avoidance_stretches`）。行と段の名前は道路タブと同じ画面の設定から引く。小窓の背を低く保つよう、1つの道を
 * 1行（線の印・道の名前・小さい字の長さ・段の色の丸と段の名前・秒）にし、まとまりの名前は出さない。秒は分に丸めて1分以上の道だけに出す——1分に満たない
 * 足し引きは区間を避けるかの判断を変えず、道の名前・段だけで線の理由になる。分を出さない道は、線の印（読み上げない）の
 * 代わりに、避けた道か好んだ道かを読み上げにだけ添える。
 */
export default function RailReason({ segment }: { segment: RouteSegmentDetail }) {
  const t = useTranslations();
  const { rows, levels } = useClientConfig().roadClasses.avoidance;
  if (segment.avoidance_stretches.length === 0) return null;
  return (
    <List textRows aria-label={t("route.segment.railReasons")}>
      {segment.avoidance_stretches.map((stretch) => {
        const row = rows.find((candidate) => candidate.key === stretch.row_key);
        const level = levels.find((candidate) => candidate.key === stretch.level);
        return (
          <li key={stretch.row_key} className="flex items-center gap-1.5">
            <RailMark avoided={stretch.seconds > 0} />
            <span>{row?.label ?? stretch.row_key}</span>
            <span className={cn(textVariants({ variant: "hint" }), "inline-flex items-center whitespace-nowrap")}>
              {formatAlongDistance(stretch.distance_km * 1000)}
              {level && (
                // 段の色の丸が長さとの区切りを兼ねる（色の無い段は空きだけを置く）。
                <span className="ml-1.5 inline-flex items-center gap-0.5">
                  {level.color && <Dot tone="none" style={{ backgroundColor: level.color }} />}
                  {level.name}
                </span>
              )}
            </span>
            {reachesMinute(stretch.seconds) ? (
              <span className="ml-auto pl-2 font-bold whitespace-nowrap">{formatPenalty(stretch.seconds)}</span>
            ) : (
              <span className="sr-only">{t("route.segment.railKind", { avoided: String(stretch.seconds > 0) })}</span>
            )}
          </li>
        );
      })}
      {segment.regulation_margin && (
        // ルートは通る見込みの時間帯を前後に広げて交通規制を見込むので、地図（出発の時刻そのもので塗る）では規制の外に見える道もある。
        <li className={textVariants({ variant: "hint" })}>
          <InfoPopover
            label={t("route.segment.regulationMarginLabel")}
            labelClassName="inline-flex items-center gap-1"
            triggerAriaLabel={t("common.infoOf", { name: t("route.segment.regulationMarginLabel") })}
          >
            {t("route.segment.regulationMargin")}
          </InfoPopover>
        </li>
      )}
    </List>
  );
}
