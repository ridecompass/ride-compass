/**
 * `features/route/RouteOutcome/RouteOutcome.tsx`——「ルートの候補」の中身のうち、選んだ候補の中身。
 *
 * 見るもの: 編集で作ったルートの、元のルートとの差と名前（生成した候補・元が一覧に無い編集には出さない）、道のりのグラフ（既定で畳むこと）、経由地の着く見込みの時刻、
 * データが欠けた道のりの注意、グラフを開け閉めする行の5つの値。
 *
 * ここで見ないもの: 候補が無い間の案内・候補の上の知らせ・候補の一覧 → `RouteOutcome.test.tsx`。道のりのグラフの横軸・押した区間・
 * 動かして選ぶこと → `app/page.sectionOnMap.test.tsx`・`app/page.popups.test.tsx`。編集中は編集面だけを出すこと → `app/page.routeEdit.test.tsx`。選んだ区間の中身
 * （地図の区間の小窓）→ `app/page.segmentPopup.test.tsx`、区間の値の計算 → `features/route/RouteProfile/profileLayers.test.ts`。子の部品（道のりのグラフ・
 * 内訳・元との違い・編集面）は本物を描き、ここでは受け渡し（親の値が子のどこに出るか・子の操作で親の
 * 何が変わるか）だけを見る。子が値をどう描くか（書式・並び・空のときの案内）は各部品のテストが見る。道のりのグラフの塗り
 * （負荷の帯の色）は読み上げに出ないので見ない。
 *
 * 差し替えたもの: 画面の設定と費用の軸の一覧の応答（網の層）。結果の状態は値で組む（`testing/routeOutcome.tsx`）。
 */
import { candidateName } from "@/features/route/routeTabLabel";
import { translate } from "@/i18n/config";
import { pinMarkName } from "@/components/PinMark/PinMark";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { serveClientConfig, serveCostAxisCatalog } from "@/testing/backendServer";
import { candidatePenaltyFields, makeRouteSegment } from "@/testing/routeFixtures";
import { vocabulary } from "@/types/generated/vocabulary";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import { FAST, SLOW, renderOutcome, resultsOf, route } from "@/testing/routeOutcome";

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
  it("編集で作ったルートには、元の一覧での名前と差を出し、元を表示するボタンで元のタブを選ぶ", async () => {
    const edited = route("edited-1", { distance_km: 12 });
    const { results } = renderOutcome({
      results: resultsOf({
        generated: [FAST, SLOW],
        edits: [{ route: edited, originId: "slow" }],
        selectedRouteId: edited.id,
      }),
    });
    const name = candidateName(1);
    const difference = screen.getByRole("region", { name: translate("route.editDiff.title", { name }) });
    expect(difference).toHaveTextContent("−8.0km");
    await userEvent.click(
      within(difference).getByRole("button", { name: translate("route.editDiff.showOrigin", { name }) }),
    );
    expect(results.showRoute).toHaveBeenCalledWith(SLOW);
  });

  it("生成した候補には元との差を出さない", () => {
    renderOutcome({ results: resultsOf({ generated: [FAST], selectedRouteId: FAST.id }) });
    expect(
      screen.queryByRole("region", { name: new RegExp(translate("route.editDiff.title", { name: "" })) }),
    ).not.toBeInTheDocument();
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

  it("グラフを畳んでいても、開け閉めの行に走行と待ち（足すとカードの所要時間）・信号・獲得標高・負荷を出す", () => {
    const candidate = route("fast", {
      estimated_duration_seconds: 1800,
      elevation_gain_m: 89.4,
      segments: [
        makeRouteSegment({
          distance_km: 10,
          wait_seconds: 300,
          stops: [{ label: vocabulary.signalCountLabel, count: 12 }],
        }),
      ],
      ...candidatePenaltyFields({ ascent: 660 }, 10),
    });
    renderOutcome({ results: resultsOf({ generated: [candidate, SLOW], selectedRouteId: "fast" }) });
    const figures = { riding: "25 分", waiting: "5 分", signals: "12 か所", ascent: "89 m", burden: "11" } as const;
    const name = Object.entries(figures).map(
      ([key, value]) => `${translate(`route.profile.figure.${key as keyof typeof figures}`)} ${value}`,
    );
    expect(screen.getByRole("button", { name: GRAPH_NAME, expanded: false })).toHaveAccessibleName(
      [translate("route.profile.chart"), ...name].join(" "),
    );
  });
});
