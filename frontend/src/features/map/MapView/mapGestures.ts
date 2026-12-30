/**
 * 地図に触れた操作が、小窓を開く「タップ」か「長押し」か、地図を動かす操作（ずらす・2本の指・流れている地図を止める）かの判断（決まりは
 * `docs/modules/frontend/map-popups.md`「地図を押したときと地図の小窓」の「押したとき」）。マウスで押せる物に当たったタップは待たずに
 * 受け、指のタップと何も無い所のタップは、ダブルタップの1回目でないと確かめてから受けるよう呼ぶ側に待たせる。長押しは MapLibre の`contextmenu`
 * （マウスの右ボタンと、指1本を置き続けた押し）で受ける。
 *
 * 地図にもブラウザにも時計にも触れず、MapLibre の地図の出来事を受けて、呼ぶ側がすることを返す。出来事の並びは W3C の仕様が決めるものを
 * 前提にする（Touch Events: 2本目の指は`touchstart`を出し、`touchend`の`touches`は離した指を含まず、指の操作をクリックと解釈したら
 * `touchend`のあとに`mousedown`・`mouseup`・`click`をこの順に、`touchend`の位置で出す。指の操作をクリックと解釈しないときと`touchend`が
 * 取り消されたときは出さない。UI Events: `click`の前にはいつも`mousedown`が来る）。
 */

import { TAP_TOLERANCE_PX } from "@/components/BaseMap/baseMap";

type Point = { readonly x: number; readonly y: number };

/** 受ける地図の出来事。`fingers`は今触れている指の数（`TouchEvent.touches`）。`onMap`は押し始めが地図の絵の上か（地図の上に
 * 置いた部品（地点のピン等）の上でないか）。`hitsTarget`は押した所に押せる物があるか。`byUser`は利用者の操作で動いたか（元の出来事を持つか）。 */
export type MapGestureEvent =
  | { readonly type: "touchstart"; readonly at: Point; readonly fingers: number; readonly onMap: boolean }
  | {
      readonly type: "touchmove" | "touchend" | "touchcancel";
      readonly at: Point;
      readonly fingers: number;
    }
  | { readonly type: "mousedown"; readonly at: Point; readonly onMap: boolean }
  | { readonly type: "click"; readonly hitsTarget: boolean }
  | { readonly type: "contextmenu" | "moveend" }
  | { readonly type: "movestart"; readonly byUser: boolean };

/** 呼ぶ側がすること。`tap`・`longPress`はすぐ開く。`waitTap`はダブルタップの1回目でないと確かめてから開く。 */
export type MapGestureAction = "tap" | "waitTap" | "longPress";

interface Press {
  readonly start: Point;
  /** 指の押しか（マウスでないか）。 */
  readonly byFinger: boolean;
  /** 指を置いている間（指の押しだけ）。 */
  held: boolean;
  /** 地図の絵の上で押し始めたか。 */
  readonly onMap: boolean;
  /** タップにも長押しにもしない押し（ずらした・2本の指・流れている地図を止めた・長押しになった）。 */
  spent: boolean;
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** 1つの地図の押しの判断。 */
export class MapGestures {
  private press: Press | null = null;
  private userMoving = false;
  /** 指を離した所。互換のマウスの出来事を待っている間だけ持つ。指を離したあとの最初の`mousedown`がこの所に来れば、その押しの続き。
   * 互換の出来事が来ない指の押し（クリックと解釈されない・`touchend`が取り消された押し）のあとの本物のマウスの押しは、別の所に来る。 */
  private compatMouseAt: Point | null = null;

  /** 出来事を受け、呼ぶ側がすることを返す。 */
  handle(event: MapGestureEvent): MapGestureAction | null {
    const press = this.press;
    switch (event.type) {
      case "touchstart":
        this.compatMouseAt = null;
        if (event.fingers > 1) this.spend();
        else this.startPress(event.at, true, event.onMap);
        return null;
      case "touchmove":
        if (press?.held === true && !press.spent) {
          if (distance(event.at, press.start) > TAP_TOLERANCE_PX) this.spend();
        }
        return null;
      case "touchend":
      case "touchcancel":
        // 指が0になったら押しが終わる。互換のマウスの出来事は、指を離したとき（中断でなく）だけ来る。
        if (press?.held === true && event.fingers === 0) {
          press.held = false;
          this.compatMouseAt = event.type === "touchend" ? event.at : null;
        }
        return null;
      case "mousedown": {
        // 互換のマウスの出来事の座標は、丸めで指の座標から少しずれうるので、押しと同じ幅まで同じ所と見る。
        const compat = this.compatMouseAt !== null && distance(event.at, this.compatMouseAt) <= TAP_TOLERANCE_PX;
        this.compatMouseAt = null;
        if (!compat) this.startPress(event.at, false, event.onMap);
        return null;
      }
      case "movestart":
        if (event.byUser) this.userMoving = true;
        return null;
      case "moveend":
        this.userMoving = false;
        return null;
      case "click":
        if (press?.spent === true) return null;
        // 指のタップは押せる物の上でも待つ。すぐ開くと、開いた小窓が2回目の指の下へ入るか、小窓のための地図の寄せで
        // MapLibre がタップの数えを捨て、ダブルタップが拡大にならない。
        return event.hitsTarget && press?.byFinger !== true ? "tap" : "waitTap";
      case "contextmenu":
        // 長押しになった押しは、離したあとのクリックをタップにしない。地図の上に置いた部品で始めた押しは、地図の長押しにしない
        // （MapLibre は、部品から地図の器へ伝わった指の押しも、置き続ければ`contextmenu`にする）。
        if (press?.spent === true) return null;
        this.spend();
        return press?.onMap === false ? null : "longPress";
    }
  }

  /** 押しを始める。押し始めに地図が流れていたら、流れを止めた触れで、タップにも長押しにもならない。 */
  private startPress(at: Point, held: boolean, onMap: boolean) {
    this.press = { start: at, byFinger: held, held, onMap, spent: this.userMoving };
  }

  private spend() {
    if (this.press !== null) this.press.spent = true;
  }
}
