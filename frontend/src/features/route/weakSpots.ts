/**
 * ルートの難所（登坂・階段・未舗装・停止の多い所等、自転車で走りにくい所）を、道のりの範囲で取り出す。
 * 登坂は標高の線から、道の区分は区間の区分から、ほかは区間の負荷から見つける。名前や単位は画面の側が付ける。
 */
import { routeStretches, routeTrack, trackBetween } from "@/lib/routeDistance";
import { vocabulary } from "@/types/generated/vocabulary";
import type { RouteCandidate } from "@/types/route";

/** 登坂1つの、上る高さ（m）と最も急な勾配（%）。 */
interface Climb {
  readonly upM: number;
  readonly gradePercent: number;
}

/** 難所1つ。 */
export interface WeakSpot {
  /** 費用の軸のid。道の区分で見つけた所は`roadClass`が区分を持つ。 */
  readonly axisId: string | null;
  readonly roadClass: { readonly layerId: string; readonly key: string } | null;
  readonly climb: Climb | null;
  /** 範囲の中の、停止の要因の数。 */
  readonly stops: number;
  /** ルートの始まりからの道のり。 */
  readonly startKm: number;
  readonly endKm: number;
  readonly path: readonly [number, number][];
}

/** 並べる数の上限と、1つの種類が並びを埋めないための種類ごとの上限。 */
const MAX_SPOTS = 10;
const MAX_SPOTS_PER_KIND = 4;

/** 難所に数える道の区分と、残す順（小さいほど先に残す）。区分の宣言は難所かどうかを持たないので鍵で選ぶ。配られない鍵は数えない。 */
const ROAD_CLASS_RANKS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  highway: { steps: 0, steps_ramp: 1, trail: 2 },
  surface: { gravel: 2, soil: 2, cobblestone: 2 },
};
const CLIMB_RANK = 3;
const BURDEN_RANK = 4;

/** 負荷で難所に数える、1kmあたりの秒と、最も短い長さ（km）。 */
const HEAVY_SECONDS_PER_KM = 180;
const HEAVY_MIN_KM = 0.1;
/** これより短い所は難所に数えず、同じ種類の間がこれより短ければ1つにつなぐ（km）。 */
const SPOT_MIN_KM = 0.002;
const SPOT_JOIN_KM = 0.05;

/** 下りがこれだけ続くか（m）、平らがこれだけ続いたら（m）、登りを切る。 */
const CLIMB_DROP_M = 2;
const CLIMB_FLAT_M = 150;
/** 登りの前の平らな所を外すのに見る長さ（m）と、平らとみなす勾配（高さ÷長さ）。 */
const CLIMB_LEAD_M = 40;
const CLIMB_LEAD_GRADE = 0.012;
/** 難所に数える登りの、上る高さ（m）と平均の勾配の下限。どちらかの組を満たせば数える。 */
const CLIMB_LIMITS = [
  { upM: 4, grade: 0.025 },
  { upM: 3, grade: 0.05 },
] as const;

interface ClimbRange extends Climb {
  readonly startKm: number;
  readonly endKm: number;
}

/** 標高の線から、登りが続く所を取り出す。 */
function climbsOf(route: RouteCandidate): ClimbRange[] {
  const along = route.point_distances_m;
  const height = route.geometry.coordinates.map((point) => point[2]);
  const climbs: ClimbRange[] = [];
  let low = 0;
  let high = 0;
  const close = () => {
    const length = along[high] - along[low];
    const upM = height[high] - height[low];
    const grade = length > 0 ? upM / length : 0;
    if (CLIMB_LIMITS.some((limit) => upM >= limit.upM && grade >= limit.grade))
      climbs.push({ startKm: along[low] / 1000, endKm: along[high] / 1000, upM, gradePercent: grade * 100 });
  };
  for (let i = 1; i < height.length; i += 1) {
    if (height[i] > height[high]) high = i;
    const dropped = height[high] - height[i] >= CLIMB_DROP_M || along[i] - along[high] > CLIMB_FLAT_M;
    if (dropped || (high === low && height[i] <= height[low])) {
      close();
      low = high = i;
    } else if (height[i] <= height[low]) low = high = i;
    while (high > low + 1 && along[high] - along[low] > CLIMB_LEAD_M) {
      let ahead = low + 1;
      while (ahead < high && along[ahead] - along[low] < CLIMB_LEAD_M) ahead += 1;
      if ((height[ahead] - height[low]) / (along[ahead] - along[low]) >= CLIMB_LEAD_GRADE) break;
      low = ahead;
    }
  }
  close();
  return climbs;
}

type Found = Omit<WeakSpot, "path"> & { readonly rank: number };

const kindOf = ({ axisId, roadClass }: Found) =>
  roadClass === null ? axisId : `${roadClass.layerId}.${roadClass.key}`;

/** 道の区分と負荷で見つけた所を、ルートの順に返す。 */
function stretchSpots(route: RouteCandidate): Found[] {
  return routeStretches(route.segments).flatMap(({ segment, startKm, endKm }) => {
    const byClass = Object.entries(ROAD_CLASS_RANKS).flatMap(([layerId, ranks]) => {
      const parts = segment.road_classes[layerId] ?? [];
      const total = parts.reduce((sum, part) => sum + part.distance_km, 0) || 1;
      let at = startKm;
      return parts.flatMap(({ value, distance_km }): Found[] => {
        const from = at;
        at += (distance_km / total) * (endKm - startKm);
        const rank = value === null ? undefined : ranks[value];
        return rank === undefined || value === null
          ? []
          : [
              {
                axisId: null,
                roadClass: { layerId, key: value },
                climb: null,
                stops: 0,
                startKm: from,
                endKm: at,
                rank,
              },
            ];
      });
    });
    const heavy =
      segment.distance_km > 0 && segment.penalty.burden_seconds / segment.distance_km >= HEAVY_SECONDS_PER_KM;
    const [heaviest] = Object.entries(segment.penalty.axis_seconds).sort((a, b) => b[1] - a[1]);
    // 登坂は、区間の切れ目でなく標高の線から取り出した範囲で出す。
    if (!heavy || heaviest === undefined || heaviest[0] === vocabulary.climbAxisId) return byClass;
    const stops = segment.stops.reduce((sum, stop) => sum + stop.count, 0);
    return [
      ...byClass,
      { axisId: heaviest[0], roadClass: null, climb: null, stops, startKm, endKm, rank: BURDEN_RANK },
    ];
  });
}

/** 登坂を、道を押した小窓の「最大」と同じ、ある長さだけ続く急さを勾配に持たせて返す。 */
function climbSpots(route: RouteCandidate, loKm: number, hiKm: number): Found[] {
  const stretches = routeStretches(route.segments);
  return climbsOf(route)
    .filter(({ startKm, endKm }) => (startKm + endKm) / 2 >= loKm && (startKm + endKm) / 2 <= hiKm)
    .map(({ startKm, endKm, upM, gradePercent }) => ({
      axisId: vocabulary.climbAxisId,
      roadClass: null,
      climb: {
        upM,
        gradePercent: Math.max(
          gradePercent,
          ...stretches
            .filter((stretch) => stretch.endKm > startKm && stretch.startKm < endKm)
            .map(({ segment }) => segment.sustained_gradient_percent ?? 0),
        ),
      },
      stops: 0,
      startKm,
      endKm,
      rank: CLIMB_RANK,
    }));
}

/** ルートの道のり`loKm`〜`hiKm`の難所を、通る順に返す。多ければ、階段・未舗装・登坂・負荷の順に、長い所から残す。 */
export function weakSpotsOf(route: RouteCandidate, loKm: number, hiKm: number): WeakSpot[] {
  const joined: Found[] = [];
  for (const spot of [...stretchSpots(route), ...climbSpots(route, loKm, hiKm)]) {
    const startKm = Math.max(loKm, spot.startKm);
    const endKm = Math.min(hiKm, spot.endKm);
    if (endKm - startKm <= SPOT_MIN_KM) continue;
    const before = joined.findLastIndex((other) => kindOf(other) === kindOf(spot));
    const last = joined[before];
    if (last !== undefined && spot.climb === null && startKm - last.endKm < SPOT_JOIN_KM)
      joined[before] = { ...last, endKm: Math.max(last.endKm, endKm), stops: last.stops + spot.stops };
    else joined.push({ ...spot, startKm, endKm });
  }
  const used = new Map<string | null, number>();
  const track = routeTrack(route.segments);
  return joined
    .filter(({ rank, startKm, endKm }) => rank < BURDEN_RANK || endKm - startKm >= HEAVY_MIN_KM)
    .sort((a, b) => a.rank - b.rank || b.endKm - b.startKm - (a.endKm - a.startKm))
    .filter((spot) => {
      const count = (used.get(kindOf(spot)) ?? 0) + 1;
      used.set(kindOf(spot), count);
      return count <= MAX_SPOTS_PER_KIND;
    })
    .slice(0, MAX_SPOTS)
    .sort((a, b) => a.startKm - b.startKm)
    .map(({ axisId, roadClass, climb, stops, startKm, endKm }) => ({
      axisId,
      roadClass,
      climb,
      stops,
      startKm,
      endKm,
      path: trackBetween(track, startKm, endKm),
    }));
}
