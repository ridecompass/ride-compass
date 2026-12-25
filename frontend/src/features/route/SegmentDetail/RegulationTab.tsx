"use client";

import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { PopupMarkNumber } from "@/components/MapPopup/MapPopupParts";
import { Badge } from "@/components/ui/Badge/Badge";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { regulationRows } from "@/lib/regulationRows";
import type { SectionFacts } from "@/types/route";

/** 道の並びに自転車に効く規制を1件1行の種類と効く時で並べる。並びと番号は`lib/regulationRows.ts: regulationRows`で、
 * 番号は地図の番号の印と同じ（向きは印が示す）。ルートが従わない参考の行だけに札を付け、札の意味は右上の ⓘ に置く。 */
export function RegulationTab({ segment }: { segment: SectionFacts }) {
  const t = useTranslations("route.segment");
  const tCommon = useTranslations("common");
  const rows = useMemo(() => regulationRows(segment.regulations), [segment.regulations]);
  const rest = segment.regulations.length - rows.length;
  if (rows.length === 0) return <p className="text-muted">{t("regulationNone")}</p>;
  return (
    <div className="flex items-start gap-1.5">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <dl className="m-0 grid grid-cols-[auto_auto_minmax(0,1fr)] items-start gap-x-2 gap-y-1">
          {rows.map(({ row, number }) => (
            <div key={`${row.label}\n${row.when}\n${row.place}\n${row.followed}\n${number}`} className="contents">
              {number === null ? <span className="size-5" aria-hidden="true" /> : <PopupMarkNumber number={number} />}
              <dt className="flex items-center gap-1 font-bold whitespace-nowrap">
                {row.label}
                {!row.followed && <Badge>{t("regulationReference")}</Badge>}
              </dt>
              <dd className="m-0">{row.when}</dd>
            </div>
          ))}
        </dl>
        {rest > 0 && <p className="text-muted">{t("regulationRest", { count: rest })}</p>}
      </div>
      {rows.some(({ row }) => !row.followed) && (
        <InfoPopover triggerAriaLabel={tCommon("infoOf", { name: t("regulationReference") })}>
          {t("regulationReferenceNotice")}
        </InfoPopover>
      )}
    </div>
  );
}
