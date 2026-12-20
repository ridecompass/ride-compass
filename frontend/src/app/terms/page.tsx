import Link from "next/link";
import type { Metadata } from "next";
import { useTranslations } from "next-intl";

import { ContactSection, LegalList, LegalPage, LegalSection, OPERATOR } from "@/components/LegalPage/LegalPage";
import { translate } from "@/i18n/config";

export const metadata: Metadata = {
  title: translate("common.pageTitle", { page: translate("common.terms"), appName: translate("common.appName") }),
};

export default function TermsPage() {
  const t = useTranslations("legal.terms");
  const common = useTranslations("common");
  return (
    <LegalPage title={common("terms")} revised="2026-11-28">
      <p className="m-0">
        {t.rich("intro", {
          operator: OPERATOR,
          appName: common("appName"),
          privacy: () => (
            <Link href="/privacy" className="underline">
              {common("privacy")}
            </Link>
          ),
        })}
      </p>

      <LegalSection title={t("record.title")}>
        <LegalList items={[t("record.signIn"), t("record.sent"), t("record.withdraw"), t("record.revision")]} />
      </LegalSection>

      <LegalSection title={t("riding.title")}>
        <LegalList items={[t("riding.reference"), t("riding.rules"), t("riding.screen")]} />
      </LegalSection>

      <LegalSection title={t("prohibited.title")}>
        <LegalList items={[t("prohibited.load"), t("prohibited.account"), t("prohibited.law")]} />
      </LegalSection>

      <LegalSection title={t("liability.title")}>
        <p className="m-0">{t("liability.body")}</p>
      </LegalSection>

      <LegalSection title={t("changes.title")}>
        <p className="m-0">{t("changes.body")}</p>
      </LegalSection>

      <ContactSection />
    </LegalPage>
  );
}
