"use client";

import { Pencil } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button, EDGE_START } from "@/components/ui/Button/Button";
import { textVariants } from "@/components/ui/Text/Text";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";

type BandConditions = Pick<GenerationConditionsState, "bands" | "setDrawing">;

/**
 * 条件の板の「走りたい所」の1行。押すと地図に描き始める。描いた帯の向きを逆にする・消すは、地図の帯を押して行う。
 */
export default function BandSection({ conditions }: { conditions: BandConditions }) {
  const { bands, setDrawing } = conditions;
  const t = useTranslations("map.band");
  return (
    <div className="flex min-h-row items-center gap-2">
      <Button variant="text" size="sm" className={EDGE_START} usage={t("drawUsage")} onClick={() => setDrawing(true)}>
        <Pencil style={{ width: 16, height: 16 }} />
        {t("section")}
      </Button>
      {bands.length > 0 && (
        <span className={textVariants({ variant: "hint" })}>{t("count", { count: String(bands.length) })}</span>
      )}
    </div>
  );
}
