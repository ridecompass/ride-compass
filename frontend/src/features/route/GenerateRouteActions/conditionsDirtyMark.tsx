import { Dot } from "@/components/ui/Dot/Dot";
import { translate } from "@/i18n/config";
import { CONDITIONS_DIRTY_TEXT } from "@/features/route/useRouteGeneration";

/**
 * 候補を作ったときから条件を変えた間に、押させる所へ付ける印（`dirty`の間だけ）: 右上の角の点と、`name`に変えたことを足した
 * 読み上げの名前。点は押せる所に重ねるので、押せる所を`className`で`relative`にする。
 */
export function conditionsDirtyMark(dirty: boolean, name: string) {
  return {
    className: "relative",
    "aria-label": dirty ? translate("route.generation.dirtyName", { name, dirty: CONDITIONS_DIRTY_TEXT }) : undefined,
    dot: dirty && <Dot tone="warning" placement="corner" aria-hidden="true" />,
  };
}
