/**
 * `app/page.tsx`——トップページのうち、地図に置く地点。
 *
 * 見ること: ピンを押すとその位置の地点の小窓を開き、立て直さないこと、名前のある点は押すと置かずに小窓を開き、そのボタンでどの画面からでも
 * 置いた地点が地図に立ち、行にその名前が出ること、小窓の「保存」で押した所を保存・保存をやめること、地点の行を押して開く小窓で探した
 * 候補をその役割で地図に立てること、スマホで地点を探す画面を開いている間のブラウザの「戻る」でその画面だけを閉じること、周回の間は
 * 置いた目的地を地図にも行にも出さず、外すと戻すこと、保存済みの地点を小窓から選び直せること。条件の札の吹き出しを開いたまま地図を
 * 押すと、吹き出しを閉じるだけで地点の小窓を開かないこと。
 *
 * ここで見ないもの: 何も無い所・区間を押したときは`app/page.map.test.tsx`が見る。地点を探す小窓を開いたまま実ブラウザの地図を押すと
 * 閉じるだけなことは`e2e/destination.spec.ts`が見る。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POINT_TILE_SOURCES } from "@/features/map/scene/groups/points";
import { sceneLayerId } from "@/features/map/scene/sceneBuilders";
import { onBackend } from "@/testing/backendServer";
import {
  DESTINATION,
  ELSEWHERE,
  chooseShape,
  clickMap,
  marksAt,
  renderHome,
  useMobileLayout,
  placeOnMap,
  serveHome,
  spotButton,
  type User,
  pointRowName,
  openOverlayList,
} from "@/testing/homePage";
import { type PointedFeature } from "@/testing/maplibre";
import type { Coordinates } from "@/types/route";
import { translate } from "@/i18n/config";

/** 地点の呼び名。 */
const ORIGIN_NAME = translate("common.pin.origin");
const DESTINATION_NAME = translate("common.pin.destination");
const WAYPOINT_1_NAME = translate("common.pin.waypoint", { label: "1" });
const NEW_WAYPOINT_NAME = translate("route.points.newWaypoint");
const UNSET = translate("route.points.unset");
const MAP_PLACED = translate("route.points.mapPlaced");

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

beforeEach(() => {
  serveHome();
});

const SENSOJI = {
  kind: "facility",
  level: "point",
  name: "浅草寺",
  area: "台東区浅草二丁目",
  latitude: 35.7148,
  longitude: 139.7967,
} as const;

/** 「経由地を追加」で足す行を出す（小窓は開かない）。 */
async function addWaypointRow(user: User) {
  await user.click(screen.getByRole("button", { name: translate("route.pointList.addWaypoint") }));
}

/** 小窓で浅草寺を探し、候補の一覧を返す。 */
async function searchSensoji(user: User, title: string) {
  await user.type(screen.getByRole("searchbox", { name: translate("route.search.input", { title }) }), "浅草寺{Enter}");
  return screen.findByRole("list", { name: translate("route.search.candidates") });
}

describe("地図に置く地点", () => {
  it("ピンを押すと、板を閉じている間もその位置の地点の小窓を開き、ピンを立て直さない。小窓のボタンでそこにほかの地点も置ける", async () => {
    const { user } = renderHome();
    await placeOnMap(user, DESTINATION, "destination");
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));

    await user.click(marksAt(DESTINATION)[0].element);
    expect(marksAt(DESTINATION)).toHaveLength(1);
    await user.click(spotButton("origin"));

    expect(marksAt(DESTINATION)).toHaveLength(2);
    expect(screen.getByRole("button", { name: pointRowName(ORIGIN_NAME, MAP_PLACED) })).toBeInTheDocument();
  });

  it("ピンはボタンの役割を持ち、キーボードでフォーカスしてEnterを押すと、その位置の地点の小窓を開く", async () => {
    const { user } = renderHome();
    await placeOnMap(user, DESTINATION, "destination");
    expect(screen.queryByRole("group", { name: translate("map.popup.spotActions") })).toBeNull();

    act(() => screen.getByRole("button", { name: DESTINATION_NAME }).focus());
    await user.keyboard("{Enter}");
    await user.click(spotButton("origin"));

    expect(marksAt(DESTINATION)).toHaveLength(2);
  });

  it("名前のある点を押すと小窓を開き、そのボタンでどの画面からでもルート設定へ移って、その点へその名前で置く。小窓を開いている間に何も無い所を押すと閉じるだけ", async () => {
    const shop: Coordinates = { latitude: 35.71, longitude: 139.71 };
    const pointed = [
      {
        layer: sceneLayerId(POINT_TILE_SOURCES.poi.sourceId, "supply_poi"),
        properties: { name: "角の店", kind: "convenience" },
        geometry: { type: "Point", coordinates: [shop.longitude, shop.latitude] },
      } satisfies PointedFeature,
    ];
    const pointPopup = () => screen.queryByRole("group", { name: translate("map.popup.pointHeader") });
    const { user } = renderHome();
    await openOverlayList(user);
    await user.click(screen.getByRole("checkbox", { name: "補給・休憩" }));
    await user.keyboard("{Escape}");

    // 点を押すと置かずに小窓を開く。開いている間に何も無い所を押すと、閉じるだけ。
    clickMap(ELSEWHERE, pointed);
    expect(pointPopup()).toBeInTheDocument();
    clickMap(ELSEWHERE);
    expect(pointPopup()).toBeNull();
    expect(marksAt(ELSEWHERE)).toHaveLength(0);

    // 押した所は絵の端でも、点そのものの位置へ置く。
    clickMap(ELSEWHERE, pointed);
    await user.click(spotButton("waypoint"));
    expect(pointPopup()).toBeNull();
    expect(marksAt(shop)).toHaveLength(1);
    expect(screen.getByRole("button", { name: pointRowName(WAYPOINT_1_NAME, "角の店") })).toBeInTheDocument();

    // 板を閉じている間に開いた小窓からも置け、ルート設定の条件へ移る（周回なら目的地へ向かう形に替える）。
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));
    clickMap(shop, pointed);
    await user.click(spotButton("destination"));
    expect(marksAt(shop)).toHaveLength(2);
    expect(screen.getByRole("button", { name: pointRowName(DESTINATION_NAME, "角の店") })).toBeInTheDocument();
    // 地図の印は役割の名前で見分けられる。
    const [waypointMark, destinationMark] = marksAt(shop).map(({ element }) => element);
    expect(waypointMark).toHaveAccessibleName(WAYPOINT_1_NAME);
    expect(destinationMark).toHaveAccessibleName(DESTINATION_NAME);
    expect(screen.getByRole("button", { name: ORIGIN_NAME })).toBeInTheDocument();
  });

  it.each([
    [
      ORIGIN_NAME,
      async (user: User) =>
        user.click(screen.getByRole("button", { name: pointRowName(ORIGIN_NAME, translate("common.here")) })),
      pointRowName(ORIGIN_NAME, "浅草寺"),
    ],
    [
      NEW_WAYPOINT_NAME,
      async (user: User) => {
        await addWaypointRow(user);
        await user.click(screen.getByRole("button", { name: pointRowName(NEW_WAYPOINT_NAME, UNSET) }));
      },
      pointRowName(WAYPOINT_1_NAME, "浅草寺"),
    ],
    [
      WAYPOINT_1_NAME,
      async (user: User) => {
        await placeOnMap(user, ELSEWHERE, "waypoint");
        await user.click(screen.getByRole("button", { name: pointRowName(WAYPOINT_1_NAME, MAP_PLACED) }));
      },
      pointRowName(WAYPOINT_1_NAME, "浅草寺"),
    ],
    [
      DESTINATION_NAME,
      async (user: User) => {
        await chooseShape(user, "destination");
        await user.click(screen.getByRole("button", { name: pointRowName(DESTINATION_NAME, UNSET) }));
      },
      pointRowName(DESTINATION_NAME, "浅草寺"),
    ],
  ] as const)(
    "%sの行を押して開く小窓で探した候補を選ぶと、その役割で地図に立てて小窓を閉じる",
    async (title, open, placed) => {
      onBackend("GET", "/api/place-search", () => Response.json({ candidates: [SENSOJI] }));
      const { user } = renderHome();
      await open(user);

      const list = await searchSensoji(user, title);
      await user.click(within(list).getByRole("button", { name: /^浅草寺/ }));

      expect(marksAt(SENSOJI)).toHaveLength(1);
      expect(screen.getByRole("button", { name: placed })).toBeInTheDocument();
      expect(screen.queryByRole("dialog", { name: translate("route.search.find", { title }) })).toBeNull();
    },
  );

  it("スマホで地点を探す画面を開いている間にブラウザの「戻る」を押すと、その画面だけを閉じて打った文字を消す", async () => {
    useMobileLayout();
    onBackend("GET", "/api/place-search", () => Response.json({ candidates: [SENSOJI] }));
    const { user } = renderHome();
    await chooseShape(user, "destination");
    await user.click(screen.getByRole("button", { name: pointRowName(DESTINATION_NAME, UNSET) }));
    await searchSensoji(user, DESTINATION_NAME);

    act(() => window.history.back());

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: translate("route.search.find", { title: DESTINATION_NAME }) }),
      ).toBeNull(),
    );
    expect(screen.getByRole("button", { name: pointRowName(DESTINATION_NAME, UNSET) })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("button", { name: pointRowName(DESTINATION_NAME, UNSET) }));
    expect(
      screen.getByRole("searchbox", { name: translate("route.search.input", { title: DESTINATION_NAME }) }),
    ).toHaveValue("");
  });

  it("条件の札の吹き出しを開いたまま地図を押すと、吹き出しを閉じるだけで地点の小窓を開かず、閉じてから押すと開く", async () => {
    const { user } = renderHome();
    const spotActions = () => screen.queryByRole("group", { name: translate("map.popup.spotActions") });
    await user.click(
      screen.getByRole("button", {
        name: new RegExp(`^${translate("route.routeForm.distanceChip", { loop: "true", value: "" })}`),
      }),
    );
    const loopLength = () => screen.queryByRole("slider", { name: translate("route.routeForm.loopLength") });
    expect(loopLength()).toBeInTheDocument();

    clickMap(ELSEWHERE);
    expect(loopLength()).toBeNull();
    expect(spotActions()).toBeNull();

    clickMap(ELSEWHERE);
    expect(spotActions()).toBeInTheDocument();
  });

  it("周回にすると置いた目的地を地図にも地点の行にも出さず、周回を外すとその目的地が戻る", async () => {
    const { user } = renderHome();
    await placeOnMap(user, DESTINATION, "destination");

    await chooseShape(user, "loop");
    expect(marksAt(DESTINATION)).toEqual([]);
    expect(screen.queryByRole("button", { name: new RegExp(`^${pointRowName(DESTINATION_NAME, "")}`) })).toBeNull();

    await chooseShape(user, "destination");
    expect(marksAt(DESTINATION)).toHaveLength(1);
    expect(screen.getByRole("button", { name: pointRowName(DESTINATION_NAME, MAP_PLACED) })).toBeInTheDocument();
  });

  it("地図の小窓の「保存」は、押した所をピンを立てずに辺りの名前で保存し（名前の無い所を2か所保存しても両方残る）、保存済みの所では押されている形で出して、押すと保存をやめる", async () => {
    const NEAR = { ...ELSEWHERE, latitude: ELSEWHERE.latitude + 0.001 };
    onBackend("GET", "/api/place-area", ({ query }) =>
      Response.json({ area: Number(query.latitude) === NEAR.latitude ? "大手町" : "丸の内" }),
    );
    const { user } = renderHome();
    clickMap(ELSEWHERE);
    expect(spotButton("save")).toHaveAttribute("aria-pressed", "false");
    await user.click(spotButton("save"));
    expect(marksAt(ELSEWHERE)).toEqual([]);
    await placeOnMap(user, NEAR, "save");

    clickMap(ELSEWHERE);
    await waitFor(() => expect(spotButton("save")).toHaveAttribute("aria-pressed", "true"));
    await user.click(spotButton("save"));
    clickMap(NEAR);
    expect(spotButton("save")).toHaveAttribute("aria-pressed", "true");

    // 開いている小窓は、何も無い所を押すと閉じるだけ。
    clickMap(ELSEWHERE);
    clickMap(ELSEWHERE);
    expect(spotButton("save")).toHaveAttribute("aria-pressed", "false");
  });

  it("候補の☆で保存済みの地点は、目的地を消したあとも小窓から選び直せる", async () => {
    onBackend("GET", "/api/place-search", () => Response.json({ candidates: [SENSOJI] }));
    const { user } = renderHome();
    await chooseShape(user, "destination");
    await user.click(screen.getByRole("button", { name: pointRowName(DESTINATION_NAME, UNSET) }));
    const list = await searchSensoji(user, DESTINATION_NAME);
    await user.click(within(list).getByRole("button", { name: translate("route.search.save", { name: "浅草寺" }) }));
    await user.click(within(list).getByRole("button", { name: /^浅草寺/ }));
    await user.click(
      screen.getByRole("button", { name: translate("route.pointList.remove", { title: DESTINATION_NAME }) }),
    );
    expect(marksAt(SENSOJI)).toEqual([]);

    await user.click(screen.getByRole("button", { name: pointRowName(DESTINATION_NAME, UNSET) }));
    const saved = screen.getByRole("list", { name: translate("route.savedPlaces.storedName") });
    await user.click(within(saved).getByRole("button", { name: /^浅草寺/ }));

    expect(marksAt(SENSOJI)).toHaveLength(1);
    expect(screen.getByRole("button", { name: pointRowName(DESTINATION_NAME, "浅草寺") })).toBeInTheDocument();
  });
});
