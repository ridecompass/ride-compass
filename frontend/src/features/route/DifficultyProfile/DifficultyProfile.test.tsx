/**
 * `features/route/DifficultyProfile/DifficultyProfile.tsx`——候補の中身の先頭に出す、区間ごとの難所のグラフ。
 *
 * 見るもの: 横軸の右端（候補の距離と渡された物差しの長い方）と目盛り、軸の色、走行中の現在地の印の縦の位置（その距離の柱の上端）。
 *
 * ここで見ないもの: 区間の柱と積み上げの長方形の組み方（`axisOrder`の順に下から積むこと・秒の無い軸を積まないこと・
 * 内訳の無い区間を塗らないことを含む） → `features/route/DifficultyProfile/profileGeometry.ts`。
 * 長さのある区間が無いとき・現在地の印の横の位置と走り終えた所の薄め・選ばれた区間の帯・スライダーとしての値・キーボードと指で選ぶ操作・
 * 見るだけの図 → `ProfileChart.test.tsx`（図の枠が持つ）。
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { translate } from "@/i18n/config";
import { useProfileScale } from "@/features/route/ProfileChart/profileScale";
import { makeRouteSegment, penaltyFields } from "@/testing/routeFixtures";
import type { RouteSegmentDetail } from "@/types/route";
import DifficultyProfile from "./DifficultyProfile";

// 1kmずつの2区間。前の区間の1kmあたりの難所（100秒）が図の上端になる。
const FIRST = makeRouteSegment({
  distance_km: 1,
  ...penaltyFields({ axis_a: 60, axis_b: 40 }, 1),
  start_latitude: 35,
  start_longitude: 139,
  end_latitude: 35,
  end_longitude: 139.01,
});
const SECOND = makeRouteSegment({
  distance_km: 1,
  ...penaltyFields({ axis_a: 30 }, 1),
  start_latitude: 35,
  start_longitude: 139.01,
  end_latitude: 35,
  end_longitude: 139.02,
});
const COLORS = { axis_a: "rgb(10, 20, 30)", axis_b: "rgb(40, 50, 60)" };

type Props = Omit<React.ComponentProps<typeof DifficultyProfile>, "scale"> & {
  segments: readonly RouteSegmentDetail[];
  scaleKm: number;
};

/** 横軸を道のりのグラフと同じく`useProfileScale`で組んで描く。 */
function Profile({ segments, scaleKm, ...props }: Props) {
  return <DifficultyProfile scale={useProfileScale(segments, scaleKm)} {...props} />;
}

function profileProps(props: Partial<Props> = {}): Props {
  return {
    segments: [FIRST, SECOND],
    axisOrder: ["axis_a", "axis_b"],
    catalog: { axisColors: COLORS, loaded: true },
    scaleKm: 2,
    selected: null,
    onSelect: vi.fn(),
    progressKm: null,
    waypoints: [],
    riding: false,
    ...props,
  };
}

function renderProfile(props: Partial<Props> = {}) {
  return render(<Profile {...profileProps(props)} />);
}

/** 塗りの`path`を、塗りの色ごとに`d`で。 */
function paths(container: HTMLElement): { fill: string | null; d: string | null; opacity: string | null }[] {
  return Array.from(container.querySelectorAll("path")).map((path) => ({
    fill: path.getAttribute("fill"),
    d: path.getAttribute("d"),
    opacity: path.getAttribute("opacity"),
  }));
}

describe("DifficultyProfile", () => {
  it("横軸の右端は、候補の距離と渡された物差しの長い方で、目盛りにその距離を出す", () => {
    const { container, unmount } = renderProfile({ scaleKm: 4 });
    expect(screen.getByText("4.0km")).toBeInTheDocument();
    // 1kmの区間が、横幅1000の4分の1を占める。
    expect(paths(container)[0].d).toBe("M0 40H250V100H0ZM250 70H500V100H250Z");
    unmount();

    renderProfile({ scaleKm: 1 });
    expect(screen.getByText("2.0km")).toBeInTheDocument();
  });

  it("走行中の現在地の印を、その距離の柱の上端に置く", () => {
    const { rerender } = renderProfile({ scaleKm: 4, progressKm: 0.5 });
    const top = () => screen.getByRole("img", { name: translate("common.here") }).style.top;
    // 0.5kmの柱は2軸を積んだ上端まで、後ろの柱（候補の終わりより先は終わりの柱）は1kmあたり30秒まで。
    expect(top()).toBe("0%");

    rerender(<Profile {...profileProps({ scaleKm: 4, progressKm: 3 })} />);
    expect(top()).toBe("70%");
  });
});
