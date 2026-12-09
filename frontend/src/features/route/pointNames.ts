import { pinMarkName } from "@/components/PinMark/PinMark";
import { translate } from "@/i18n/config";
import type { Coordinates, PinRole, PlaceCandidate, PointTarget } from "@/types/route";

/** 地図で置いた地点の名前（探して置いた名前の無い地点）と、その出どころ。 */
const MAP_PLACED = translate("route.points.mapPlaced");

interface PointNamesInputs {
  waypoints: readonly Coordinates[];
  destination: Coordinates | null;
  /** 地点が、探して・名前のある点で置いたときの位置のままなら、その候補。 */
  foundAt: (at: Coordinates | null) => PlaceCandidate | null;
  /** 出発地が、探して置いたときの位置のままなら、その候補。 */
  originFound: PlaceCandidate | null;
  /** 出発地を手で置いてあるか。 */
  originManual: boolean;
  /** 出発地が実際の位置か（現在地を取れたか、手で置いたか）。 */
  originLocated: boolean;
  /** 出発地の位置と、地点の位置から引いた辺り（引いていない・引けなければnull）。渡すと、名前を持たない地点を辺りで呼ぶ。 */
  areas?: { origin: Coordinates; areaOf: (at: Coordinates) => string | null };
}

/**
 * 地点の名前。探して置いた地点は候補の名前、地図で置いた地点は辺り（引けていなければ「地図で指定した地点」）、手で置いていない出発地は
 * 「現在地（辺り）」（取れていなければそう言う——「現在地」と出ている出発地は、本当に取れた位置である）、目的地が無ければ「未設定」。
 * 辺りは`areas`を渡したときだけ使う。
 */
export function pointNames(inputs: PointNamesInputs): { origin: string; waypoints: string[]; destination: string } {
  const { waypoints, destination, foundAt, originFound, originManual, originLocated, areas } = inputs;
  const areaOf = (at: Coordinates) => areas?.areaOf(at) ?? null;
  const placed = (at: Coordinates) => areaOf(at) ?? MAP_PLACED;
  const originArea = areas === undefined ? null : areaOf(areas.origin);
  const current =
    originArea === null ? translate("common.here") : translate("route.points.currentIn", { area: originArea });
  return {
    origin:
      originFound?.name ??
      (originManual ? (originArea ?? MAP_PLACED) : originLocated ? current : translate("route.points.notLocated")),
    waypoints: waypoints.map((point) => foundAt(point)?.name ?? placed(point)),
    destination:
      destination === null ? translate("route.points.unset") : (foundAt(destination)?.name ?? placed(destination)),
  };
}

/** 地点の呼び名（出発地／経由地2／目的地／新しい経由地）。 */
export function pointTitle(target: PointTarget): string {
  if (target.role !== "waypoint") return pinMarkName(target.role);
  return target.index === null
    ? translate("route.points.newWaypoint")
    : pinMarkName("waypoint", String(target.index + 1));
}

/** 見つけた地点を新しく置ける役割（メニューの並び）。 */
const PLACING_ROLES: readonly PinRole[] = ["origin", "waypoint", "destination"];

/** 探した候補を選ぶと、その地点に何が起きるか。 */
export function chooseResultOf(target: PointTarget): string {
  if (target.role === "waypoint" && target.index !== null)
    return translate("route.points.replace", { title: pointTitle(target) });
  return translate(`route.points.placing.${target.role}.result`);
}

/** 地図で置く操作（小窓のチップと地点の行）の、そのあとの置き方の文。 */
export function placeOnMapUsage(title: string): string {
  return translate("route.points.placeOnMapUsage", { title });
}

/** 見つけた地点（保存した地点）を新しく置ける先とその名前と、置けないか。経由地は上限まで置いてあれば、目的地は周回の間は置けない。 */
export function newPlacings({ waypointsFull, loop }: { waypointsFull: boolean; loop: boolean }): {
  role: PinRole;
  label: string;
  disabled: boolean;
}[] {
  const disabled: Record<PinRole, boolean> = { origin: false, waypoint: waypointsFull, destination: loop };
  return PLACING_ROLES.map((role) => ({
    role,
    label: translate(`route.points.placing.${role}.label`),
    disabled: disabled[role],
  }));
}
