import { translate } from "@/i18n/config";
import type { CSSProperties } from "react";
import { GoalFlagIcon, StartFlagIcon } from "@/components/ui/icons/icons";
import palette from "@/types/generated/palette.json";
import type { PinRole } from "@/types/route";

// 地点（出発地・経由地・目的地）の印。**地図のピンと、ルート設定パネルの地点の印は同じ図形**
// ——パネルとピンが同じものを指していることを、色と形だけで読めるようにする。外形はどの役割も同じ白い丸で、
// 役割は中の記号（出発地はスタートの旗・経由地は番号・目的地はゴールの旗）と、その色で見分ける。

/** 印の丸の面（どの役割も、どのテーマでも同じ）。 */
export const PIN_MARK_BACKGROUND = palette.semantic.pin_face;

/** 印の記号の色（役割ごと）。 */
const PIN_MARK_COLOR: Record<PinRole, string> = {
  origin: palette.semantic.pin_origin,
  waypoint: palette.semantic.pin_waypoint,
  destination: palette.semantic.pin_destination,
};

/** 出発地の印の色（位置が未取得の間は灰色にする）。 */
const ORIGIN_MARK_FALLBACK_COLOR = palette.semantic.pin_origin_unresolved;

/** 出発地の印の色を、位置が取れているかで選ぶ（パネルの印と地図のピンが同じ色になるように1か所で決める）。 */
export function originMarkColor(located: boolean): string {
  return located ? PIN_MARK_COLOR.origin : ORIGIN_MARK_FALLBACK_COLOR;
}

/** 地点の呼び名（地図のピンの読み上げ名・地点の一覧の行と小窓の見出し）。経由地は訪問の順の番号を添える（「経由地2」）。 */
export function pinMarkName(role: PinRole, label?: string): string {
  if (role === "origin") return translate("common.pin.origin");
  if (role === "destination") return translate("common.pin.destination");
  return translate("common.pin.waypoint", { label: label ?? "" });
}

interface PinMarkProps {
  role: PinRole;
  /** 経由地の中に出す番号（地図もパネルも訪問の順）。 */
  label?: string;
  /** 記号の大きさ。数は px、文字は CSS の長さ。 */
  size: number | string;
  /** 出発地の記号の色（位置が取れていない間の灰色を渡す）。ほかの役割は役割の色。 */
  originColor?: string;
  /** 印の丸の縁を破線にし、まわりに広がる輪を点滅させるか。 */
  blinking?: boolean;
}

/** 印の中身（丸の中の記号）。パネルの地点と、地図のピン（Markerの要素へportalで差し込む）が使う。 */
export function PinMark({ role, label, size, originColor = PIN_MARK_COLOR.origin, blinking }: PinMarkProps) {
  const color = role === "origin" ? originColor : PIN_MARK_COLOR[role];
  const length = typeof size === "number" ? `${size}px` : size;
  return (
    // 印の大きさは印が持つ（押せる所の中でも、記号を字の大きさに合わせる土台に従わない）。
    <span
      className="inline-flex items-center justify-center leading-none font-bold [&_svg]:size-(--pin-size)!"
      style={{ color, fontSize: `round(calc(${length} * 0.8), 1px)`, "--pin-size": length } as CSSProperties}
    >
      {role === "origin" ? <StartFlagIcon /> : role === "destination" ? <GoalFlagIcon /> : label}
      {blinking && (
        <>
          <span className="absolute inset-0 rounded-full border-2 border-dashed border-current" />
          <span className="absolute -inset-1 animate-ping rounded-full border-3 border-current motion-reduce:animate-none" />
        </>
      )}
    </span>
  );
}
