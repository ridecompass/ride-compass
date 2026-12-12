import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

import { translate } from "@/i18n/config";

/** 拡大の印（`components/ZoomToShowButton/ZoomToShowButton.tsx`）の読み上げの名前。 */
export const ZOOM_TO_SHOW = translate("map.zoomToShow.label");

/** 拡大の印を押して出る、`target`を表示できる拡大率まで拡大するかを問う確認の窓。 */
export const zoomConfirm = (target: string) =>
  screen.getByRole("dialog", { name: translate("map.zoomToShow.confirmTitle", { target }) });

/** 確認の窓で「拡大」か「キャンセル」を押す。 */
export async function answerZoomConfirm(user: Pick<UserEvent, "click">, target: string, zoom: boolean) {
  const name = zoom ? translate("map.navigation.zoomIn") : translate("common.cancel");
  await user.click(within(zoomConfirm(target)).getByRole("button", { name }));
}
