/**
 * `features/route/RouteCandidateActions/RouteCandidateActions.tsx`——選んでいる候補の「編集」と、「その他」の奥のGPX出力。
 *
 * 見るもの: 「編集」は始められるときだけ出し、押すとその候補で編集を始めて押していた区間を外すこと、GPX出力はその候補を
 * 書き出すこと。
 *
 * ここで見ないもの: 走る（選んだカードだけに出すこと） → `RouteOutcome/RouteOutcome.test.tsx`。どの候補が相手か・走るを押すとその候補で
 * 走り始めること・編集中に出さないこと・走ったあと板を下げること → `app/page.tsx`（見出しの行に置く`RouteOutcomeHeaderActions.tsx`ごと見る）。使い方の文——受け取った値を文へそのまま入れるだけ。
 *
 * 差し替えたもの: GPXのファイルを落とす関数（`features/route/gpxExport.ts: downloadGpx`）。
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { downloadGpx } from "@/features/route/gpxExport";
import { translate } from "@/i18n/config";
import { makeRouteCandidate } from "@/testing/routeFixtures";
import { MoreMenu } from "@/components/MoreMenu/MoreMenu";

import RouteCandidateActions, { EditRouteButton } from "./RouteCandidateActions";

vi.mock("@/features/route/gpxExport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/route/gpxExport")>()),
  downloadGpx: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
});

const ROUTE = makeRouteCandidate({ id: "slow" });

function renderActions() {
  render(
    <MoreMenu usage="">
      <RouteCandidateActions route={ROUTE} />
    </MoreMenu>,
  );
}

function renderEdit(canStart: boolean) {
  const props = { route: ROUTE, edit: { canStart, start: vi.fn() }, onClearSegment: vi.fn() };
  render(<EditRouteButton {...props} />);
  return props;
}

const EDIT = translate("route.candidate.editLabel");

async function openMore() {
  await userEvent.click(screen.getByRole("button", { name: translate("common.moreMenu") }));
}

describe("RouteCandidateActions", () => {
  it("「編集」を押すと、その候補で編集を始めて、押していた区間を外す", async () => {
    const { edit, onClearSegment } = renderEdit(true);
    await userEvent.click(screen.getByRole("button", { name: EDIT }));
    expect(edit.start).toHaveBeenCalledWith("slow");
    expect(onClearSegment).toHaveBeenCalled();
  });

  it("編集を始められなければ「編集」を出さない", () => {
    renderEdit(false);
    expect(screen.queryByRole("button", { name: EDIT })).not.toBeInTheDocument();
  });

  it("GPX出力はその候補を書き出す", async () => {
    renderActions();
    await openMore();
    await userEvent.click(screen.getByRole("button", { name: translate("route.candidate.gpx") }));
    expect(downloadGpx).toHaveBeenCalledWith(ROUTE);
  });
});
