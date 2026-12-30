"use client";

import { ArrowLeftRight, Check, Pencil, Spline } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

import BottomSheet, { SheetOpenContent } from "@/components/BottomSheet/BottomSheet";
import { HardSpotMark } from "@/components/HardSpotMark/HardSpotMark";
import { Badge } from "@/components/ui/Badge/Badge";
import { BackButton, Button, buttonVariants } from "@/components/ui/Button/Button";
import { cardVariants } from "@/components/ui/Card/Card";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import {
  GoalFlagIcon,
  NewRouteIcon,
  RouteEditIcon,
  StartFlagIcon,
  UndoAllIcon,
  UndoIcon,
} from "@/components/ui/icons/icons";
import { List } from "@/components/ui/List/List";
import { Spinner } from "@/components/ui/Spinner/Spinner";
import { textVariants } from "@/components/ui/Text/Text";
import ErrorText from "@/features/route/ErrorText/ErrorText";
import { OverlayProfile } from "@/features/route/RouteEditPanel/OverlayProfile";
import { CandidateCards } from "@/features/route/RouteOutcome/CandidateCards";
import { MetricDelta } from "@/features/route/MetricDelta/MetricDelta";
import { metricDifferences } from "@/features/route/routeEditDiff";
import { sortedCandidates } from "@/features/route/routeTabLabel";
import { spotsWithin, type EditOption, type RouteEditPanelProps } from "@/features/route/useRouteEdit";
import type { RouteResults } from "@/features/route/useRouteResults";
import { MapDrawingContext } from "@/hooks/useMapOverlayEdge";
import { cn } from "@/lib/cn";
import { formatDurationShort } from "@/lib/duration";
import { DISTANCE_SHOWN, formatMetric } from "@/lib/numberFormat";
import { formatPenalty } from "@/lib/routePenalty";

type PanelProps = RouteEditPanelProps & {
  /** グラフと地図で選んでいる区間。 */
  segment: Pick<RouteResults, "selectedRouteSegment" | "selectSegment">;
};

const HINT = textVariants({ variant: "hint" });

const STAGE_ICONS = {
  origin: <StartFlagIcon />,
  destination: <GoalFlagIcon />,
  draw: <Pencil />,
  options: <Spline />,
};

/** 道指定の流れの段1つの、丸の中の記号と名前。 */
function Stage({
  stage,
  current,
  done = false,
}: {
  stage: keyof typeof STAGE_ICONS;
  current: boolean;
  done?: boolean;
}) {
  const t = useTranslations("route.edit");
  return (
    <>
      <span
        className={cn(
          "text-hint grid size-6 place-items-center rounded-full border-2 border-current",
          done && "bg-accent-soft",
          current && "border-accent bg-accent text-white ring-3 ring-accent-soft",
        )}
      >
        {done ? <Check /> : STAGE_ICONS[stage]}
      </span>
      <span className={cn(current && "font-bold")}>{t(stage)}</span>
    </>
  );
}

/** 道指定の流れ。始点・終点・道指定・候補を進む順に線でつなぎ、済んだ段に印を付け、今する段だけを塗る。候補の段は、進んだ所を
 * 見せるだけで押せない。 */
function Stages({ step, steps, onStep }: RouteEditPanelProps) {
  const t = useTranslations("route.edit");
  const line = "flex flex-auto items-center after:h-0.75 after:flex-1 after:rounded-xs after:bg-border";
  return (
    <ol aria-label={t("stages")} className="m-0 flex list-none p-0">
      {steps.map(({ key, disabled, done }) => (
        <li key={key} className={cn(line, done && "after:bg-accent")}>
          <Button
            variant={disabled ? "ghost" : "text"}
            size="xs"
            disabled={disabled}
            aria-current={key === step ? "step" : undefined}
            onClick={() => onStep(key)}
            usage={t(`${key}Usage`)}
          >
            <Stage stage={key} current={key === step} done={done} />
          </Button>
        </li>
      ))}
      <li
        className={cn(buttonVariants({ variant: "ghost", size: "xs" }), "cursor-default", {
          "text-accent-text": step === null,
          "opacity-50": step !== null,
        })}
        aria-current={step === null ? "step" : undefined}
      >
        <Stage stage="options" current={step === null} />
      </li>
    </ol>
  );
}

/** 「候補へ戻る」と、逆回り・戻す操作の行と、道指定の流れの行の帯。 */
function Bar(props: RouteEditPanelProps) {
  const t = useTranslations("route.edit");
  const [discarding, setDiscarding] = useState(false);
  const waiting = props.busy !== null;
  const actions = [
    { key: "reverse", icon: <ArrowLeftRight />, disabled: waiting || !props.canReverse, onClick: props.onReverse },
    { key: "undo", icon: <UndoIcon />, disabled: !props.canUndo, onClick: props.onUndo },
    { key: "reset", icon: <UndoAllIcon />, disabled: waiting || props.changeCount === 0, onClick: props.onReset },
  ] as const;
  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between">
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
        <div className="ml-auto flex">
          {actions.map(({ key, icon, ...button }) => (
            // 押せない間は青い文字の見た目をやめ、押せる操作だけを目立たせる。
            <Button
              key={key}
              variant={button.disabled ? "ghost" : "text"}
              size="sm"
              usage={t(`${key}Usage`)}
              {...button}
            >
              {icon}
              {t(key === "reverse" && props.reversed ? "forward" : key)}
              {key === "undo" && props.changeCount > 0 && (
                <Badge variant="count" aria-hidden="true">
                  {props.changeCount}
                </Badge>
              )}
            </Button>
          ))}
        </div>
      </div>
      <Stages {...props} />
    </div>
  );
}

/**
 * ルート全体の所要時間・距離・負荷。編集を始めたルートとの差は、候補のカードが並ばない間だけここに出す（差を出すのは1か所）。
 * 区間だけの値を持つカードと並ぶ間は、全体の値だと名前で示す。
 */
function Figures({ shown: route, from, options, changed }: PanelProps) {
  const t = useTranslations("route.edit");
  return (
    <div className="min-w-0 whitespace-nowrap tabular-nums">
      <p className="m-0 flex items-baseline gap-x-1.5">
        {options !== null && !options[0].whole && <span className={HINT}>{t("overall")}</span>}
        <span className={textVariants({ variant: "heading" })}>
          {formatDurationShort(route.estimated_duration_seconds)}
        </span>
        {options === null && changed && (
          <span className="text-hint">
            <MetricDelta metric={metricDifferences(from, route).duration} />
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
  const [now, ...found] = options.map(({ name, section, shape }, i) => ({
    route: shape.current,
    name,
    compared: i > 0,
    change: { section, from: i === 0 ? null : options[0].shape.current },
  }));
  return (
    <CandidateCards
      label={t("optionList")}
      usage={t("optionUsage")}
      entries={[now, ...sortedCandidates(found, sort, null)]}
      compared={found.map(({ route }) => route)}
      selectedId={props.shown.id}
      onPress={(route) => props.onChoose(route.id)}
      sort={sort}
      onSort={props.onSort}
      distanceGoalKm={null}
    />
  );
}

/** 流れを進めるボタンの、文言の鍵・絵・押したときの操作。進めるものが無ければnull。 */
function nextAction({ options, chosen, step, changed, onTake, onSearch, onApply }: PanelProps) {
  if (options !== null)
    return { key: "take", icon: <RouteEditIcon />, disabled: chosen === options[0], onClick: onTake } as const;
  if (step === "draw") return { key: "search", icon: null, disabled: false, onClick: onSearch } as const;
  return changed ? ({ key: "apply", icon: <NewRouteIcon />, disabled: false, onClick: onApply } as const) : null;
}

/** 板をたたんでも残す所: ルート全体の値と、流れを進めるボタンと、候補のカード。 */
function Head(props: PanelProps) {
  const t = useTranslations("route.edit");
  const { options, busy, error } = props;
  if (busy !== null)
    return (
      <p className={cn(HINT, "m-0 py-2")} role="status">
        <Spinner size={24} />
        <span className="sr-only">{busy}</span>
      </p>
    );
  const next = nextAction(props);
  return (
    <div className="flex flex-col gap-2 pb-1">
      <div className="flex items-center justify-between gap-2">
        <Figures {...props} />
        {next && (
          <Button
            variant="primary"
            size="lg"
            onClick={next.onClick}
            disabled={next.disabled}
            usage={t(`${next.key}Usage`)}
          >
            {next.icon}
            {t(next.key)}
          </Button>
        )}
      </div>
      {error && <ErrorText>{error}</ErrorText>}
      {options !== null && <OptionCards {...props} options={options} />}
    </div>
  );
}

/** 開いた板の中身。候補が並ぶ間は今の道を重ねたグラフ、ほかは変更した所の一覧。 */
function Detail(props: PanelProps) {
  const { busy, options, chosen } = props;
  if (busy !== null) return null;
  if (options === null || chosen === null) return <Edits {...props} />;
  return <OverlayProfile key={chosen.shape.current.id} {...props} now={options[0].shape.current} chosen={chosen} />;
}

/** 難所`among`（番号の並び）を、同じ名前ごとに1つの札にして、先に通る順に並べる。押すと、その名前の所を地図で全部囲む。 */
function SpotKinds({ among, spots, focus, onPoint }: PanelProps & { among: readonly number[] }) {
  const t = useTranslations("route.edit");
  const names = [...new Set(among.map((i) => spots[i].name))];
  return (
    <ul aria-label={t("spotList")} className="m-0 flex min-w-0 flex-auto list-none flex-wrap gap-1 p-0">
      {names.map((name) => {
        const indexes = among.filter((i) => spots[i].name === name);
        const pressed = indexes.join() === focus.join();
        return (
          <li key={name}>
            <Button
              variant="ghost"
              size="bare"
              className={cn(
                "text-caption min-h-6.5 rounded-sm border-0 bg-surface-hover pr-1.5 pl-1 text-foreground",
                pressed && "bg-accent text-white hover:enabled:bg-accent hover:enabled:text-white",
              )}
              aria-pressed={pressed}
              onClick={() => onPoint(indexes)}
              usage={t("spotUsage")}
            >
              <HardSpotMark spot={spots[indexes[0]]} size={16} pressed={false} />
              {name}
              <span className={cn("font-bold tabular-nums", !pressed && "text-warning-strong")}>{indexes.length}</span>
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

/** 変更した所の一覧。1つの変更を1行にし、名前と、その中の難所の札と、「取り消す」を並べる。まだ何も変えていなければ、ルート全体の難所の
 * 札だけを出す。 */
function Edits(props: PanelProps) {
  const { spots, edits, reversed, focus, onPoint, onRestore, onRestoreDirection } = props;
  const t = useTranslations("route.edit");
  const tSpot = useTranslations("route.spot");
  const all = spots.map((_, i) => i);
  if (edits.length === 0 && !reversed) return all.length === 0 ? null : <SpotKinds {...props} among={all} />;
  const rows = [
    ...edits.map(({ after }, i) => ({
      name: t("edited", { number: String(i + 1) }),
      // 選んでいる所は、難所の続きに数える。
      index: spots.length + i,
      among: spotsWithin(spots, after),
      restore: () => onRestore(i),
    })),
    ...(reversed ? [{ name: t("reverse"), index: null, among: all, restore: onRestoreDirection }] : []),
  ];
  return (
    <List aria-label={t("editList")} className="max-h-28 overflow-x-hidden overflow-y-auto">
      {rows.map(({ name, index, among, restore }) => (
        <li key={name} className="flex items-start gap-1 py-1">
          {index === null ? (
            <span className="text-body min-w-11 flex-none leading-6.5 font-semibold">{name}</span>
          ) : (
            <Button
              variant="ghost"
              size="bare"
              className={cn(
                "text-body min-h-6.5 min-w-11 justify-start rounded-sm border-0 font-semibold text-foreground",
                focus.join() === String(index) && "bg-accent-bg",
              )}
              aria-pressed={focus.join() === String(index)}
              onClick={() => onPoint([index])}
              usage={tSpot("usage")}
            >
              {name}
            </Button>
          )}
          <SpotKinds {...props} among={among} />
          <Button
            variant="text"
            size="sm"
            className="min-h-6.5 px-0.5"
            onClick={restore}
            usage={t("restoreUsage")}
            aria-label={t("restoreOf", { name })}
          >
            {t("restore")}
          </Button>
        </li>
      ))}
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

/** スマホのルート編集の、地図の下の板。描く間も、「候補を探す」を押せるよう隠さない。 */
export function MobileRouteEditSheet(props: PanelProps) {
  const t = useTranslations("route.edit");
  return (
    <MapDrawingContext value={false}>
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
    </MapDrawingContext>
  );
}
