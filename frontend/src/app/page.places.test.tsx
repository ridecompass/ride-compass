/**
 * `app/page.tsx`——トップページのうち、地図に置く地点。
 *
 * 見ること: ピンを押しても消えずルート設定ではその地点を選ぶこと、閉じている間は地点の名前のあるピンだけが小窓を開き押せる見た目を
 * 持つこと、名前のある点は押すと置かずに小窓を開き、その「ここを地点にする」でどの画面からでも置いた地点が地図に立ち、行にその名前が出ること、地点の行を押して開く小窓で探した候補をその役割で
 * 地図に立てること、スマホで地点を探す画面を開いている間のブラウザの「戻る」でその画面だけを閉じること、周回の間は置いた目的地を地図にも行にも出さず
 * 地図を押しても目的地にしないで、外すと戻すこと、保存済みの地点を小窓から選び直せること。条件の札の吹き出しを開いたまま地図を
 * 押すと、吹き出しを閉じるだけで地点を置かないこと。
 *
 * ここで見ないもの: 地図を押したときの意味をどのパネルが決めるか・区間を押したときは`app/page.map.test.tsx`が見る。地点の小窓を開いたまま
 * 実ブラウザの地図を押すと閉じるだけで置かないことは`e2e/destination.spec.ts`が見る。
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
  selectDestination,
  serveHome,
  type User,
  pointRowName,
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
  it("ピンを押しただけでは消えず、ルート設定ではその地点を選び、閉じている間は呼び名しか無いピンは小窓を開かず押せる見た目にもしない", async () => {
    const { user } = renderHome();
    await selectDestination(user);
    clickMap(DESTINATION);
    await user.click(screen.getByRole("button", { name: pointRowName(ORIGIN_NAME, translate("common.here")) }));
    await user.keyboard("{Escape}");

    const [destinationPin] = marksAt(DESTINATION);
    await user.click(destinationPin.element);
    expect(marksAt(DESTINATION)).toHaveLength(1);
    expect(screen.getByRole("button", { name: pointRowName(DESTINATION_NAME, MAP_PLACED) })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));
    await user.click(destinationPin.element);
    expect(marksAt(DESTINATION)).toHaveLength(1);
    expect(screen.queryByRole("group", { name: translate("map.popup.pointHeader") })).toBeNull();
    expect(destinationPin.element.style.cursor).toBe("default");
  });

  it("名前のある点を押すと小窓を開き、「ここを地点にする」でどの画面からでもルート設定へ移って、選んでいる地点をその点へその名前で置く。小窓を開いている間に何も無い所を押すと閉じるだけ", async () => {
    const shop: Coordinates = { latitude: 35.71, longitude: 139.71 };
    const pointed = [
      {
        layer: sceneLayerId(POINT_TILE_SOURCES.poi.sourceId, "supply_poi"),
        properties: { name: "角の店", kind: "convenience" },
        geometry: { type: "Point", coordinates: [shop.longitude, shop.latitude] },
      } satisfies PointedFeature,
    ];
    const pointPopup = () => screen.queryByRole("group", { name: translate("map.popup.pointHeader") });
    const placeSpot = () => user.click(screen.getByRole("button", { name: translate("map.popup.placeSpot") }));
    const { user } = renderHome();
    await user.click(screen.getByRole("button", { name: translate("map.overlay.listName") }));
    await user.click(screen.getByRole("checkbox", { name: "補給・休憩" }));
    await user.keyboard("{Escape}");

    await addWaypointRow(user);
    // 条件のタブでも、点を押すと置かずに小窓を開く。開いている間に何も無い所を押すと、閉じるだけで置かない。
    clickMap(ELSEWHERE, pointed);
    expect(pointPopup()).toBeInTheDocument();
    clickMap(ELSEWHERE);
    expect(pointPopup()).toBeNull();
    expect(marksAt(ELSEWHERE)).toHaveLength(0);

    // 押した所は絵の端でも、点そのものの位置へ置く。
    clickMap(ELSEWHERE, pointed);
    await placeSpot();
    expect(pointPopup()).toBeNull();
    expect(marksAt(shop)).toHaveLength(1);
    expect(screen.getByRole("button", { name: pointRowName(WAYPOINT_1_NAME, "角の店") })).toBeInTheDocument();

    // 板を閉じている間に開いた小窓からも置け、ルート設定の条件へ移る。
    await selectDestination(user);
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));
    clickMap(shop, pointed);
    await placeSpot();
    expect(marksAt(shop)).toHaveLength(2);
    expect(screen.getByRole("button", { name: pointRowName(DESTINATION_NAME, "角の店") })).toBeInTheDocument();
    // 地図の印は役割の名前で見分けられる。
    const [waypointMark, destinationMark] = marksAt(shop).map(({ element }) => element);
    expect(waypointMark).toHaveAccessibleName(WAYPOINT_1_NAME);
    expect(destinationMark).toHaveAccessibleName(DESTINATION_NAME);
    expect(screen.getByRole("img", { name: ORIGIN_NAME })).toBeInTheDocument();

    // 閉じている間、ピンは押せる物に数えない（呼び名と名前は、ピンの形と地点の行で分かる）。
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));
    expect(destinationMark.style.cursor).toBe("default");
    await user.click(destinationMark);
    expect(pointPopup()).toBeNull();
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
        await addWaypointRow(user);
        clickMap(ELSEWHERE);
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

  it("条件の札の吹き出しを開いたまま地図を押すと、吹き出しを閉じるだけで地点を置かず、閉じてから押すと置く", async () => {
    const { user } = renderHome();
    await addWaypointRow(user);
    await user.click(
      screen.getByRole("button", {
        name: new RegExp(`^${translate("route.routeForm.distanceChip", { loop: "true", value: "" })}`),
      }),
    );
    const loopLength = () => screen.queryByRole("slider", { name: translate("route.routeForm.loopLength") });
    expect(loopLength()).toBeInTheDocument();

    clickMap(ELSEWHERE);
    expect(loopLength()).toBeNull();
    expect(marksAt(ELSEWHERE)).toEqual([]);

    clickMap(ELSEWHERE);
    expect(marksAt(ELSEWHERE)).toHaveLength(1);
  });

  it("周回にすると置いた目的地を地図にも地点の行にも出さず、地図を押しても目的地にせず、周回を外すとその目的地が戻る", async () => {
    const { user } = renderHome();
    await selectDestination(user);
    clickMap(DESTINATION);

    await chooseShape(user, "loop");
    expect(marksAt(DESTINATION)).toEqual([]);
    expect(screen.queryByRole("button", { name: new RegExp(`^${pointRowName(DESTINATION_NAME, "")}`) })).toBeNull();
    clickMap(ELSEWHERE);
    expect(screen.getByRole("button", { name: pointRowName(ORIGIN_NAME, MAP_PLACED) })).toBeInTheDocument();
    expect(marksAt(DESTINATION)).toEqual([]);

    await chooseShape(user, "destination");
    expect(marksAt(DESTINATION)).toHaveLength(1);
    expect(screen.getByRole("button", { name: pointRowName(DESTINATION_NAME, MAP_PLACED) })).toBeInTheDocument();
  });

  it("地図で置いた地点を選んでいる間だけ、そのピンの横に地点を保存する入口を出し、現在地の出発地と探して置いた地点には出さない", async () => {
    onBackend("GET", "/api/place-search", () => Response.json({ candidates: [SENSOJI] }));
    const savePlaced = { name: translate("route.pointRow.savePlaced") };
    const { user } = renderHome();
    await selectDestination(user);
    clickMap(DESTINATION);
    const save = within(marksAt(DESTINATION)[0].element).getByRole("button", savePlaced);
    await user.click(save);
    expect(save).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: pointRowName(ORIGIN_NAME, translate("common.here")) }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", savePlaced)).toBeNull();

    await user.click(screen.getByRole("button", { name: pointRowName(DESTINATION_NAME, MAP_PLACED) }));
    const list = await searchSensoji(user, DESTINATION_NAME);
    await user.click(within(list).getByRole("button", { name: /^浅草寺/ }));
    expect(screen.getByRole("button", { name: pointRowName(DESTINATION_NAME, "浅草寺") })).toBeInTheDocument();
    expect(within(marksAt(SENSOJI)[0].element).queryByRole("button", savePlaced)).toBeNull();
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
