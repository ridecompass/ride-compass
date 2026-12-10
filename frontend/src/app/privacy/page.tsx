import type { Metadata } from "next";
import { useTranslations } from "next-intl";

import { ContactSection, LegalList, LegalPage, LegalSection, OPERATOR } from "@/components/LegalPage/LegalPage";
import { translate } from "@/i18n/config";

export const metadata: Metadata = {
  title: translate("common.pageTitle", { page: translate("common.privacy"), appName: translate("common.appName") }),
};

export default function PrivacyPage() {
  const t = useTranslations("legal.privacy");
  const common = useTranslations("common");
  return (
    <LegalPage title={common("privacy")} revised="2026-11-28">
      <p className="m-0">{t("intro", { operator: OPERATOR, appName: common("appName") })}</p>

      <LegalSection title={t("collected.title")}>
        <LegalList
          items={[
            t("collected.track"),
            t("collected.route"),
            t("collected.forecast"),
            t("collected.events"),
            t("collected.device"),
            t("collected.account"),
          ]}
        />
      </LegalSection>

      <LegalSection title={t("purpose.title")}>
        <LegalList items={[t("purpose.review"), t("purpose.analysis")]} />
      </LegalSection>

      <LegalSection title={t("notKept.title")}>
        <p className="m-0">{t("notKept.body")}</p>
      </LegalSection>

      <LegalSection title={t("thirdParty.title")}>
        <p className="m-0">{t("thirdParty.body")}</p>
      </LegalSection>

      <LegalSection title={t("retention.title")}>
        <p className="m-0">{t("retention.body")}</p>
      </LegalSection>

      <LegalSection title={t("deletion.title")}>
        <LegalList items={[t("deletion.withdraw"), t("deletion.delete"), t("deletion.contact")]} />
      </LegalSection>

      <ContactSection />
    </LegalPage>
  );
}
