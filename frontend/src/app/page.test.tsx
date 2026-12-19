/**
 * `app/page.tsx`——トップページ。機能（地図・ルートの設定と結果・走行条件・天候）を1つの画面に束ね、機能の間の値を受け渡す。
 * ページの結合テストは場面ごとに`app/page.<場面>.test.tsx`へ分け、ここはルートを作る流れのうち、ある機能の変化が
 * 別の機能の振る舞いを変える受け渡しを見る。
 *
 * ここで見ないもの: 子の部品は本物を描き、子が値をどう描くか（一覧の書式・印の色・天候の値）は各部品のテストが見る。
 * 地図の見え方の中身（どのレイヤーをどの色・重なりで描くか・レンズの選択肢・凡例）は地図の側（`features/map/scene/`）の
 * テストが見て、ここでは地図に何が載ったか（線のソースの地物・レイヤーの表示・印）と、地図の操作で何が起きるかだけを見る。
 * 機能の状態の移り変わり（生成の検証と要求の形・候補の並び・地点の置き方・レイヤーと凡例の状態）は各フックのテストが
 * 見る。子へ渡す受け口へフックの関数や値をそのまま渡す所（除外の入力・経由地を地図で動かす・消す・「現在地に戻す」・
 * 実行中の「ルート生成」・取り直している間の「現在地に移動」・まとめてレイヤーを消す
 * 操作を押せるか）は1行の委譲なので見ない。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得（`navigator.geolocation`）、地図の描画（`maplibre-gl`）。
 * どれもテスト環境に無いものか、その手前の境界。地図は `@/testing/maplibre` の代役が受けたものを記録し、地図の操作
 * （押す・押した所に描かれている地物）はテストが代役から起こす。
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { onBackend, serveClientConfig, serveCostAxisCatalog } from "@/testing/backendServer";
import {
  AVOIDANCE_LEVELS,
  avoidanceLevelName,
  avoidanceRow,
  clientConfigResponse,
  roadClass,
  roadClassCatalog,
  roadMapLayer,
} from "@/testing/clientConfig";
import { ROAD_AVOIDANCE_ROLE, ROAD_LINE_SOURCE_ID } from "@/features/map/scene/groups/roadLines";
import { sceneLayerId } from "@/features/map/scene/sceneBuilders";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import { translate } from "@/i18n/config";
import { DISABLED_LABEL } from "@/lib/costPreference";
import { COST_STRENGTH_LEVELS } from "@/features/route/costPreference";
import { costLevelLabel } from "@/testing/costAxes";
import {
  ELSEWHERE,
  FIRST,
  HERE,
  LOOP_CONDITIONS,
  candidateCards,
  clickMap,
  backToConditions,
  clearAll,
  generate,
  marksAt,
  openDetails,
  renderHome,
  serveHome,
  serveRoadsAt,
  rightClickMap,
} from "@/testing/homePage";
import { mapOnScreen } from "@/testing/maplibre";
import { TWO_COST_AXES, costAxisCatalog, costAxisEntry } from "@/testing/costAxes";
import { inspectorResult, serveInspector } from "@/testing/roadInspector";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

let jobs: ReturnType<typeof serveHome>;

/** 「負荷」タブの、総合の割合の選択肢。 */
const totalScale = () =>
  screen.findByRole("radiogroup", {
    name: translate("route.settings.totalScale", { total: TWO_COST_AXES.total_lens.label }),
  });
/** 「負荷」タブの、振動の軸の倍率の選択肢。 */
const vibrationScale = () =>
  screen.findByRole("radiogroup", { name: translate("route.settings.axisScale", { axis: "振動" }) });

beforeEach(() => {
  jobs = serveHome();
});

describe("ルートを作る", () => {
  it("「クリア」は候補と置いた経由地を消し、出発地と変えた条件は残す。条件を変えたことは、候補がある間だけ「ルート生成」の名前に足され、クリアで消える", async () => {
    const { user } = renderHome();
    const dirtyGenerate = () =>
      screen.queryByRole("button", {
        name: translate("route.generation.dirtyName", {
          name: translate("route.generate.name"),
          dirty: translate("route.generation.conditionsDirty"),
        }),
      });
    const distanceChip = () =>
      screen.getByRole("button", {
        name: new RegExp(`^${translate("route.routeForm.distanceChip", { loop: "true", value: "" })}`),
      });
    await user.click(screen.getByRole("button", { name: translate("route.pointList.addWaypoint") }));
    clickMap(ELSEWHERE);
    expect(marksAt(ELSEWHERE)).toHaveLength(1);
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    expect(dirtyGenerate()).toBeNull();

    await user.click(distanceChip());
    act(() => screen.getByRole("slider", { name: translate("route.routeForm.loopLength") }).focus());
    await user.keyboard("{ArrowRight}");
    await user.keyboard("{Escape}");
    expect(dirtyGenerate()).toBeInTheDocument();
    const changedDistance = distanceChip().textContent;
    await clearAll(user);
    expect(dirtyGenerate()).toBeNull();
    expect(screen.getByRole("button", { name: translate("route.generate.name") })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: translate("route.outcome.list") })).toBeNull();
    expect(marksAt(ELSEWHERE)).toEqual([]);
    expect(marksAt(HERE)).not.toEqual([]);
    expect(distanceChip()).toHaveTextContent(changedDistance ?? "");
  });

  it("走行条件の巡航速度と出発時刻を変えると、生成の要求と地図の道の詳細へ同じ値が渡る", async () => {
    const departure = new Date("2026-10-05T09:00:00+09:00");
    // レンズのコマは、出発時刻を含むものだけが別の印を持つ。
    onBackend("GET", "/api/region/time-frames", () =>
      Response.json({
        road_surface: [{ start: "2000-01-01T00:00:00+09:00", end: "2100-01-01T00:00:00+09:00", key: "road" }],
        lens: [
          { start: "2000-01-01T00:00:00+09:00", end: "2026-10-05T08:30:00+09:00", key: "before" },
          { start: "2026-10-05T08:30:00+09:00", end: "2026-10-05T09:30:00+09:00", key: "departure" },
          { start: "2026-10-05T09:30:00+09:00", end: "2100-01-01T00:00:00+09:00", key: "after" },
        ],
      }),
    );
    const inspections = serveInspector(inspectorResult());
    const { user } = renderHome();
    await user.click(
      screen.getByRole("button", {
        name: new RegExp(
          `^${translate("conditions.bar.withValue", { name: translate("conditions.speed.name"), value: "" })}`,
        ),
      }),
    );
    await user.click(
      await screen.findByRole("button", { name: translate("conditions.speed.typeLabel", { value: "20km/h" }) }),
    );
    const speed = screen.getByRole("spinbutton", { name: translate("conditions.speed.input") });
    await user.clear(speed);
    await user.type(speed, "25");
    await user.keyboard("{Escape}");
    await user.click(
      screen.getByRole("button", {
        name: new RegExp(`^${translate("conditions.departure.name")}`),
      }),
    );
    // 出発日時の入力は日本時間で読む。
    fireEvent.change(await screen.findByLabelText(translate("conditions.departure.input")), {
      target: { value: "2026-10-05T09:00" },
    });
    await user.keyboard("{Escape}");

    serveRoadsAt([{ at: HERE, properties: { feature_key: "1-0" } }]);
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));
    rightClickMap(HERE);
    // 時刻は、出発時刻を含むレンズのコマの印で送る。
    await waitFor(() => expect(inspections.at(-1)?.body).toMatchObject({ speed_kmh: 25, frame: "departure" }));
    await user.click(screen.getByRole("button", { name: translate("route.panels.open") }));
    jobs.respond([FIRST], LOOP_CONDITIONS);
    expect(await generate(user)).toMatchObject({ assumed_speed_kmh: 25, start_time: departure.toISOString() });
  });

  it("「負荷」タブで選んだ総合の割合と無効にした軸が、生成の要求に載る", async () => {
    serveCostAxisCatalog();
    const { user } = renderHome();
    await openDetails(user, translate("route.settingsTabs.weights"));
    await user.click(
      within(await totalScale()).getByRole("radio", {
        name: costLevelLabel(COST_STRENGTH_LEVELS, 1.5),
      }),
    );
    await user.click(within(await vibrationScale()).getByRole("radio", { name: DISABLED_LABEL }));

    jobs.respond([FIRST], LOOP_CONDITIONS);
    expect((await generate(user)).cost_preference).toEqual({
      strength: 1.5,
      multipliers: {},
      disabled_axes: ["vibration"],
    });
  });

  it("プリセットの一覧で選ぶと負荷と道路の段がまとめてその設定になって生成の要求に載り、タブで変えるとカスタムが押された形で一覧の末に出て、「標準」で両方とも標準に戻る", async () => {
    serveCostAxisCatalog();
    serveClientConfig(
      clientConfigResponse({
        road_classes: roadClassCatalog({
          avoidance: {
            levels: AVOIDANCE_LEVELS,
            sections: [{ key: "surface", label: "路面" }],
            rows: [avoidanceRow("surface.gravel", "surface")],
          },
        }),
        route_profiles: [
          {
            name: "夜",
            description: "",
            cost_preference: { strength: 1.5, multipliers: { vibration: 2 }, disabled_axes: [] },
            road_avoidance: { "surface.gravel": "avoid" },
          },
        ],
      }),
    );
    const { user } = renderHome();
    const picker = (name: string) =>
      screen.findByRole("button", { name: translate("route.profilePicker.value", { name }) });
    // 一覧の読み上げの名前は、開いたボタンの語（今のプリセットの名前で変わる）。
    const listName = new RegExp(`^${translate("route.profilePicker.value", { name: "" })}`);
    const profiles = () => within(screen.getByRole("radiogroup", { name: listName }));
    const pressed = () => profiles().getByRole("radio", { checked: true });

    await user.click(await picker(translate("route.settings.standard")));
    expect(pressed()).toHaveAccessibleName(translate("route.settings.standard"));
    await user.click(profiles().getByRole("radio", { name: "夜" }));
    // 選ぶと一覧を閉じる。
    expect(screen.queryByRole("radiogroup", { name: listName })).toBeNull();

    jobs.respond([FIRST], LOOP_CONDITIONS);
    const request = await generate(user);
    expect(request.cost_preference).toEqual({ strength: 1.5, multipliers: { vibration: 2 }, disabled_axes: [] });
    expect(request.road_avoidance).toEqual({ "surface.gravel": "avoid" });

    // 夜から総合の段を変えると、どのプリセットとも違い、標準からは総合・振動・砂利の3件が違う。
    await openDetails(user, translate("route.settingsTabs.weights"));
    await user.click(
      within(await totalScale()).getByRole("radio", {
        name: costLevelLabel(COST_STRENGTH_LEVELS, 2),
      }),
    );
    await backToConditions(user);
    await user.click(await picker(translate("route.profilePicker.custom")));
    expect(pressed()).toHaveAccessibleName(translate("route.profilePicker.customChanged", { count: "3" }));

    await user.click(profiles().getByRole("radio", { name: translate("route.settings.standard") }));
    jobs.respond([FIRST], LOOP_CONDITIONS);
    const reset = await generate(user);
    expect(reset.cost_preference).toEqual({ strength: 1, multipliers: {}, disabled_axes: [] });
    expect(reset.road_avoidance).toEqual({});
  });

  // 管理で消した費用の軸の id が、端末の保存値に残った形（今の一覧`TWO_COST_AXES`に無い）。
  const REMOVED_AXIS = "retired_axis";
  it.each([
    {
      stored: "選んだレンズ",
      key: "ridecompass:route-style-mode",
      value: REMOVED_AXIS,
      sentPreference: { strength: 1, multipliers: {}, disabled_axes: [] },
    },
    {
      stored: "軸ごとの倍率と無効",
      key: "ridecompass:cost-preference",
      value: { strength: 1, multipliers: { ascent: 2, [REMOVED_AXIS]: 2 }, disabled_axes: [REMOVED_AXIS, "vibration"] },
      sentPreference: { strength: 1, multipliers: { ascent: 2 }, disabled_axes: ["vibration"] },
    },
  ])(
    "端末に残った保存値（$stored）が今の費用の軸の一覧に無い軸を指していても、その鍵を画面に出さず、道の窓と生成の要求に載せない（今ある軸の選びは載る）",
    async ({ key, value, sentPreference }) => {
      localStorage.setItem(key, JSON.stringify(value));
      const inspections = serveInspector(inspectorResult());
      serveRoadsAt([{ at: HERE, properties: { feature_key: "1-0" } }]);
      const { user } = renderHome();

      // 一覧が届いて選べるレンズが並んでも、どれも選んでいない状態のまま。
      await user.click(screen.getByRole("button", { name: new RegExp(`^${translate("common.burdenPaint")}`) }));
      const options = await screen.findByRole("radiogroup", { name: translate("common.burdenPaint") });
      expect(await within(options).findAllByRole("radio")).not.toHaveLength(0);
      expect(within(options).queryByRole("radio", { checked: true })).toBeNull();
      await user.keyboard("{Escape}");
      expect(
        screen.getByRole("button", { name: translate("map.lens.pill", { name: translate("common.burdenPaint") }) }),
      ).toBeInTheDocument();
      // 軸ごとの値は「負荷」タブが出すので、タブを開いて軸が並んでから見る。
      await openDetails(user, translate("route.settingsTabs.weights"));
      await vibrationScale();
      expect(document.body.textContent).not.toContain(REMOVED_AXIS);
      await backToConditions(user);

      await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));
      rightClickMap(HERE);
      await waitFor(() => expect(inspections).not.toHaveLength(0));
      expect(JSON.stringify(inspections[0].body)).not.toContain(REMOVED_AXIS);
      expect(inspections[0].body).toMatchObject({ cost_preference: sentPreference });

      await user.click(screen.getByRole("button", { name: translate("route.panels.open") }));
      jobs.respond([FIRST], LOOP_CONDITIONS);
      expect((await generate(user)).cost_preference).toEqual(sentPreference);
    },
  );

  it("負荷を説明する文の軸の並びと、ルートの後に選ばずに塗る総合の名前は、費用の軸の一覧の名前で出る", async () => {
    const catalog = costAxisCatalog(costAxisEntry("first", { label: "甲" }), costAxisEntry("second", { label: "乙" }));
    serveCostAxisCatalog({ ...catalog, total_lens: { ...catalog.total_lens, label: "全部" } });
    const { user } = renderHome();

    await openDetails(user, translate("route.settingsTabs.weights"));
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: translate("route.settingsTabs.weights") })).toHaveAttribute(
        "data-usage",
        expect.stringContaining("[甲・乙]"),
      ),
    );

    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    expect(
      await screen.findByRole("button", {
        name: translate("map.lens.pillWithLabel", { name: translate("common.burdenPaint"), label: "全部" }),
      }),
    ).toBeInTheDocument();
  });

  it("「負荷」タブで無効にした軸は、「負荷の色分け」の一覧に出ない", async () => {
    const { user } = renderHome();
    await openDetails(user, translate("route.settingsTabs.weights"));
    await user.click(within(await vibrationScale()).getByRole("radio", { name: DISABLED_LABEL }));
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));
    await user.click(screen.getByRole("button", { name: new RegExp(`^${translate("common.burdenPaint")}`) }));
    const options = await screen.findByRole("radiogroup", { name: translate("common.burdenPaint") });
    const names = within(options)
      .getAllByRole("radio")
      .map((row) => row.textContent ?? "")
      .join(" ");

    expect(names).not.toContain("振動");
    expect(names).toContain("登坂");
  });

  it("道路タブの「地図に表示」を押している間だけ、保存した地図の設定を変えずに避け方の色で塗り、一覧で道路の色を避け方ごとにすると、出している道の層を避け方の色で塗って凡例に避け方を添え、凡例のチェックと段ごとのチェックで塗る道を絞れ、「避け方を変える」で道路タブを開く", async () => {
    serveClientConfig(
      clientConfigResponse({
        road_classes: roadClassCatalog({
          map_layers: [
            roadMapLayer("surface", {
              label: "路面",
              category: "roadCondition",
              classes: [roadClass("gravel", { label: "砂利" }), roadClass("paved", { label: "舗装" })],
            }),
          ],
          avoidance: {
            levels: AVOIDANCE_LEVELS,
            sections: [{ key: "surface", label: "路面" }],
            rows: [
              avoidanceRow("surface.gravel", "surface", { label: "砂利", default: "avoid" }),
              avoidanceRow("surface.paved", "surface", { label: "舗装" }),
            ],
          },
        }),
      }),
    );
    const { user } = renderHome();
    const drawn = (role: string) => mapOnScreen().visibleLayerIds().includes(sceneLayerId(ROAD_LINE_SOURCE_ID, role));
    const list = () => screen.getByRole("dialog", { name: translate("map.overlay.listName") });
    const coloring = (key: "roadColoringByClass" | "roadColoringByAvoidance") =>
      within(list()).getByRole("radio", { name: translate(`map.overlay.${key}`) });

    // 道路タブは避け方を選ぶだけで、出していても地図を塗らない。「地図に表示」を押している間は一覧を開かずに避け方ごとに塗り、
    // 避け方の層を出していなければ、塗る行のある層を出す。もう一度押すか、道路タブを閉じると元の色に戻り、保存した地図の設定は変わらない。
    await openDetails(user, MAP_OVERLAY_GROUP_LABELS.road);
    expect(drawn(ROAD_AVOIDANCE_ROLE)).toBe(false);
    const onMap = () => screen.getByRole("button", { name: translate("route.hardFilter.showOnMap") });
    await user.click(onMap());
    expect(onMap()).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("dialog", { name: translate("map.overlay.listName") })).toBeNull();
    await waitFor(() => expect(drawn(ROAD_AVOIDANCE_ROLE)).toBe(true));
    expect(drawn("surface")).toBe(false);
    await user.click(onMap());
    await waitFor(() => expect(drawn(ROAD_AVOIDANCE_ROLE)).toBe(false));
    await user.click(onMap());
    await waitFor(() => expect(drawn(ROAD_AVOIDANCE_ROLE)).toBe(true));
    // 押している間に一覧で層を隠すと、「地図に表示」が外れて一覧の設定が効く。
    await user.click(screen.getByRole("button", { name: translate("map.overlay.listName") }));
    await user.click(within(list()).getByRole("checkbox", { name: "路面" }));
    await waitFor(() => expect(drawn(ROAD_AVOIDANCE_ROLE)).toBe(false));
    await user.keyboard("{Escape}");
    expect(onMap()).toHaveAttribute("aria-pressed", "false");
    await user.click(onMap());
    await waitFor(() => expect(drawn(ROAD_AVOIDANCE_ROLE)).toBe(true));
    await user.click(screen.getByRole("tab", { name: translate("route.settingsTabs.weights") }));
    await waitFor(() => expect(drawn(ROAD_AVOIDANCE_ROLE)).toBe(false));
    await user.click(screen.getByRole("tab", { name: MAP_OVERLAY_GROUP_LABELS.road }));
    expect(onMap()).toHaveAttribute("aria-pressed", "false");
    await user.click(screen.getByRole("button", { name: translate("map.overlay.listName") }));
    expect(coloring("roadColoringByClass")).toBeChecked();
    expect(within(list()).getByRole("checkbox", { name: "路面" })).not.toBeChecked();

    // 一覧で避け方ごとにして層を出すと、避け方の色で塗る。
    await user.click(coloring("roadColoringByAvoidance"));
    await user.click(within(list()).getByRole("checkbox", { name: "路面" }));
    await waitFor(() => expect(drawn(ROAD_AVOIDANCE_ROLE)).toBe(true));
    expect(drawn("surface")).toBe(false);

    // 凡例の行に避け方を添え、凡例のチェックで塗る道を絞る（通るの舗装も灰で塗るので、両方を外すと何も塗らない）。
    await user.click(
      within(list()).getByRole("button", { name: translate("map.legend.rowDetails", { label: "路面" }) }),
    );
    expect(within(list()).getByText(avoidanceLevelName("avoid"))).toBeInTheDocument();
    expect(within(list()).getByText(avoidanceLevelName("pass"))).toBeInTheDocument();
    await user.click(within(list()).getByRole("checkbox", { name: "砂利" }));
    await user.click(within(list()).getByRole("checkbox", { name: "舗装" }));
    await waitFor(() => expect(drawn(ROAD_AVOIDANCE_ROLE)).toBe(false));
    await user.click(within(list()).getByRole("checkbox", { name: "砂利" }));
    await waitFor(() => expect(drawn(ROAD_AVOIDANCE_ROLE)).toBe(true));

    // 段ごとのチェックは、出している層のその段の行のチェックをまとめて切り替え、押した段の名前を短く出す。右端は全部の段。
    const levels = () => within(list()).getByRole("group", { name: translate("map.overlay.levelChecks") });
    const level = (key: "prefer" | "pass" | "avoid") =>
      within(levels()).getByRole("checkbox", { name: avoidanceLevelName(key) });
    const allLevels = () => within(levels()).getByRole("checkbox", { name: translate("map.overlay.allLevels") });
    const row = (label: string) => within(list()).getByRole("checkbox", { name: label });
    expect(level("avoid")).toBeChecked();
    expect(level("pass")).not.toBeChecked();
    expect(level("prefer")).toBeDisabled();
    expect(allLevels()).toHaveAttribute("aria-checked", "mixed");
    await user.click(allLevels());
    expect(row("舗装")).toBeChecked();
    await user.click(allLevels());
    expect(row("砂利")).not.toBeChecked();
    await waitFor(() => expect(drawn(ROAD_AVOIDANCE_ROLE)).toBe(false));
    await user.click(level("avoid"));
    expect(within(levels()).getByText(avoidanceLevelName("avoid"))).toBeInTheDocument();
    expect(row("砂利")).toBeChecked();
    expect(row("舗装")).not.toBeChecked();
    await waitFor(() => expect(drawn(ROAD_AVOIDANCE_ROLE)).toBe(true));

    // 種類ごとに戻すと、区分の色で描き、避け方を変える口を出さない。
    await user.click(coloring("roadColoringByClass"));
    await waitFor(() => expect(drawn("surface")).toBe(true));
    expect(drawn(ROAD_AVOIDANCE_ROLE)).toBe(false);
    expect(within(list()).queryByRole("button", { name: translate("map.overlay.openRoadTab") })).toBeNull();

    // 「避け方を変える」で一覧を閉じて道路タブを開く。
    await user.click(coloring("roadColoringByAvoidance"));
    await user.click(within(list()).getByRole("button", { name: translate("map.overlay.openRoadTab") }));
    expect(screen.queryByRole("dialog", { name: translate("map.overlay.listName") })).toBeNull();
    expect(screen.getByRole("tab", { name: MAP_OVERLAY_GROUP_LABELS.road })).toHaveAttribute("aria-selected", "true");
    expect(drawn(ROAD_AVOIDANCE_ROLE)).toBe(true);
  });
});

describe("端末の保存値", () => {
  it("使わなくなった保存値は、画面を開くと端末から消す", () => {
    localStorage.setItem("ridecompass:saved-courses", JSON.stringify([{ name: "週末", loop: true, distance: "30" }]));

    renderHome();

    expect(localStorage.getItem("ridecompass:saved-courses")).toBeNull();
  });
});
