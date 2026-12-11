import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import Ruler, { type RulerFrame } from "./Ruler";

// ドラッグ・ホイール・吸着はEmbla（ライブラリ）が持つ。ここでは差し替えた代役で、
// 「Emblaが選んだコマを報告する」「外から変わった位置へEmblaを動かす」つなぎだけを見る。
const embla = vi.hoisted(() => {
  const listeners = new Map<string, () => void>();
  const api = {
    selected: 0,
    options: {} as { active?: boolean; align?: string; containScroll?: string | false },
    scrollTo: vi.fn(),
    selectedScrollSnap: () => api.selected,
    on: (event: string, handler: () => void) => listeners.set(event, handler),
    off: (event: string) => listeners.delete(event),
    /** Emblaが最寄りのコマを選び直したことにする。 */
    select(index: number) {
      api.selected = index;
      listeners.get("select")?.();
    },
  };
  return api;
});
vi.mock("embla-carousel-react", () => ({
  default: (options: typeof embla.options) => {
    embla.options = options;
    return [() => {}, embla];
  },
}));
vi.mock("embla-carousel-wheel-gestures", () => ({ WheelGesturesPlugin: () => ({}) }));

// 数字が目盛りの枠にどれだけ入っているかはレイアウトで決まり、テスト環境は計算しない。代役で交差の割合を知らせる。
const intersection = vi.hoisted(() => ({
  report: (() => {}) as (target: Element, ratio: number) => void,
}));
vi.stubGlobal(
  "IntersectionObserver",
  class {
    private readonly callback: (entries: { target: Element; intersectionRatio: number }[]) => void;
    constructor(callback: (entries: { target: Element; intersectionRatio: number }[]) => void) {
      this.callback = callback;
      intersection.report = (target, ratio) => this.callback([{ target, intersectionRatio: ratio }]);
    }
    observe() {}
    disconnect() {}
  },
);

const FRAMES: RulerFrame[] = [
  { label: "5km", tickPosition: 5, tickLabel: "5" },
  { label: "10km", tickPosition: 10, tickLabel: "10" },
  { label: "15km", tickPosition: 15, tickLabel: "15" },
];
const MAJOR_TICK_EVERY = 10;
const TICK_SPACING_PX = 10;

beforeEach(() => {
  embla.scrollTo.mockClear();
  embla.selected = 0;
});

function renderRuler(index: number, disabled?: boolean, badge?: React.ReactNode) {
  const onIndexChange = vi.fn();
  const view = render(
    <Ruler
      frames={FRAMES}
      index={index}
      onIndexChange={onIndexChange}
      ariaLabel="距離"
      usage={null}
      disabled={disabled}
      badge={badge}
      majorTickEvery={MAJOR_TICK_EVERY}
      tickSpacingPx={TICK_SPACING_PX}
    />,
  );
  return { onIndexChange, ...view };
}

function ruler() {
  return screen.getByRole("slider", { name: "距離" });
}

describe("Ruler 表示", () => {
  it("読み上げには選んだコマの文とコマの数を渡す", () => {
    renderRuler(1);
    expect(ruler()).toHaveAttribute("aria-valuetext", "10km");
    expect(ruler()).toHaveAttribute("aria-valuemax", "2");
  });

  it("位置が長い線の周期の倍数のコマに長い線を、半ばの倍数に中の線を、ほかと位置の無いコマに短い線を置き、数字は長い線の下にだけ書く", () => {
    const frames: RulerFrame[] = [
      { label: "今", tickLabel: "今" },
      ...[3, 5, 10].map((p) => ({ label: `${p}`, tickPosition: p, tickLabel: `${p}` })),
    ];
    render(
      <Ruler
        frames={frames}
        index={0}
        onIndexChange={vi.fn()}
        ariaLabel="距離"
        usage={null}
        majorTickEvery={MAJOR_TICK_EVERY}
        tickSpacingPx={TICK_SPACING_PX}
      />,
    );
    const ticks = [...ruler().querySelectorAll("[data-ruler-frame]")].map((frame) => frame.getAttribute("data-tick"));
    expect(ticks).toEqual([null, null, "mid", "major"]);
    expect([...ruler().querySelectorAll("[data-ruler-tick-label]")].map((label) => label.textContent)).toEqual(["10"]);
  });

  it("数字を、呼ぶ側が渡した間隔で並べたコマの長い線の真下に置く", () => {
    render(
      <Ruler
        frames={FRAMES}
        index={0}
        onIndexChange={vi.fn()}
        ariaLabel="距離"
        usage={null}
        majorTickEvery={MAJOR_TICK_EVERY}
        tickSpacingPx={30}
      />,
    );
    // 「10」は2つ目のコマ（左端から30〜60px）の長い線の下で、その真ん中に置く。
    expect(screen.getByText("10").style.left).toBe("45px");
  });

  it("目盛りの枠の端にかかって切れる数字は隠し、枠に入れば出す", () => {
    renderRuler(0);
    const label = screen.getByText("10");
    act(() => intersection.report(label, 0.6));
    expect(label).toHaveAttribute("data-state", "clipped");
    act(() => intersection.report(label, 1));
    expect(label).toHaveAttribute("data-state", "inside");
  });

  it("選んだコマの文を針の上の札に出し、呼ぶ側が札を渡せばそれに替える", () => {
    const { unmount } = renderRuler(1);
    expect(screen.getByText("10km")).toBeInTheDocument();
    unmount();
    renderRuler(1, false, <button type="button">札</button>);
    expect(screen.queryByText("10km")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "札" })).toBeInTheDocument();
  });
});

describe("Ruler 操作", () => {
  it("矢印キーで1コマ、Home・Endで端へ動かす。他のキーでは何もしない", async () => {
    const { onIndexChange } = renderRuler(1);
    act(() => ruler().focus());
    for (const key of ["{ArrowRight}", "{ArrowLeft}", "{Home}", "{End}", "{Enter}"]) await userEvent.keyboard(key);
    expect(onIndexChange.mock.calls.map(([index]) => index)).toEqual([2, 0, 0, 2]);
  });

  it("端では、その向きのキーは報告しない", async () => {
    const { onIndexChange } = renderRuler(0);
    act(() => ruler().focus());
    await userEvent.keyboard("{ArrowLeft}{Home}");
    expect(onIndexChange).not.toHaveBeenCalled();
  });

  it("押せない間は、ドラッグを止め、フォーカスに入らず、キーでも動かない", async () => {
    const { onIndexChange } = renderRuler(1, true);
    expect(embla.options.active).toBe(false);
    expect(ruler()).toHaveAttribute("aria-disabled", "true");
    expect(ruler()).toHaveAttribute("tabindex", "-1");
    act(() => ruler().focus());
    await userEvent.keyboard("{ArrowRight}");
    expect(onIndexChange).not.toHaveBeenCalled();
  });
});

describe("Ruler Emblaとのつなぎ", () => {
  it("先頭の近くのコマも、針を真ん中に置いたまま1コマずつ合わせられるよう、Emblaに先頭の左の空きを詰めさせない", () => {
    renderRuler(0);
    expect(embla.options).toMatchObject({ align: "center", containScroll: false });
  });

  it("出した時は、選んでいるコマへすぐに合わせる", () => {
    renderRuler(1);
    expect(embla.scrollTo).toHaveBeenCalledWith(1, true);
  });

  it("Emblaが別のコマを選んだら親へ知らせ、同じコマのままなら知らせない", () => {
    const { onIndexChange } = renderRuler(0);
    act(() => embla.select(0));
    expect(onIndexChange).not.toHaveBeenCalled();
    act(() => embla.select(2));
    expect(onIndexChange).toHaveBeenCalledWith(2);
  });

  it("外から位置が変わったときだけEmblaを動かす（自分が知らせた位置へは動かし直さない）", () => {
    const { rerender, onIndexChange } = renderRuler(0);
    embla.scrollTo.mockClear();
    act(() => embla.select(2));
    const props = {
      frames: FRAMES,
      onIndexChange,
      ariaLabel: "距離",
      usage: null,
      majorTickEvery: MAJOR_TICK_EVERY,
      tickSpacingPx: TICK_SPACING_PX,
    };
    rerender(<Ruler {...props} index={2} />);
    expect(embla.scrollTo).not.toHaveBeenCalled();
    rerender(<Ruler {...props} index={0} />);
    expect(embla.scrollTo).toHaveBeenCalledWith(0, false);
  });
});
