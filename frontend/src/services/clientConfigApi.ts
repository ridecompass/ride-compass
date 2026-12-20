import { translate } from "@/i18n/config";
import { backendApi, getOptions, requestApi } from "@/lib/apiClient";

/** 取れなかったときの知らせが名指す、画面の設定の呼び名。 */
export const CLIENT_CONFIG_LABEL = translate("common.clientConfig.label");

/** 画面の設定（較正値・タイルの版・事故の年・道の区分。`GET /api/client-config`）。 */
export function getClientConfig() {
  return requestApi(
    (init) => backendApi.GET("/api/client-config", init),
    getOptions({ category: "api:clientConfig", errorLabel: CLIENT_CONFIG_LABEL }),
  );
}
