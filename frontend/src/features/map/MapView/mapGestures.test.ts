// @vitest-environment node
/**
 * `features/map/MapView/mapGestures.ts`——地図に触れた操作が、タップか長押しか地図を動かす操作か。
 *
 * 見るもの: 決まり（`docs/modules/frontend/map-popups.md`「地図を押したときと地図の小窓」の「押したとき」）のとおり、地図を動かす
 * 操作（ずらす・2本の指・流れている地図を止める）はタップにも長押しにもならず、それ以外の1回の押しは、離したときにタップとして
 * （指の押しと何も無い所の押しは待ってから）、MapLibre の`contextmenu`で長押しとして受けること。出来事の並びは、モジュールの先頭に書いた W3C の仕様が
 * 決めるもの。
 *
 * ここで見ないもの: 待つタップの待つ時間・待つ間に地図が動き出したら受けないことと、地図の出来事を部品へ渡す結線と、決まった
 * 操作で開く物 → `app/page.popups.test.tsx`。
 */
import { describe, expect, it } from "vitest";

import { TAP_TOLERANCE_PX } from "@/components/BaseMap/baseMap";

import { MapGestures, type MapGestureEvent } from "./mapGestures";

const AT = { x: 100, y: 100 };
const right = (px: number) => ({ x: AT.x + px, y: AT.y });

const fingers = (n: number, at = AT) => ({ at, fingers: n });
/** `onMap: false`は、地図の上に置いた部品（地点のピン等）から始めた押し。 */
const touchStart = (n = 1, onMap = true): MapGestureEvent => ({ type: "touchstart", ...fingers(n), onMap });
const touchMove = (px: number): MapGestureEvent => ({ type: "touchmove", ...fingers(1, right(px)) });
const touchEnd = (left = 0, at = AT): MapGestureEvent => ({ type: "touchend", ...fingers(left, at) });
const mouseDownOn = (onMap: boolean, at = AT): MapGestureEvent => ({ type: "mousedown", at, onMap });
const mouseDown = mouseDownOn(true);
/** 指を離した所（`AT`）と別の所でのマウスの押し（指の押しの互換の出来事でない、本物のマウスの押し）。 */
const mouseDownElsewhere = mouseDownOn(true, right(TAP_TOLERANCE_PX + 1));
const click: MapGestureEvent = { type: "click", hitsTarget: true };
const contextMenu: MapGestureEvent = { type: "contextmenu" };
const flowing: MapGestureEvent = { type: "movestart", byUser: true };

/** 出来事を順に渡し、最後の出来事で返ったことを返す。 */
function play(...events: MapGestureEvent[]) {
  const g = new MapGestures();
  return events.map((event) => g.handle(event)).at(-1);
}

/** 指1本を置いて動かさずに離す（指のクリックのあとの互換のマウスの出来事も続ける）。 */
const FINGER_TAP = [touchStart(), touchEnd(), mouseDown, click];

describe("タップ", () => {
  it.each<[string, MapGestureEvent[], ReturnType<MapGestures["handle"]>]>([
    ["押せる物を指で押して同じ所で離した（ダブルタップの1回目でないと確かめてから受ける）", FINGER_TAP, "waitTap"],
    [
      "何も無い所を指で押して同じ所で離した",
      [touchStart(), touchEnd(), mouseDown, { type: "click", hitsTarget: false }],
      "waitTap",
    ],
    [
      "離すまでに動いたのが、地図をずらす幅まで",
      [touchStart(), touchMove(TAP_TOLERANCE_PX), touchEnd(), click],
      "waitTap",
    ],
    ["離すまでに、地図をずらす幅より動いた", [touchStart(), touchMove(TAP_TOLERANCE_PX + 1), touchEnd(), click], null],
    ["2本目の指が乗った", [touchStart(), touchStart(2), touchEnd(1), touchEnd(), click], null],
    ["押し始めに地図が利用者の操作で流れていた", [flowing, touchStart(), { type: "moveend" }, touchEnd(), click], null],
    ["押し始めに地図がプログラムで動いていた", [{ type: "movestart", byUser: false }, ...FINGER_TAP], "waitTap"],
    ["押せる物をマウスで押して同じ所で離した", [mouseDown, click], "tap"],
    ["何も無い所をマウスで押して同じ所で離した", [mouseDown, { type: "click", hitsTarget: false }], "waitTap"],
    [
      "指で押した互換のマウスの出来事が、丸めで指を離した所から少しずれた",
      [touchStart(), touchEnd(), mouseDownOn(true, right(TAP_TOLERANCE_PX)), click],
      "waitTap",
    ],
    ["指で押したあと、マウスで押せる物を押した", [...FINGER_TAP, mouseDown, click], "tap"],
    [
      "指で地図をずらしたあと（互換のマウスの出来事は来ない）、マウスで押せる物を押した",
      [touchStart(), touchMove(-TAP_TOLERANCE_PX - 1), touchEnd(0, right(-TAP_TOLERANCE_PX - 1)), mouseDown, click],
      "tap",
    ],
    [
      "指でダブルタップしたあと（MapLibre が2回目の`touchend`を取り消し、互換のマウスの出来事は来ない）、マウスで押せる物を押した",
      [...FINGER_TAP, touchStart(), touchEnd(), mouseDownElsewhere, click],
      "tap",
    ],
  ])("%s", (_, events, action) => {
    expect(play(...events)).toBe(action);
  });
});

describe("長押し", () => {
  it.each<[string, MapGestureEvent[], ReturnType<MapGestures["handle"]>]>([
    ["指1本を置き続けた（MapLibre が`contextmenu`を出す）", [touchStart(), contextMenu], "longPress"],
    ["マウスの右ボタンで押した", [mouseDown, contextMenu], "longPress"],
    ["押し始めに地図が利用者の操作で流れていた", [flowing, touchStart(), contextMenu], null],
    ["長押しになった押しを離したあとのクリック", [touchStart(), contextMenu, touchEnd(), mouseDown, click], null],
    ["地図の上の部品で指1本を置き続けた", [touchStart(1, false), contextMenu], null],
    [
      "地図の上の部品で置き続けた指を離したあとのクリック",
      [touchStart(1, false), contextMenu, touchEnd(), mouseDown, click],
      null,
    ],
    ["地図の上の部品をマウスの右ボタンで押した", [mouseDownOn(false), contextMenu], null],
  ])("%s", (_, events, action) => {
    expect(play(...events)).toBe(action);
  });
});
