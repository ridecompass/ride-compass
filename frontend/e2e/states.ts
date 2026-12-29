import { expect, type Page } from "@playwright/test";
import { translate } from "@/i18n/config";
import { costAxisCatalog, costAxisEntry, TWO_COST_AXES } from "@/testing/costAxes";
import { makeRouteCandidate, penaltyFields, routeThrough, type Places } from "@/testing/routeFixtures";
import { API_BASE } from "./apiMocks";
import {
  MOBILE_VIEWPORT,
  clickMap,
  doneJobFixture,
  generateInMobileSheet,
  openMobileDetails,
  openMobileSheet,
  routeGenerateResponseFixture,
  runGeneration,
  waitForMapLoaded,
} from "./fixtures";
import type { RoadSpan } from "@/types/route";
import { vocabulary } from "@/types/generated/vocabulary";
import type { Opener, Spot } from "./pageHelpers";

// 走査する画面の状態（.claude/rules/testing-e2e.md パターン4）。土台は幅 × 段階（ルートの生成前・生成後・ルート編集で候補が並ぶ間）と、
// スマホ幅の板の顔（`SHEET_FACES`）。
// 土台の上では、画面がARIAで宣言している開閉の部品（`aria-expanded`・`role="tab"`）のうち、最前面で
// 押せるものを押せる限り辿る。どの状態へも1回だけ入る: 土台ごとに1枚のページで辿り、開いたものは閉じて戻す。

// 各レイアウトのいちばん狭い幅に置く。モバイルは320px（WCAG 2.1 達成基準 1.4.10 のリフローの幅で、小さいiPhoneを
// 画面表示の拡大にしたときの幅）。高さは縮めない——縮めると画面の外へ出た部品を押せず、辿れる状態が減る。
export const WIDTHS = {
  mobile: { ...MOBILE_VIEWPORT, width: 320 },
  desktop: { width: 840, height: 800 },
} as const;
export type WidthName = keyof typeof WIDTHS;

/** アプリの段階。ルートを生成する前と後、ルート編集で候補が並ぶ間で、画面に出る部品の集合が入れ替わる。 */
const PHASES = ["生成前", "生成後", "編集の候補"] as const;
type Phase = (typeof PHASES)[number];

/** 幅の分岐はCSSのブレークポイント1つだけで、その値はデスクトップの配置が始まる幅。デスクトップの幅はその値（デスクトップのいちばん狭い幅）に置く。 */
export async function assertWidthsStraddleBreakpoint(page: Page): Promise<void> {
  const breakpoint = await page.evaluate(() =>
    Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--breakpoint-mobile")),
  );
  expect(breakpoint, "--breakpoint-mobile が読めない").toBeGreaterThan(0);
  expect(WIDTHS.mobile.width).toBeLessThan(breakpoint);
  expect(WIDTHS.desktop.width).toBe(breakpoint);
}

async function settle(page: Page): Promise<string> {
  const settled = await page.evaluate(() => window.__e2e.settle());
  expect(settled.ok, "15秒たっても画面が落ち着かない").toBe(true);
  return settled.fp;
}

/** 画面を開き、基本の状態（開いたものが無い）で落ち着くまで待つ。 */
export async function openApp(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByRole("button", { name: translate("common.headerMenu.label") })).toBeVisible({
    timeout: 30_000,
  });
  await waitForMapLoaded(page);
  await settle(page);
}

/** ルートを1回生成して落ち着くまで待つ。スマホ幅の板は候補の顔になる。 */
export async function generate(page: Page, width: WidthName): Promise<void> {
  if (width === "mobile") {
    await generateInMobileSheet(page, await openMobileSheet(page, "settings"));
  } else {
    await runGeneration(page);
  }
  await settle(page);
}

// ルート編集の段階の段取り。周回を1本作り、逆回りの候補を並べる（どちらの向きも、板のグラフに難所の印と標高の線が出る形にする）。
// 地点は出発地（installApiMocks の現在地）の近くに置く。
const EDIT_PLACES: Places = {
  S: [139.7387, 35.7597],
  N1: [139.7406, 35.7634],
  N2: [139.7446, 35.7634],
  N3: [139.7446, 35.7597],
};
/** 周回の地点ごとの標高（m）。 */
const EDIT_HEIGHTS: Readonly<Record<string, number>> = { S: 5, N1: 25, N2: 8, N3: 5 };

/** 走査の費用の軸の一覧が持つ道のストレスの軸の数。公開の軸が増えると見込む最大の数で、軸が並ぶ部品の溢れをこの数で見る。 */
const SCAN_BURDEN_AXES = 25;

/**
 * 走査の模擬応答。アプリを開く前・`fixtures.ts: installApiMocks` の後に入れる（後から足したルートが先に当たるので、前に入れると
 * 既定の応答に覆われる。撮影の脚本では、モックの後に呼ばれる `open` の `routes` で渡す）。費用の軸は既定の2本に道のストレスの軸を
 * `SCAN_BURDEN_AXES`本足す（倍率のタブ・負荷の内訳・レンズの一覧が軸の数だけ伸びる）。
 */
export async function installScanMocks(page: Page): Promise<void> {
  const costAxes = costAxisCatalog(
    ...TWO_COST_AXES.axes,
    ...Array.from({ length: SCAN_BURDEN_AXES }, (_, i) => costAxisEntry(`axis-${i + 1}`, { ledger: "burden" })),
  );
  await page.route(`${API_BASE}/api/cost-axes*`, (route) => route.fulfill({ json: costAxes }));
}

/**
 * 地図が見えている点（浮いた部品・板・案内に覆われていない点）のうち真ん中に近い所へ、経度・緯度の点を寄せてから押す
 * （地図は生成した候補へ寄るので、そのままでは点が画面の外や部品の下に来うる）。
 */
export async function clickVisible(page: Page, lngLat: readonly [number, number]): Promise<void> {
  await page.evaluate(
    (center) => {
      const map = window.__liveMap();
      const canvas = map.getCanvas();
      const box = canvas.getBoundingClientRect();
      const middle = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      let best: { x: number; y: number } | null = null;
      for (let y = box.top + 20; y < Math.min(box.bottom, window.innerHeight) - 20; y += 20) {
        for (let x = box.left + 20; x < Math.min(box.right, window.innerWidth) - 20; x += 20) {
          if (document.elementFromPoint(x, y) !== canvas) continue;
          if (!best || Math.hypot(x - middle.x, y - middle.y) < Math.hypot(best.x - middle.x, best.y - middle.y))
            best = { x, y };
        }
      }
      if (!best) throw new Error("地図の見えている所が無い");
      map.easeTo({ center, zoom: 16, offset: [best.x - middle.x, best.y - middle.y], duration: 0 });
    },
    lngLat as [number, number],
  );
  await settle(page);
  await clickMap(page, lngLat as [number, number]);
}

/** `EDIT_PLACES`の地点を順に通る周回。難所を種類ごとに1つずつ、道のりに等間隔で持つ。 */
function editRouteFixture(names: readonly string[]) {
  const shape = routeThrough(EDIT_PLACES, names);
  const distanceKm = shape.segments.reduce((km, segment) => km + segment.distance_km, 0);
  const segments = shape.segments.map((segment) => ({
    ...segment,
    ...penaltyFields({ ascent: segment.distance_km * 60, vibration: segment.distance_km * 300 }, segment.distance_km),
  }));
  // 地点の間に点を1つ挟む形なので、間の点の標高は両端の真ん中にする。
  const heights = names.flatMap((name, i) =>
    i === 0 ? [EDIT_HEIGHTS[name]] : [(EDIT_HEIGHTS[names[i - 1]] + EDIT_HEIGHTS[name]) / 2, EDIT_HEIGHTS[name]],
  );
  return makeRouteCandidate({
    ...shape,
    ...penaltyFields({ ascent: distanceKm * 60, vibration: distanceKm * 300 }, distanceKm),
    id: "route-1",
    segments,
    geometry: { type: "LineString", coordinates: shape.geometry.coordinates.map((at, i) => [...at, heights[i]]) },
    distance_km: distanceKm,
    estimated_duration_seconds: distanceKm * 240,
    hard_spots: (["walk", "slip", "climb", "headwind", "tunnel"] as const).map((kind, i) => ({
      kind,
      axis_id: kind === "climb" ? vocabulary.climbAxisId : null,
      road_class: "surface.gravel",
      start_km: (distanceKm * i) / 5,
      end_km: (distanceKm * (i + 1)) / 5,
      elevation_gain_m: 20,
      steepest_percent: 8,
    })),
  });
}

/** 周回を1本生成し、その候補のルート編集で「逆回り」を押して、候補が並んで落ち着くまで待つ。 */
export async function editRoute(page: Page, width: WidthName): Promise<void> {
  const turned = ["S", "N3", "N2", "N1", "S"];
  const [now, made] = [editRouteFixture([...turned].reverse()), editRouteFixture(turned)];
  const spans: RoadSpan[] = [{ same: true, before: [now.distance_km, 0], after: [0, made.distance_km] }];
  const [before, after] = [now, made].map(({ distance_km, estimated_duration_seconds, penalty }) => ({
    distance_km,
    estimated_duration_seconds,
    burden_seconds: penalty.burden_seconds,
  }));
  const answers = [now, { ...made, edit: { changes: [], spans, before, after } }];
  await page.route(`${API_BASE}/api/routes/generate/*`, (route) =>
    route.fulfill({ json: doneJobFixture({ ...routeGenerateResponseFixture(), routes: [answers.shift()!] }) }),
  );
  await generate(page, width);
  await page.getByRole("button", { name: translate("route.edit.heading") }).click();
  await page.getByRole("button", { name: translate("route.edit.reverse") }).click();
  await expect(page.getByRole("list", { name: translate("route.edit.optionList") })).toBeVisible();
  await settle(page);
}

/**
 * スマホ幅の板の顔と窓のうち、開閉の値（`aria-expanded`・`role="tab"`）を持たない押しボタンで移るもの。移ると押したボタンごと前の顔が
 * 隠れ、戻る口は別の部品なので、開いたものを閉じて戻す辿り方では入れない。顔が初めて出る段階の段取りのあとに入り、そこを土台にする。
 */
const SHEET_FACES = {
  変更したルート: {
    phase: "編集の候補",
    enter: async (page: Page) => {
      await page.getByRole("button", { name: translate("route.edit.take") }).click();
    },
  },
  詳細設定: {
    phase: "生成前",
    enter: async (page: Page) => {
      await openMobileDetails(page);
    },
  },
} satisfies Record<string, { phase: Phase; enter: (page: Page) => Promise<void> }>;
type SheetFace = keyof typeof SHEET_FACES;

/** 走査の土台。幅 × 段階に、スマホ幅では段階ごとにその段階で初めて出る板の顔を足す。 */
interface Base {
  width: WidthName;
  phase: Phase;
  face: SheetFace | null;
  name: string;
}
export const BASES: readonly Base[] = (Object.keys(WIDTHS) as WidthName[]).flatMap((width) =>
  PHASES.flatMap((phase) =>
    [null, ...(Object.keys(SHEET_FACES) as SheetFace[])]
      .filter((face) => face === null || (width === "mobile" && SHEET_FACES[face].phase === phase))
      .map((face) => ({ width, phase, face, name: [width, phase, ...(face ? [face] : [])].join(" / ") })),
  ),
);

/** 板の顔へ移って落ち着くまで待つ。 */
export async function enterFace(page: Page, face: SheetFace): Promise<void> {
  await SHEET_FACES[face].enter(page);
  await settle(page);
}

/** 部品の検査の「土台ごとに1回」を始め直す。 */
export async function resetPhase(page: Page): Promise<void> {
  await page.evaluate(() => window.__e2e.resetPhase());
}

/** 2つの指紋の違い（消えた行・増えた行）。部品の見分けは末尾の2段だけ出す。 */
function describeDiff(before: string, after: string): string {
  const count = (fp: string) => {
    const lines = new Map<string, number>();
    for (const line of fp.split("\n")) lines.set(line, (lines.get(line) ?? 0) + 1);
    return lines;
  };
  const a = count(before);
  const b = count(after);
  const short = (line: string) => {
    const [key, value] = line.split(" = ");
    return value === undefined ? line : `${key.split("<").slice(0, 2).join("<")} = ${value}`;
  };
  const lost = [...a].filter(([line, n]) => (b.get(line) ?? 0) < n).map(([line]) => short(line));
  const gained = [...b].filter(([line, n]) => (a.get(line) ?? 0) < n).map(([line]) => short(line));
  return `消えた ${lost.slice(0, 3).join(" | ")} ／ 増えた ${gained.slice(0, 3).join(" | ")}`;
}

export interface TraverseResult {
  /** 検査した状態の数（土台を含む）。 */
  states: number;
  problems: string[];
}

/**
 * 土台から開閉の部品を辿り、各状態で`inspect`を呼ぶ。祖先の状態にあった部品（部品の見分けが同じもの）は押さない。
 * 同じタブ列のタブは戻らずに次へ渡り、最後に元のタブへ戻す。閉じたあと指紋が押す前と一致しなければ違反にする。
 */
export async function traverse(
  page: Page,
  root: string,
  inspect: (path: string) => Promise<void>,
): Promise<TraverseResult> {
  const problems: string[] = [];
  let states = 0;
  const press = async (spot: Spot) => {
    await page.mouse.click(spot.x, spot.y);
    return settle(page);
  };
  const center = (n: number) => page.evaluate((n) => window.__e2e.center(n), n);
  const pressOrEscape = async (spot: Spot | null) => {
    if (spot?.pressable) return press(spot);
    await page.keyboard.press("Escape");
    return settle(page);
  };

  const visit = async (path: string, ancestors: string[], entered: string) => {
    states += 1;
    await inspect(path);
    const snap = await page.evaluate((skip) => window.__e2e.snapshot(skip), ancestors);
    if (snap.fp !== entered) problems.push(`検査の操作で状態が変わった: ${path}（${describeDiff(entered, snap.fp)}）`);
    const base = snap.fp;
    const next = [...ancestors, ...snap.present];
    const groups = new Map<number, Opener[]>();
    for (const opener of snap.openers) {
      if (opener.group !== null) groups.set(opener.group, [...(groups.get(opener.group) ?? []), opener]);
    }

    for (const opener of snap.openers.filter((o) => o.group === null)) {
      const spot = await center(opener.id);
      if (!spot?.pressable) continue;
      const opened = await press(spot);
      if (opened === base) continue;
      await visit(`${path} > ${opener.label}`, next, opened);
      const back = await pressOrEscape(await center(opener.id));
      if (back !== base)
        problems.push(`閉じても元に戻らない: ${path} > ${opener.label}（${describeDiff(base, back)}）`);
    }

    for (const members of groups.values()) {
      let current = base;
      let moved = false;
      for (const member of members) {
        const spot = await center(member.id);
        if (!spot?.pressable) continue;
        const opened = await press(spot);
        if (opened === current) continue;
        moved = true;
        await visit(`${path} > ${member.label}`, next, opened);
        current = opened;
      }
      const restoreId = members[0].restoreId;
      // 一巡して元の状態に戻っていれば押さない。
      if (!moved || current === base) continue;
      if (restoreId === null) {
        problems.push(`選ばれていたタブが無く、タブ列を元へ戻せない: ${path}`);
        continue;
      }
      const back = await pressOrEscape(await center(restoreId));
      if (back !== base) problems.push(`元のタブへ戻せない: ${path}（${describeDiff(base, back)}）`);
    }
  };

  await visit(root, [], await page.evaluate(() => window.__e2e.fingerprint()));
  return { states, problems };
}
