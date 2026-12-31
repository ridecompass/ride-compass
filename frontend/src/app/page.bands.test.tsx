/**
 * `app/page.tsx`——トップページのうち、走りたい所を地図に描くこと。
 *
 * 見ること: 地図の「道指定」で描くモードに入ると、地図の上の部品を隠して描く間のボタンを出し、「なるべく通る」が入っていてすぐなぞれ、なぞった線を、
 * 完了のあとも地図に残して、生成の要求に描いた向きの線のまま載せること。走行中に描き始めても、走りの下の帯ごと隠すこと。1本描くとペンが切れること。描き終えた線か、ペンを切って押した線を直せて、何も無い所を押すと選びを外して描く前に開いた小窓を閉じ、すべて削除は確かめの窓で削除を
 * 押したときだけ線を消すこと。条件を出している間に地図の線を押すと、
 * ペンを切ったまま描くモードに入り、向きを逆にすると次の要求の線が逆向きになり、消すと載せないこと。ペンの太さを1段太くすると、同じ倍率で描いた線の幅が太さの比で広がること。
 * 「必ず通る」で地図の2か所を押すと、間を道でつなぐ口へ送り、返った道を経由地に置いて生成へ道として送り、候補がその道の通れない所を
 * つないだら一覧の道の行に出すこと。その候補では、理由を出して「編集」を押せないこと。
 *
 * ここで見ないもの: 線をなぞる操作そのもの（地図をなぞる部品 Terra Draw に任せる）——描き終えた合図だけを代役で起こす。
 * 描いた線がどの道を安くするか → backend の `tests/test_map_marks.py`・`tests/test_route_generation_behavior.py`。
 * 帯のほかの要求の形 → `features/route/useRouteGeneration.test.ts`。
 * 道のつなぎ方（押した点と直しの線をどう道でつなぐか）→ backend の `tests/test_route_generation_behavior.py`。
 *
 * 差し替えたもの: backend の応答（網の層）、地図の描画（`maplibre-gl`）、地図をなぞる部品（`terra-draw`）。
 */
import { translate } from "@/i18n/config";
import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BAND_NUMBER_PROPERTY } from "@/features/map/scene/groups/bands";
import { sceneLayerId, sceneSourceId } from "@/features/map/scene/sceneBuilders";
import {
  FIRST,
  bandTagFocusable,
  pointRowName,
  HERE,
  LOOP_CONDITIONS,
  candidateCards,
  clearAll,
  clickMap,
  generate,
  renderHome,
  route,
  serveHome,
} from "@/testing/homePage";
import { mapOnScreen } from "@/testing/maplibre";
import { settle } from "@/testing/settle";
import { heldReplies, onBackend } from "@/testing/backendServer";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import type { Coordinates, RouteGenerateRequest } from "@/types/route";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

/** 地図をなぞる部品の代役が受けた、描き終えたときの手続きと、そのとき返す線。 */
const drawing = vi.hoisted(() => ({
  finish: null as ((id: string) => void) | null,
  line: null as unknown,
}));

vi.mock("terra-draw", () => ({
  TerraDraw: class {
    on(event: string, listener: (id: string) => void) {
      if (event === "finish") drawing.finish = listener;
    }
    start() {}
    stop() {
      drawing.finish = null;
    }
    setMode() {}
    getSnapshotFeature() {
      return drawing.line;
    }
    removeFeatures() {}
  },
  TerraDrawFreehandLineStringMode: class {},
}));
vi.mock("terra-draw-maplibre-gl-adapter", () => ({ TerraDrawMapLibreGLAdapter: class {} }));

/** 描いた線（西から東へ）。 */
const PATH: Coordinates[] = [
  { latitude: HERE.latitude, longitude: HERE.longitude },
  { latitude: HERE.latitude + 0.001, longitude: HERE.longitude + 0.01 },
];
const BAND_LAYER = sceneLayerId(sceneSourceId("ride-bands"), "bandHit");
/** 帯の幅が上限・下限で止まらない倍率で見る範囲（王子駅のあたり）。 */
const NEAR = { west: 139.73, south: 35.75, east: 139.75, north: 35.76 };

/** 地図をなぞって`path`を描き終える（ペンが入っている間だけ、なぞる部品が動いている）。 */
function drawLine(path: Coordinates[]) {
  drawing.line = { geometry: { type: "LineString", coordinates: path.map((p) => [p.longitude, p.latitude]) } };
  act(() => drawing.finish!("line"));
}

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

/** PC の左の列で「ルート設定」を触って、地図を押したときの意味を条件の側にする。 */
async function touchConditions(user: ReturnType<typeof renderHome>["user"]) {
  await user.click(
    screen.getByRole("button", { name: pointRowName(translate("common.pin.origin"), translate("common.here")) }),
  );
  await user.keyboard("{Escape}");
}

function sentBands(): RouteGenerateRequest["map_marks"] {
  return (jobs.submitted.at(-1)!.body as RouteGenerateRequest).map_marks;
}

describe("走りたい所を描く", () => {
  it("描くモードで描いた線を地図に残して生成の要求に描いた向きで載せ、あとから地図の線を押すと、その線を選んだ描くモードに戻って向きを逆にでき、消すと載せない", async () => {
    const { user } = renderHome();
    await user.click(await screen.findByRole("button", { name: translate("map.band.drawLabel") }));

    // 描く間は地図の上の部品を隠し、描き始めからペンが入っていてすぐなぞれる。1本描くとペンが切れる。
    expect(screen.queryByRole("button", { name: translate("map.locate.label") })).toBeNull();
    const pen = screen.getByRole("button", { name: translate("map.band.prefer") });
    expect(pen).toHaveAttribute("aria-pressed", "true");
    drawLine(PATH);
    expect(pen).toHaveAttribute("aria-pressed", "false");
    expect(drawing.finish).toBeNull();
    const finish = () => user.click(screen.getByRole("button", { name: translate("map.band.finish") }));
    await finish();
    expect(mapOnScreen().sourceFeatures("ride-bands")).toHaveLength(1);

    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    expect(sentBands()).toEqual([{ kind: "ride_band", path: PATH, width_m: expect.any(Number) }]);

    // 線を直すのは条件を触っている間（候補を見ている間に地図を押すと、区間の小窓が開く）。
    await touchConditions(user);
    clickMap(PATH[0], [{ layer: BAND_LAYER, properties: { [BAND_NUMBER_PROPERTY]: 1 } }]);
    expect(screen.queryByRole("button", { name: translate("map.locate.label") })).toBeNull();
    expect(drawing.finish).toBeNull();
    await user.click(screen.getByRole("button", { name: translate("map.band.reverse") }));
    await finish();
    expect(screen.queryByRole("button", { name: translate("map.band.remove") })).toBeNull();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(jobs.submitted).toHaveLength(2));
    expect(sentBands()?.[0].path).toEqual([...PATH].reverse());

    await touchConditions(user);
    clickMap(PATH[0], [{ layer: BAND_LAYER, properties: { [BAND_NUMBER_PROPERTY]: 1 } }]);
    await user.click(screen.getByRole("button", { name: translate("map.band.remove") }));
    expect(mapOnScreen().sourceFeatures("ride-bands")).toHaveLength(0);
    await finish();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(jobs.submitted).toHaveLength(3));
    expect(sentBands()).toBeUndefined();
  });

  it("描き終えた線か、ペンを切って押した線を直すボタンが押せて、何も無い所を押すかペンを入れると押せなくなり（何も無い所なら前に開いた小窓も）、すべて削除は確かめの窓で削除を押したときだけ線を消す", async () => {
    const { user } = renderHome();
    /** 地図の線を選んでいて、直せるか。 */
    const removable = () => {
      const button = screen.queryByRole("button", { name: translate("map.band.remove") });
      return button !== null && !(button as HTMLButtonElement).disabled;
    };
    const spotActions = () => screen.queryByRole("group", { name: translate("map.popup.spotActions") });
    clickMap(PATH[1]);
    expect(spotActions()).not.toBeNull();
    await user.click(await screen.findByRole("button", { name: translate("map.band.drawLabel") }));
    const pen = screen.getByRole("button", { name: translate("map.band.prefer") });
    drawLine(PATH);
    await user.click(pen);
    drawLine(PATH);
    expect(removable()).toBe(true);
    clickMap(PATH[1]);
    expect(removable()).toBe(false);
    expect(spotActions()).toBeNull();
    clickMap(PATH[0], [{ layer: BAND_LAYER, properties: { [BAND_NUMBER_PROPERTY]: 1 } }]);
    expect(removable()).toBe(true);
    await user.click(pen);
    expect(removable()).toBe(false);
    await user.click(pen);

    const clear = screen.getByRole("button", { name: translate("map.band.clear") });
    await user.click(clear);
    await user.click(screen.getByRole("button", { name: translate("common.cancel") }));
    expect(mapOnScreen().sourceFeatures("ride-bands")).toHaveLength(2);
    await user.click(clear);
    await user.click(screen.getByRole("button", { name: translate("map.band.clearConfirm") }));
    expect(mapOnScreen().sourceFeatures("ride-bands")).toHaveLength(0);
  });

  it("走行中に帯の「ルート」で出したパネルから描き始めても、走りの下の帯ごと地図の上の部品を隠し、描き終えると戻す。入れたままのペンは描き終えると切れる", async () => {
    const { user } = renderHome();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    const rideProfile = () => screen.queryByRole("region", { name: translate("ride.bottom.profile") });
    expect(rideProfile()).not.toBeNull();

    await user.click(screen.getByRole("button", { name: translate("ride.routePanels") }));
    await touchConditions(user);
    await user.click(screen.getByRole("button", { name: translate("map.band.drawLabel") }));
    expect(rideProfile()).toBeNull();
    expect(drawing.finish).not.toBeNull();
    await user.click(screen.getByRole("button", { name: translate("map.band.finish") }));
    expect(rideProfile()).not.toBeNull();
    expect(drawing.finish).toBeNull();
  });

  it("描ける数まで描いたあとに描き直しに入って線を消しても、押すまでペンは入らない", async () => {
    const { user } = renderHome();
    const press = (name: string) => user.click(screen.getByRole("button", { name }));
    await user.click(await screen.findByRole("button", { name: translate("map.band.drawLabel") }));
    drawLine(PATH);
    for (let count = 1; count < routeGenerateConfig.max_map_marks; count++) {
      await press(translate("map.band.prefer"));
      drawLine(PATH);
    }
    await press(translate("map.band.finish"));
    await press(translate("map.band.drawLabel"));
    await press(translate("map.band.undo"));
    expect(drawing.finish).toBeNull();
    await press(translate("map.band.prefer"));
    expect(drawing.finish).not.toBeNull();
  });

  it("ペンの太さを1段太くして描くと、同じ倍率でも太さの比だけ広い帯を送る", async () => {
    const { user } = renderHome();
    act(() => mapOnScreen().moveTo(NEAR, 15));
    await user.click(await screen.findByRole("button", { name: translate("map.band.drawLabel") }));
    const pen = screen.getByRole("button", { name: translate("map.band.prefer") });
    drawLine(PATH);
    await user.click(pen);
    await user.click(screen.getByRole("button", { name: translate("map.band.widthShort") }));
    await user.click(screen.getByRole("radio", { name: translate("map.band.widthLevel.middle") }));
    drawLine(PATH);
    await user.click(screen.getByRole("button", { name: translate("map.band.finish") }));

    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    const [thin, middle] = sentBands()!.map((band) => band.width_m);
    expect(middle / thin).toBeCloseTo(2);
  });

  it("必ず通るを入れて地図の2か所を押すと、間を道でつないで経由地の道に置いて生成に道として送り、候補が通れない所をつないだら一覧の道の行に出す。その候補は理由を出して編集を押せない", async () => {
    const { user } = renderHome();
    /** 押した2か所と、それをつないだ道の形。 */
    const [start, end] = PATH;
    const line = [start, { latitude: start.latitude, longitude: end.longitude }, end];
    const connected = onBackend("POST", "/api/routes/road-line", () =>
      Response.json({ points: [start, end], line, length_km: 1.2 }),
    );
    await user.click(await screen.findByRole("button", { name: translate("map.band.drawLabel") }));
    drawLine(PATH);
    const must = screen.getByRole("button", { name: translate("map.band.must") });
    await user.click(must);
    expect(must).toHaveAttribute("aria-pressed", "true");

    clickMap(start);
    expect(connected).toHaveLength(0);
    clickMap(end);
    await waitFor(() => expect(mapOnScreen().sourceFeatures("drawn-roads")).toHaveLength(1));
    expect(connected.map(({ body }) => (body as { points: Coordinates[] }).points)).toEqual([[start, end]]);
    // 引いた道を戻しても「必ず通る」が選ばれて見え、戻す先が帯へ移らない。
    await user.click(screen.getByRole("button", { name: translate("map.band.undo") }));
    expect(mapOnScreen().sourceFeatures("drawn-roads")).toHaveLength(0);
    expect(mapOnScreen().sourceFeatures("ride-bands")).toHaveLength(1);
    expect(must).toHaveAttribute("aria-pressed", "true");
    clickMap(start);
    clickMap(end);
    await waitFor(() => expect(mapOnScreen().sourceFeatures("drawn-roads")).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("map.band.finish") }));

    // 入り直すと「なるべく通る」が選ばれて見え、「戻す」はその種類（帯）にだけ効く。
    await user.click(screen.getByRole("button", { name: translate("map.band.drawLabel") }));
    expect(screen.getByRole("button", { name: translate("map.band.prefer") })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: translate("map.band.undo") }));
    expect(mapOnScreen().sourceFeatures("ride-bands")).toHaveLength(0);
    expect(mapOnScreen().sourceFeatures("drawn-roads")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: translate("map.band.finish") }));

    const reverse = screen.getByRole("button", {
      name: translate("route.pointList.reverseRoad", { title: translate("common.pin.waypoint", { label: "1" }) }),
    });
    const row = reverse.closest("li")!;
    expect(row).not.toHaveAttribute("data-state", "joined");

    jobs.respond([route("joined", { road_joins: [2] })], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    expect((jobs.submitted.at(-1)!.body as RouteGenerateRequest).waypoints).toEqual([{ points: [start, end], line }]);
    expect(row).toHaveAttribute("data-state", "joined");
    expect(screen.getByRole("button", { name: translate("route.edit.heading") })).toBeDisabled();
    expect(screen.getByText(translate("route.edit.refusal.roadWaypoint"))).toBeInTheDocument();
  });

  it("道をつなぐ答えを待つ間に別の道具を選ぶと、届いた道は置くが、選んだ道具はそのまま残す", async () => {
    const { user } = renderHome();
    const [start, end] = PATH;
    const held = heldReplies();
    onBackend("POST", "/api/routes/road-line", held.reply);
    await user.click(await screen.findByRole("button", { name: translate("map.band.drawLabel") }));
    await user.click(screen.getByRole("button", { name: translate("map.band.must") }));
    clickMap(start);
    clickMap(end);
    const pen = screen.getByRole("button", { name: translate("map.band.prefer") });
    await user.click(pen);
    expect(pen).toHaveAttribute("aria-pressed", "true");

    await held.answer(0, Response.json({ points: [start, end], line: [start, end], length_km: 1.2 }));
    await waitFor(() => expect(mapOnScreen().sourceFeatures("drawn-roads")).toHaveLength(1));
    expect(pen).toHaveAttribute("aria-pressed", "true");
  });

  it("道をつなぐ答えを待つ間に「クリア」すると、後から届いた道を置かない", async () => {
    const { user } = renderHome();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    const [start, end] = PATH;
    const held = heldReplies();
    onBackend("POST", "/api/routes/road-line", held.reply);
    await touchConditions(user);
    await user.click(await screen.findByRole("button", { name: translate("map.band.drawLabel") }));
    await user.click(screen.getByRole("button", { name: translate("map.band.must") }));
    clickMap(start);
    clickMap(end);
    await user.click(screen.getByRole("button", { name: translate("map.band.finish") }));
    await clearAll(user);

    await held.answer(0, Response.json({ points: [start, end], line: [start, end], length_km: 1.2 }));
    await settle();
    expect(mapOnScreen().sourceFeatures("drawn-roads")).toHaveLength(0);
  });
});

describe("描く間と、ルート編集・候補・ロック", () => {
  const drawButton = () => screen.queryByRole("button", { name: translate("map.band.drawLabel") });
  const locateShown = () => screen.queryByRole("button", { name: translate("map.locate.label") }) !== null;

  it("「道指定」を開いたまま「編集」で始めると、描く間を終えて地図の上の部品を戻し、編集の間は「ルート設定」を触っても「道指定」を出さない", async () => {
    const { user } = renderHome();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await touchConditions(user);
    await user.click(drawButton()!);
    expect(locateShown()).toBe(false);

    await user.click(screen.getByRole("button", { name: translate("route.edit.heading") }));
    expect(locateShown()).toBe(true);
    expect(drawing.finish).toBeNull();
    await touchConditions(user);
    expect(drawButton()).toBeNull();
  });

  it("描く間に候補が届いても、描いた線を地図に出したまま、押して選び直せる", async () => {
    const { user } = renderHome();
    const removable = () =>
      !screen.getByRole<HTMLButtonElement>("button", { name: translate("map.band.remove") }).disabled;
    await user.click(await screen.findByRole("button", { name: translate("map.band.drawLabel") }));
    drawLine(PATH);
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));

    expect(mapOnScreen().sourceFeatures("ride-bands")).toHaveLength(1);
    clickMap(PATH[1]);
    expect(removable()).toBe(false);
    clickMap(PATH[0], [{ layer: BAND_LAYER, properties: { [BAND_NUMBER_PROPERTY]: 1 } }]);
    expect(removable()).toBe(true);
  });

  it("走行中にロックすると、描いた線の札を押せない", async () => {
    const { user } = renderHome();
    await user.click(await screen.findByRole("button", { name: translate("map.band.drawLabel") }));
    drawLine(PATH);
    await user.click(screen.getByRole("button", { name: translate("map.band.finish") }));
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    await user.click(screen.getByRole("button", { name: translate("ride.routePanels") }));
    await touchConditions(user);

    expect(bandTagFocusable(1)).toBe(true);
    await user.click(screen.getByRole("button", { name: translate("ride.lock.label") }));
    expect(bandTagFocusable(1)).toBe(false);
  });
});
