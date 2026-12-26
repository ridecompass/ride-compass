"use client";

import { useTranslations } from "next-intl";
import { textVariants } from "@/components/ui/Text/Text";
import { lensLevel, levelShade } from "@/features/route/RouteProfile/burdenProfile";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { cn } from "@/lib/cn";
import { signMark } from "@/lib/numberFormat";
import { costAxisColor } from "@/lib/routePenalty";
import { mapDisplay } from "@/types/generated/mapDisplay";
import { vocabulary } from "@/types/generated/vocabulary";
import type { SectionFacts } from "@/types/route";

/** 勾配（%）。向きが決まっていれば符号つきで、決まっていなければ大きさだけ。符号は丸めた値で決め、「−0.0%」を出さない。 */
function formatGrade(grade: number, signed: boolean): string {
  const shown = Math.abs(grade).toFixed(1);
  return `${signed ? signMark(Number(shown) === 0 ? 0 : grade) : ""}${shown}%`;
}

/** 絵で塗る坂の段の下限（勾配の絶対値、%）。急な段ほど濃く塗る。 */
export const SLOPE_STEPS = mapDisplay.slope.gradeStepsPercent;
const SPARK_WIDTH = 160;
const SPARK_HEIGHT = 32;

/** 絵の中の坂1つ。`level`は`SLOPE_STEPS`の段（1から）、`points`は坂の上の線の点（svg の座標の文字）。 */
type SlopeShape = { readonly level: number; readonly points: string[] };

/**
 * 区間の標高の形（形の点の標高を点ごとの道のりで結ぶ線）と、その中の坂。標高の無い区間は null。
 */
function elevationShape(segment: SectionFacts): { points: string[]; slopes: readonly SlopeShape[] } | null {
  const meters = segment.point_distances_m;
  const coordinates = segment.geometry?.coordinates ?? [];
  if (meters === null || coordinates.length < 2 || coordinates.some((point) => point.length < 3)) return null;
  const heights = coordinates.map((point) => point[2]);
  const low = Math.min(...heights);
  // 平らな区間を画面いっぱいの坂に見せないよう、縦の幅は最低でも5mを取る。
  const span = Math.max(Math.max(...heights) - low, 5);
  // 点ごとの道のりはルートの始まりからなので、区間の始まりを左端にする。
  const start = meters[0];
  const length = meters[meters.length - 1] - start || 1;
  const points = heights.map((height, i) => {
    const x = ((meters[i] - start) / length) * SPARK_WIDTH;
    const y = SPARK_HEIGHT - 2 - ((height - low) / span) * (SPARK_HEIGHT - 4);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const slopes: SlopeShape[] = [];
  let before = 0;
  for (let i = 1; i < points.length; i += 1) {
    const level = lensLevel(SLOPE_STEPS, Math.abs(segment.point_grades_percent?.[i] ?? 0));
    if (level > 0 && level === before) slopes[slopes.length - 1].points.push(points[i]);
    else if (level > 0) slopes.push({ level, points: [points[i - 1], points[i]] });
    before = level;
  }
  return { points, slopes };
}

/** 線の点`points`の下から絵の下端までの面の点。 */
function areaUnder(points: readonly string[]): string {
  const xOf = (point: string) => point.split(",")[0];
  return `${xOf(points[0])},${SPARK_HEIGHT} ${points.join(" ")} ${xOf(points[points.length - 1])},${SPARK_HEIGHT}`;
}

export function ElevationTab({ segment, signed }: { segment: SectionFacts; signed: boolean }) {
  const t = useTranslations("route.segment");
  const mean = segment.average_gradient_percent;
  const shape = elevationShape(segment);
  const slopeColor = costAxisColor(useCostAxisCatalog(), vocabulary.climbAxisId);
  if (mean === null) return <p className="text-muted">{t("slopeUnknown")}</p>;
  return (
    <div className="flex flex-col gap-1">
      {shape !== null && (
        <svg aria-hidden="true" width={SPARK_WIDTH} height={SPARK_HEIGHT} className="text-muted-strong">
          <polygon points={areaUnder(shape.points)} className="fill-surface-hover" />
          {shape.slopes.map(({ level, points }, index) => (
            // 短い坂も見えるよう、面の縁も同じ色で描く。
            <polygon
              key={index}
              data-slope-level={level}
              points={areaUnder(points)}
              fill={slopeColor}
              stroke={slopeColor}
              strokeWidth={1}
              opacity={levelShade(level, SLOPE_STEPS.length + 1) ?? 0}
            />
          ))}
          <polyline points={shape.points.join(" ")} fill="none" stroke="currentColor" strokeWidth={1.5} />
        </svg>
      )}
      {/* 平均は登って下る区間で打ち消し合うので、一番急な坂を目立たせる。 */}
      <span className={cn(textVariants({ variant: "hint" }), "inline-flex gap-2")}>
        <span>{t("mean", { grade: formatGrade(mean, signed) })}</span>
        {segment.sustained_gradient_percent !== null && (
          <span className="font-bold text-foreground">
            {t("max", { grade: formatGrade(segment.sustained_gradient_percent, signed) })}
          </span>
        )}
      </span>
    </div>
  );
}
