"use client";

import { ArrowLeftRight, Pencil } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import BottomSheet, { SheetOpenContent } from "@/components/BottomSheet/BottomSheet";
import { PopupMarkNumber } from "@/components/MapPopup/MapPopupParts";
import { Badge } from "@/components/ui/Badge/Badge";
import { BackButton, Button } from "@/components/ui/Button/Button";
import { cardVariants } from "@/components/ui/Card/Card";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { phrased } from "@/components/ui/GuideText/GuideText";
import { NewRouteIcon, RouteEditIcon, UndoAllIcon, UndoIcon } from "@/components/ui/icons/icons";
import { List } from "@/components/ui/List/List";
import { textVariants } from "@/components/ui/Text/Text";
import ErrorText from "@/features/route/ErrorText/ErrorText";
import { OverlayProfile } from "@/features/route/RouteEditPanel/OverlayProfile";
import { useHardSpotWords } from "@/features/route/RouteEditPanel/useHardSpotWords";
import { CandidateCards } from "@/features/route/RouteOutcome/CandidateCards";
import { MetricDelta } from "@/features/route/MetricDelta/MetricDelta";
import { metricDifferences } from "@/features/route/routeEditDiff";
import { candidateMeasure } from "@/features/route/routeTabLabel";
import type { EditOption, RouteEditPanelProps } from "@/features/route/useRouteEdit";
import type { RouteResults } from "@/features/route/useRouteResults";
import { cn } from "@/lib/cn";
import { formatDurationShort } from "@/lib/duration";
import { DISTANCE_SHOWN, formatKm, formatMetric } from "@/lib/numberFormat";
import { formatPenalty } from "@/lib/routePenalty";

type PanelProps = RouteEditPanelProps & {
  /** グラフと地図で選んでいる区間。 */
  segment: Pick<RouteResults, "selectedRouteSegment" | "selectSegment">;
};

const HINT = textVariants({ variant: "hint" });

/** 上の帯の操作1つ。`count`はアイコンの角に置く数（0なら出さない）。 */
function BarButton({
  icon,
  label,
  usage,
  enabled,
  onClick,
  count = 0,
}: {
  icon: ReactNode;
  label: string;
  usage: string;
  enabled: boolean;
  onClick: () => void;
  count?: number;
}) {
  return (
    <Button
      // 押せない間は青い文字の見た目をやめ、押せる操作だけを目立たせる。
      variant={enabled ? "text" : "ghost"}
      size="stacked"
      className="relative"
      onClick={onClick}
      disabled={!enabled}
      usage={usage}
    >
      {icon}
      {count > 0 && (
        <Badge variant="count" className="absolute -top-0.5 right-3" aria-hidden="true">
          {count}
        </Badge>
      )}
      {/* 帯が狭いときは言葉のまとまりの間でだけ折り、字の間では折らない（Safari は字の間で折るため）。 */}
      <span className="break-keep whitespace-normal">{phrased(label)}</span>
    </Button>
  );
}

/** 「候補へ戻る」と、変え方を選ぶ・戻す操作の帯。 */
function Bar(props: RouteEditPanelProps) {
  const t = useTranslations("route.edit");
  const [discarding, setDiscarding] = useState(false);
  return (
    <div className="flex items-center justify-between">
      <div className="flex flex-none">
        <BackButton usage={t("backUsage")} onClick={() => (props.changed ? setDiscarding(true) : props.onCancel())}>
          {t("back")}
        </BackButton>
        <ConfirmDialog
          open={discarding}
          title={t("discardTitle")}
          confirmLabel={t("discardConfirm")}
          onConfirm={props.onCancel}
          onCancel={() => setDiscarding(false)}
        >
          {t("discardWarning")}
        </ConfirmDialog>
      </div>
      <div className="grid w-60 min-w-0 grid-cols-4">
        <BarButton
          icon={<Pencil />}
          label={t("draw")}
          usage={t("drawUsage")}
          enabled={props.busy === null}
          onClick={props.onDraw}
        />
        <BarButton
          icon={<ArrowLeftRight />}
          label={props.reversed ? t("forward") : t("reverse")}
          usage={t("reverseUsage")}
          enabled={props.busy === null && props.canReverse}
          onClick={props.onReverse}
        />
        <BarButton
          icon={<UndoIcon />}
          label={t("undo")}
          usage={t("undoUsage")}
          enabled={props.canUndo}
          onClick={props.onUndo}
          count={props.changeCount}
        />
        <BarButton
          icon={<UndoAllIcon />}
          label={t("reset")}
          usage={t("resetUsage")}
          enabled={props.busy === null && props.changeCount > 0}
          onClick={props.onReset}
        />
      </div>
    </div>
  );
}

/**
 * ルート全体の所要時間・距離・負荷。編集を始めたルートとの差は、候補のカードが並ばない間だけここに出す（差を出すのは1か所）。
 * 区間だけの値を持つカードと並ぶ間は、全体の値だと名前で示す。
 */
function Figures({ shown: route, from, options, changed }: PanelProps) {
  const t = useTranslations("route.edit");
  const duration = metricDifferences(from, route).find(({ figure }) => figure === "duration")!;
  return (
    <div className="min-w-0 whitespace-nowrap tabular-nums">
      <p className="m-0 flex items-baseline gap-x-1.5">
        {options !== null && !options[0].whole && <span className={HINT}>{t("overall")}</span>}
        <span className={textVariants({ variant: "heading" })}>
          {formatDurationShort(route.estimated_duration_seconds)}
        </span>
        {options === null && changed && (
          <span className="text-hint">
            <MetricDelta metric={duration} />
          </span>
        )}
      </p>
      <p className={cn(HINT, "m-0 flex gap-x-2")}>
        <span>{formatMetric(DISTANCE_SHOWN, route.distance_km)}</span>
        <span>{t("burden", { value: formatPenalty(route.penalty.burden_seconds) })}</span>
      </p>
    </div>
  );
}

/** 候補のカード。「現在」は変わる区間だけの値、候補はルート全体どうしの差を書く（変更したあとに上へ出す差と同じ数字になる）。 */
function OptionCards({ options, sort, ...props }: PanelProps & { options: readonly EditOption[] }) {
  const t = useTranslations("route.edit");
  const [now, ...found] = options;
  const ordered =
    sort === "recommended"
      ? found
      : [...found].sort(
          (a, b) => candidateMeasure(sort, a.shape.current, null) - candidateMeasure(sort, b.shape.current, null),
        );
  return (
    <CandidateCards
      label={t("optionList")}
      usage={t("optionUsage")}
      entries={[now, ...ordered].map(({ name, now: kept, section, shape }) => ({
        route: shape.current,
        name,
        compared: !kept,
        change: { section, from: kept ? null : now.shape.current },
      }))}
      compared={found.map(({ shape }) => shape.current)}
      selectedId={props.shown.id}
      onPress={(route) => props.onChoose(route.id)}
      sort={sort}
      onSort={props.onSort}
      distanceGoalKm={null}
    />
  );
}

/** 板をたたんでも残す所: ルート全体の値と、流れを進めるボタン（変え方を選ぶ間は確定、候補が並ぶ間は変更）と、候補のカード。 */
function Head(props: PanelProps) {
  const t = useTranslations("route.edit");
  const { options, chosen, busy, error } = props;
  if (busy !== null)
    return (
      <p className={cn(HINT, "m-0 py-2")} role="status">
        {busy}…
      </p>
    );
  return (
    <div className="flex flex-col gap-2 pb-1">
      <div className="flex items-center justify-between gap-2">
        <Figures {...props} />
        {options === null ? (
          <Button variant="primary" size="lg" onClick={props.onApply} disabled={!props.changed} usage={t("applyUsage")}>
            <NewRouteIcon />
            {t("apply")}
          </Button>
        ) : (
          <Button
            variant="primary"
            size="lg"
            onClick={props.onTake}
            disabled={chosen === null || chosen.now}
            usage={t("takeUsage")}
          >
            <RouteEditIcon />
            {t("take")}
          </Button>
        )}
      </div>
      {error && <ErrorText>{error}</ErrorText>}
      {options !== null && <OptionCards {...props} options={options} />}
    </div>
  );
}

/** 開いた板の中身。候補が並ぶ間は今の道を重ねたグラフ、ほかは難所の札と変更した所の一覧。 */
function Detail(props: PanelProps) {
  const { busy, options, chosen, spots, focus, onFocus, segment } = props;
  if (busy !== null) return null;
  if (options === null || chosen === null)
    return (
      <div className="flex flex-col gap-2">
        <Spots {...props} />
        <Edits {...props} />
      </div>
    );
  return (
    <OverlayProfile
      key={chosen.shape.current.id}
      name={chosen.name}
      now={options[0].shape.current}
      next={chosen.shape.current}
      roads={chosen.spans}
      spots={spots}
      focus={focus}
      onFocus={onFocus}
      segment={segment}
    />
  );
}

/** 難所の札。通る順に横1列に並べ、入りきらない分は横に流す。 */
function Spots({ spots, focus, onFocus }: PanelProps) {
  const t = useTranslations("route.edit");
  const wordsOf = useHardSpotWords();
  if (spots.length === 0) return <p className={cn(HINT, "m-0")}>{t("spotNone")}</p>;
  return (
    <ol
      aria-label={t("spotList")}
      className="m-0 flex list-none gap-1.5 overflow-x-auto py-0.5 pr-6 pl-0 [mask-image:linear-gradient(to_right,black_calc(100%_-_1.5rem),transparent)] [scrollbar-width:none]"
    >
      {spots.map((spot, index) => {
        const { name, amount } = wordsOf(spot);
        return (
          <li key={index} className="flex-none">
            <Button
              variant="ghost"
              size="bare"
              className={cn(
                "text-caption min-h-10 gap-1.5 rounded-sm border border-border py-1 pr-2.5 pl-1.5 whitespace-nowrap tabular-nums",
                focus === index && "border-accent bg-accent-bg",
              )}
              aria-pressed={focus === index}
              onClick={() => onFocus(index)}
              usage={t("spotUsage")}
            >
              <PopupMarkNumber number={index + 1} />
              <span className="flex flex-col items-start leading-tight">
                <span className="font-bold">{name}</span>
                <span className="text-muted">{amount}</span>
              </span>
            </Button>
          </li>
        );
      })}
    </ol>
  );
}

/** 変更した所の一覧。名前を押すと地図でその区間を囲み、「取り消す」でその変更だけを取り消す。 */
function Edits({ spots, edits, reversed, focus, onFocus, onRestore, onRestoreDirection }: PanelProps) {
  const t = useTranslations("route.edit");
  if (edits.length === 0 && !reversed) return null;
  const rows = [
    ...edits.map(({ startKm, endKm }, i) => ({
      name: t("edited", { number: String(i + 1) }),
      range: t("editedRange", { start: formatKm(startKm), end: formatKm(endKm) }),
      restore: () => onRestore(i),
    })),
    ...(reversed ? [{ name: t("reverse"), range: t("whole"), restore: onRestoreDirection }] : []),
  ];
  return (
    <List aria-label={t("editList")} className="max-h-28 overflow-x-hidden overflow-y-auto">
      {rows.map(({ name, range, restore }, i) => {
        // 地図の札の番号は、難所の続きに数える。
        const index = spots.length + i;
        return (
          <li key={name} className="flex items-center">
            <Button
              variant="menu"
              size="bare"
              className={cn("min-w-0 flex-auto gap-2 rounded-sm", focus === index && "bg-accent-bg")}
              aria-pressed={focus === index}
              onClick={() => onFocus(index)}
              usage={t("spotUsage")}
            >
              {name}
              <span className={cn(HINT, "tabular-nums")}>{range}</span>
            </Button>
            <Button
              variant="text"
              size="sm"
              onClick={restore}
              usage={t("restoreUsage")}
              aria-label={t("restoreOf", { name })}
            >
              {t("restore")}
            </Button>
          </li>
        );
      })}
    </List>
  );
}

/** ルート編集の面。PC の「ルートの候補」の区分に出す（スマホは、上の帯と下の板に分けた専用の画面）。 */
export default function RouteEditPanel(props: PanelProps) {
  const t = useTranslations("route.edit");
  return (
    <section
      aria-label={t("heading")}
      className={cn(cardVariants({ variant: "outline" }), "flex flex-col gap-1.5 rounded-lg bg-surface-2")}
    >
      <Bar {...props} />
      <Head {...props} />
      <Detail {...props} />
    </section>
  );
}

/** スマホのルート編集の、上の帯。 */
export function MobileRouteEditBar(props: RouteEditPanelProps) {
  return (
    <header className="flex-shrink-0 border-b border-border bg-surface px-3 py-1">
      <Bar {...props} />
    </header>
  );
}

/** スマホのルート編集の、地図の下の板。 */
export function MobileRouteEditSheet(props: PanelProps) {
  const t = useTranslations("route.edit");
  return (
    <BottomSheet
      level={props.open ? "open" : "closed"}
      onLevelChange={(level) => props.onOpen(level === "open")}
      title={t("heading")}
      header={<Head {...props} />}
    >
      <SheetOpenContent>
        <Detail {...props} />
      </SheetOpenContent>
    </BottomSheet>
  );
}
