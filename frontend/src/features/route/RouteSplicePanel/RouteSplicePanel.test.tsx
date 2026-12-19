/**
 * `RouteSplicePanel/RouteSplicePanel.tsx`——区間の入れ替えの PC の面と、スマホの画面が使う上の帯・決める段・詳しい比べ。
 *
 * 見るもの: 上の帯（やめる・1つ前に戻す・すべて元に戻す・回数）と決める段（入れ替えの段・評価する・この形で決める）の出し方・押せる条件・上がる操作、区間を
 * 持たない候補の書き方、結果の1行（評価のあとだけ）、指標（距離・所要・負荷）の元・編集後・差の書き方と、編集後と差に付ける良し悪しの印、負荷が動いた軸の棒（出す境界・読み上げの並び・左右・長さ）と下に書く大きい軸、状態ごとの案内、
 * 既にある候補と同じ道であることの知らせとその候補への切り替え、合成の失敗。
 *
 * ここで見ないもの: どの区間を入れ替えるか → `features/route/useSpliceSession.test.ts`、評価と決定の評価 →
 * `features/route/useSpliceSession.preview.test.ts`・`features/route/useSpliceSession.apply.test.ts`。
 * 差の表記（符号・桁）と、どの差にどの印を付けるか → `features/route/routeEditDiff.test.ts`。所要の表記 → `lib/duration.test.ts`。
 * 良し悪しの印から付く色（クラスで付ける見た目）。受け取った値や書いた文をそのまま出すもの（棒の軸の色・読み上げにだけ置く使い方）。
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import { translate } from "@/i18n/config";
import { makeRouteCandidate } from "@/testing/routeFixtures";
import type { RouteCandidate } from "@/types/route";

import { serveCostAxisCatalog } from "@/testing/backendServer";

import RouteSplicePanel, { MobileSpliceSheet } from "./RouteSplicePanel";

type Props = ComponentProps<typeof RouteSplicePanel>;

const CATALOG = {
  axes: [
    { axisId: "width", label: "道幅", iconId: "" },
    { axisId: "traffic", label: "交通", iconId: "" },
    { axisId: "slope", label: "勾配", iconId: "" },
    { axisId: "light", label: "街灯", iconId: "" },
  ],
  axisColors: { width: "red", traffic: "green", slope: "blue", light: "gray" },
  loaded: true,
  failed: false,
};

/** 軸ごとの負荷（秒）を持つ内訳。 */
const penalty = (axisSeconds: Record<string, number>, totalSeconds: number): RouteCandidate["penalty"] => ({
  axis_seconds: axisSeconds,
  preferred_seconds: 0,
  avoided_seconds: 0,
  ride_band_seconds: 0,
  turn_penalty_seconds: 0,
  total_seconds: totalSeconds,
  burden_seconds: totalSeconds,
});

// 負荷は道幅10分・交通5分・勾配3分の計18分。
const DISPLAYED = makeRouteCandidate({
  id: "base",
  edge_ids: ["e1", "e2", "e3"],
  distance_km: 12.3,
  estimated_duration_seconds: 1800,
  penalty: penalty({ width: 600, traffic: 300, slope: 180 }, 1080),
});

function panelProps(props: Partial<Props> = {}): Props {
  return {
    displayed: DISPLAYED,
    appliedCount: 0,
    hasAlternatives: true,
    focusedIndex: null,
    swapCount: 0,
    onFocus: vi.fn(),
    onSwap: vi.fn(),
    preview: null,
    sameRouteId: null,
    nameOf: (routeId) => ({ base: "候補1", same: "候補2" })[routeId] ?? "",
    previewing: false,
    applying: false,
    error: null,
    catalog: CATALOG,
    onUndo: vi.fn(),
    onReset: vi.fn(),
    onPreview: vi.fn(),
    onApply: vi.fn(),
    onCancel: vi.fn(),
    ...props,
  };
}

/** PC の面を描き、操作を受ける関数を返す。 */
function renderPanel(props: Partial<Props> = {}) {
  const all = panelProps(props);
  render(<RouteSplicePanel {...all} />);
  return all;
}

const FIGURES = ["distance", "duration", "burden"] as const;
const figureName = (figure: (typeof FIGURES)[number]) => translate(`route.figures.${figure}`);

/** 指標1つの、元・矢印・編集後・差のセル。 */
function metric(figure: (typeof FIGURES)[number]) {
  const term = screen.getByText(figureName(figure), { selector: "dt" });
  const base = term.nextElementSibling as HTMLElement;
  const arrow = base.nextElementSibling as HTMLElement;
  const after = arrow.nextElementSibling as HTMLElement;
  const delta = after.nextElementSibling as HTMLElement;
  return { base, arrow, after, delta };
}

/** 良し悪しの印（表示する差が増えたら悪い・減ったら良い）。 */
function verdict(cell: HTMLElement) {
  if (cell.dataset.worse === "true") return "悪い";
  if (cell.dataset.better === "true") return "良い";
  return "なし";
}

const [UNDO, RESET, PREVIEW, APPLY] = (["undo", "reset", "preview", "apply"] as const).map((id) =>
  translate(`route.splice.${id}`),
);
const ACTIONS = [UNDO, RESET, PREVIEW, APPLY];
const CANCEL = translate("route.splice.cancel");

/** 案内の行が出しているもの（上の帯の押し方・結果の1行・棒の下の順）。 */
const hintStates = () => [...document.querySelectorAll("p[data-state]")].map((p) => p.getAttribute("data-state"));

describe("RouteSplicePanel 見出しと操作", () => {
  it("見出し「区間の入れ替え」の面を出し、やめる操作を押すと上げる", async () => {
    const { onCancel } = renderPanel();

    const panel = screen.getByRole("region", { name: translate("route.splice.heading") });
    await userEvent.click(within(panel).getByRole("button", { name: CANCEL }));

    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("入れ替える前は回数を出さず、戻す操作・評価・決定を押せない", () => {
    renderPanel({ appliedCount: 0 });

    expect(screen.queryByText(translate("route.splice.applied", { count: "0" }))).not.toBeInTheDocument();
    for (const name of ACTIONS) expect(screen.getByRole("button", { name })).toBeDisabled();
  });

  it("入れ替えた回数を出し、1つ戻す・すべて元に戻す・評価・決定を押すとそれぞれ上げる", async () => {
    const { onUndo, onReset, onPreview, onApply } = renderPanel({ appliedCount: 2 });

    expect(screen.getByText(translate("route.splice.applied", { count: "2" }))).toBeInTheDocument();
    for (const name of ACTIONS) await userEvent.click(screen.getByRole("button", { name }));

    for (const handler of [onUndo, onReset, onPreview, onApply]) expect(handler).toHaveBeenCalledOnce();
  });

  it("区間を持たない候補では、評価と決定と指標を出さずに区間を出せないことを書き、やめる操作は残す", () => {
    renderPanel({ displayed: { ...DISPLAYED, edge_ids: [] } });
    for (const name of [PREVIEW, APPLY]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(hintStates()).toEqual(["unavailable"]);
    expect(screen.queryByText(figureName("distance"), { selector: "dt" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: CANCEL })).toBeInTheDocument();
  });
});

describe("RouteSplicePanel 入れ替えの段", () => {
  const [SWAP, PREVIOUS, NEXT] = (["swap", "previousSwap", "nextSwap"] as const).map((id) =>
    translate(`route.splice.${id}`),
  );

  it("「この道に入れ替える」を押すと入れ替えを上げ、両脇の送りは選びを隣の入れ替え先へ移す。今の位置を読み上げに出す", async () => {
    const { onSwap, onFocus } = renderPanel({ focusedIndex: 1, swapCount: 3 });

    expect(
      screen.getByText(translate("route.splice.swapPositionLabel", { index: "2", count: "3" })),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: SWAP }));
    await userEvent.click(screen.getByRole("button", { name: PREVIOUS }));
    await userEvent.click(screen.getByRole("button", { name: NEXT }));

    expect(onSwap).toHaveBeenCalledOnce();
    expect(vi.mocked(onFocus).mock.calls).toEqual([[0], [2]]);
  });

  it.each([
    ["先頭では前へ送れない", 0, PREVIOUS],
    ["末尾では次へ送れない", 2, NEXT],
  ])("%s", (_case, focusedIndex, disabled) => {
    renderPanel({ focusedIndex, swapCount: 3 });

    for (const name of [PREVIOUS, NEXT])
      expect(screen.getByRole("button", { name })).toHaveProperty("disabled", name === disabled);
  });

  it.each([
    ["入れ替え先が1つなら、送りを出さない", 1, [SWAP]],
    ["入れ替え先が無ければ、入れ替えの段を出さない", 0, []],
  ])("%s", (_case, swapCount, shown) => {
    renderPanel({ focusedIndex: swapCount > 0 ? 0 : null, swapCount });

    for (const name of [SWAP, PREVIOUS, NEXT])
      expect(screen.queryByRole("button", { name }) !== null).toBe(shown.includes(name));
  });
});

describe("RouteSplicePanel 指標", () => {
  it("評価を見る前は元の距離・所要・負荷だけを出し、矢印と編集後と差は出さない", () => {
    renderPanel({ appliedCount: 1 });

    expect(FIGURES.map((figure) => metric(figure).base.textContent)).toEqual(["12.3km", "30分", "18分"]);
    for (const figure of FIGURES) {
      const { arrow, after, delta } = metric(figure);
      expect([arrow.textContent, after.textContent, delta.textContent]).toEqual(["", "", ""]);
    }
  });

  it("評価を見たら元→編集後と差を出し、編集後と差に差の増減の印を付ける", () => {
    const preview = makeRouteCandidate({
      edge_ids: ["e1", "e4", "e3"],
      distance_km: 13,
      estimated_duration_seconds: 1500,
      penalty: penalty({ width: 600, traffic: 300, slope: 200 }, 1100),
    });
    renderPanel({ appliedCount: 1, preview });

    const rows = FIGURES.map((figure) => {
      const { arrow, after, delta } = metric(figure);
      return [figure, arrow.textContent, after.textContent, delta.textContent];
    });
    expect(rows).toEqual([
      ["distance", "→", "13.0km", "+0.7"],
      ["duration", "→", "25分", "−5"],
      ["burden", "→", "18分", "±0"],
    ]);
    const { after, delta } = metric("distance");
    expect([verdict(after), verdict(delta)]).toEqual(["悪い", "悪い"]);
  });

  it("元の値が無い指標は「—」を出し、差を出さない", () => {
    const preview = makeRouteCandidate({
      edge_ids: ["e1", "e4", "e3"],
      distance_km: 13,
      estimated_duration_seconds: 1500,
      penalty: penalty({ width: 600 }, 600),
    });
    renderPanel({
      displayed: { ...DISPLAYED, estimated_duration_seconds: null },
      appliedCount: 1,
      preview,
    });

    const { base, after, delta } = metric("duration");
    expect([base.textContent, after.textContent, delta.textContent]).toEqual(["—", "25分", ""]);
  });
});

describe("RouteSplicePanel 軸別の差", () => {
  /** 負荷の差: 道幅−2分・交通+0.05分（0.1分未満）・勾配+3分・街灯+0.1分（ちょうど0.1分。元に無い軸は0から）。 */
  const MOVED = makeRouteCandidate({
    edge_ids: ["e1", "e4", "e3"],
    distance_km: 12.3,
    penalty: penalty({ width: 480, traffic: 303, slope: 360, light: 6 }, 1149),
  });

  it("負荷が0.1分以上動いた軸を大きい順に棒の読み上げへ並べ、大きい2つを下に書く", () => {
    renderPanel({ appliedCount: 1, preview: MOVED });

    expect(
      screen.getByRole("img", {
        name: ["勾配 +3.0分", "道幅 −2.0分", "街灯 +0.1分"].join(translate("route.splice.deltaSeparator")),
      }),
    ).toBeInTheDocument();
    expect(hintStates()).toEqual(["choosing", "deltas"]);
    expect(screen.getByText("勾配 +3.0分")).toBeInTheDocument();
    expect(screen.getByText("道幅 −2.0分")).toBeInTheDocument();
    expect(screen.queryByText("街灯 +0.1分")).not.toBeInTheDocument();
  });

  it("棒は中央を0に、減った軸を左・増えた軸を右へ、いちばん大きい差を片側いっぱいとする長さで描く", () => {
    renderPanel({ appliedCount: 1, preview: MOVED });

    const bar = screen.getByRole("img");
    const widths = (side: Element) => [...side.children].map((piece) => (piece as HTMLElement).style.width);
    const [decreased, increased] = [bar.firstElementChild!, bar.lastElementChild!];
    expect(widths(decreased).map(parseFloat)).toEqual([expect.closeTo((2 / 3) * 50, 5)]);
    expect(widths(increased).map(parseFloat)).toEqual([50, expect.closeTo((0.1 / 3) * 50, 5)]);
  });
});

describe("RouteSplicePanel 案内", () => {
  it.each([
    ["入れ替え先があれば押し方を画面に書かず（読み上げにだけ置く）", true, []],
    ["入れ替え先が無ければその知らせを出す", false, ["no-alternatives"]],
  ] as const)("入れ替える前で%s", (_state, hasAlternatives, hints) => {
    renderPanel({ appliedCount: 0, hasAlternatives });

    expect(hintStates()).toEqual(hints);
  });

  it("スマホの板の結果の1行は、評価の前は出さず（板を2段に保つ）、評価のあとは入れ替えたあとの時間と距離と元との時間の差", () => {
    const preview = makeRouteCandidate({
      edge_ids: ["e1", "e4", "e3"],
      distance_km: 13,
      estimated_duration_seconds: 1500,
      penalty: penalty({ width: 600, traffic: 300, slope: 180 }, 1080),
    });
    const summary = () => document.querySelector("p[data-state=evaluated]")?.textContent;
    serveCostAxisCatalog();
    render(<MobileSpliceSheet {...panelProps({ appliedCount: 1 })} />);
    expect(summary()).toBeUndefined();
    cleanup();

    render(<MobileSpliceSheet {...panelProps({ appliedCount: 1, preview })} />);
    expect(summary()).toBe(
      translate("route.splice.summaryAfter", { figures: "25分 13.0km" }) +
        translate("route.splice.summaryDelta", { delta: "−5分" }),
    );
  });

  it("評価を見て負荷が0.1分以上動いた軸が無ければ、棒も「評価する」を押す案内も出さない", () => {
    const unmoved = makeRouteCandidate({
      edge_ids: ["e1", "e4", "e3"],
      penalty: penalty({ width: 603, traffic: 300, slope: 180 }, 1083),
    });
    renderPanel({ appliedCount: 1, preview: unmoved });

    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(hintStates()).toEqual(["choosing", "unchanged"]);
  });

  it.each([
    ["same", translate("route.splice.switchToSame", { name: "候補2" }), APPLY],
    [null, APPLY, translate("route.splice.switchToSame", { name: "候補2" })],
  ])(
    "評価した組み合わせと同じ道の候補（%s）があるときだけ、その名前で同じ道だと出し、決める操作をその候補への切り替えに替える",
    async (sameRouteId, apply, replaced) => {
      const { onApply } = renderPanel({ appliedCount: 1, sameRouteId });

      const note = screen.queryByText(translate("route.splice.sameRoute", { name: "候補2" }));
      expect(note !== null).toBe(sameRouteId !== null);
      expect(screen.queryByRole("button", { name: replaced })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: apply }));
      expect(onApply).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["合成した経路を評価できませんでした。", ["合成した経路を評価できませんでした。"]],
    [null, []],
  ])("合成に失敗した理由（%s）があるときだけ、知らせとして出す", (error, alerts) => {
    renderPanel({ appliedCount: 1, error });

    expect(screen.queryAllByRole("alert").map((alert) => alert.textContent)).toEqual(alerts);
  });
});
