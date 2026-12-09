import { avoidanceLevelOf, isPainted } from "@/lib/roadAvoidance";
import { costPreferenceDescription } from "@/features/route/costPreference";
import type { CostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import type { ClientConfig } from "@/lib/clientConfig";
import type { Coordinates, CostPreference, RoadAvoidanceOverride } from "@/types/route";
import { withEntryFirst } from "@/lib/storedList";
import { translate } from "@/i18n/config";

/** 生成の条件（「ルート設定」の入力）。いまの条件・保存・呼び出しが同じこの形を使う。出発地は位置の持ち主が持つので含まず、
 * その日の走行条件（出発時刻・想定速度）と、生成した候補も持たない。 */
export interface GenerationConditionsSnapshot {
  /** 周回か（終点を出発地にする）。周回の間も`destination`は覚えておき、外すと戻す。 */
  loop: boolean;
  /** 目的地へ向かうとき、距離の目標を決めるか（周回はいつも決める。`targetsDistance`）。外している間も距離の入力は残す
   * （入れ直すと前の値に戻る）。 */
  distanceTargeted: boolean;
  /** 距離の入力（文字列のまま。「ルート設定」が持つ形）。 */
  distance: string;
  /** 候補数の入力（同上）。 */
  maxRoutes: string;
  waypoints: Coordinates[];
  /** 置いた目的地（周回の間は覚えておくだけで使わない）。 */
  destination: Coordinates | null;
  /** 代償の全体に掛けるつまみと、費用の軸ごとの倍率。 */
  costPreference: CostPreference;
  /** 道の区分の行ごとに選んだ避け方（選んでいない行は無い）。 */
  roadAvoidance: RoadAvoidanceOverride;
}

/** 名前を付けて保存した生成の条件。 */
export interface SavedCondition extends GenerationConditionsSnapshot {
  name: string;
  /** 地図で置いた出発地。nullは「現在地から」で、呼び出したときの現在地から生成する。 */
  origin: Coordinates | null;
}

/** 距離の刻み（km）。backendは0より大きい距離を受け付けるが、画面は狙った値へ合わせやすいよう、この刻みで選ばせる。
 * 距離の入力の下限も1刻み分。 */
export const DISTANCE_STEP_KM = 5;

/** 作るルートの形の名前（条件タブの2択と、保存した条件の名前・説明が同じ名前で呼ぶ）。 */
export const ROUTE_SHAPE_NAMES = {
  loop: translate("route.shape.loop"),
  destination: translate("route.shape.destination"),
} as const;

/** 距離の目標を送るか。周回はいつも長さを決めて作り、目的地へ向かうときだけ決めないこともできる。 */
export function targetsDistance(conditions: Pick<GenerationConditionsSnapshot, "loop" | "distanceTargeted">): boolean {
  return conditions.loop || conditions.distanceTargeted;
}

/** 名前と説明が読む、ルートの形の条件。 */
type RouteShapeConditions = Pick<GenerationConditionsSnapshot, "loop" | "distanceTargeted" | "distance"> & {
  waypoints: readonly Coordinates[];
};

// 名前と説明が並べる、ルートの形。
function routeShape(conditions: RouteShapeConditions) {
  return {
    shape: ROUTE_SHAPE_NAMES[conditions.loop ? "loop" : "destination"],
    distance: targetsDistance(conditions)
      ? translate("route.savedConditions.distance", { distance: conditions.distance })
      : null,
    waypoints:
      conditions.waypoints.length > 0
        ? translate("route.savedConditions.waypoints", { count: String(conditions.waypoints.length) })
        : null,
  };
}

/** 名前の欄に最初から入れておく仮の名前（周回か目的地か・距離の目標・経由地の数。並んでいる候補を作った条件の要約にも使う）。 */
export function suggestedConditionName(conditions: RouteShapeConditions): string {
  const { shape, distance, waypoints } = routeShape(conditions);
  return [shape, distance, waypoints].filter((part) => part !== null).join(" ");
}

/** 保存の前と一覧の行に並べる、何が保存されるかの説明（出発地は`originDescription`）。 */
interface ConditionsDescription {
  /** 周回か目的地か・距離の目標・経由地・候補数。 */
  route: string;
  /** つまみと、標準でない軸の倍率（全部標準なら「標準」）。 */
  costPreference: string;
  /** 地図に塗る段（指定なしでない段）を選んだ行の名前を段ごとに（選べない行は含めない）。 */
  exclusions: string;
}

function routeDescription(conditions: GenerationConditionsSnapshot): string {
  const { shape, distance, waypoints } = routeShape(conditions);
  return [
    distance === null ? shape : `${shape} ${distance}`,
    waypoints,
    translate("route.savedConditions.maxRoutes", { count: conditions.maxRoutes }),
  ]
    .filter((part) => part !== null)
    .join(translate("common.listSeparator"));
}

// 段ごとに「段の名前 行の名前・…」を、倍率の大きい段から並べる。行と段は画面の設定が配るもので、届く前は「なし」になる。
function exclusionsDescription(roadAvoidance: RoadAvoidanceOverride, catalog: ClientConfig): string {
  const { levels, rows } = catalog.roadClasses.avoidance;
  const parts = levels
    .filter(isPainted)
    .toReversed()
    .flatMap(({ key: level, label: levelLabel }) => {
      const labels = rows
        .filter((row) => row.selectable && avoidanceLevelOf(row, roadAvoidance) === level)
        .map(({ label }) => label);
      return labels.length === 0 ? [] : [`${levelLabel} ${labels.join(translate("common.listSeparator"))}`];
    });
  return parts.length === 0
    ? translate("route.savedConditions.none")
    : parts.join(translate("route.savedConditions.levelSeparator"));
}

export function describeConditions(
  conditions: GenerationConditionsSnapshot,
  catalog: ClientConfig,
  costCatalog: CostAxisCatalog,
): ConditionsDescription {
  return {
    route: routeDescription(conditions),
    costPreference: costPreferenceDescription(conditions.costPreference, costCatalog),
    exclusions: exclusionsDescription(conditions.roadAvoidance, catalog),
  };
}

/** 出発地の扱いの名前（`fixed`は保存した地点から作る）。 */
export function originDescription(fixed: boolean): string {
  return translate("route.savedConditions.originKind", { fixed: String(fixed) });
}

/** 保存した一覧へ1件を入れる。同じ名前の件は上書きする。 */
export function withSavedCondition(list: SavedCondition[], entry: SavedCondition): SavedCondition[] {
  return withEntryFirst(list, entry, (saved) => saved.name === entry.name);
}
