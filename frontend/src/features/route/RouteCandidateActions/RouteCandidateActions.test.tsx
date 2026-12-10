/**
 * `features/route/RouteCandidateActions/RouteCandidateActions.tsx`——選んでいる候補1本へのほかの操作（合成・GPX出力）。
 *
 * 見るもの: 「その他」の奥の合成は始められるときだけ出し、押すとその候補で編集を始めて
 * 押していた区間を外すこと、GPX出力はその候補を書き出すこと。
 *
 * ここで見ないもの: 走る（選んだカードだけに出すこと） → `RouteOutcome/RouteOutcome.test.tsx`。どの候補が相手か・走るを押すとその候補で
 * 走り始めること・編集中に出さないこと・走ったあと板を下げること → `app/page.tsx`（見出しの行に置く`RouteOutcomeHeaderActions.tsx`ごと見る）。使い方の文——受け取った値を文へそのまま入れるだけ。
 *
 * 差し替えたもの: GPXのファイルを落とす関数（`features/route/gpxExport.ts: downloadGpx`）。
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { downloadGpx } from "@/features/route/gpxExport";
import { translate } from "@/i18n/config";
import { makeRouteCandidate } from "@/testing/routeFixtures";
import { MoreMenu } from "@/components/MoreMenu/MoreMenu";

import RouteCandidateActions from "./RouteCandidateActions";

vi.mock("@/features/route/gpxExport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/route/gpxExport")>()),
  downloadGpx: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
});

const ROUTE = makeRouteCandidate({ id: "slow" });

function renderActions(props: Partial<ComponentProps<typeof RouteCandidateActions>> = {}) {
  const all = {
    route: ROUTE,
    splice: { canStart: false, start: vi.fn() },
    onClearSegment: vi.fn(),
    ...props,
  };
  render(
    <MoreMenu usage="">
      <RouteCandidateActions {...all} />
    </MoreMenu>,
  );
  return all;
}

const SPLICE = translate("route.candidate.splice");

async function openMore() {
  await userEvent.click(screen.getByRole("button", { name: translate("common.moreMenu") }));
}

describe("RouteCandidateActions", () => {
  it("合成は始められるときだけ出し、押すとその候補で編集を始めて押していた区間を外す", async () => {
    const { splice, onClearSegment } = renderActions({ splice: { canStart: true, start: vi.fn() } });
    await openMore();
    await userEvent.click(screen.getByRole("button", { name: SPLICE }));
    expect(splice.start).toHaveBeenCalledWith("slow");
    expect(onClearSegment).toHaveBeenCalled();
  });

  it("編集を始められなければ合成を出さない", async () => {
    renderActions();
    await openMore();
    expect(screen.queryByRole("button", { name: SPLICE })).not.toBeInTheDocument();
  });

  it("GPX出力はその候補を書き出す", async () => {
    renderActions();
    await openMore();
    await userEvent.click(screen.getByRole("button", { name: translate("route.candidate.gpx") }));
    expect(downloadGpx).toHaveBeenCalledWith(ROUTE);
  });
});
