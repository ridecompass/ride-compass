/**
 * `features/route/RouteOutcome/RouteOutcome.tsx`——「ルート結果」の中身のうち、候補が無い間の案内と、候補の上の知らせと、候補の一覧。
 *
 * ここで見ないもの: 選んだ候補の中身（元との違い・道のりのグラフ・内訳・区間の詳しく・編集面） → `RouteOutcome.selected.test.tsx`。
 * 一覧の並び・群・名前の決め方 → `features/route/routeTabLabel.ts`。
 * 結果の状態の移り変わり → `features/route/useRouteResults.ts`。値を子・文へそのまま渡すだけの所
 * （内訳・事実等）は1行の委譲なので見ない。候補1本へのほかの操作（合成・GPX）
 * → `features/route/RouteCandidateActions/RouteCandidateActions.tsx`（置き場は見出しの行の`RouteOutcomeHeaderActions.tsx`）。
 *
 * 差し替えたもの: 画面の設定と費用の軸の一覧の応答（網の層）。結果の状態は値で組む（`testing/routeOutcome.tsx`）。
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EditedRoute } from "@/features/route/useRouteResults";
import { translate } from "@/i18n/config";
import { costLensPaint } from "@/lib/mapDisplay/costLensPaint";
import { NO_DATA_LEGEND_BAND } from "@/lib/mapDisplay/mapColorLegend";
import { valueBands } from "@/lib/mapDisplay/valueScale";
import { serveClientConfig, serveCostAxisCatalog } from "@/testing/backendServer";
import { costAxisCatalog } from "@/testing/costAxes";
import { FAST, SLOW, generationOf, renderOutcome, resultsOf, route } from "@/testing/routeOutcome";

beforeEach(() => {
  serveClientConfig();
  serveCostAxisCatalog();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const LIST = translate("route.outcome.list");
const burden = (amount: string) => translate("route.outcome.burden", { amount });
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
    ["2026-11-16T15:00", "11/16 15:00から先の風は、前の予報の値です。"],
    [null, null],
  ])("前に出た予報の風で作った候補が並ぶ間だけ、その風に替わる時刻を知らせる（%s）", (from, notice) => {
    renderOutcome({ results: resultsOf({ generated: [FAST, { ...SLOW, wind_previous_run_from: from }] }) });
    expect(screen.queryByText(/前の予報の値です/)?.textContent ?? null).toBe(notice);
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
  it("最速の印の無い生成は最速を分けず、名前と所要時間だけで並べ、区切りの線も群の印も出さない", () => {
    renderOutcome({ results: resultsOf({ generated: [FAST, SLOW] }) });
    expect(listTexts()).toEqual([`${nameOf(1)} 30分`, `${nameOf(2)} 42分`]);
    expect(within(screen.getByRole("list", { name: LIST })).queryByRole("img")).not.toBeInTheDocument();
  });

  it("最速・生成した候補・合成がそろうと、その順に並べて群の間に線を引き、最速と合成は名前の列の印に意味を持ち、どのカードも自分の所要時間を出す", () => {
    const edit: EditedRoute = {
      route: route("spliced-1", { distance_km: 12, estimated_duration_seconds: 1620 }),
      originId: "fast",
      number: 1,
    };
    renderOutcome({ results: resultsOf({ generated: [SLOW, { ...FAST, is_fastest: true }], edits: [edit] }) });
    expect(listTexts()).toEqual([
      `${translate("route.tabLabel.fastest")} 30分`,
      "―",
      `${nameOf(1)} 42分`,
      "―",
      `${translate("route.tabLabel.spliced", { number: "1" })} 27分`,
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
    ["slow", 2],
    [null, 1],
  ])(
    "選んだ候補（%s。無ければ先頭）のカードが押された形になり、一覧の下にその候補の距離・難所の負担と走るを出し、押すとその候補で走る",
    async (selectedRouteId, number) => {
      const onRide = vi.fn();
      renderOutcome({ results: resultsOf({ generated: [FAST, SLOW], selectedRouteId }), onRide });
      const ride = translate("route.candidate.ride");
      expect(screen.getByRole("button", { name: new RegExp(`^${nameOf(number)} `) })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      const [distance, amount] = number === 2 ? ["20.0km", "+0分"] : ["10.0km", "+5分"];
      expect(screen.getByText(distance)).toBeInTheDocument();
      expect(screen.getByText(burden(amount))).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: ride }));
      expect(onRide).toHaveBeenCalledWith(number === 2 ? "slow" : "fast");
    },
  );

  it("カードの下の帯は、1kmあたりの難所を地図の総合のレンズと同じ段の色で塗り、内訳の無い候補は値の無い色で塗る", async () => {
    renderOutcome({ results: resultsOf({ generated: [FAST, SLOW] }) });
    const bandOf = (number: number) =>
      screen
        .getByRole("button", { name: new RegExp(`^${nameOf(number)} `) })
        .closest("li")!
        .querySelector(":scope > span[aria-hidden]");
    // 速い候補は1kmあたり30秒で、総合のレンズの境目（10秒）より上の段。
    const heavy = valueBands(costLensPaint(costAxisCatalog().total_lens, "light"))[1].color;
    await waitFor(() => expect(bandOf(1)).toHaveStyle({ backgroundColor: heavy }));
    expect(bandOf(2)).toHaveStyle({ backgroundColor: NO_DATA_LEGEND_BAND.color });
  });

  it("走る受け口が無ければ（走っている間）、選んだ候補にも走るを出さない", () => {
    renderOutcome({ results: resultsOf({ generated: [FAST, SLOW] }) });
    expect(screen.queryByRole("button", { name: translate("route.candidate.ride") })).not.toBeInTheDocument();
  });
});
