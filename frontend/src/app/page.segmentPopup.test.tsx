/**
 * `app/page.tsx`——トップページのうち、地図で押した区間の小窓の中身。
 *
 * 見ること: 区間の小窓が上の帯に到達予想を、その下に負荷の内訳を出し、寄せるアイコンで区間へ寄せること。ルートの脇の線のある区間では、
 * 避け方の倍率を決めた道ごとに脇の線の理由を出すこと。小窓の中の(i)は、吹き出しを重ねずに小窓の中へ説明を展開すること。
 *
 * ここで見ないもの: 小窓がいつも1つで最後に押した物の中身を出すことは`app/page.popups.test.tsx`が、
 * 区間を押したときにどのパネルが小窓を出すかは`app/page.map.test.tsx`が、「区間を地図に表示」で寄せることは`app/page.sectionOnMap.test.tsx`が、
 * 小窓の×の大きさと区間に重ならない置き方は実寸が要るので`e2e/segment-popup.spec.ts`が見る。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { serveClientConfig, serveCostAxisCatalog } from "@/testing/backendServer";
import {
  AVOIDANCE_LEVELS,
  avoidanceLevelName,
  avoidanceRow,
  clientConfigResponse,
  roadClassCatalog,
} from "@/testing/clientConfig";
import {
  FAR_VIEW,
  HERE,
  LOOP_CONDITIONS,
  candidateCards,
  clickSegment,
  generate,
  renderHome,
  route,
  serveHome,
} from "@/testing/homePage";
import { mapOnScreen } from "@/testing/maplibre";
import { makeRouteSegment } from "@/testing/routeFixtures";
import { translate } from "@/i18n/config";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

describe("区間の小窓", () => {
  it("区間の小窓は、上の帯に到達予想、その下に分へ丸めて1分以上の軸の負荷だけを出し、押しただけでは地図は動かず、寄せるアイコンで区間へ寄せる", async () => {
    serveCostAxisCatalog();
    const segment = makeRouteSegment({
      estimated_arrival_time: "2026-10-05T00:30:00Z",
      penalty: {
        axis_seconds: { ascent: 120, vibration: 29 },
        preferred_seconds: 0,
        avoided_seconds: 0,
        ride_band_seconds: 0,
        turn_penalty_seconds: 0,
        total_seconds: 149,
        burden_seconds: 149,
      },
    });
    const { user } = renderHome();
    // 2つ目の区間は、どの軸も分へ丸めると1分に満たない。
    const slight = makeRouteSegment({
      penalty: {
        axis_seconds: { ascent: 29, vibration: 29 },
        preferred_seconds: 0,
        avoided_seconds: 0,
        ride_band_seconds: 0,
        turn_penalty_seconds: 0,
        total_seconds: 58,
        burden_seconds: 58,
      },
    });
    jobs.respond([route("one", { segments: [segment, slight] })], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));

    const fitsBefore = mapOnScreen().fits().length;
    clickSegment(mapOnScreen().sourceFeatures("route-segments")[1], HERE);
    expect(await screen.findByRole("group", { name: translate("route.segment.header") })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: translate("common.mapPopup.burdenBreakdown") })).toBeNull();

    clickSegment(mapOnScreen().sourceFeatures("route-segments")[0], HERE);

    expect(screen.getByRole("group", { name: translate("route.segment.header") })).toHaveTextContent(
      translate("route.figures.arrival", { time: "09:30" }),
    );
    // 軸は絵で出し、名前は読み上げに残す。分へ丸めて1分に満たない軸と合計は出さない。
    expect(screen.getByRole("group", { name: translate("common.mapPopup.burdenBreakdown") })).toHaveTextContent(
      /^登坂\+2分$/,
    );

    expect(mapOnScreen().fits()).toHaveLength(fitsBefore);
    act(() => mapOnScreen().moveTo(FAR_VIEW, 14));
    // 寄せる操作は上の帯の虫眼鏡だけで、名前は読み上げが持つ。
    const focus = within(screen.getByRole("group", { name: translate("route.segment.header") })).getByRole("button", {
      name: translate("map.popup.focus"),
    });
    expect(focus.textContent).toBe("");
    await user.click(focus);
    await waitFor(() => expect(mapOnScreen().fits()).toHaveLength(fitsBefore + 1));
  });

  it("ルートの脇の線のある区間の小窓は、避け方の倍率を決めた道ごとに、線と同じ印で道の名前と分に丸めて1分以上の増えた・減った分、まとまり・長さ・段を出す", async () => {
    serveClientConfig(
      clientConfigResponse({
        road_classes: roadClassCatalog({
          avoidance: {
            levels: AVOIDANCE_LEVELS,
            sections: [{ key: "highway", label: "道路の種類" }],
            rows: [
              avoidanceRow("highway.secondary", "highway", { label: "一般県道" }),
              avoidanceRow("highway.primary", "highway", { label: "主要地方道" }),
              avoidanceRow("highway.cycleway", "highway", { label: "自転車の道" }),
            ],
          },
        }),
      }),
    );
    const segment = makeRouteSegment({
      avoidance_stretches: [
        { row_key: "highway.primary", level: "slight_avoid", distance_km: 0.3, seconds: 60 },
        { row_key: "highway.cycleway", level: "slight_prefer", distance_km: 0.1, seconds: -29 },
      ],
      penalty: {
        axis_seconds: {},
        preferred_seconds: -29,
        avoided_seconds: 60,
        ride_band_seconds: 0,
        turn_penalty_seconds: 0,
        total_seconds: 31,
        burden_seconds: 0,
      },
    });
    const { user } = renderHome();
    jobs.respond([route("one", { segments: [segment] })], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("route.panels.close") }));

    clickSegment(mapOnScreen().sourceFeatures("route-segments")[0], HERE);

    // 行と段の名前は道路タブと同じ画面の設定から引き、並びは応答のまま。
    expect(await screen.findByRole("list", { name: translate("route.segment.railReasons") })).toHaveTextContent(
      new RegExp(
        `^主要地方道300m${avoidanceLevelName("slight_avoid")}\\+1分自転車の道100m${avoidanceLevelName("slight_prefer")}${translate("route.segment.railKind", { avoided: "false" })}$`,
      ),
    );
  });

  it("小窓の中の(i)は、吹き出しを重ねずに、押すと小窓の中へ説明を展開する", async () => {
    const segment = makeRouteSegment({
      avoidance_stretches: [{ row_key: "highway.primary", level: "slight_avoid", distance_km: 0.3, seconds: 60 }],
      regulation_margin: true,
    });
    const { user } = renderHome();
    jobs.respond([route("one", { segments: [segment] })], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    clickSegment(mapOnScreen().sourceFeatures("route-segments")[0], HERE);
    const popup = await screen.findByRole("group", { name: translate("route.segment.header") });
    const name = translate("common.infoOf", { name: translate("route.segment.regulationMarginLabel") });

    const info = within(popup.parentElement!).getByRole("button", { name: translate("common.info.show", { name }) });
    await user.click(info);

    // 説明は、小窓の中身の後ろの置き場（中身と同じ小窓の器）に開く。
    const note = document.getElementById(info.getAttribute("aria-controls")!)!;
    expect(note).toHaveTextContent(translate("route.segment.regulationMargin"));
    expect(note.parentElement!.parentElement!.contains(popup)).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("group", { name: translate("route.segment.header") })).toBeInTheDocument();
  });
});
