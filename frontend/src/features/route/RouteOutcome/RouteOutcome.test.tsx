/**
 * `features/route/RouteOutcome/RouteOutcome.tsx`——「ルートの候補」の中身のうち、候補が無い間の案内と、候補の上の知らせと、候補の一覧。
 *
 * ここで見ないもの: 選んだ候補の中身（元との違い・道のりのグラフ・内訳・区間の詳しく・編集面） → `RouteOutcome.selected.test.tsx`。
 * 一覧の並び・群・名前の決め方 → `features/route/routeTabLabel.ts`。
 * 結果の状態の移り変わり → `features/route/useRouteResults.ts`。値を子・文へそのまま渡すだけの所
 * （内訳・事実等）は1行の委譲なので見ない。候補1本へのほかの操作（合成・GPX）
 * → `features/route/RouteCandidateActions/RouteCandidateActions.tsx`（置き場は見出しの行の`RouteOutcomeHeaderActions.tsx`）。
 *
 * 差し替えたもの: 画面の設定と費用の軸の一覧の応答（網の層）。結果の状態は値で組む（`testing/routeOutcome.tsx`）。
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EditedRoute } from "@/features/route/useRouteResults";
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
const burden = (amount: string) => translate.markup("route.outcome.burden", { amount: () => amount });
const meaning = (mark: "recommended" | "fastest" | "lightest" | "nearest" | "shortest") =>
  translate(`route.outcome.mark.meaning.${mark}`);
const nameOf = (number: number) => translate("route.tabLabel.generated", { number: String(number) });

function listTexts(): string[] {
  const list = screen.getByRole("list", { name: LIST });
  return Array.from(list.children).map((child) =>
    child.getAttribute("aria-hidden") === "true" ? "―" : (child.textContent ?? ""),
  );
}

describe("候補が無い間", () => {
  it("生成中は進み方を出す", () => {
    renderOutcome({ generation: generationOf({ running: true, progressLabel: "生成中...(3秒経過)" }) });
    expect(screen.getByText("生成中...(3秒経過)")).toBeInTheDocument();
  });

  it("案内が無ければ、一覧の代わりに生成の案内を出す", () => {
    renderOutcome();
    expect(screen.getByRole("paragraph")).not.toBeEmptyDOMElement();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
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

  it("作り直している間は、並んでいる候補の上に進み方を出す", () => {
    renderOutcome({
      generation: generationOf({ running: true, progressLabel: "生成中...(3秒経過)" }),
      results: resultsOf({ generated: [FAST, SLOW] }),
    });
    expect(screen.getByText("生成中...(3秒経過)")).toBeInTheDocument();
  });

  it.each([
    ["2026-11-16T15:00", true],
    [null, false],
  ])("前に出た予報の風で作った候補が並ぶ間だけ、その風に替わる時刻を知らせる（%s）", (from, shown) => {
    renderOutcome({ results: resultsOf({ generated: [FAST, { ...SLOW, wind_previous_run_from: from }] }) });
    expect(screen.queryAllByRole("status")).toHaveLength(shown ? 1 : 0);
  });

  it("乗り換えで作った経路と同じ道だったので選んだ候補は、一覧の名前で知らせ、そのカードを一覧の横の見える範囲へ送る", () => {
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
  it("生成した候補を届いた順（おすすめの順）のまま、名前と所要時間を並べ、区切りの線を出さない", () => {
    renderOutcome({ results: resultsOf({ generated: [FAST, SLOW] }) });
    expect(listTexts().map((text) => text.split(" ").slice(0, 2).join(" "))).toEqual([
      `${nameOf(1)} 30分`,
      `${nameOf(2)} 42分`,
    ]);
  });

  it("おすすめの1番・最速・負荷が最も少ない・距離が最も短い候補に印を付け、最速の1本も前へ動かさない", () => {
    renderOutcome({ results: resultsOf({ generated: [SLOW, { ...FAST, is_fastest: true }] }) });
    expect(marksOnCards()).toEqual([
      [meaning("recommended"), meaning("lightest")],
      [meaning("fastest"), meaning("shortest")],
    ]);
    expect(within(cards()[0]).getByRole("img", { name: meaning("recommended") })).toHaveAttribute(
      "title",
      meaning("recommended"),
    );
  });

  it.each([
    [
      "周回で距離の目標があれば、目標に最も近い候補に付ける",
      20,
      "nearest",
      [19.04, 20.96, 20.04],
      [false, false, true],
    ],
    [
      "目標が無ければ最も短い候補に付け、出した距離で同じに見える候補は全部に付ける",
      null,
      "shortest",
      [10.04, 10.01, 12],
      [true, true, false],
    ],
  ] as const)("距離の印: %s", (_, distanceGoalKm, mark, kms, expected) => {
    const generated = kms.map((km, index) => route(`r${index}`, { distance_km: km }));
    renderOutcome({ results: resultsOf({ generated, distanceGoalKm }) });
    expect(marksOnCards().map((marks) => marks.includes(meaning(mark)))).toEqual(expected);
  });

  it("生成した候補が1本だけなら、比べる相手が無いので印も並べ方のボタンも出さず、並べ方の値も強めない", () => {
    renderOutcome({ results: resultsOf({ generated: [{ ...FAST, is_fastest: true }] }) });
    expect(marksOnCards()).toEqual([[]]);
    expect(sortedValues()).toEqual([[]]);
    expect(screen.queryByRole("button", { name: translate("route.outcome.sort.label") })).not.toBeInTheDocument();
  });

  it.each([
    ["duration", [["30分"], ["42分"]], `${nameOf(1)} 30分 ${burden("+5分")}`],
    ["burden", [["+0分"], ["+5分"]], `${nameOf(2)} 42分 ${burden("+0分")}`],
    ["distance", [["10.0km"], ["20.0km"]], `${nameOf(1)} 30分 10.0km`],
  ] as const)("並べ方が%sなら、その値を強め、距離で並べる間は2行目に距離を出す", (sort, sorted, first) => {
    renderOutcome({ results: resultsOf({ generated: [FAST, SLOW], sort }) });
    expect(sortedValues()).toEqual(sorted);
    expect(listTexts()[0]).toBe(first);
  });

  it.each([
    ["loop", [["4.0分/km"], ["3.5分/km"]], true],
    ["destination", [["計 40分"], ["計 70分"]], false],
  ] as const)(
    "おすすめ順の間は、おすすめの順を決めた費用を強め、周回は1kmあたりで出してボタンに単位を添える（%s）",
    (kind, sorted, unit) => {
      const generated = [
        route("a", { kind, distance_km: 10, estimated_duration_seconds: 1800, cost_seconds: 2400 }),
        route("b", { kind, distance_km: 20, estimated_duration_seconds: 2520, cost_seconds: 4200 }),
      ];
      renderOutcome({ results: resultsOf({ generated }) });
      expect(sortedValues()).toEqual(sorted);
      const button = screen.getByRole("button", { name: translate("route.outcome.sort.label") });
      expect(button.textContent?.includes(translate("route.outcome.sort.figure.unit"))).toBe(unit);
    },
  );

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

  it("合成で作ったルートは、生成した候補との間に線を引いて後ろに置き、名前の前の印に意味を持ち、並べ替えの値を強めない", () => {
    const edit: EditedRoute = {
      route: route("spliced-1", { distance_km: 12, estimated_duration_seconds: 1620 }),
      originId: "fast",
      number: 1,
    };
    renderOutcome({ results: resultsOf({ generated: [FAST, SLOW], edits: [edit], sort: "duration" }) });
    expect(listTexts().map((text) => text.split(" ").slice(0, 2).join(" "))).toEqual([
      `${nameOf(1)} 30分`,
      `${nameOf(2)} 42分`,
      "―",
      `${translate("route.tabLabel.spliced", { number: "1" })} 27分`,
    ]);
    const spliced = translate("route.outcome.group.spliced");
    expect(within(cards()[2]).getByRole("img", { name: spliced })).toHaveAttribute("title", spliced);
    expect(sortedValues()).toEqual([["30分"], ["42分"], []]);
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
