"use client";

import Disclosure, { DisclosureChevron } from "@/components/Disclosure/Disclosure";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { isDebugEnabled } from "@/lib/debugLog";
import { getQueryClient } from "@/lib/queryClient";
import { fetchRoadInspection, type RoadInspection } from "@/features/map/regionApi";
import type { SectionFacts } from "@/types/route";
import { LEGEND_SWATCH_RING_CLASS, legendSwatchBackground } from "@/lib/mapDisplay/legendFilter";
import type { RoadTrackRow } from "@/lib/mapDisplay/roadTracks";
import {
  roadDisplayName,
  roadFactRows,
  roadFeatureKey,
  roadWayId,
  type RoadAtProperties,
  type RoadFactRow,
} from "./roadFacts";
import { Button } from "@/components/ui/Button/Button";
import { RetryIcon } from "@/components/ui/icons/lucideIcons";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

/** 押した道の事実（届く前はnull）を、上の帯の名前`label`と頭に置くもの`lead`、「道路」のタブの区分の下に並べる道の事実`facts`
 * （路面等）と一緒に描く（ページが区間の小窓と同じ部品で描く）。届く前も同じ部品で上の帯を描かせる——届いたときに上の帯を作り直すと、
 * 読み上げの位置と押した要素が外れる。 */
export type RoadSectionView = (
  section: SectionFacts | null,
  label: string,
  lead: ReactNode,
  facts: readonly RoadFactRow[],
) => ReactNode;

interface RoadInspectorPopupProps {
  properties: RoadAtProperties;
  /** 押した道の線が入る凡例の行の全部（上の帯の線の見本の色。2つ以上の区分に当たる道は区分ごとに並べる）。 */
  tracks: readonly RoadTrackRow[];
  section: RoadSectionView;
}

const hintClass = cn(textVariants({ variant: "hint" }), "m-0");

/** 押した道`properties`の事実と OSM のタグ（道が無ければ取らない）。道の小窓の中身と、規制の番号の印を出す地図が同じ問い合わせを読む。 */
export function useRoadInspection(properties: RoadAtProperties | null) {
  const featureKey = properties === null ? null : roadFeatureKey(properties);
  return useQuery(
    {
      queryKey: ["road-inspector", featureKey],
      queryFn: async () => {
        const value = await fetchRoadInspection(featureKey!);
        if (value === null) throw new Error("この道の値が返りませんでした");
        return value;
      },
      enabled: featureKey !== null,
      // 道の事実は走る条件で変わらないので、同じ道を開き直したときは前に取ったものを出す。
      staleTime: Infinity,
    },
    getQueryClient(),
  );
}

// 地図の道をクリックしたときの中身。答えるのは「この道自体はどんな道か」——走る向きも時刻も決まる前に開くので、ルートの区間の小窓から
// ルートで決まるもの（到着予定・負荷・走る向き）を除いた、道の事実だけを同じ形で見せる。開いたら事実と OSM のタグを取りに行く。
export default function RoadInspectorPopup({ properties, tracks, section }: RoadInspectorPopupProps) {
  const t = useTranslations("map.roadInspector");
  const tCommon = useTranslations("common");
  const name = roadDisplayName(properties);
  const facts = roadFactRows(properties);
  const featureKey = roadFeatureKey(properties);
  const wayId = roadWayId(properties);
  const inspector = useRoadInspection(properties);
  const result: RoadInspection | null = inspector.data ?? null;
  const lead = (
    <>
      {tracks.map((track) => (
        <span
          key={track.key}
          aria-hidden="true"
          className={cn("inline-block h-1.5 w-4 flex-none rounded-sm", LEGEND_SWATCH_RING_CLASS)}
          style={{ background: legendSwatchBackground(track) }}
        />
      ))}
      {/* 題は名前だけにし、長い名前は小窓を広げずに折り返す（幅0から伸ばし、小窓の幅をタブの幅で決める。路面等の事実は「道路」の
          タブに並べる）。 */}
      {name !== null && <span className="w-0 min-w-0 flex-1 font-bold wrap-anywhere">{name}</span>}
    </>
  );

  return (
    <div className="flex max-w-68 flex-col gap-1">
      {section(result?.section ?? null, t("header"), lead, facts)}
      {featureKey !== null && inspector.isPending && <p className={hintClass}>{t("loading")}</p>}
      {inspector.isError && (
        <p className={cn(hintClass, "flex items-center gap-1.5")}>
          {t("failed")}
          <Button usage={t("retryUsage")} variant="ghost" onClick={() => void inspector.refetch()}>
            <RetryIcon />
            {tCommon("retry")}
          </Button>
        </p>
      )}
      <OsmTags wayId={wayId} result={result} />
      {isDebugEnabled() && featureKey !== null && <p className={hintClass}>{t("featureKey", { key: featureKey })}</p>}
    </div>
  );
}

/** OSM のタグ（way id と、`highway`を含む全部のタグ）を、OSM の表記のまま並べる。道の情報が違うときに OSM と突き合わせる——
 * キーや値を読み替えると、OSM の側で同じタグを探せない。畳んでおく（走行中に読むものではない）。 */
function OsmTags({ wayId, result }: { wayId: number | null; result: RoadInspection | null }) {
  const t = useTranslations("map.roadInspector");
  const rows: [string, string][] = [
    ...(wayId === null ? [] : [["way", String(wayId)] as [string, string]]),
    ...(result === null ? [] : Object.entries({ highway: result.highway, ...result.tags })),
  ];
  return (
    <Disclosure
      className="border-t border-border pt-1"
      triggerClassName={cn(hintClass, "group flex items-center gap-1")}
      usage={t("osmTagsUsage")}
      heading={null}
      summary={
        <>
          <DisclosureChevron />
          {t("osmTags")}
        </>
      }
    >
      <dl className="m-0 grid gap-0.5 font-mono text-caption">
        {rows.map(([key, value]) => (
          <div key={key} className="grid grid-cols-[minmax(0,auto)_1fr] gap-1.5">
            <dt className="text-muted">{key}</dt>
            <dd className="m-0 wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
    </Disclosure>
  );
}
