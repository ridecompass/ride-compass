/**
 * `features/route/EditDifference/EditDifference.tsx`——編集で作ったルートの中身の先頭に出す「元のルートとの違い」。
 *
 * 見るもの: 変えた区間の数（元と編集後で対応づけられなければ数と区間の並びを出さずにそう言う）、指標ごとの差の書き方（桁・単位・値の無い側があれば「—」）と増減の印を
 * 付けること、変えた区間ごとの元の位置と長さの差。
 *
 * ここで見ないもの: 差の求め方（Edge id列の差・区間からの距離）と、どの差にどの印を付けるか → `features/route/routeEditDiff.test.ts`。
 * 元の名前と距離・「元のルートを表示」で元へ切り替えること → `features/route/RouteOutcome/RouteOutcome.selected.test.tsx`。
 * 増減の印の色 → スタイル（テスト環境はTailwindを通さない）。
 */
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { translate } from "@/i18n/config";
import { makeRouteCandidate, routeThrough, type Places } from "@/testing/routeFixtures";
import type { RouteCandidate } from "@/types/route";
import EditDifference from "./EditDifference";

// 赤道沿いの0.01度ずつの格子（1辺が約1.11km）。元は経度0の上をまっすぐ北へ3辺、編集後は2辺目を東へ回り込む3辺へ
// 差し替える（元の約1.1〜2.2kmの1区間が、約1.1kmから約3.3kmへ伸びる）。
const PLACES: Places = {
  A: [0, 0],
  B: [0, 0.01],
  C: [0, 0.02],
  D: [0, 0.03],
  P: [0.01, 0.01],
  Q: [0.01, 0.02],
};

function origin(overrides: Partial<RouteCandidate> = {}): RouteCandidate {
  return makeRouteCandidate({
    id: "origin",
    distance_km: 10,
    estimated_duration_seconds: 3600,
    penalty: {
      axis_seconds: { ascent: 600 },
      preferred_seconds: 0,
      avoided_seconds: 0,
      ride_band_seconds: 0,
      turn_penalty_seconds: 0,
      total_seconds: 600,
      burden_seconds: 600,
    },
    ...routeThrough(PLACES, [..."ABCD"]),
    ...overrides,
  });
}

function edited(overrides: Partial<RouteCandidate> = {}): RouteCandidate {
  return makeRouteCandidate({
    id: "edited",
    distance_km: 12.34,
    estimated_duration_seconds: 3000,
    // 負担は元より20秒多く、分へ丸めると0。
    penalty: {
      axis_seconds: { ascent: 620 },
      preferred_seconds: 0,
      avoided_seconds: 0,
      ride_band_seconds: 0,
      turn_penalty_seconds: 0,
      total_seconds: 620,
      burden_seconds: 620,
    },
    ...routeThrough(PLACES, [..."ABPQCD"]),
    ...overrides,
  });
}

function renderDifference(props: Partial<React.ComponentProps<typeof EditDifference>> = {}) {
  render(<EditDifference originName="2" origin={origin()} edited={edited()} onShowOrigin={() => {}} {...props} />);
}

const region = () => screen.getByRole("region", { name: translate("route.editDiff.title") });

/** 指標の見出し（`dt`）の隣の値（`dd`）。 */
function metric(figure: "distance" | "duration" | "burden"): HTMLElement {
  const term = within(region()).getByText(translate(`route.figures.${figure}`), { selector: "dt" });
  return term.nextElementSibling as HTMLElement;
}

describe("EditDifference", () => {
  it("差は指標ごとの桁と単位で符号付きに書き、差の増減の印を付ける", () => {
    renderDifference();
    expect(metric("distance")).toHaveTextContent("+2.3km");
    expect(metric("distance")).toHaveAttribute("data-worse", "true");
    expect(metric("duration")).toHaveTextContent("−10分");
    expect(metric("burden")).toHaveTextContent("±0分");
  });

  it("どちらかが値を持たない指標は「—」", () => {
    renderDifference({ origin: origin({ estimated_duration_seconds: null }) });
    expect(metric("duration")).toHaveTextContent("—");
  });

  it("変えた区間の数と、区間ごとに元の何km〜何kmかと長さの差を出す", () => {
    renderDifference();
    expect(region().querySelector('[data-state="matched"]')).toHaveTextContent(/\D1\D/);
    const item = screen.getByRole("listitem");
    expect(item).toHaveTextContent(/1\.1\D+2\.2/);
    expect(item).toHaveTextContent("+2.2km");
  });

  it("変えた区間を元と編集後で対応づけられなければ、数（「0区間」）と区間の並びを出さずに対応づけられないと言う", () => {
    // 寄り道（B→P→B）を足しただけの編集は、編集後にだけ別の道を通る区間があり、元の側には無い。
    renderDifference({ edited: edited(routeThrough(PLACES, [..."ABPBCD"])) });
    expect(region().querySelector("[data-state]")).toHaveAttribute("data-state", "unmatched");
    expect(region().querySelector('[data-state="unmatched"]')).not.toHaveTextContent(/\d/);
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
    expect(metric("distance")).toHaveTextContent("+2.3km");
  });
});
