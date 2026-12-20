import type { Metadata } from "next";

import { AppPage } from "@/components/AppPage/AppPage";
import { translate } from "@/i18n/config";

import RideLogWithMap from "./RideLogWithMap";

export const metadata: Metadata = {
  title: translate("common.pageTitle", { page: translate("ride.log.title"), appName: translate("common.appName") }),
};

export default function RideLogPage() {
  return (
    <AppPage title={translate("ride.log.title")}>
      <RideLogWithMap />
    </AppPage>
  );
}
