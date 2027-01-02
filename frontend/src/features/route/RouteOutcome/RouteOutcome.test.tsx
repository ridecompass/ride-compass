/**
 * `features/route/RouteOutcome/RouteOutcome.tsx`——「ルートの候補」の中身のうち、候補が無い間の案内と、候補の上の知らせと、候補の一覧。
 *
 * ここで見ないもの: 選んだ候補の中身（元との違い・道のりのグラフ・内訳・区間の詳しく・編集面） → `RouteOutcome.selected.test.tsx`。
 * 一覧の並び・群・名前の決め方 → `features/route/routeTabLabel.ts`。
 * 結果の状態の移り変わり → `features/route/useRouteResults.ts`。値を子・文へそのまま渡すだけの所
 * （内訳・事実等）は1行の委譲なので見ない。候補1本へのほかの操作（編集・GPX）
 * → `features/route/RouteCandidateActions/RouteCandidateActions.tsx`（置き場は見出しの行の`RouteOutcomeHeaderActions.tsx`）。
 *
 * 差し替えたもの: 画面の設定と費用の軸の一覧の応答（網の層）。結果の状態は値で組む（`testing/routeOutcome.tsx`）。
 */
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { candidateName } from "@/features/route/routeTabLabel";
import { translate } from "@/i18n/config";
import { serveClientConfig, serveCostAxisCatalog } from "@/testing/backendServer";
import { FAST, SLOW, generationOf, renderOutcome, resultsOf, route } from "@/testing/routeOutcome";

beforeEach(() => {
  serveClientConfig();
  serveCostAxisCatalog();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const LIST = translate("route.outcome.list");
const nameOf = (number: number) => candidateName(number - 1);

function listTexts(): string[] {
  const list = screen.getByRole("list", { name: LIST });
  return Array.from(list.children).map((child) =>
    child.getAttribute("aria-hidden") === "true" ? "―" : (child.textContent ?? "").replace(/\s+/g, " "),
  );
}

it.each([
  ["候補が無い", []],
  ["候補が並ぶ", [FAST, SLOW]],
])("生成中は、%s間も進み方を出す", (_, generated) => {
  renderOutcome({
    generation: generationOf({ running: true, progressLabel: "生成中...(3秒経過)" }),
    results: resultsOf({ generated }),
  });
  expect(screen.getByText("生成中...(3秒経過)")).toBeInTheDocument();
});

describe("候補が無い間", () => {
  it("案内が無ければ、一覧の代わりに生成の案内を出す", () => {
    renderOutcome();
    expect(screen.getByRole("paragraph")).not.toBeEmptyDOMElement();
  });
});

describe("候補の上の知らせ", () => {
  it.each([true, false])("目的地の補正を、その間だけ知らせる（当たる: %s）", (on) => {
    renderOutcome({
      results: resultsOf({ generated: [FAST] }),
      generation: generationOf({ destinationCorrected: on }),
    });
    expect(screen.queryAllByRole("status")).toHaveLength(on ? 1 : 0);
  });

  it("条件のとおりには出せなかった知らせを、そのままの文で出す", () => {
    renderOutcome({
      results: resultsOf({ generated: [FAST] }),
      generation: generationOf({ notices: ["指定した距離では着けません。"] }),
    });
    expect(screen.getByRole("status")).toHaveTextContent("指定した距離では着けません。");
  });

  it.each([
    ["2026-11-16T15:00", true],
    [null, false],
  ])("前に出た予報の風で作った候補が並ぶ間だけ、その風に替わる時刻を知らせる（%s）", (from, shown) => {
    renderOutcome({ results: resultsOf({ generated: [FAST, { ...SLOW, wind_previous_run_from: from }] }) });
    expect(screen.queryAllByRole("status")).toHaveLength(shown ? 1 : 0);
  });

  it("編集で作った経路と同じ道だったので選んだ候補は、一覧の名前で知らせ、そのカードを一覧の横の見える範囲へ送る", () => {
    // 一覧は幅300pxで、選んだ2枚目のカードは右へ100pxはみ出している。
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute("aria-label") === LIST) return new DOMRect(0, 0, 300, 44);
      if (this.getAttribute("aria-pressed") === "true") return new DOMRect(322, 0, 78, 44);
      return new DOMRect(0, 0, 0, 0);
    });
    renderOutcome({ results: resultsOf({ generated: [FAST, SLOW], selectedRouteId: "slow", reusedRouteId: "slow" }) });

    expect(screen.getByText(translate("route.outcome.reused", { name: nameOf(2) }))).toBeInTheDocument();
    expect(screen.getByRole("list", { name: LIST }).scrollLeft).toBe(100);
  });
});

describe("候補の一覧", () => {
  it("カードには名前と所要時間と距離と、backendが付けた「おすすめ」「最速」の札だけを出し、最速の1本も前へ動かさない", () => {
    const generated = [
      { ...SLOW, is_lightest: true, is_closest: true },
      { ...FAST, is_fastest: true, is_least_burden: true },
    ];
    renderOutcome({ results: resultsOf({ generated }) });
    expect(listTexts()).toEqual([
      `${nameOf(1)} ${translate("route.outcome.tag.recommended")} 42分 20.0km`,
      `${nameOf(2)} ${translate("route.outcome.tag.fastest")} 30分 10.0km`,
    ]);
  });

  it("生成した候補が1本だけなら、比べる相手が無いので札を出さない", () => {
    renderOutcome({ results: resultsOf({ generated: [{ ...FAST, is_lightest: true, is_fastest: true }] }) });
    expect(listTexts()).toEqual([`${nameOf(1)} 30分 10.0km`]);
  });

  it("編集で作ったルートは、生成した候補との間に線を引いて後ろに置き、名前で見分け、元のルートとの差だけを出す", () => {
    // 元（1本目）から作った1本と、その1本から作った1本。差はそれぞれの直接の元と比べる。
    const first = route("edited-1", {
      distance_km: 12,
      estimated_duration_seconds: 1620,
      order: { per_km: false, seconds: 9 },
    });
    const second = route("edited-2", { distance_km: 11.5, estimated_duration_seconds: 1620 });
    const edits = [
      { route: first, originId: "fast" },
      { route: second, originId: "edited-1" },
    ];
    renderOutcome({ results: resultsOf({ generated: [FAST, SLOW], edits }) });
    expect(listTexts().slice(2)).toEqual([
      "―",
      `${nameOf(1)}-1 −3分 +2.0km ${translate("route.figures.burden")}−5`,
      `${nameOf(1)}-2 ±0分 −0.5km ${translate("route.figures.burden")}±0`,
    ]);
  });

  it.each([
    ["slow", 2],
    [null, 1],
  ])("選んだ候補（%s。無ければ先頭）のカードが押された形になる", (selectedRouteId, number) => {
    renderOutcome({ results: resultsOf({ generated: [FAST, SLOW], selectedRouteId }) });
    expect(screen.getByRole("button", { name: new RegExp(`(^| )${nameOf(number)} `) })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});
