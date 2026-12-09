"use client";

import type { ComponentProps } from "react";

import GenerateRouteActions from "@/features/route/GenerateRouteActions/GenerateRouteActions";

import SettingsTabsList from "./SettingsTabsList";

/** 「ルート設定」のタブ・候補数・「ルート生成」の1行。収まらない幅では、操作をタブの次の段の右へ下げる。 */
export default function SettingsHeaderRow(props: ComponentProps<typeof GenerateRouteActions>) {
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-1">
      <SettingsTabsList />
      <div className="ml-auto">
        <GenerateRouteActions {...props} />
      </div>
    </div>
  );
}
