"use client";

import { useTranslations } from "next-intl";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/Popover/Popover";
import { Button, CloseButton } from "@/components/ui/Button/Button";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { textVariants } from "@/components/ui/Text/Text";
import FloatingPanel from "@/components/FloatingPanel/FloatingPanel";
import { cn } from "@/lib/cn";
import { TAP_SLOP_PX } from "@/lib/tapSlop";
import { USAGE_GUIDE_ATTRIBUTE, isInUsageGuide } from "@/components/ui/usageMarks";
import { isUnselectedTab, usageTargetOf, useLiveTarget } from "./usageTarget";

/** 値を動かすキー。説明を見る状態では、フォーカスのある部品の値を変えさせない。 */
const VALUE_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);

/** 部品を動かすマウス・タッチの出来事。止めるだけにし、タッチは既定の動き（スクロール）を残す。 */
const MOUSE_EVENTS = ["mousedown", "mouseup", "click", "dblclick", "auxclick", "contextmenu"] as const;
const TOUCH_EVENTS = ["touchstart", "touchmove", "touchend"] as const;

/** 出している説明を見る状態の数と、その変わり目を聞く口。 */
let shownGuides = 0;
const shownListeners = new Set<() => void>();

function subscribeShown(listener: () => void) {
  shownListeners.add(listener);
  return () => {
    shownListeners.delete(listener);
  };
}

/** 説明を見る状態を出している間か。 */
export function useUsageGuideShown(): boolean {
  return useSyncExternalStore(
    subscribeShown,
    () => shownGuides > 0,
    () => false,
  );
}

interface UsageGuideProps {
  /** 説明を見る状態を終える（「キャンセル」・Escのときだけ）。 */
  onEnd: () => void;
}

/** 止めている押し操作の外で、部品を押す（開くボタンで浮きパネルを開く、タブを切り替える）。押す間は`passing`を立てる。 */
function pressThrough(element: Element, passing: RefObject<boolean>) {
  if (!(element instanceof HTMLElement)) return;
  passing.current = true;
  try {
    if (isUnselectedTab(element)) element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    else element.click();
  } finally {
    passing.current = false;
  }
}

/**
 * 説明を見る状態。出している間は、画面のどの部品を押しても部品は動かず、押した部品の使い方を出す。
 * 押す操作は窓の捕捉段階で1か所で止めるので、部品の側は止め方を持たない（持つのは使い方の文だけ）。
 * 終えるのは案内の「キャンセル」とEscだけで、ほかの抜け方（部品の外を押す・説明の外へのフォーカス）は説明だけを閉じる。
 * 案内は画面の上の中央に浮かべ、つまみで動かせる。説明の面は部品の下に出し、置き方はRadixの位置取りに任せる。
 */
export default function UsageGuide({ onEnd }: UsageGuideProps) {
  const t = useTranslations("common");
  const [target, setTarget] = useLiveTarget(usageTargetOf);
  // 枠は測った部品と組で持ち、説明する部品が替わったら前の部品の位置には描かない。
  const [highlight, setHighlight] = useState<{ element: Element; rect: DOMRect } | null>(null);
  /** 自分で押す click を止めずに届ける間か。 */
  const passing = useRef(false);
  const end = useEffectEvent(() => onEnd());

  useEffect(() => {
    shownGuides += 1;
    for (const listener of shownListeners) listener();
    return () => {
      shownGuides -= 1;
      for (const listener of shownListeners) listener();
    };
  }, []);

  useEffect(() => {
    let down: { x: number; y: number } | null = null;

    const choose = (pressed: EventTarget | null) => {
      const element = pressed instanceof Element ? pressed : undefined;
      // 部品ならその説明に替え、部品の外なら説明だけを閉じる（✕と同じ）。
      setTarget(element ? usageTargetOf(element) : null);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (isInUsageGuide(event.target)) return;
      down = { x: event.clientX ?? 0, y: event.clientY ?? 0 };
      event.stopPropagation();
      event.preventDefault();
    };
    // 押せない（disabled）ボタンにはclickが届かないため、離したときに決める。
    const onPointerUp = (event: PointerEvent) => {
      // 部品の外で押して案内の上で離しても、押し始めは捨てる（残すと、のちの関係ない離しで部品を選ぶ）。
      const start = down;
      down = null;
      if (isInUsageGuide(event.target)) return;
      event.stopPropagation();
      if (start === null) return;
      if (Math.hypot((event.clientX ?? 0) - start.x, (event.clientY ?? 0) - start.y) > TAP_SLOP_PX) return;
      choose(event.target);
    };
    const onPointerCancel = () => {
      down = null;
    };
    const stopMouse = (event: Event) => {
      if (passing.current || isInUsageGuide(event.target)) return;
      event.stopPropagation();
      event.preventDefault();
    };
    const stopTouch = (event: Event) => {
      if (isInUsageGuide(event.target)) return;
      event.stopPropagation();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        event.preventDefault();
        end();
        return;
      }
      if (isInUsageGuide(event.target)) return;
      if (event.key === "Enter" || event.key === " ") {
        event.stopPropagation();
        event.preventDefault();
        choose(document.activeElement);
      } else if (VALUE_KEYS.has(event.key)) {
        event.stopPropagation();
        event.preventDefault();
      }
    };

    const listening = new AbortController();
    const options = { capture: true, signal: listening.signal };
    window.addEventListener("pointerdown", onPointerDown, options);
    window.addEventListener("pointerup", onPointerUp, options);
    window.addEventListener("pointercancel", onPointerCancel, options);
    window.addEventListener("keydown", onKeyDown, options);
    for (const type of MOUSE_EVENTS) window.addEventListener(type, stopMouse, options);
    for (const type of TOUCH_EVENTS) window.addEventListener(type, stopTouch, options);
    return () => listening.abort();
  }, [setTarget]);

  // 説明している部品を枠で示す。地図の下の板の中をスクロールしても部品に付いていくよう、測り直す。描く前に測る。
  useLayoutEffect(() => {
    if (target === null) return;
    const { element } = target;
    const measure = () => {
      const next = element.getBoundingClientRect();
      setHighlight((current) =>
        current !== null &&
        current.element === element &&
        current.rect.left === next.left &&
        current.rect.top === next.top &&
        current.rect.width === next.width &&
        current.rect.height === next.height
          ? current
          : { element, rect: next },
      );
    };
    measure();
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [target]);

  const anchor = useMemo(() => ({ current: target?.element ?? null }), [target]);

  return (
    <>
      <div {...{ [USAGE_GUIDE_ATTRIBUTE]: "" }} role="status">
        {/* 案内は見出しと「キャンセル」の1行だけ。部品の上に重なってよい（つまみで動かせる）。浮きパネルを開いている間も、その上に出す。 */}
        <FloatingPanel
          open
          onClose={onEnd}
          title={t("usageGuide.title")}
          closeLabel={t("usageGuide.end")}
          layer="guide"
          topRem={4.25}
          widthRem={11}
        />
      </div>
      {target && highlight?.element === target.element && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-(--z-usage-guide) rounded-sm outline-2 outline-offset-2 outline-accent-strong"
          style={{
            left: highlight.rect.left,
            top: highlight.rect.top,
            width: highlight.rect.width,
            height: highlight.rect.height,
          }}
        />
      )}
      <Popover
        open={target !== null}
        // 説明の外へのフォーカスでも、説明だけを閉じる。
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
      >
        <PopoverAnchor virtualRef={anchor} />
        <PopoverContent
          {...{ [USAGE_GUIDE_ATTRIBUTE]: "" }}
          side="bottom"
          layer="guide"
          className="flex max-w-72 flex-col gap-1"
          aria-label={t("usageGuide.popover")}
        >
          <div className="flex items-start justify-between gap-2">
            <p className="m-0 font-bold">{target?.name ?? t("usageGuide.unnamed")}</p>
            <CloseButton
              usage={null}
              className="flex-none"
              aria-label={t("usageGuide.close")}
              // 説明だけを閉じ、部品を選ぶ続きへ戻る。
              onClick={() => setTarget(null)}
            />
          </div>
          <p className={cn(textVariants({ variant: target?.usage ? "body" : "hint" }), "m-0")}>
            {target?.usage ? <GuideText text={target.usage} /> : t("usageGuide.noUsage")}
          </p>
          {target?.opens && (
            <Button
              usage={null}
              className="self-start"
              // 中を展開して説明だけを閉じ、中の部品を選ぶ続きへ戻る。開いた先は、終えたあとも開いたまま残る。
              onClick={() => {
                pressThrough(target.element, passing);
                setTarget(null);
              }}
            >
              {t("usageGuide.openInside")}
            </Button>
          )}
        </PopoverContent>
      </Popover>
    </>
  );
}
