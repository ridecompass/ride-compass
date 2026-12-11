"use client";

import { useEffect, useEffectEvent, useMemo, useRef, type ReactNode } from "react";
import useEmblaCarousel from "embla-carousel-react";
import { WheelGesturesPlugin } from "embla-carousel-wheel-gestures";
import { cn } from "@/lib/cn";

/** ルーラーの1コマ。`label`は読み上げと針の上の札の文。`tickPosition`は線の長さの段を決める目盛りの上の位置
 * （無ければ短い線）。`tickLabel`は長い線の下に書く短い文字で、ほかの線の下には書かない。 */
export interface RulerFrame {
  label: string;
  tickPosition?: number;
  tickLabel?: string;
}

/** 針の上の札の形。札の中身を呼ぶ側が差し替える（押せる札にする）ときも同じ形にする。 */
export const RULER_BADGE_CLASS =
  "inline-flex h-6 items-center rounded-full bg-accent px-2.5 text-caption font-semibold leading-none text-white tabular-nums";

interface RulerProps {
  frames: readonly RulerFrame[];
  /** framesの添字（framesは1コマ以上）。 */
  index: number;
  onIndexChange: (index: number) => void;
  ariaLabel: string;
  /** 押せない間は動かせず、薄く出す（選んでいるコマは見せたまま）。 */
  disabled?: boolean;
  /** 置き場の並べ方（幅・`touch-action`等）。 */
  className?: string;
  /** 長押しで出す使い方の説明。 */
  usage: string | null;
  /** 針の上の札。無ければ選んだコマの`label`を`RULER_BADGE_CLASS`の札に出す。 */
  badge?: ReactNode;
  /** 長い線の周期。`tickPosition`がこの倍数のコマに長い線と数字を、半ばの倍数のコマに中の線を置く。 */
  majorTickEvery: number;
  /** 線の間隔（px）。どのコマも同じ幅にし、線の並びを揃える。指で1コマずつ狙える広さを、刻みの粗さに合わせて呼ぶ側が選ぶ。 */
  tickSpacingPx: number;
  /** 先頭のコマより前が無い（選べない）とき、先頭のコマを枠の左端に留め、針と札を左へ寄せる（左に空きを出さない）。 */
  pinStart?: boolean;
}

// ドラッグ・ホイールの横スクロール・離した位置への吸着はEmblaが持ち、コマの中心を真ん中の針へ合わせる。
// キーボード操作とsliderのARIAはEmblaに無いので自前で持つ。
// コマは`data-ruler-frame`の子だけにする（行の直下に置く数字の札をコマに数えない）。
const baseEmblaOptions = { align: "center" as const, containScroll: false as const, slides: "[data-ruler-frame]" };

// 線の行の高さ（px）。札（`h-6`）を行の上に重ねても、札の左右を線が埋め、札の下に針が見える高さにする。
// 両端を薄く消すのはこの行の線だけにし、下の数字には薄れをかけない（薄れた数字は切れて見える）。
const TICK_ROW_PX = 40;
const FADE_PX = 40;
// 先頭を左端に留めている間は、左の薄れを外す（その先に続きが無い）。
const FADE_START_VAR = "--ruler-fade-start";
const FADE_MASK = {
  maskImage: `linear-gradient(to right, transparent, black var(${FADE_START_VAR}, ${FADE_PX}px), black calc(100% - ${FADE_PX}px), transparent), linear-gradient(black, black)`,
  maskSize: `100% ${TICK_ROW_PX}px, 100% calc(100% - ${TICK_ROW_PX}px)`,
  maskPosition: "top, bottom",
  maskRepeat: "no-repeat",
};

// 並びの外の線の色の区切り。コマの線と同じ間隔・位置（コマの真ん中）に引き、並びの端から外へ向けて繰り返す。
function outsideTickStops(spacingPx: number): string {
  const center = spacingPx / 2;
  return `transparent 0 ${center - 0.5}px, var(--color-border-strong) ${center - 0.5}px ${center + 0.5}px, transparent ${center + 0.5}px ${spacingPx}px`;
}

// 数字が目盛りの見える枠からこれより多くはみ出したら隠す（全部入っていても、小数の画素の丸めで1をわずかに下回ることがある）。
const FULLY_INSIDE_RATIO = 0.99;

/** ドラッグ・横スクロールでコマを選ぶルーラー。針を真ん中に置いて目盛りのほうを流し、選んだ値を針の上の札に出す。
 * コマの意味は知らない（並びは呼ぶ側が作る）。 */
export default function Ruler({
  frames,
  index,
  onIndexChange,
  ariaLabel,
  disabled = false,
  className,
  usage,
  badge,
  majorTickEvery,
  tickSpacingPx,
  pinStart = false,
}: RulerProps) {
  const ticks = frames.map(({ tickPosition: p }) =>
    p === undefined
      ? undefined
      : p % majorTickEvery === 0
        ? "major"
        : p % (majorTickEvery / 2) === 0
          ? "mid"
          : undefined,
  );
  const emblaOptions = useMemo(() => ({ ...baseEmblaOptions, active: !disabled }), [disabled]);
  const [emblaRef, emblaApi] = useEmblaCarousel(emblaOptions, [WheelGesturesPlugin({ forceWheelAxis: "x" })]);
  // 最後に自分が報告した（または反映済みの）添字。外から変わったときだけスクロールし直す（自分のドラッグの報告で
  // 変わるたびにスクロールすると、ループになる）。
  const syncedIndexRef = useRef(index);
  // 初回はアニメーションさせずに合わせる。
  const hasMountedRef = useRef(false);

  useEffect(() => {
    if (!emblaApi) return;
    const alreadySynced = index === syncedIndexRef.current;
    if (hasMountedRef.current && alreadySynced) return;
    syncedIndexRef.current = index;
    const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    emblaApi.scrollTo(index, !hasMountedRef.current || prefersReducedMotion);
    hasMountedRef.current = true;
  }, [emblaApi, index]);

  // 選んだコマが変わるたびに報告する。`settle`は速いドラッグの後に来ないことがあるので、コマをまたいだときだけ
  // 来る`select`を使う。
  const reportSelected = useEffectEvent((next: number) => {
    if (next !== syncedIndexRef.current) {
      syncedIndexRef.current = next;
      onIndexChange(next);
    }
  });
  useEffect(() => {
    if (!emblaApi) return;
    const listener = () => reportSelected(emblaApi.selectedScrollSnap());
    emblaApi.on("select", listener);
    return () => {
      emblaApi.off("select", listener);
    };
  }, [emblaApi]);

  // 目盛りが流れて枠の端にかかった数字は、切れた形で見せずに隠す。位置は流れるたびに変わるので、枠を root にした
  // 交差の監視に任せる（Emblaの`slidesInView`はコマしか見ず、数字はコマの外に置く）。
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const viewport = rowRef.current?.parentElement;
    if (!viewport) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          (entry.target as HTMLElement).dataset.state =
            entry.intersectionRatio < FULLY_INSIDE_RATIO ? "clipped" : "inside";
        }
      },
      { root: viewport, threshold: FULLY_INSIDE_RATIO },
    );
    viewport.querySelectorAll("[data-ruler-tick-label]").forEach((label) => observer.observe(label));
    return () => observer.disconnect();
  }, [frames]);

  // Emblaは針を真ん中に置いたまま目盛りを流すので、先頭の近くでは先頭のコマの左に空きができる。空きの分だけ目盛りを
  // 左へ戻し（Emblaが書く`transform`とは別の`translate`で重ねる）、針と札を同じだけ左へ寄せる。Emblaのドラッグ・
  // 吸着・選んだコマの報告はそのまま使う。札は枠の左端からはみ出さない所で止める。Emblaの`containScroll`は空きを詰めるが
  // 針を動かさず、先頭の近くのコマが同じ位置に重なって選べなくなるので使わない。
  const needleRef = useRef<HTMLDivElement>(null);
  const badgeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = rowRef.current;
    const viewport = row?.parentElement;
    const first = row?.firstElementChild;
    if (!emblaApi || !pinStart || !row || !viewport || !first) return;
    const pin = () => {
      const appliedShift = -(parseFloat(row.style.translate) || 0);
      const gap = first.getBoundingClientRect().left + appliedShift - viewport.getBoundingClientRect().left;
      const shift = Math.max(0, gap);
      row.style.translate = shift > 0 ? `${-shift}px` : "";
      if (shift > 0) viewport.style.setProperty(FADE_START_VAR, "0px");
      else viewport.style.removeProperty(FADE_START_VAR);
      const needleX = viewport.clientWidth / 2 - shift;
      if (needleRef.current) needleRef.current.style.left = `${needleX}px`;
      if (badgeRef.current) {
        badgeRef.current.style.left = `${Math.max(needleX, badgeRef.current.offsetWidth / 2)}px`;
      }
    };
    pin();
    const events = ["scroll", "settle", "reInit", "resize"] as const;
    events.forEach((event) => emblaApi.on(event, pin));
    return () => events.forEach((event) => emblaApi.off(event, pin));
    // 選んだコマが変わると札の文と幅が変わるので、測り直す。
  }, [emblaApi, pinStart, index]);

  // スクロールの追従は外からの変化としてuseEffectが受ける。
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    let next: number | null = null;
    if (e.key === "ArrowRight") next = Math.min(frames.length - 1, index + 1);
    else if (e.key === "ArrowLeft") next = Math.max(0, index - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = frames.length - 1;
    if (next !== null && next !== index) {
      e.preventDefault();
      onIndexChange(next);
    }
  };

  return (
    <div className={cn("relative", disabled && "opacity-40", className)}>
      <div
        ref={emblaRef}
        className="h-14 cursor-grab overflow-hidden select-none [-webkit-tap-highlight-color:transparent] [-webkit-user-drag:none] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent aria-disabled:cursor-default"
        onKeyDown={handleKeyDown}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel}
        aria-disabled={disabled || undefined}
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={frames.length - 1}
        aria-valuenow={index}
        aria-valuetext={frames[index].label}
        data-usage={usage ?? undefined}
        style={FADE_MASK}
      >
        {/* 線は列の下端の線（基線）から上へ伸ばし、数字は基線の下に置く。数字はコマより広いので、コマの中でなく
            行の直下に置く（コマの中に置くと、コマの中身が箱からはみ出す）。 */}
        <div ref={rowRef} className="relative flex" style={{ height: TICK_ROW_PX }}>
          {frames.map((f, i) => (
            <div
              key={i}
              className="group flex flex-shrink-0 items-end justify-center border-b border-border-strong"
              data-ruler-frame=""
              data-tick={ticks[i]}
              style={{ width: tickSpacingPx }}
            >
              <span
                className="h-3 w-px bg-border-strong group-data-[tick=mid]:h-6 group-data-[tick=major]:h-9 group-data-[tick=major]:bg-muted-strong"
                aria-hidden="true"
              />
            </div>
          ))}
          {/* 並びの外（選べない）は空白に見せず、薄い短い線と基線で枠の端まで続ける。コマに数えない。右は並びの直後に
              流して置く（行の箱は枠の幅で、並びの長さと違う）。先頭のコマは行の左端にある。 */}
          {(["to left", "to right"] as const).map((direction) => (
            <span
              key={direction}
              className={cn(
                "pointer-events-none h-[13px] w-screen flex-shrink-0 self-end border-b border-border-strong opacity-40",
                direction === "to left" && "absolute right-full bottom-0",
              )}
              style={{ backgroundImage: `repeating-linear-gradient(${direction}, ${outsideTickStops(tickSpacingPx)})` }}
              aria-hidden="true"
            />
          ))}
          {frames.map(
            (f, i) =>
              ticks[i] === "major" &&
              f.tickLabel !== undefined && (
                <span
                  key={`label-${i}`}
                  className="text-caption absolute top-full mt-px -translate-x-1/2 leading-3 whitespace-nowrap text-muted tabular-nums data-[state=clipped]:invisible"
                  data-ruler-tick-label=""
                  style={{ left: (i + 0.5) * tickSpacingPx }}
                >
                  {f.tickLabel}
                </span>
              ),
          )}
        </div>
      </div>
      <div
        ref={needleRef}
        className="pointer-events-none absolute top-0 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-accent"
        style={{ height: TICK_ROW_PX }}
        aria-hidden="true"
      />
      {/* 札は線の行の上に重ねる。slider の外に置く（slider の中身は読み上げで1つの値として扱われ、押せる札を入れられない）。 */}
      <div ref={badgeRef} className="absolute top-0 left-1/2 flex -translate-x-1/2">
        {badge ?? <span className={RULER_BADGE_CLASS}>{frames[index].label}</span>}
      </div>
    </div>
  );
}
