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
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { candidateName } from "@/features/route/routeTabLabel";
import { translate } from "@/i18n/config";
import { serveClientConfig, serveCostAxisCatalog } from "@/testing/backendServer";
import { makeRouteSegment } from "@/testing/routeFixtures";
import { FAST, SLOW, generationOf, renderOutcome, resultsOf, route } from "@/testing/routeOutcome";

beforeEach(() => {
  serveClientConfig();
  serveCostAxisCatalog();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const LIST = translate("route.outcome.list");
const burden = (amount: string) => translate.markup("route.outcome.burden", { amount: () => amount });
type Mark = "lightest" | "fastest" | "burden" | "nearest" | "shortest";
const meaning = (mark: Mark) => translate(`route.outcome.mark.meaning.${mark}`);
const legend = (mark: Mark) => translate(`route.outcome.mark.legend.${mark}`);
const nameOf = (number: number) => candidateName(number - 1);

function listTexts(): string[] {
  const list = screen.getByRole("list", { name: LIST });
  return Array.from(list.children).map((child) =>
    child.getAttribute("aria-hidden") === "true" ? "―" : (child.textContent ?? ""),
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

function cards(): HTMLElement[] {
  return screen.getAllByRole("button").filter((button) => button.hasAttribute("aria-pressed"));
}

/** カードごとに、上の縁の印の意味を並べる。 */
function marksOnCards(): string[][] {
  return cards().map((card) =>
    within(card)
      .queryAllByRole("img")
      .map((img) => img.getAttribute("aria-label") ?? ""),
  );
}

/** カードごとに、今の並べ方で強めた値を並べる。 */
function sortedValues(): string[][] {
  return cards().map((card) =>
    Array.from(card.querySelectorAll('[data-state="sorted"]'), (value) => value.textContent ?? ""),
  );
}

describe("候補の一覧", () => {
  it("backendが付けた印だけを候補に載せ、同じ印を凡例に並べ、最速の1本も前へ動かさない", () => {
    const generated = [
      { ...SLOW, is_lightest: true, is_closest: true },
      { ...FAST, is_fastest: true, is_least_burden: true },
    ];
    renderOutcome({ results: resultsOf({ generated }) });
    expect(marksOnCards()).toEqual([
      [meaning("lightest"), meaning("nearest")],
      [meaning("fastest"), meaning("burden")],
    ]);
    expect(within(cards()[0]).getByRole("img", { name: meaning("lightest") })).toHaveAttribute(
      "title",
      meaning("lightest"),
    );
    for (const mark of ["lightest", "fastest", "burden", "nearest"] as const)
      expect(screen.getByText(legend(mark))).toBeVisible();
    expect(screen.queryByText(legend("shortest"))).not.toBeInTheDocument();
  });

  it("生成した候補が1本だけなら、比べる相手が無いので印も並べ方のボタンも出さず、並べ方の値も強めない", () => {
    renderOutcome({ results: resultsOf({ generated: [{ ...FAST, is_fastest: true }] }) });
    expect(marksOnCards()).toEqual([[]]);
    expect(sortedValues()).toEqual([[]]);
    expect(screen.queryByRole("button", { name: translate("route.outcome.sort.label") })).not.toBeInTheDocument();
  });

  it.each([
    ["duration", [["30分"], ["42分"]], `${nameOf(1)} 30分 10.0km ${burden("+5分")}`],
    ["burden", [["+0分"], ["+5分"]], `${nameOf(2)} 42分 20.0km ${burden("+0分")}`],
    ["distance", [["10.0km"], ["20.0km"]], `${nameOf(1)} 30分 10.0km ${burden("+5分")}`],
  ] as const)("並べ方が%sなら、所要時間・距離・負荷のうちその値を強める", (sort, sorted, first) => {
    renderOutcome({ results: resultsOf({ generated: [FAST, SLOW], sort }) });
    expect(sortedValues()).toEqual(sorted);
    expect(listTexts()[0]).toBe(first);
  });

  it.each([
    [true, [["4.0分/km"], ["4.7分/km"]]],
    [false, [["計 40分"], ["計 70分"]]],
  ] as const)(
    "おすすめ順の間は、おすすめの順を決めた値を強め、1kmあたりで比べた順ならボタンに単位を添える（1kmあたり: %s）",
    (perKm, sorted) => {
      // 応答の並びの値（費用 2400秒・10km と 4200秒・15km の1kmあたりか合計）
      const orderOf = (cost: number, km: number) => ({ per_km: perKm, seconds: perKm ? cost / km : cost });
      const generated = [
        route("a", { distance_km: 10, estimated_duration_seconds: 1800, order: orderOf(2400, 10) }),
        route("b", { distance_km: 15, estimated_duration_seconds: 2520, order: orderOf(4200, 15) }),
      ];
      renderOutcome({ results: resultsOf({ generated }) });
      expect(sortedValues()).toEqual(sorted);
      const button = screen.getByRole("button", { name: translate("route.outcome.sort.label") });
      expect(button.textContent?.includes(translate("route.outcome.sort.figure.unit"))).toBe(perKm);
    },
  );

  it("避けるにした道を通す候補だけに（編集で作ったルートにも）、避ける側の段で通した長さの合計を出し、好む段で通した道は数えない", () => {
    const stretch = (level: "avoid" | "slight_avoid" | "prefer", distance_km: number, seconds: number) => ({
      row_key: `surface.${level}`,
      level,
      distance_km,
      seconds,
    });
    const segments = [
      makeRouteSegment({ avoidance_stretches: [stretch("avoid", 0.8, 240), stretch("prefer", 2, -120)] }),
      makeRouteSegment({ avoidance_stretches: [stretch("slight_avoid", 0.4, 60)] }),
    ];
    const edits = [{ route: route("edited-1", { segments }), originId: "slow" }];
    renderOutcome({ results: resultsOf({ generated: [{ ...FAST, segments }, SLOW], edits }) });
    const avoided = translate("route.outcome.avoidedRoad", { km: "1.2km" });
    expect(within(cards()[0]).getByRole("img", { name: avoided })).toBeVisible();
    expect(within(cards()[1]).queryAllByRole("img")).toEqual([]);
    expect(within(cards()[2]).getByRole("img", { name: avoided })).toBeVisible();
  });

  it("並べ方のボタンには今の並べ方を書き、開いた一覧で選んだ並べ方を結果へ渡す。周回の距離は目標に近い順と呼ぶ", async () => {
    const results = resultsOf({ generated: [FAST, SLOW], distanceGoalKm: 20 });
    renderOutcome({ results });
    const button = screen.getByRole("button", { name: translate("route.outcome.sort.label") });
    expect(button).toHaveTextContent(
      translate("route.outcome.sort.current", { order: translate("route.outcome.sort.recommended") }),
    );

    await userEvent.click(button);
    await userEvent.click(screen.getByRole("radio", { name: translate("route.outcome.sort.distance.nearest") }));

    expect(results.setSort).toHaveBeenCalledWith("distance");
  });

  it.each(["recommended", "duration"] as const)(
    "編集で作ったルートは、生成した候補との間に線を引いて後ろに置き、名前で見分け、並べ方（%s）に関わらず元のルートとの差だけを出す",
    (sort) => {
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
      renderOutcome({ results: resultsOf({ generated: [FAST, SLOW], edits, sort }) });
      expect(listTexts().slice(2)).toEqual([
        "―",
        `${nameOf(1)}-1 −3分 +2.0km ${translate("route.figures.burden")}−5分`,
        `${nameOf(1)}-2 ±0分 −0.5km ${translate("route.figures.burden")}±0分`,
      ]);
      expect(sortedValues().slice(2)).toEqual([[], []]);
    },
  );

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
