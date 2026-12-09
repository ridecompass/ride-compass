"use client";

import { useTranslations } from "next-intl";
import { type ComponentProps, type ReactNode, useRef } from "react";

import { translate } from "@/i18n/config";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs/Tabs";
import type { PinRole, PlaceCandidate } from "@/types/route";
import { waypointsFull, type GenerationConditionsState } from "@/features/route/useGenerationConditions";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import { DISTANCE_STEP_KM, ROUTE_SHAPE_NAMES } from "@/features/route/savedConditions";
import SavedPlacesPanel from "@/features/route/SavedPlacesPanel/SavedPlacesPanel";
import PointMark from "@/components/PinMark/PointMark";
import { Button } from "@/components/ui/Button/Button";
import { RowButton, RowList } from "@/components/ui/Row/Row";
import { Checkbox } from "@/components/ui/Checkbox/Checkbox";
import { leading, textVariants, tone, typeRole, weight } from "@/components/ui/Text/Text";
import { pointNames } from "@/features/route/pointNames";
import { usePlaceAreas } from "@/features/route/usePlaceAreas";
import PointList, { type OpenPointSearch } from "./PointList";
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
import { line, shape, surface } from "@/components/ui/surface";

/** 「ルート設定」区分のタブ。タブ列（`SettingsTabsList.tsx`）と選択状態は外が持ち（見出し行に置くため）、
 * ここは各タブの中身だけを描く。 */
export type SettingsTab = "generate" | "weights" | "exclusions" | "saved";

type PointListProps = ComponentProps<typeof PointList>;

interface RouteFormProps extends Omit<PointListProps, "conditions"> {
  /** 生成の条件と、それを変える操作。距離は入力のままの文字列で受け取り、文字列で上げる。 */
  conditions: PointListProps["conditions"] &
    Pick<
      GenerationConditionsState,
      "distanceInput" | "setDistanceInput" | "distanceTargeted" | "setDistanceTargeted" | "switchShape"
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
  /** スマホの板の条件の顔として描くときの、下に貼り付く主役のボタンと、作っている間か、「詳しい条件」を開く操作。無ければ PC の形で描く。 */
  mobile?: { createRoute: ReactNode; running: boolean; onOpenDetails: () => void };
}

const MAX_DISTANCE_KM = routeGenerateConfig.max_distance_km;
const ROUTE_SHAPE_ITEM_CLASS = `flex-col gap-px px-1.5 py-0.5 ${leading.none}`;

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
function KeptTabContent({ value, label, children }: { value: string; label?: string; children: React.ReactNode }) {
  return (
    <TabsContent
      value={value}
      forceMount
      className="data-[state=inactive]:hidden"
      {...(label === undefined ? {} : { "aria-labelledby": undefined, "aria-label": label })}
    >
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
  mobile,
  ...points
}: RouteFormProps) {
  const t = useTranslations();
  const { distanceTargeted, setDistanceTargeted, distanceInput, setDistanceInput } = conditions;
  // 許容差は管理画面の較正値（目標の距離に対する割合）。引けない間は幅の文を出さない（較正したのとは別の数を出さない）。
  const distanceToleranceRatio = clientTuningValue(useClientConfig(), CLIENT_TUNING_IDS.distanceToleranceRatio);

  return (
    <div>
      {/* スマホの条件の顔はタブ列を出さないので、タブの名前を中身が自分で持つ。 */}
      <KeptTabContent value="generate" label={mobile === undefined ? undefined : t("route.settingsTabs.generate")}>
        {mobile === undefined ? (
          <>
            {/* 上から「何を作るか（形と距離の縛り）」→「地点」の順に並べる。形と「距離を決める」（目的地へ向かうときだけ。周回はいつも
                長さを決める）を1行に、ルーラーと値を次の行に置く。外している間もルーラーは出したまま薄くする（入れ直すと前の値に戻ることが見える）。 */}
            <div className="mb-1 flex flex-wrap items-center gap-1">
              <ToggleGroup
                className="flex-none"
                value={conditions.loop ? "loop" : "destination"}
                onValueChange={(value) => value !== "" && conditions.switchShape(value === "loop")}
                aria-label={t("route.routeForm.shape")}
                usage={t("route.routeForm.shapeUsage")}
              >
                <ToggleGroupItem value="loop" className={ROUTE_SHAPE_ITEM_CLASS}>
                  <LoopRouteIcon />
                  {ROUTE_SHAPE_NAMES.loop}
                </ToggleGroupItem>
                <ToggleGroupItem value="destination" className={ROUTE_SHAPE_ITEM_CLASS}>
                  <GoalFlagIcon />
                  {ROUTE_SHAPE_NAMES.destination}
                </ToggleGroupItem>
              </ToggleGroup>
              {!conditions.loop && (
                <Toggle
                  variant="outline"
                  className="flex-none"
                  pressed={distanceTargeted}
                  onClick={() => setDistanceTargeted(!distanceTargeted)}
                  usage={t("route.routeForm.targetDistanceUsage")}
                >
                  <RulerIcon />
                  {t("route.routeForm.targetDistance")}
                </Toggle>
              )}
            </div>
            <div className="mb-2 flex items-center gap-1">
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
                  typeRole.body,
                  "min-w-13 flex-none text-right tabular-nums",
                  !distanceTargeted && `${tone.muted}`,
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
          </>
        ) : (
          <MobileGenerateTab conditions={conditions} points={points} {...mobile} />
        )}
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

type MobileGenerateTabProps = Pick<RouteFormProps, "conditions"> &
  NonNullable<RouteFormProps["mobile"]> & { points: Omit<PointListProps, "conditions"> };

/**
 * スマホの板の条件の顔。上から、板の小の段に収める形の切り替え・長さ（目的地へなら目的地の探す欄）と、その続きの地点の一覧・
 * 「詳しい条件」の行を並べる。出発と「ルートを作る」は板の下に貼り付け、どの段でも見せる（出発の札は、地点の一覧が見える中の段と、
 * 作っている間は隠す。作っている間は「ルートを作る」が進み方と「やめる」を並べるので、狭い幅に札が入らない）。
 */
function MobileGenerateTab({ conditions, points, createRoute, running, onOpenDetails }: MobileGenerateTabProps) {
  const t = useTranslations();
  const { loop, destination, distanceTargeted, setDistanceTargeted, distanceInput, setDistanceInput } = conditions;
  const openSearchRef = useRef<OpenPointSearch>(null);
  const { origin, originLocated } = points;
  const areaOf = usePlaceAreas([...(originLocated ? [origin] : []), ...(destination === null ? [] : [destination])]);
  const names = pointNames({
    waypoints: [],
    destination,
    foundAt: conditions.foundAt,
    originFound: points.originFound,
    originManual: points.originManual,
    originLocated,
    areas: { origin, areaOf },
  });
  const lengthName = t(loop ? "route.routeForm.loopLength" : "route.routeForm.routeLength");

  // 見出しと値は寄せて1組に読ませる。周回はいつも長さを決めるので印を出さず、目的地へ向かうときだけ決めるかを印で選ぶ。
  const length = (
    <div>
      <div className="flex items-center gap-3">
        {loop ? (
          <span className={cn(typeRole.body, tone.muted)}>{lengthName}</span>
        ) : (
          <label
            className={cn(typeRole.body, "flex items-center gap-2")}
            data-usage={t("route.routeForm.targetLengthUsage")}
          >
            <Checkbox
              checked={distanceTargeted}
              onCheckedChange={setDistanceTargeted}
              aria-label={t("route.routeForm.targetLength", { length: lengthName })}
            />
            {lengthName}
          </label>
        )}
        <span className={cn(typeRole.body, "tabular-nums", weight.bold, !distanceTargeted && `${tone.muted}`)}>
          {distanceTargeted
            ? t("route.routeForm.distanceValue", { distance: distanceInput })
            : t("route.routeForm.noDistance")}
        </span>
      </div>
      <Ruler
        frames={DISTANCE_FRAMES}
        index={Number(distanceInput) / DISTANCE_STEP_KM - 1}
        onIndexChange={(i) => setDistanceInput(String((i + 1) * DISTANCE_STEP_KM))}
        ariaLabel={lengthName}
        disabled={!distanceTargeted}
        className="w-full touch-pan-y"
        usage={t("route.routeForm.distanceUsage")}
      />
    </div>
  );

  // 見出しを持たないので、何の欄かは薄い文字（置く前）と読み上げの名前（置いたあと）が言う。
  const destinationSearch = (
    <div className="flex flex-col gap-1">
      <Button
        size="bare"
        className={cn(typeRole.body, "w-full justify-start gap-2 px-3 text-left whitespace-normal", line.control)}
        onClick={(event) => openSearchRef.current?.({ role: "destination" }, event.currentTarget)}
        aria-label={
          destination === null ? undefined : t("route.routeForm.destinationChange", { name: names.destination })
        }
        usage={t("route.routeForm.destinationSearchUsage")}
      >
        {destination === null ? (
          <span className={tone.muted}>{t("route.routeForm.destinationSearch")}</span>
        ) : (
          <>
            <PointMark role="destination" originLocated={originLocated} size={20} />
            <span className="min-w-0 wrap-anywhere">{names.destination}</span>
          </>
        )}
      </Button>
      {points.placing && (
        <span className={cn(textVariants({ variant: "note" }), typeRole.caption)}>
          {t("route.routeForm.destinationOnMap")}
        </span>
      )}
    </div>
  );

  // 余白は2段: まとまり（切り替え・長さか目的地と長さ・地点と入口の行）の間を広く、まとまりの中を狭くする。
  return (
    <div className="flex flex-col gap-4">
      <ToggleGroup
        className="w-full group-data-[level=closed]/sheet:hidden"
        value={loop ? "loop" : "destination"}
        onValueChange={(value) => value !== "" && conditions.switchShape(value === "loop")}
        aria-label={t("route.routeForm.shape")}
        usage={t("route.routeForm.shapeUsage")}
      >
        <ToggleGroupItem value="loop" className="flex-1">
          {ROUTE_SHAPE_NAMES.loop}
        </ToggleGroupItem>
        <ToggleGroupItem value="destination" className="flex-1">
          {ROUTE_SHAPE_NAMES.destination}
        </ToggleGroupItem>
      </ToggleGroup>
      <div className="flex flex-col gap-4 group-data-[level=closed]/sheet:hidden">
        {loop || destinationSearch}
        {length}
      </div>
      {/* 地点の行と「詳しい条件」の行は中の段でだけ出す（板の高さは出した中身に合うので、小の段は形・長さ・出発・「ルートを作る」に収まる）。
          閉じた段は「出発・ルートを作る」の行だけを残す。 */}
      <div className="flex flex-col gap-4 group-data-[level=small]/sheet:hidden group-data-[level=closed]/sheet:hidden">
        <RowList>
          <PointList conditions={conditions} {...points} openSearchRef={openSearchRef} />
          <RowButton
            label={t("route.routeForm.details")}
            next
            onClick={onOpenDetails}
            usage={t("route.routeForm.detailsUsage")}
          />
        </RowList>
      </div>
      <div className={cn("sticky bottom-0 z-10 flex items-start gap-2 pt-1", surface.page)}>
        {!running && (
          <Button
            className={cn(
              typeRole.body,
              "max-w-1/2 min-w-0 flex-none gap-1.5 text-left whitespace-normal group-data-[level=medium]/sheet:hidden",
              shape.pill,
              leading.tight,
            )}
            onClick={(event) => openSearchRef.current?.({ role: "origin" }, event.currentTarget)}
            usage={t("route.routeForm.departureUsage")}
          >
            <PointMark role="origin" originLocated={originLocated} size={20} />
            <span className="min-w-0 wrap-anywhere">{t("route.routeForm.departure", { name: names.origin })}</span>
          </Button>
        )}
        {createRoute}
      </div>
    </div>
  );
}
