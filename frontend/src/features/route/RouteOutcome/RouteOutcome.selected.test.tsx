/**
 * `features/route/RouteOutcome/RouteOutcome.tsx`——「ルートの候補」の中身のうち、選んだ候補の中身。
 *
 * 見るもの: 編集で作ったルートの「元のルートとの違い」の元と名前、道のりのグラフ（既定で畳むこと・横軸・押した区間・動かして選ぶこと）、経由地の着く見込みの時刻、
 * データが欠けた道のりの注意、走りたい所を通った長さ、編集中は編集面だけを出し、
 * 同じ道の候補を一覧の名前で渡すこと。
 *
 * ここで見ないもの: 候補が無い間の案内・候補の上の知らせ・候補の一覧 → `RouteOutcome.test.tsx`。選んだ区間の中身
 * （地図の区間の小窓）→ `app/page.segmentPopup.test.tsx`、区間の値の計算 → `features/route/RouteProfile/profileLayers.test.ts`。子の部品（道のりのグラフ・
 * 内訳・元との違い・編集面）は本物を描き、ここでは受け渡し（親の値が子のどこに出るか・子の操作で親の
 * 何が変わるか）だけを見る。子が値をどう描くか（書式・並び・空のときの案内）は各部品のテストが見る。道のりのグラフの塗り
 * （負荷の帯の色）は読み上げに出ないので見ない。
 *
 * 差し替えたもの: 画面の設定と費用の軸の一覧の応答（網の層）。結果の状態は値で組む（`testing/routeOutcome.tsx`）。
 */
import { translate } from "@/i18n/config";
import { pinMarkName } from "@/components/PinMark/PinMark";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { serveClientConfig, serveCostAxisCatalog } from "@/testing/backendServer";
import { makeRouteSegment } from "@/testing/routeFixtures";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import { FAST, SLOW, renderOutcome, resultsOf, route, type Splice } from "@/testing/routeOutcome";

beforeEach(() => {
  serveClientConfig();
  serveCostAxisCatalog();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const GRAPH_NAME = new RegExp(`^${translate("route.profile.chart")}`);

/** 畳んである道のりのグラフを開く。 */
async function openProfile() {
  await userEvent.click(screen.getByRole("button", { name: GRAPH_NAME, expanded: false }));
}

describe("選んだ候補の中身", () => {
  it("編集で作ったルートには、元とその一覧での名前で「元のルートとの違い」を出し、「元のルートを表示」で元のタブを選ぶ", async () => {
    const edited = route("spliced-1", { distance_km: 12 });
    const { results } = renderOutcome({
      results: resultsOf({
        generated: [FAST, SLOW],
        edits: [{ route: edited, originId: "slow", number: 1 }],
        selectedRouteId: edited.id,
      }),
    });
    const difference = screen.getByRole("region", { name: translate("route.editDiff.title") });
    expect(difference).toHaveTextContent(
      translate("route.editDiff.origin", {
        name: translate("route.tabLabel.generated", { number: "2" }),
        distance: "20.0km",
      }),
    );
    expect(difference).toHaveTextContent(`${translate("route.figures.distance")}−8.0km`);
    await userEvent.click(within(difference).getByRole("button", { name: translate("route.editDiff.showOrigin") }));
    expect(results.showRoute).toHaveBeenCalledWith("slow");
  });

  it("生成した候補・元が一覧に無い編集には「元のルートとの違い」を出さない", () => {
    const orphan = route("spliced-1");
    renderOutcome({
      results: resultsOf({
        generated: [FAST],
        edits: [{ route: orphan, originId: "gone", number: 1 }],
        selectedRouteId: orphan.id,
      }),
    });
    expect(screen.queryByRole("region", { name: translate("route.editDiff.title") })).not.toBeInTheDocument();
  });

  it("道のりのグラフは既定で畳み、押すと開き、開いたら候補を選び直しても開いたまま", async () => {
    const fast = route("fast", { distance_km: 2, segments: [makeRouteSegment({ distance_km: 2 })] });
    const slow = route("slow", { distance_km: 5, segments: [makeRouteSegment({ distance_km: 5 })] });
    const { rerender } = renderOutcome({ results: resultsOf({ generated: [fast, slow], selectedRouteId: "fast" }) });
    expect(screen.queryByRole("slider", { name: GRAPH_NAME })).not.toBeInTheDocument();
    await openProfile();
    expect(screen.getByRole("button", { name: GRAPH_NAME })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("slider", { name: GRAPH_NAME })).toBeInTheDocument();
    rerender(resultsOf({ generated: [fast, slow], selectedRouteId: "slow" }));
    expect(screen.getByRole("slider", { name: GRAPH_NAME })).toBeInTheDocument();
  });

  it("区間のある候補に道のりのグラフを出し、横軸は一覧で最も長い候補の距離で、押した区間を示し、動かすとその区間を選ぶ", async () => {
    const first = makeRouteSegment({ distance_km: 1 });
    const second = makeRouteSegment({ distance_km: 1 });
    const { results } = renderOutcome({
      results: resultsOf({
        generated: [
          route("fast", { distance_km: 2, segments: [first, second] }),
          route("slow", { distance_km: 20, segments: [makeRouteSegment({ distance_km: 20 })] }),
        ],
        selectedRouteSegment: { segment: second, latitude: 35, longitude: 139 },
      }),
    });
    await openProfile();
    const graph = screen.getByRole("slider", { name: GRAPH_NAME });
    expect(graph).toHaveAttribute("aria-valuetext", translate("route.profileChart.position", { km: "1.0" }));
    // 横軸の右端（カードの距離とは別に、グラフの目盛りに出す）。
    const axisEnd = screen.getAllByText("20.0km").filter((element) => !element.closest("ul"));
    expect(axisEnd).toHaveLength(1);
    graph.focus();
    await userEvent.keyboard("{Home}");
    expect(results.selectSegment).toHaveBeenCalledWith(expect.objectContaining({ segment: first }));
  });

  it.each([
    ["周回の短い候補", "origin", "loop", "fast"],
    ["目的地までの短い候補", "destination", "destination", "fast"],
    ["横軸の右端まで続く一番長い候補", null, "loop", "slow"],
  ] as const)(
    "%sを選ぶと、道のりのグラフの終わりに地図のピン（%s）を置く",
    async (_, endRole, kind, selectedRouteId) => {
      const segments = (km: number) => [makeRouteSegment({ distance_km: km })];
      renderOutcome({
        results: resultsOf({
          generated: [
            route("fast", { kind, distance_km: 2, segments: segments(2) }),
            // 応答の距離は丸めた値で、区間の点ごとの道のりより少し長いことがある。
            route("slow", { kind, distance_km: 5.004, segments: segments(5) }),
          ],
          selectedRouteId,
        }),
      });
      await openProfile();
      const graph = screen.getByRole("slider", { name: GRAPH_NAME });
      const pins = (["origin", "destination"] as const).filter((role) =>
        within(graph.parentElement!).queryByRole("img", { name: pinMarkName(role) }),
      );
      expect(pins).toEqual(endRole === null ? [] : [endRole]);
    },
  );

  it("道のりのグラフの経由地の印に、選んだ候補の区間の到着予想と所要時間から読んだ、着く見込みの時刻を添える", async () => {
    const arrival = translate("route.figures.arrival", { time: "09:20" });
    // 2つ目の区間は 09:10 に入り、所要時間の終わりの 09:30 に抜ける。経由地はその中ほど。
    renderOutcome({
      results: resultsOf({
        generated: [
          route("fast", {
            distance_km: 2,
            estimated_duration_seconds: 30 * 60,
            waypoint_distances_km: [1.5],
            segments: [
              makeRouteSegment({ distance_km: 1, estimated_arrival_time: "2026-11-14T09:00:00+09:00" }),
              makeRouteSegment({ distance_km: 1, estimated_arrival_time: "2026-11-14T09:10:00+09:00" }),
            ],
          }),
        ],
      }),
    });
    await openProfile();
    expect(
      screen.getByRole("img", {
        name: translate("route.profileChart.waypointArrival", {
          name: pinMarkName("waypoint", "1"),
          km: "1.5",
          arrival: arrival,
        }),
      }),
    ).toBeInTheDocument();
    expect(screen.getByText(arrival)).toBeVisible();
  });

  it.each([
    [null, false],
    [0.004, false],
    [0.012, true],
  ])(
    "選んだ候補の値の無い区間の割合が%sなら、注意を出すか: %s（百分率へ丸めて1以上のときだけ出し、どう推定したかは(i)の中に開く）",
    async (share, shown) => {
      const candidate = route("fast", { missing_travel_data_share: share });
      renderOutcome({ results: resultsOf({ generated: [candidate, SLOW], selectedRouteId: "fast" }) });
      if (!shown) {
        expect(screen.queryByRole("status")).not.toBeInTheDocument();
        return;
      }
      const [wordingHead] = routeGenerateConfig.missing_travel_data_wording.split("\n");
      expect(screen.getByRole("status")).not.toHaveTextContent(wordingHead);
      await userEvent.click(
        screen.getByRole("button", { name: new RegExp(`^${translate("route.outcome.missingTravelDataInfo")}`) }),
      );
      expect(await screen.findByText(wordingHead)).toBeInTheDocument();
    },
  );

  it("走りたい所を描いて作った候補は、描いた所ごとに通った長さを並べ、通らなかった所はそう書く（描いていなければ出さない）", () => {
    const candidate = route("fast", { ride_band_km: [2.04, 0] });
    renderOutcome({ results: resultsOf({ generated: [candidate, SLOW], selectedRouteId: "fast" }) });
    const passed = translate("route.outcome.rideBand", { number: "1", passed: "true", km: "2.0" });
    const skipped = translate("route.outcome.rideBand", { number: "2", passed: "false", km: "0.0" });
    expect(
      screen.getByText(translate("route.outcome.rideBands", { list: `${passed}・${skipped}` }), { exact: false }),
    ).toBeVisible();
  });

  it("編集している間は、一覧の代わりに編集面だけを出し、同じ道の候補は一覧の名前で渡す", () => {
    const panel: Splice["panel"] = {
      displayed: { ...FAST, edge_ids: ["e1"] },
      appliedCount: 0,
      hasAlternatives: true,
      focusedIndex: null,
      swapCount: 0,
      onFocus: vi.fn(),
      onSwap: vi.fn(),
      onUndo: vi.fn(),
      onReset: vi.fn(),
      preview: null,
      sameRouteId: "slow",
      previewing: false,
      onPreview: vi.fn(),
      onApply: vi.fn(),
      applying: false,
      error: null,
      onCancel: vi.fn(),
    };
    renderOutcome({
      results: resultsOf({ generated: [FAST, SLOW] }),
      splice: { panel },
    });
    expect(screen.getByRole("region", { name: translate("route.splice.heading") })).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(
      screen.getByText(
        translate("route.splice.sameRoute", { name: translate("route.tabLabel.generated", { number: "2" }) }),
      ),
    ).toBeInTheDocument();
  });
});
