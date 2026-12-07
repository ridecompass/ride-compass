"use client";

import { useTranslations } from "next-intl";
import type { ComponentProps } from "react";

import { translate } from "@/i18n/config";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs/Tabs";
import type { PinRole, PlaceCandidate } from "@/types/route";
import { waypointsFull, type GenerationConditionsState } from "@/features/route/useGenerationConditions";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import { DISTANCE_STEP_KM, ROUTE_SHAPE_NAMES } from "@/features/route/savedConditions";
import SavedPlacesPanel from "@/features/route/SavedPlacesPanel/SavedPlacesPanel";
import PointList from "./PointList";
import { GoalFlagIcon, LoopRouteIcon } from "@/components/ui/icons/icons";
import { RulerIcon } from "@/components/ui/icons/lucideIcons";
import { Toggle } from "@/components/ui/Toggle/Toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import Ruler, { type RulerFrame } from "@/components/ui/Ruler/Ruler";
import { useClientConfig } from "@/hooks/useClientConfig";
import { CLIENT_TUNING_IDS, clientTuningValue } from "@/lib/clientConfig";
import { cn } from "@/lib/cn";

/** 「ルート設定」区分のタブ。タブ列（`SettingsTabsList.tsx`）と選択状態は外が持ち（見出し行に置くため）、
 * ここは各タブの中身だけを描く。 */
export type SettingsTab = "generate" | "weights" | "exclusions" | "saved";

type PointListProps = ComponentProps<typeof PointList>;

interface RouteFormProps extends Omit<PointListProps, "conditions"> {
  /** 生成の条件と、それを変える操作。距離は入力のままの文字列で受け取り、文字列で上げる。 */
  conditions: PointListProps["conditions"] &
    Pick<
      GenerationConditionsState,
      "distanceInput" | "setDistanceInput" | "distanceTargeted" | "setDistanceTargeted" | "setLoop"
    >;
  /** 保存した候補を、その役割の地点として置き、置いた地点を選ぶ（経由地は足す）。 */
  onPlaceFound: (role: PinRole, candidate: PlaceCandidate, waypointIndex: number | null) => void;
  /** 「難所」タブの中身。 */
  weightsPanel: React.ReactNode;
  /** 「道路」タブの中身。 */
  exclusionsPanel: React.ReactNode;
  /** 「保存」タブの「設定」の頭に置く、いまの設定を保存するボタン。 */
  saveConditionsButton: React.ReactNode;
  /** 「保存」タブの「設定」の中身（保存した設定の一覧）。 */
  savedConditionsPanel: React.ReactNode;
}

const MAX_DISTANCE_KM = routeGenerateConfig.max_distance_km;
const ROUTE_SHAPE_ITEM_CLASS = "flex-col gap-px px-1.5 py-0.5 leading-none";

/** 距離の目標のルーラーのコマ。止まる刻みごとに1コマで（下限は1刻み分）、10kmごとに太い目盛りと数を付ける。 */
const DISTANCE_FRAMES: RulerFrame[] = Array.from({ length: Math.floor(MAX_DISTANCE_KM / DISTANCE_STEP_KM) }, (_, i) => {
  const km = (i + 1) * DISTANCE_STEP_KM;
  const major = km % 10 === 0;
  return { label: `${km}km`, major, tickLabel: major ? String(km) : undefined };
});

// forceMount+data-stateでの表示切替。
// 距離等は`features/route/useGenerationConditions.ts`の制御stateのため非表示中も値は失われないが、
// 「基本」タブの地点の編集・場所の検索と、「保存」タブの名前の下書きはローカルstateで持つため、
// タブ切替のたびにアンマウントすると失われる。
function KeptTabContent({ value, children }: { value: string; children: React.ReactNode }) {
  return (
    <TabsContent value={value} forceMount className="data-[state=inactive]:hidden">
      {children}
    </TabsContent>
  );
}

// 割合も長さも小数1桁へ丸める（0.15×100は15.000000000000002になる）。
function toleranceSentence(ratio: number, distanceInput: string): string {
  const percent = Math.round(ratio * 1000) / 10;
  const km = Math.round(Number(distanceInput) * ratio * 10) / 10;
  return translate("route.routeForm.tolerance", { percent: String(percent), distance: distanceInput, km: String(km) });
}

export default function RouteForm({
  conditions,
  onPlaceFound,
  weightsPanel,
  exclusionsPanel,
  saveConditionsButton,
  savedConditionsPanel,
  ...points
}: RouteFormProps) {
  const t = useTranslations();
  const { distanceTargeted, setDistanceTargeted, distanceInput, setDistanceInput } = conditions;
  // 許容差は管理画面の較正値（目標の距離に対する割合）。引けない間は幅の文を出さない（較正したのとは別の数を出さない）。
  const distanceToleranceRatio = clientTuningValue(useClientConfig(), CLIENT_TUNING_IDS.distanceToleranceRatio);

  return (
    <div>
      <KeptTabContent value="generate">
        {/* 上から「何を作るか（形と距離の縛り）」→「地点」の順に並べる。形と距離は1行に詰め、ルーラーは行の残りを占める。外している間も
            ルーラーは出したまま薄くする（入れ直すと前の値に戻ることが見える）。 */}
        <div className="mb-2 flex items-center gap-1">
          <ToggleGroup
            className="flex-none"
            value={conditions.loop ? "loop" : "destination"}
            onValueChange={(value) => value !== "" && conditions.setLoop(value === "loop")}
            aria-label={t("route.routeForm.shape")}
            usage={t("route.routeForm.shapeUsage")}
          >
            <ToggleGroupItem value="loop" className={ROUTE_SHAPE_ITEM_CLASS}>
              <LoopRouteIcon size={14} />
              {ROUTE_SHAPE_NAMES.loop}
            </ToggleGroupItem>
            <ToggleGroupItem value="destination" className={ROUTE_SHAPE_ITEM_CLASS}>
              <GoalFlagIcon size={14} />
              {ROUTE_SHAPE_NAMES.destination}
            </ToggleGroupItem>
          </ToggleGroup>
          <Toggle
            variant="icon"
            className="flex-none"
            pressed={distanceTargeted}
            onClick={() => setDistanceTargeted(!distanceTargeted)}
            aria-label={t("route.routeForm.targetDistance")}
            usage={t("route.routeForm.targetDistanceUsage")}
          >
            <RulerIcon size={16} />
          </Toggle>
          <Ruler
            frames={DISTANCE_FRAMES}
            index={Number(distanceInput) / DISTANCE_STEP_KM - 1}
            onIndexChange={(i) => setDistanceInput(String((i + 1) * DISTANCE_STEP_KM))}
            ariaLabel={t("route.routeForm.distance")}
            disabled={!distanceTargeted}
            className="min-w-0 flex-1 touch-pan-y"
            usage={t("route.routeForm.distanceUsage")}
          />
          <span
            className={cn(
              // 値の桁が変わってもルーラーの幅を変えない（滑らせている途中に幅が変わると、ルーラーが測り直して指から外れる）。
              "min-w-[3.5em] flex-none text-right text-[length:var(--font-size-sm)] tabular-nums",
              !distanceTargeted && "text-[var(--color-muted)]",
            )}
          >
            {distanceTargeted
              ? t("route.routeForm.distanceValue", { distance: distanceInput })
              : t("route.routeForm.noDistance")}
          </span>
          <InfoPopover
            triggerAriaLabel={t("common.infoOf", { name: t("route.routeForm.distance") })}
            triggerClassName="flex-none"
          >
            <GuideText
              text={[
                t("route.routeForm.distanceGuide"),
                ...(distanceToleranceRatio === undefined
                  ? []
                  : [toleranceSentence(distanceToleranceRatio, distanceInput)]),
                t("route.routeForm.distanceGuideOff", { costWording: routeGenerateConfig.cost_wording }),
                t("route.routeForm.distanceGuideBusy", { km: String(routeGenerateConfig.busy_safe_distance_km) }),
              ].join("\n")}
            />
          </InfoPopover>
        </div>

        <PointList conditions={conditions} {...points} />
      </KeptTabContent>

      <KeptTabContent value="weights">{weightsPanel}</KeptTabContent>

      <KeptTabContent value="exclusions">{exclusionsPanel}</KeptTabContent>

      <KeptTabContent value="saved">
        {/* 保存したものは地点と設定の2つで、呼び出すと変わるものが違う（地点は選んだ1地点を置き、設定は各タブの値を入れ替える）。 */}
        <Tabs defaultValue="places">
          <div className="mb-2 flex items-center justify-between gap-2">
            <TabsList aria-label={t("route.routeForm.savedKinds")}>
              <TabsTrigger value="places" usage={t("route.routeForm.savedPlacesUsage")}>
                {t("route.routeForm.savedPlaces")}
              </TabsTrigger>
              <TabsTrigger value="conditions" usage={t("route.routeForm.savedConditionsUsage")}>
                {t("route.routeForm.savedConditions")}
              </TabsTrigger>
            </TabsList>
            {saveConditionsButton}
          </div>
          <KeptTabContent value="places">
            <SavedPlacesPanel
              places={points.savedPlaces.places}
              waypointsFull={waypointsFull(conditions.waypoints)}
              loop={conditions.loop}
              onRecall={(role, place) => onPlaceFound(role, place, null)}
              onRemove={points.savedPlaces.remove}
            />
          </KeptTabContent>
          <KeptTabContent value="conditions">{savedConditionsPanel}</KeptTabContent>
        </Tabs>
      </KeptTabContent>
    </div>
  );
}
