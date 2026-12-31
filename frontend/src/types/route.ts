import type { components, paths } from "./generated/api";

type Schemas = components["schemas"];
/** 応答が1つのモデルではなく、状態で形の変わる共用体の口は、口の応答の型をそのまま引く。 */
type GetJson<P extends keyof paths> = paths[P] extends {
  get: { responses: { 200: { content: { "application/json": infer T } } } };
}
  ? T
  : never;

export type Coordinates = Schemas["Coordinates"];

/** 地点（出発地・経由地・目的地）の役割。 */
export type PinRole = "origin" | "waypoint" | "destination";
/** 地図の小窓から置く先。役のどれか・この端末に保存。 */
export type SpotPlacement = PinRole | "save";
/** 地図の小窓のボタンが要る、押した所の状態: この端末に保存しているか（「保存」は、保存済みなら押すと保存をやめる）・
 * 経由地が生成の受け付ける数に達しているか（「経由」を押せない）。 */
export type SpotState = { saved: boolean; waypointsFull: boolean };

/** 選んでいる地点。地図のタップはこの地点を置く。経由地の`index`がnullなのは、新しく足す経由地。 */
export type PointTarget = { role: "origin" } | { role: "destination" } | { role: "waypoint"; index: number | null };

/** 走りたい所として地図に描いた帯。線は描いた向き（描き始めが始まり）で、幅は描いたときの指の太さを地上の長さにしたもの。 */
export interface RideBand {
  readonly path: readonly Coordinates[];
  readonly widthM: number;
}

/** 必ず通る道を直すために引いた線（`line`は引いた向きの順、`half_m`は線から沿うとみなす幅）。 */
export type DrawnLine = Schemas["DrawnLine"];

/** 必ず通る道として引いた道（経由地の道）。`points`と`line`はつなぐ口が返したまま、`drawn`は直すために引いた線（引いた順）。
 * `id`は引いた道を見分ける番号で、並べ替えても変わらない。 */
export interface DrawnRoad {
  readonly id: number;
  readonly points: readonly Coordinates[];
  readonly line: readonly Coordinates[];
  readonly drawn: readonly DrawnLine[];
  readonly lengthKm: number;
}

/** 置いた経由地: 点か、必ず通る道。 */
export type PlacedWaypoint = Coordinates | DrawnRoad;

/** 位置情報の出所。"manual"は地図のタップで出発地点を置いたもの。 */
export type LocationSource = "geolocation" | "default" | "manual";

export type RouteSegmentDetail = Schemas["RouteSegmentDetail"];
/** 道の並び（ルートの区間か、地図で押した道）の、どう走るかによらない事実。`RouteSegmentDetail`はこれにルートで決まるものを足したもの。 */
export type SectionFacts = Schemas["SectionFacts"];

export type RouteCandidate = Schemas["RouteCandidate"];
export type RouteTurn = Schemas["RouteTurn"];
/** 住所の検索で当たった地点の候補。 */
export type PlaceCandidate = Schemas["PlaceCandidate"];
export type PenaltyBreakdown = Schemas["PenaltyBreakdown"];

/** 地図上で押された区間と、押された地点（マーカーを置く位置）。区間は地図のfeatureのpropertiesから
 * 組み直すので、`segment.geometry`はnull。 */
export interface SelectedRouteSegment {
  segment: RouteSegmentDetail;
  latitude: number;
  longitude: number;
}

export type RouteGenerateRequest = Schemas["RouteGenerateRequest"];
/** 押した点を道でつなぐ要求と、つないだ道。 */
export type RoadLineRequest = Schemas["RoadLineRequest"];
export type RoadLine = Schemas["RoadLine"];
/** ルート編集で頼む、今のルートへの変更1つ。 */
export type RouteChange = Schemas["RouteEdit"]["change"];
/** 変更の前と後のルートで、対応する道の範囲（km）。 */
export type RoadSpan = Schemas["RoadSpan"];
export type HardSpot = Schemas["HardSpot"];
export type RouteGenerateJobStatusResponse = GetJson<"/api/routes/generate/{job_id}">;

export type RoadAvoidanceOverride = Schemas["RoadAvoidanceOverride"];
/** 代償の全体に掛けるつまみと、費用の軸ごとの倍率。 */
export type CostPreference = Schemas["CostPreference-Output"];

// 実際に適用された条件のエコー。
export type GenerationConditions = Schemas["GenerationConditions"];

export type ClientConfigResponse = Schemas["ClientConfigResponse"];
export type CostAxisCatalogResponse = Schemas["CostAxisCatalogResponse"];
/** 道の区分。正本は管理DBで、画面の設定（`/api/client-config`）が公開した分け方を解決した形で配る。 */
export type RoadClassCatalog = Schemas["RoadClassCatalog"];
export type RoadMapLayerView = Schemas["RoadMapLayerView"];
export type RoadClassView = Schemas["RoadClassView"];
export type RoadAvoidanceView = Schemas["RoadAvoidanceView"];

export type JmaTileIndexResponse = GetJson<"/api/jma-tile-index">;

// 材料ごとの欠損割合。GET /api/admin/material-catalog/coverageの応答。
export type MaterialCoverageResponse = Schemas["MaterialCoverageReport"];
export type MaterialCoverageEntry = MaterialCoverageResponse["materials"][number];

// 本番DBの状態。GET /api/admin/db-statusの応答。
export type DbStatusResponse = Schemas["DbStatusReport"];
