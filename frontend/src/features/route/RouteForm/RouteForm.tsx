"use client";

import { useTranslations } from "next-intl";
import { type ComponentProps, type ReactNode, useId, useState } from "react";

import { translate } from "@/i18n/config";

import { SHEET_CLOSED_HIDDEN, SHEET_CLOSED_ONLY } from "@/components/BottomSheet/BottomSheet";
import { TabsContent } from "@/components/ui/Tabs/Tabs";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import { DISTANCE_STEP_KM, ROUTE_SHAPE_NAMES } from "@/features/route/savedConditions";
import { Button } from "@/components/ui/Button/Button";
import PointList, { usePointNames } from "./PointList";
import { pointTitle } from "@/features/route/pointNames";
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
import { DisclosureMark, ForwardMark } from "@/components/ui/icons/marks";

/** 「ルート設定」区分のタブ。タブ列（`SettingsTabsList.tsx`）と選択状態は外が持ち（見出し行に置くため）、
 * ここは各タブの中身だけを描く。 */
export type SettingsTab = "generate" | "weights" | "exclusions" | "saved";

type PointListProps = ComponentProps<typeof PointList>;

interface RouteFormProps extends Omit<PointListProps, "conditions" | "mobile"> {
  /** 生成の条件と、それを変える操作。距離は入力のままの文字列で受け取り、文字列で上げる。 */
  conditions: PointListProps["conditions"] &
    Pick<
      GenerationConditionsState,
      "distanceInput" | "setDistanceInput" | "distanceTargeted" | "setDistanceTargeted" | "switchShape"
    >;
  /** 「負荷」タブの中身。 */
  weightsPanel: React.ReactNode;
  /** 「道路」タブの中身。 */
  exclusionsPanel: React.ReactNode;
  /** 「保存済み」タブの先頭に置く、いまのコースを保存するボタン。 */
  saveConditionsButton: React.ReactNode;
  /** 「保存済み」タブの、保存したコースの一覧。 */
  savedConditionsPanel: React.ReactNode;
  /**
   * スマホの板の条件の顔として描くときの操作。無ければ PC の形で描く。`createRoute`は主役のボタンを、左に置くもの（`lead`）と
   * 右につなぐ距離の操作（`option`）と組んで返す。
   */
  mobile?: {
    createRoute: (option: (variant: "primary" | "secondary") => ReactNode, lead: ReactNode) => ReactNode;
    onOpenDetails: () => void;
    /** 地点の行を見せる（基本のタブを、板の小の段で）。 */
    onOpenPoints: () => void;
  };
}

const MAX_DISTANCE_KM = routeGenerateConfig.max_distance_km;
/** 距離の目標のルーラーのコマ。止まる刻みごとに1コマで（下限は1刻み分）、20kmごとに長い線と数字を、その間の10kmに中の線を置く。 */
const DISTANCE_FRAMES: RulerFrame[] = Array.from({ length: Math.floor(MAX_DISTANCE_KM / DISTANCE_STEP_KM) }, (_, i) => {
  const km = rulerKm(i);
  const tick = km % 20 === 0 ? "major" : km % 10 === 0 ? "mid" : undefined;
  return { label: `${km}km`, tick, tickLabel: tick === "major" ? String(km) : undefined };
});

/** 目盛りの`index`番目のコマの距離（km）。 */
function rulerKm(index: number): number {
  return (index + 1) * DISTANCE_STEP_KM;
}

/** 距離`distanceInput`（km）のコマの番号。 */
function rulerIndex(distanceInput: string): number {
  return Number(distanceInput) / DISTANCE_STEP_KM - 1;
}

/** 距離の値の文。距離を指定していなければ「指定なし」。 */
function distanceText(distanceTargeted: boolean, distanceInput: string): string {
  return distanceTargeted
    ? translate("route.routeForm.distanceValue", { distance: distanceInput })
    : translate("route.routeForm.noDistance");
}

// forceMount+data-stateでの表示切替。
// 距離等は`features/route/useGenerationConditions.ts`の制御stateのため非表示中も値は失われないが、
// 「基本」タブの地点の編集・場所の検索と、「保存済み」タブの名前の下書きはローカルstateで持つため、
// タブ切替のたびにアンマウントすると失われる。
function KeptTabContent({
  value,
  label,
  className,
  children,
}: {
  value: string;
  label?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <TabsContent
      value={value}
      forceMount
      className={cn("data-[state=inactive]:hidden", className)}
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
            {/* 上から「何を作るか（形と距離の縛り）」→「地点」の順に並べる。形と「距離を指定」（目的地へ向かうときだけ。周回はいつも
                長さを決める）を1行に、ルーラーを次の行に置く。外している間もルーラーは出したまま薄くする（入れ直すと前の値に戻ることが見える）。 */}
            <div className="mb-1 flex flex-wrap items-center gap-1">
              <ShapeToggle conditions={conditions} className="flex-none" />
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
            <div className="mb-2 flex items-end gap-1">
              <Ruler
                frames={DISTANCE_FRAMES}
                index={rulerIndex(distanceInput)}
                onIndexChange={(i) => setDistanceInput(String(rulerKm(i)))}
                ariaLabel={t("route.routeForm.distance")}
                disabled={!distanceTargeted}
                className="min-w-0 flex-1 touch-pan-y"
                usage={t("route.routeForm.distanceUsage")}
              />
              <InfoPopover
                triggerAriaLabel={t("common.infoOf", { name: t("route.routeForm.distance") })}
                triggerClassName="flex-none mb-1"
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
          <MobileGenerateTab conditions={conditions} points={points} onOpenDetails={mobile.onOpenDetails} />
        )}
      </KeptTabContent>

      {/* 詳しい条件のタブは、スマホの板を閉じた段では隠す（板の見出しと、下の「ルート生成」だけを残す）。 */}
      <KeptTabContent value="weights" className={cn(SHEET_CLOSED_HIDDEN, "pt-2")}>
        {weightsPanel}
      </KeptTabContent>

      <KeptTabContent value="exclusions" className={cn(SHEET_CLOSED_HIDDEN, "pt-2")}>
        {exclusionsPanel}
      </KeptTabContent>

      <KeptTabContent value="saved" className={cn(SHEET_CLOSED_HIDDEN, "pt-2")}>
        <div className="flex flex-col gap-2">
          {saveConditionsButton}
          {savedConditionsPanel}
        </div>
      </KeptTabContent>

      {/* スマホは「ルート生成」をどのタブでも板の下に貼り付け、どの段でも見せる。作り方の選択である距離をその右につなぎ、閉じた段では
          どこから何を作るかを左に出す（ボタンだけでは、何ができるのかが読めない）。 */}
      {mobile && (
        <div className="sticky bottom-0 z-10 mt-2 flex bg-background">
          {mobile.createRoute(
            (variant) => (
              <DistanceChip conditions={conditions} variant={variant} />
            ),
            <PointsSummary conditions={conditions} points={points} onOpen={mobile.onOpenPoints} />,
          )}
        </div>
      )}
    </div>
  );
}

type MobileGenerateTabProps = Pick<RouteFormProps, "conditions"> &
  Pick<NonNullable<RouteFormProps["mobile"]>, "onOpenDetails"> & {
    points: Omit<PointListProps, "conditions" | "mobile">;
  };

/** 周回と目的地の切り替え（PC とスマホで同じ形）。 */
function ShapeToggle({ conditions, className }: Pick<RouteFormProps, "conditions"> & { className: string }) {
  const t = useTranslations();
  return (
    <ToggleGroup
      variant="compact"
      className={className}
      value={conditions.loop ? "loop" : "destination"}
      onValueChange={(value) => value !== "" && conditions.switchShape(value === "loop")}
      aria-label={t("route.routeForm.shape")}
      usage={t("route.routeForm.shapeUsage")}
    >
      <ToggleGroupItem value="loop">
        <LoopRouteIcon />
        {ROUTE_SHAPE_NAMES.loop}
      </ToggleGroupItem>
      <ToggleGroupItem value="destination">
        <GoalFlagIcon />
        {ROUTE_SHAPE_NAMES.destination}
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

/**
 * スマホの板の条件の顔。形の切り替えの下に出発地から終点までの地点の行を並べる。小の段は出発地と終点の行だけで、
 * 行の右の操作・経由地・「経由地を追加」と「詳しい条件」の行は中の段で出す。
 */
function MobileGenerateTab({ conditions, points, onOpenDetails }: MobileGenerateTabProps) {
  const t = useTranslations();
  return (
    <div className={cn("flex flex-col gap-2", SHEET_CLOSED_HIDDEN)}>
      <ShapeToggle conditions={conditions} className="self-start" />
      <div>
        <PointList
          conditions={conditions}
          {...points}
          mobile={{
            footer: (
              <Button variant="text" size="sm" onClick={onOpenDetails} usage={t("route.routeForm.detailsUsage")}>
                {t("route.routeForm.details")}
                <ForwardMark />
              </Button>
            ),
          }}
        />
      </div>
    </div>
  );
}

/**
 * スマホの板の閉じた段で「ルート生成」の左に置く、どこから何を作るかの1行（周回は出発地と周回、目的地へは出発地 → 目的地）。押すと
 * 地点の行を開く。目的地へ向かうのに目的地が無ければ目的地が未設定であることを出し、押すと目的地を選んで開く（地図をタップすると置ける）。
 */
function PointsSummary({
  conditions,
  points,
  onOpen,
}: Pick<RouteFormProps, "conditions"> & {
  points: Omit<PointListProps, "conditions" | "mobile">;
  onOpen: () => void;
}) {
  const t = useTranslations();
  const { names } = usePointNames({ conditions, ...points });
  const { loop, destination } = conditions;
  const destinationNeeded = !loop && destination === null;
  return (
    <Button
      variant="text"
      size="sm"
      className={cn(SHEET_CLOSED_ONLY, "min-w-0 flex-1 shrink justify-start")}
      onClick={() => {
        if (destinationNeeded) conditions.selectPoint({ role: "destination" });
        onOpen();
      }}
      usage={t("route.routeForm.pointsSummaryUsage", { destinationNeeded: String(destinationNeeded) })}
    >
      {destinationNeeded ? (
        <span className="truncate">
          {t("route.pointRow.name", { title: pointTitle({ role: "destination" }), name: t("route.points.unset") })}
        </span>
      ) : (
        <>
          <span className="truncate">{names.origin}</span>
          {loop ? (
            <>
              <LoopRouteIcon />
              {ROUTE_SHAPE_NAMES.loop}
            </>
          ) : (
            <>
              <span aria-hidden="true">→</span>
              <span className="truncate">{names.destination}</span>
            </>
          )}
        </>
      )}
    </Button>
  );
}

/**
 * 「ルート生成」の右につなぐ距離の操作。押すと、ボタンの上に目盛りを開く。目的地へ向かうときは、目盛りの左に「指定なし」を置き、
 * 選ぶと目盛りを薄くする。目盛りに触れると距離を決め直す（周回はいつも長さを決めるので「指定なし」を持たない）。
 */
function DistanceChip({
  conditions,
  variant,
}: Pick<RouteFormProps, "conditions"> & { variant: "primary" | "secondary" }) {
  const t = useTranslations();
  const { loop, distanceTargeted, setDistanceTargeted, distanceInput, setDistanceInput } = conditions;
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const lengthName = t(loop ? "route.routeForm.loopLength" : "route.routeForm.routeLength");
  const value = distanceText(distanceTargeted, distanceInput);
  // 周回は「指定なし」を持たないので、決めた側の選択（目的地へ戻ったときに使う）を書き換えない。
  const target = () => !loop && setDistanceTargeted(true);
  return (
    <>
      <Button
        variant={variant}
        size="lg"
        className={cn(
          "flex-none gap-1 rounded-l-none px-3 tabular-nums",
          variant === "primary" ? "border-l-white/40" : "border-l-0",
        )}
        aria-expanded={open}
        aria-controls={panelId}
        data-state={open ? "open" : "closed"}
        onClick={() => setOpen(!open)}
        usage={t("route.routeForm.distanceUsage")}
      >
        {t("route.routeForm.distanceChip", { loop: String(loop), value })}
        <DisclosureMark className={cn(open && "rotate-180")} />
      </Button>
      {open && (
        <div id={panelId} className="order-first flex min-w-0 basis-full items-end gap-2 pb-2">
          {!loop && (
            <Toggle
              variant="outline"
              className="mb-1 flex-none"
              pressed={!distanceTargeted}
              onClick={() => setDistanceTargeted(!distanceTargeted)}
              usage={t("route.routeForm.noDistanceUsage")}
            >
              {t("route.routeForm.noDistance")}
            </Toggle>
          )}
          <div className={cn("min-w-0 flex-1", !distanceTargeted && "opacity-40")} onPointerDown={target}>
            <Ruler
              frames={DISTANCE_FRAMES}
              index={rulerIndex(distanceInput)}
              onIndexChange={(i) => {
                setDistanceInput(String(rulerKm(i)));
                target();
              }}
              ariaLabel={lengthName}
              className="touch-pan-y"
              usage={t("route.routeForm.distanceUsage")}
            />
          </div>
        </div>
      )}
    </>
  );
}
