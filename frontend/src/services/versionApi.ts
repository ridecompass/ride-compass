import { translate } from "@/i18n/config";
import { queryOptions } from "@tanstack/react-query";
import { fetchJson } from "@/lib/apiClient";

/** `app/api/version/route.ts`の応答。 */
export interface FrontendVersion {
  commit: string | null;
  started_at: string;
}

// フロント自身が動いている版。メニューの頭と管理画面のシステム状況が読む。
function getFrontendVersion() {
  return fetchJson<FrontendVersion>("/api/version", {
    category: "api:version",
    errorLabel: translate("common.api.version"),
  });
}

/** 読む画面どうしで取得を1つに共有する問い合わせ。 */
export const frontendVersionQuery = queryOptions({ queryKey: ["frontend-version"], queryFn: getFrontendVersion });
