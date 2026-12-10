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
const BEST = translate("route.outcome.best");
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
  it.each([true, false])("条件のずれ・目的地の補正を、それぞれの間だけ知らせる（当たる: %s）", (on) => {
    renderOutcome({
      results: resultsOf({ generated: [FAST] }),
      generation: generationOf({ conditionsDirty: on, destinationCorrected: on }),
    });
    for (const text of [
      translate("route.generation.conditionsDirty"),
      translate("route.outcome.destinationCorrected"),
    ]) {
      expect(screen.queryByText(text) !== null).toBe(on);
    }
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
    const notice = translate("common.previousRun.of", {
      from: "11/16 15:00",
      what: translate("common.previousRun.wind"),
    });
    expect(screen.queryByText(notice) !== null).toBe(shown);
  });

  it("乗り換えで作った経路と同じ道だったので選んだ候補は、一覧の名前で知らせ、そのカードを一覧の横の見える範囲へ送る", () => {
    // 一覧は幅300pxで、選んだ2枚目のカードは右へ100pxはみ出している。
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.tagName === "UL") return new DOMRect(0, 0, 300, 44);
      if (this.getAttribute("aria-pressed") === "true") return new DOMRect(322, 0, 78, 44);
      return new DOMRect(0, 0, 0, 0);
    });
    renderOutcome({ results: resultsOf({ generated: [FAST, SLOW], selectedRouteId: "slow", reusedRouteId: "slow" }) });

    expect(screen.getByText(translate("route.outcome.reused", { name: nameOf(2) }))).toBeInTheDocument();
    expect(screen.getByRole("list", { name: LIST }).scrollLeft).toBe(100);
  });
});

describe("候補の一覧", () => {
  it("最速の印の無い生成は最速を分けず、名前・所要時間・距離・負荷で並べ、いちばん小さい値は読み上げにも添え、区切りの線も群の印も出さない", () => {
    renderOutcome({ results: resultsOf({ generated: [FAST, SLOW] }) });
    expect(listTexts()).toEqual([
      `${nameOf(1)} 30分${BEST} 10.0km${BEST}・${burden("+5分")}`,
      `${nameOf(2)} 42分 20.0km・${burden(`+0分${BEST}`)}`,
    ]);
    expect(within(screen.getByRole("list", { name: LIST })).queryByRole("img")).not.toBeInTheDocument();
  });

  it("最速・生成した候補・合成がそろうと、その順に並べて群の間に線を引き、最速と合成は名前の列の印に意味を持ち、どのカードも自分の所要時間を出す", () => {
    const edit: EditedRoute = {
      route: route("spliced-1", { distance_km: 12, estimated_duration_seconds: 1620 }),
      originId: "fast",
      number: 1,
    };
    renderOutcome({ results: resultsOf({ generated: [SLOW, { ...FAST, is_fastest: true }], edits: [edit] }) });
    expect(listTexts().map((text) => text.split(" ").slice(0, 2).join(" "))).toEqual([
      `${translate("route.tabLabel.fastest")} 30分`,
      "―",
      `${nameOf(1)} 42分`,
      "―",
      `${translate("route.tabLabel.spliced", { number: "1" })} 27分${BEST}`,
    ]);
    const [fastest, , spliced] = screen.getAllByRole("button").filter((button) => button.hasAttribute("aria-pressed"));
    for (const [card, group] of [
      [fastest, "fastest"],
      [spliced, "spliced"],
    ] as const) {
      const meaning = translate(`route.outcome.group.${group}`);
      expect(within(card).getByRole("img", { name: meaning })).toHaveAttribute("title", meaning);
    }
  });

  it.each([
    ["1本だけなら比べる相手が無く、どれも強めない", [FAST], [[]]],
    ["所要時間・距離・負荷の列ごとに、いちばん小さい値を強める", [FAST, SLOW], [["30分", "10.0km"], ["+0分"]]],
    [
      "出した文字で同じに見える値は全部を強め、所要時間の無い候補は所要時間で比べない",
      [
        route("a", { distance_km: 10.04, estimated_duration_seconds: null }),
        route("b", { distance_km: 10.01, estimated_duration_seconds: 2520 }),
      ],
      [
        ["10.0km", "+0分"],
        ["42分", "10.0km", "+0分"],
      ],
    ],
  ])("%s", (_, generated, expected) => {
    renderOutcome({ results: resultsOf({ generated }) });
    const cards = screen.getAllByRole("button").filter((button) => button.hasAttribute("aria-pressed"));
    expect(
      cards.map((card) =>
        Array.from(card.querySelectorAll('[data-state="best"]'), (value) => value.firstChild?.textContent),
      ),
    ).toEqual(expected);
  });

  it.each([
    ["slow", 2],
    [null, 1],
  ])(
    "選んだ候補（%s。無ければ先頭）のカードが押された形になり、一覧の下の走るを押すとその候補で走る",
    async (selectedRouteId, number) => {
      const onRide = vi.fn();
      renderOutcome({ results: resultsOf({ generated: [FAST, SLOW], selectedRouteId }), onRide });
      const ride = translate("route.candidate.ride");
      expect(screen.getByRole("button", { name: new RegExp(`^${nameOf(number)} `) })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await userEvent.click(screen.getByRole("button", { name: ride }));
      expect(onRide).toHaveBeenCalledWith(number === 2 ? "slow" : "fast");
    },
  );

  it("詳細を開く受け口があれば（スマホ）、一覧の下の「区間ごとの負荷」の入口で開く", async () => {
    const onOpenDetail = vi.fn();
    renderOutcome({ results: resultsOf({ generated: [FAST, SLOW] }), onOpenDetail });
    await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${translate("route.difficulty.chart")}`) }));
    expect(onOpenDetail).toHaveBeenCalledOnce();
  });

  it("走る受け口が無ければ（走っている間）、選んだ候補にも走るを出さない", () => {
    renderOutcome({ results: resultsOf({ generated: [FAST, SLOW] }) });
    expect(screen.queryByRole("button", { name: translate("route.candidate.ride") })).not.toBeInTheDocument();
  });
});
