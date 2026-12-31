/**
 * `app/page.tsx`——トップページのうち、地図で押した区間の小窓の中身。
 *
 * 見ること: 区間の小窓が上の帯に到着予定と周りの様子を、その下の「標高・負荷・道路」のタブにそれぞれの中身を出し、寄せるアイコンで区間へ
 * 寄せること。選んだタブは次に押した区間でも開いたままのこと。規制のタブを開いている間は、警察の規制の層を出していなくても地図の
 * 出典にその出典が出ること。小窓の中の(i)は、吹き出しを重ねずに小窓の中へ説明を展開すること。
 *
 * ここで見ないもの: 小窓がいつも1つで最後に押した物の中身を出すことは`app/page.popups.test.tsx`が、
 * 区間を押したときにどのパネルが小窓を出すかは`app/page.map.test.tsx`が、「区間へ移動」で寄せることは`app/page.sectionOnMap.test.tsx`が、
 * 小窓の×の大きさと区間に重ならない置き方は実寸が要るので`e2e/segment-popup.spec.ts`が見る。道路のタブの行の数の上限で
 * 好む・避けるにした道の行を残すことは`features/route/SegmentDetail/segmentSummary.test.ts`が見る。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { serveClientConfig, serveCostAxisCatalog } from "@/testing/backendServer";
import {
  AVOIDANCE_LEVELS,
  avoidanceLevelName,
  avoidanceRow,
  clientConfigResponse,
  roadClass,
  roadClassCatalog,
  roadMapLayer,
} from "@/testing/clientConfig";
import {
  HERE,
  LOOP_CONDITIONS,
  candidateCards,
  clickSegment,
  generate,
  renderHome,
  route,
  serveHome,
} from "@/testing/homePage";
import { mapOnScreen } from "@/testing/maplibre";
import { costAxisCatalog, costAxisEntry } from "@/testing/costAxes";
import { makeRouteSegment, penaltyFields } from "@/testing/routeFixtures";
import { translate } from "@/i18n/config";
import { vocabulary } from "@/types/generated/vocabulary";
import regionTileConfig from "@/types/generated/region-tile-config.json";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

describe("区間の小窓", () => {
  it("区間の小窓は、上の帯に到達予想を出し、負荷のタブに地図のルートの線と同じ1kmあたりの値を大きい順に出し（一番下の段の軸は省く）、停止の負荷に止まる所の数を添え、選んだタブは次の区間でも開いたまま、押しただけでは地図は動かず、寄せるアイコンで見えていても区間へ寄せる", async () => {
    serveCostAxisCatalog(
      costAxisCatalog(
        costAxisEntry(vocabulary.stoppingAxisId, { label: "停止の多さ", lens: { thresholds: [40, 100] } }),
        costAxisEntry("vibration", { label: "振動", lens: { thresholds: [40, 100] } }),
        costAxisEntry("headwind", { label: "向かい風", lens: { thresholds: [40, 100] } }),
      ),
    );
    // 0.5km で29秒は、分へ丸めると1分に満たないが、1kmあたりでは58秒になる。
    const segment = makeRouteSegment({
      estimated_arrival_time: "2026-10-05T00:30:00Z",
      stops: [
        { label: "信号", count: 3 },
        { label: "右左折", count: 1 },
      ],
      ...penaltyFields({ [vocabulary.stoppingAxisId]: 29, vibration: 60, headwind: 19 }, 0.5),
    });
    const { user } = renderHome();
    // 2つ目の区間は、どの軸も一番下の段。
    const slight = makeRouteSegment({
      ...penaltyFields({ [vocabulary.stoppingAxisId]: 19, vibration: 19, headwind: 0 }, 0.5),
    });
    jobs.respond([route("one", { segments: [segment, slight] })], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));

    const fitsBefore = mapOnScreen().fits().length;
    clickSegment(mapOnScreen().sourceFeatures("route-segments")[1], HERE);
    expect(await screen.findByRole("group", { name: translate("route.segment.header") })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: translate("route.segment.tab.burden") }));
    expect(screen.getByRole("tabpanel")).toHaveTextContent(translate("route.segment.burdenNone"));

    // 負荷のタブを選んだまま次の区間を押すと、負荷のタブで開く。
    clickSegment(mapOnScreen().sourceFeatures("route-segments")[0], HERE);

    expect(screen.getByRole("group", { name: translate("route.segment.header") })).toHaveTextContent(
      translate("route.figures.arrival", { time: "09:30" }),
    );
    const rows = await within(screen.getByRole("tabpanel")).findAllByRole("listitem");
    const stops = ["信号", "右左折"].map((label, i) =>
      translate("route.segment.stopCount", { label, count: [3, 1][i] }),
    );
    expect(rows.map((row) => row.textContent)).toEqual([
      "振動120秒/km",
      `停止の多さ58秒/km${stops.join("")}`,
      ...stops,
    ]);

    expect(mapOnScreen().fits()).toHaveLength(fitsBefore);
    // 寄せる操作は上の帯の虫眼鏡だけで、名前は読み上げが持つ。区間が見えている所にあっても、押すとその区間を真ん中へ寄せる。
    act(() => mapOnScreen().moveTo({ west: -1, south: -1, east: 1, north: 1 }, 14));
    const focus = within(screen.getByRole("group", { name: translate("route.segment.header") })).getByRole("button", {
      name: translate("map.popup.focus"),
    });
    expect(focus.textContent).toBe("");
    await user.click(focus);
    await waitFor(() => expect(mapOnScreen().fits()).toHaveLength(fitsBefore + 1));
  });

  it("道路のタブは、道の層ごとに区間の1割以上を占める区分を多い順に2つまで略名で並べ（区間の小窓で言わない区分は除く）、割合で出ない好む・避けるにした道を同じ層に足し、並べなかった道の数を添え、周りの様子は上の帯に出す", async () => {
    serveClientConfig(
      clientConfigResponse({
        road_classes: roadClassCatalog({
          map_layers: [
            roadMapLayer("highway", {
              classes: [
                roadClass("residential", { label: "住宅街の道", short_label: "住宅街" }),
                roadClass("primary", { label: "主要地方道", short_label: "主要" }),
                roadClass("tertiary", { label: "一般県道" }),
                roadClass("footway", { label: "歩道" }),
              ],
            }),
            roadMapLayer("surface", {
              classes: [roadClass("paved", { label: "舗装", assumed: true }), roadClass("gravel", { label: "砂利" })],
            }),
          ],
          avoidance: {
            levels: AVOIDANCE_LEVELS,
            sections: [{ key: "highway", label: "道路の種類", short_label: null }],
            rows: [avoidanceRow("highway.primary", "highway", { label: "主要地方道", short_label: "主要" })],
          },
        }),
      }),
    );
    const segment = makeRouteSegment({
      road_classes: {
        // 歩道は1割に満たないので出さない。一般県道は避ける道を先に残した層の上限で切れ、並べなかった道に数える。
        highway: [
          { value: "residential", distance_km: 0.6 },
          { value: "tertiary", distance_km: 0.35 },
          { value: "footway", distance_km: 0.05 },
        ],
        // 舗装は区間の小窓で言わない区分なので出さない（建物の多い所も同じで、土地被覆の宣言が持つ）。
        surface: [
          { value: "paved", distance_km: 0.7 },
          { value: "gravel", distance_km: 0.3 },
        ],
        landcover: [
          { value: "water_percent", distance_km: 0.6 },
          { value: "built_percent", distance_km: 0.4 },
        ],
      },
      avoidance_stretches: [{ row_key: "highway.primary", level: "slight_avoid", distance_km: 0.01, seconds: 60 }],
    });
    const { user } = renderHome();
    jobs.respond([route("one", { segments: [segment] })], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));

    clickSegment(mapOnScreen().sourceFeatures("route-segments")[0], HERE);
    await user.click(await screen.findByRole("tab", { name: translate("route.segment.tab.road") }));

    // 道は画面の設定の区分の略名（無い区分は名前）で見せ、読み上げは名前のまま。好む・避けるにした道の段は読み上げが持つ。
    const rows = within(screen.getByRole("tabpanel")).getAllByRole("listitem");
    const unread = (row: HTMLElement) =>
      [...row.querySelectorAll('[aria-hidden="true"]')].map((element) => element.textContent).join("");
    expect(rows.map(unread)).toEqual(["住宅街", "主要", ""]);
    expect(rows.map((row) => row.textContent!.replace(unread(row), ""))).toEqual([
      "住宅街の道",
      `主要地方道（${avoidanceLevelName("slight_avoid")}）`,
      "砂利",
    ]);
    expect(
      within(screen.getByRole("tabpanel")).getByText(translate("route.segment.rowsRest", { count: 1 })),
    ).toBeInTheDocument();
    expect(screen.getByRole("group", { name: translate("route.segment.header") })).toHaveTextContent(
      translate("route.segment.along", { label: "水面" }),
    );
  });

  it("標高のタブは、区間の標高の形を区間の幅いっぱいに描き、平均と最大の勾配を出す", async () => {
    // ルートの2つ目の区間（点ごとの道のりはルートの始まりから）。登って下るので平均はほぼ0で（0へ丸めた値に符号を付けない）、最大の勾配が坂を伝える。
    const segment = makeRouteSegment({
      geometry: {
        type: "LineString",
        coordinates: [
          [0, 0, 10],
          [0, 0.001, 25],
          [0, 0.002, 10],
        ],
      },
      point_distances_m: [10_000, 10_250, 10_500],
      average_gradient_percent: -0.04,
      sustained_gradient_percent: -6,
    });
    const { user } = renderHome();
    jobs.respond([route("one", { segments: [makeRouteSegment(), segment] })], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));

    clickSegment(mapOnScreen().sourceFeatures("route-segments")[1], HERE);
    await user.click(await screen.findByRole("tab", { name: translate("route.segment.tab.elevation") }));

    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveTextContent(translate("route.segment.mean", { grade: "0.0%" }));
    expect(panel).toHaveTextContent(translate("route.segment.max", { grade: "−6.0%" }));
    // 形の線は区間の始まりを左端、終わりを右端に描く。
    const line = panel.querySelector("svg polyline")!.getAttribute("points")!;
    const xs = line.split(" ").map((point) => Number(point.split(",")[0]));
    const width = Number(panel.querySelector("svg")!.getAttribute("width"));
    expect([xs[0], xs[xs.length - 1]]).toEqual([0, width]);
  });

  it("標高の形は、坂の所だけを急なほど濃く塗り、登りも下りも塗り、勾配の値の無い所は塗らない", async () => {
    const cases: { grades: (number | null)[]; levels: string[] }[] = [
      { grades: [2.9, -2.9], levels: [] },
      { grades: [1, 3, 5.9, 1, -6, -5], levels: ["1", "2", "1"] },
      { grades: [1, null, 1], levels: [] },
    ];
    const segments = cases.map(({ grades }) =>
      makeRouteSegment({
        geometry: { type: "LineString", coordinates: [0, ...grades].map((_, i) => [0, i / 1000, 10 + (i % 2)]) },
        point_distances_m: [0, ...grades].map((_, i) => i * 100),
        point_grades_percent: [null, ...grades],
        average_gradient_percent: 0,
        sustained_gradient_percent: 0,
      }),
    );
    const { user } = renderHome();
    jobs.respond([route("one", { segments })], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));

    const shades = new Map<string | null, number>();
    for (const [i, { levels }] of cases.entries()) {
      clickSegment(mapOnScreen().sourceFeatures("route-segments")[i], HERE);
      await user.click(await screen.findByRole("tab", { name: translate("route.segment.tab.elevation") }));
      const slopes = [...screen.getByRole("tabpanel").querySelectorAll("[data-slope-level]")];
      expect(slopes.map((slope) => slope.getAttribute("data-slope-level"))).toEqual(levels);
      slopes.forEach((slope) =>
        shades.set(slope.getAttribute("data-slope-level"), Number(slope.getAttribute("opacity"))),
      );
    }
    // 急な段ほど濃い。
    expect(shades.get("2")).toBeGreaterThan(shades.get("1")!);
  });

  it("規制のタブは、ルートが従う規制と参考の規制を1つの並びにし、地図で指す所の無い規制を先に、指す所のある規制（一方通行・交差点）を番号付きで後に1件1行で並べ、参考の行だけに札を付け、その所に同じ番号の印を地図に出し、参考の行を並べている間は警察の規制の出典を地図に出す", async () => {
    const noPlace = { latitude: null, longitude: null, bearing_deg: null, exit_bearing_deg: null };
    const regulated = makeRouteSegment({
      regulations: [
        {
          label: "一時停止",
          when: "いつも",
          place: "edge_end",
          latitude: 35.01,
          longitude: 139.02,
          bearing_deg: 225,
          exit_bearing_deg: null,
          followed: false,
        },
        { label: "通行止め", when: "月〜金 7:30〜9:00", place: "edge", ...noPlace, followed: false },
        {
          label: "一方通行",
          when: "いつも",
          place: "edge",
          latitude: 35.02,
          longitude: 139.03,
          bearing_deg: 90,
          exit_bearing_deg: null,
          followed: true,
        },
        {
          label: "右折禁止",
          when: "いつも",
          place: "turn",
          latitude: 35.03,
          longitude: 139.04,
          bearing_deg: 0,
          exit_bearing_deg: 90,
          followed: true,
        },
      ],
    });
    const { user } = renderHome();
    const followedOnly = makeRouteSegment({
      regulations: [{ label: "通行止め", when: "いつも", place: "edge", ...noPlace, followed: true }],
    });
    jobs.respond([route("one", { segments: [regulated, makeRouteSegment(), followedOnly] })], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));
    const markersBefore = mapOnScreen().markers().length;
    // 警察の規制の層は出していないので、出典はまだ無い。
    const policeAttribution = regionTileConfig.road_layers.regulation_reference.attribution;
    const cited = () => mapOnScreen().sourceAttributions().includes(policeAttribution);
    expect(cited()).toBe(false);

    clickSegment(mapOnScreen().sourceFeatures("route-segments")[0], HERE);
    await user.click(await screen.findByRole("tab", { name: translate("route.segment.tab.regulation") }));

    const panel = screen.getByRole("tabpanel");
    const reference = translate("route.segment.regulationReference");
    expect(
      within(panel)
        .getAllByRole("term")
        .map((term) => [
          term.previousElementSibling?.textContent,
          term.textContent,
          term.nextElementSibling?.textContent,
        ]),
    ).toEqual([
      ["", `通行止め${reference}`, "月〜金 7:30〜9:00"],
      ["1", `一時停止${reference}`, "いつも"],
      ["2", "一方通行", "いつも"],
      ["3", "右折禁止", "いつも"],
    ]);
    const referenceInfo = {
      name: translate("common.info.show", {
        name: translate("common.infoOf", { name: translate("route.segment.regulationReference") }),
      }),
    };
    expect(within(panel).getByRole("button", referenceInfo)).toBeInTheDocument();
    const marks = () =>
      mapOnScreen()
        .markers()
        .slice(markersBefore)
        .filter((marker) => /^\d+$/.test(marker.element.textContent ?? ""))
        .map((marker) => [marker.element.textContent, marker.coordinates]);
    await waitFor(() =>
      expect(marks()).toEqual([
        ["1", { latitude: 35.01, longitude: 139.02 }],
        ["2", { latitude: 35.02, longitude: 139.03 }],
        ["3", { latitude: 35.03, longitude: 139.04 }],
      ]),
    );
    expect(cited()).toBe(true);

    // 別のタブへ移ると印を外し、次に押した区間も同じタブで開く。
    await user.click(screen.getByRole("tab", { name: translate("route.segment.tab.elevation") }));
    await waitFor(() => expect(marks()).toEqual([]));
    expect(cited()).toBe(false);
    await user.click(screen.getByRole("tab", { name: translate("route.segment.tab.regulation") }));
    clickSegment(mapOnScreen().sourceFeatures("route-segments")[1], HERE);
    await waitFor(() =>
      expect(screen.getByRole("tabpanel")).toHaveTextContent(translate("route.segment.regulationNone")),
    );
    expect(marks()).toEqual([]);

    // ルートが従う規制だけなら、札も ⓘ も警察の規制の出典も出さない。
    clickSegment(mapOnScreen().sourceFeatures("route-segments")[2], HERE);
    await waitFor(() => expect(screen.getByRole("tabpanel")).toHaveTextContent("通行止めいつも"));
    expect(within(screen.getByRole("tabpanel")).getByRole("term")).toHaveTextContent(/^通行止め$/);
    expect(within(screen.getByRole("tabpanel")).queryByRole("button", referenceInfo)).toBeNull();
    expect(cited()).toBe(false);
  });

  it("小窓の中の(i)は、吹き出しを重ねずに、押すと小窓の中へ説明を展開する", async () => {
    const segment = makeRouteSegment({
      avoidance_stretches: [{ row_key: "highway.primary", level: "slight_avoid", distance_km: 0.3, seconds: 60 }],
      regulation_margin: true,
    });
    const { user } = renderHome();
    jobs.respond([route("one", { segments: [segment] })], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    clickSegment(mapOnScreen().sourceFeatures("route-segments")[0], HERE);
    const popup = await screen.findByRole("group", { name: translate("route.segment.header") });
    const name = translate("common.infoOf", { name: translate("route.segment.regulationMarginLabel") });

    const info = within(popup.parentElement!).getByRole("button", { name: translate("common.info.show", { name }) });
    await user.click(info);

    // 説明は、小窓の中身の後ろの置き場（中身と同じ小窓の器）に開く。
    const note = document.getElementById(info.getAttribute("aria-controls")!)!;
    expect(note).toHaveTextContent(translate("route.segment.regulationMargin"));
    expect(note.parentElement!.parentElement!.contains(popup)).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("group", { name: translate("route.segment.header") })).toBeInTheDocument();
  });
});
