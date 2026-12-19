// 地図上の道を押したときに出す「この道の事実」。押した所に近い道の答え（`/api/region/roads-at`）の
// プロパティだけから作る。
//
// 値の対訳は生成物（materialCatalog）と点の分類の宣言から引く——
// 手書きで持つと、同じ値を地図のポップアップと管理画面で別の呼び方をすることになる。

import { PRIMARY_ATTRIBUTE_LABELS } from "@/features/map/layers/primaryAttributes";
import { translate } from "@/i18n/config";
import { valueMembers } from "@/lib/valueMembers";
import materialCatalog from "@/types/generated/material-catalog.json";
import regionTileConfig from "@/types/generated/region-tile-config.json";

/** 押した所に近い道の答えのプロパティ（列名→値）。材料の列の名前は材料カタログの`tile_property`、材料の外の列
 * （識別子・道路名）の名前は生成物`region-tile-config.json`の`roads_at.properties`が持ち、ここは列名を持たない。 */
export type RoadAtProperties = Readonly<Record<string, unknown>>;

const COLUMNS = regionTileConfig.roads_at.properties;

function textColumn(properties: RoadAtProperties, column: string): string | null {
  const value = properties[column];
  return typeof value === "string" && value ? value : null;
}

/** 押したフィーチャーそのものの識別子（同じ道の続いた区間の範囲）。**内訳を押した線と同じ区間で計算させる**ためにそのまま送る。 */
export function roadFeatureKey(properties: RoadAtProperties): string | null {
  return textColumn(properties, COLUMNS.feature_key);
}

/** 押した道の OSM の way id。 */
export function roadWayId(properties: RoadAtProperties): number | null {
  const value = properties[COLUMNS.way_id];
  return typeof value === "number" ? value : null;
}

export interface RoadFactRow {
  label: string;
  value: string;
  /** 値を持たず、当てはまるかだけの項目（一方通行）。当てはまる行だけを並べるので、あれば常に真。 */
  present?: true;
}

type Material = (typeof materialCatalog)[number];
/** 材料の値の対訳（タグに並べた値は値ごとの対訳を並べる）。対訳の無い値があればundefined。 */
function translatedValue(material: Material | undefined, value: string): string | undefined {
  const labels = material?.value_labels as Record<string, string> | undefined;
  const members = valueMembers(value).map((member) => labels?.[member]);
  return members.length > 0 && members.every((label) => label !== undefined)
    ? members.join(translate("common.listSeparator"))
    : undefined;
}

/** 窓に事実として出す材料を、窓の行の順に。どれをどう出すかは材料の宣言（`road_fact`）が持つ。 */
const FACT_MATERIALS = materialCatalog
  .flatMap((material) =>
    material.road_fact === null
      ? []
      : [{ material, fact: material.road_fact, notThis: new Set<string>(material.not_applicable_values) }],
  )
  .sort((a, b) => a.fact.order - b.fact.order);

/** 道路名。`name`（通称）と`ref`（路線番号）は独立したタグで、片方だけ持つwayが多い
 * （番号だけの国道・名前だけの市道）。両方あれば「名前[番号]」として1つに畳む。対訳表を持たない第三者編集の生値。 */
export function roadDisplayName(properties: RoadAtProperties): string | null {
  const name = textColumn(properties, COLUMNS.name);
  const ref = textColumn(properties, COLUMNS.ref);
  if (name && ref) return `${name}[${ref}]`;
  return name ?? ref;
}

/** 「項目: 値」の行。**値を持たない項目は行ごと出さない**——「なし」を並べると、
 * 実際に該当する項目が同じ密度の中に埋もれる。 */
export function roadFactRows(properties: RoadAtProperties): RoadFactRow[] {
  const rows: RoadFactRow[] = [];
  for (const { material, fact, notThis } of FACT_MATERIALS) {
    const value = properties[material.tile_property!];
    const label = material.name;
    if (typeof value === "boolean") {
      if (value) rows.push({ label, value: translate("map.roadInspector.present"), present: true });
    } else if (typeof value === "string" && value) {
      if (!notThis.has(value)) rows.push({ label, value: translatedValue(material, value) ?? value });
    } else if (fact.shown_when_missing) {
      rows.push({ label, value: translate("map.roadInspector.unknown") });
    }
  }
  return rows;
}

/** 上の帯に小さく添える、この道の事実の短い並び（値の呼び名と、当てはまる真偽の項目の名前）。 */
export function roadFactSummary(properties: RoadAtProperties): string[] {
  return roadFactRows(properties).map((row) => (row.present ? row.label : row.value));
}

/** 材料の宣言を、値をそのまま持つ OSM のタグのキー（`osm_key`）で引く。 */
const MATERIAL_BY_OSM_KEY = new Map(
  materialCatalog.flatMap((material) => (material.osm_key === null ? [] : [[material.osm_key, material]])),
);

/** 評価を取ったときに届くタグ（OSMのキー→値）を、日本語で読める行と、そのままの値に分ける。材料の対訳がある値は材料の名前と
 * 対訳で、数の値は一次属性の名前で行にする。ほかの値（英語の生の値・登録外のキー）は、キーと値のまま返す。 */
export function roadTagRows(tags: Readonly<Record<string, string>>): { rows: RoadFactRow[]; raw: RoadFactRow[] } {
  const rows: RoadFactRow[] = [];
  const raw: RoadFactRow[] = [];
  for (const [key, value] of Object.entries(tags)) {
    const material = MATERIAL_BY_OSM_KEY.get(key);
    const translated = translatedValue(material, value);
    const label = PRIMARY_ATTRIBUTE_LABELS[key];
    if (material !== undefined && translated !== undefined) rows.push({ label: material.name, value: translated });
    else if (label !== undefined && value !== "" && Number.isFinite(Number(value))) rows.push({ label, value });
    else raw.push({ label: key, value });
  }
  return { rows, raw };
}
