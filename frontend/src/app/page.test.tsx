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
 * 保存済みの設定を呼び出して現在地へ戻す・実行中の「ルート生成」・取り直している間の「現在地に移動」・まとめてレイヤーを消す
 * 操作を押せるか）は1行の委譲なので見ない。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得（`navigator.geolocation`）、地図の描画（`maplibre-gl`）。
 * どれもテスト環境に無いものか、その手前の境界。地図は `@/testing/maplibre` の代役が受けたものを記録し、地図の操作
 * （押す・押した所に描かれている地物）はテストが代役から起こす。
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { onBackend, serveClientConfig, serveCostAxisCatalog } from "@/testing/backendServer";
import { AVOIDANCE_LEVELS, avoidanceRow, clientConfigResponse, roadClassCatalog } from "@/testing/clientConfig";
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
import type { Coordinates } from "@/types/route";
import { inspectorResult } from "@/testing/roadInspector";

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
        name: translate("route.generate.nameDirty", {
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
    // 道の窓は、送られた条件が走行条件と同じ（時刻は出発時刻を含むコマの印）ときだけ返す。
    onBackend("POST", "/api/region/road-inspector", ({ body }) => {
      const sent = body as { speed_kmh?: number; frame?: string };
      return sent.speed_kmh === 25 && sent.frame === "departure"
        ? Response.json(inspectorResult())
        : Response.json({ detail: "条件が違う" }, { status: 400 });
    });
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

    serveRoadsAt([{ at: HERE, properties: { feature_key: "1-0" } }]);
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));
    rightClickMap(HERE);
    expect(await screen.findByText(translate("map.roadInspector.addedSeconds", { seconds: "12" }))).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: translate("route.panels.open") }));
    jobs.respond([FIRST], LOOP_CONDITIONS);
    expect(await generate(user)).toMatchObject({ assumed_speed_kmh: 25, start_time: departure.toISOString() });
  });

  it("保存済みの設定は地図で置いた出発地を持ち、呼び出すとその出発地から生成する", async () => {
    const PLACED: Coordinates = { latitude: 35.65, longitude: 139.75 };
    const { user } = renderHome();
    // 保存も呼び出しも「保存済み」タブで行う（隠れたタブの中身も描いてあるので、ほかのタブにも保存のボタンがあれば、ボタンが2つに
    // 当たって落ちる）。
    const saveAs = async (name: string) => {
      await openDetails(user, translate("route.settingsTabs.saved"));
      const saveButton = screen.getByRole("button", { name: translate("route.savedConditions.save") });
      await user.click(saveButton);
      const dialog = screen.getByRole("dialog", { name: translate("route.savedConditions.save") });
      const nameInput = within(dialog).getByRole("textbox", { name: translate("route.savedConditions.name") });
      await user.clear(nameInput);
      await user.type(nameInput, name);
      await user.click(
        within(dialog).getByRole("button", {
          name: translate("route.savedConditions.submit", { overwriting: "false" }),
        }),
      );
    };
    const recall = async (name: string) => {
      await openDetails(user, translate("route.settingsTabs.saved"));
      await user.click(screen.getByRole("button", { name: translate("route.savedConditions.recall", { name }) }));
      await user.click(
        within(
          screen.getByRole("dialog", { name: translate("route.savedConditions.recallTitle", { name }) }),
        ).getByRole("button", {
          name: translate("route.savedConditions.apply"),
        }),
      );
    };
    const origin = (body: Record<string, unknown>) => ({ latitude: body.latitude, longitude: body.longitude });

    clickMap(PLACED);
    await saveAs("置いた所");
    await backToConditions(user);
    await user.click(screen.getByRole("button", { name: translate("route.pointList.resetOrigin") }));

    jobs.respond([FIRST], LOOP_CONDITIONS);
    await recall("置いた所");
    expect(origin(await generate(user))).toEqual(PLACED);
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

  it("ひな形を押すと負荷と道路の段がまとめてその設定になって生成の要求に載り、タブで変えると押した印が外れ、「標準」で両方とも標準に戻る", async () => {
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
    await openDetails(user, translate("route.settingsTabs.weights"));
    const profiles = () =>
      within(screen.getAllByRole("radiogroup", { name: translate("route.profilePicker.label") })[0]);
    const pressed = () => profiles().getByRole("radio", { checked: true }).textContent;

    expect(await screen.findAllByRole("radio", { name: "夜" })).not.toHaveLength(0);
    expect(pressed()).toBe(translate("route.settings.standard"));
    await user.click(profiles().getByRole("radio", { name: "夜" }));

    jobs.respond([FIRST], LOOP_CONDITIONS);
    const request = await generate(user);
    expect(request.cost_preference).toEqual({ strength: 1.5, multipliers: { vibration: 2 }, disabled_axes: [] });
    expect(request.road_avoidance).toEqual({ "surface.gravel": "avoid" });
    expect(pressed()).toBe("夜");

    await user.click(
      within(await totalScale()).getByRole("radio", {
        name: costLevelLabel(COST_STRENGTH_LEVELS, 2),
      }),
    );
    expect(profiles().queryByRole("radio", { checked: true })).toBeNull();

    await user.click(profiles().getByRole("radio", { name: translate("route.settings.standard") }));
    jobs.respond([FIRST], LOOP_CONDITIONS);
    const reset = await generate(user);
    expect(reset.cost_preference).toEqual({ strength: 1, multipliers: {}, disabled_axes: [] });
    expect(reset.road_avoidance).toEqual({});
  });

  it("端末に残った、今の費用の軸の一覧に無い軸の倍率と無効は、生成の要求に載らない（載せると backend が断る）", async () => {
    localStorage.setItem(
      "ridecompass:cost-preference",
      JSON.stringify({ strength: 1, multipliers: { ascent: 2, removed: 2 }, disabled_axes: ["gone", "vibration"] }),
    );
    const { user } = renderHome();
    await openDetails(user, translate("route.settingsTabs.weights"));
    await vibrationScale();

    jobs.respond([FIRST], LOOP_CONDITIONS);
    expect((await generate(user)).cost_preference).toEqual({
      strength: 1,
      multipliers: { ascent: 2 },
      disabled_axes: ["vibration"],
    });
  });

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
    await user.click(
      screen.getByRole("button", {
        name: translate("common.info.show", {
          name: translate("common.infoOf", { name: "全部" }),
        }),
      }),
    );
    expect(await screen.findByText(/\[甲・乙\]/)).toBeInTheDocument();
    await user.keyboard("{Escape}");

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

  it("「道路」タブの段は、タブを出していて「地図に表示」がONの間だけ地図の道に塗る", async () => {
    serveClientConfig(
      clientConfigResponse({
        road_classes: roadClassCatalog({
          avoidance: {
            levels: AVOIDANCE_LEVELS,
            sections: [{ key: "surface", label: "路面" }],
            rows: [avoidanceRow("surface.gravel", "surface", { default: "avoid" })],
          },
        }),
      }),
    );
    const { user } = renderHome();
    const painted = () =>
      mapOnScreen().visibleLayerIds().includes(sceneLayerId(ROAD_LINE_SOURCE_ID, ROAD_AVOIDANCE_ROLE));
    const onMap = () => screen.getByRole("checkbox", { name: translate("route.hardFilter.map") });

    await openDetails(user, MAP_OVERLAY_GROUP_LABELS.road);
    await waitFor(() => expect(painted()).toBe(true));
    await user.click(onMap());
    expect(painted()).toBe(false);
    await user.click(onMap());
    expect(painted()).toBe(true);
    await backToConditions(user);
    expect(painted()).toBe(false);
  });
});
