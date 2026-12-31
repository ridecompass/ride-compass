/**
 * 「ルートの候補」の状態（`useRouteResults.ts`）——生成した候補・編集で作ったルート・選んだルート・地図で押した区間を
 * 返す。生成の結果で入れ替えると先頭を選び、編集で作ったルートは元を
 * 上書きせず作った順の番号で足して選ぶ。編集で作った経路と同じ道の候補は、同じ道で選んだと分かる形で選ぶ。
 * 入れ替えると、押した区間を外す。
 *
 * ここで見ないもの:
 * - 候補の並び（backendの並びのまま）・一覧の見出しと名前 → `useRouteGeneration.result.test.ts`・`routeTabLabel.test.ts`
 * - 状態の描き方（タブ・区間の詳細・元との違い） → `RouteOutcome/RouteOutcome.test.tsx`・`RouteOutcome/RouteOutcome.selected.test.tsx`
 * - 生成・編集の結果を入れる受け渡しと、地図に描くルート・「クリア」で消すこと → `app/page.test.tsx`
 * - 候補を選び直すと押した区間を外すこと → `app/page.popups.test.tsx`・`app/page.map.test.tsx`
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { makeRouteCandidate, makeRouteSegment } from "@/testing/routeFixtures";
import type { RouteCandidate, SelectedRouteSegment } from "@/types/route";

import { useRouteResults } from "./useRouteResults";

const FIRST = makeRouteCandidate({ id: "r1", distance_km: 30 });
const SECOND = makeRouteCandidate({ id: "r2", distance_km: 32 });
const EDITED = makeRouteCandidate({ id: "edited-1", kind: "edited", distance_km: 31 });
const EDITED_NEXT = { ...EDITED, id: "edited-2" };

const SEGMENT: SelectedRouteSegment = {
  latitude: 35.6,
  longitude: 139.7,
  segment: makeRouteSegment(),
};

function renderResults() {
  return renderHook(() =>
    useRouteResults({ onSegmentChange: () => {}, onShowRoute: () => {}, onShowSegment: () => {} }),
  );
}

type Rendered = ReturnType<typeof renderResults>;

function generated(rendered: Rendered, routes: RouteCandidate[] = [FIRST, SECOND]) {
  act(() => rendered.result.current.replaceWithGenerated(routes));
}

function pressSegment(rendered: Rendered) {
  act(() => rendered.result.current.selectSegment(SEGMENT));
  expect(rendered.result.current.selectedRouteSegment).toEqual(SEGMENT);
}

describe("生成の結果", () => {
  it("一覧を入れ替えて先頭を選ぶ。編集で作ったルート・押した区間は外す", () => {
    const rendered = renderResults();
    generated(rendered);
    act(() => rendered.result.current.addEdit(EDITED, FIRST));
    pressSegment(rendered);
    const next = makeRouteCandidate({ id: "r3" });

    act(() => rendered.result.current.replaceWithGenerated([next, FIRST]));

    const { result } = rendered;
    expect(result.current.routes).toEqual([next, FIRST]);
    expect(result.current.selectedCandidate).toEqual(next);
    expect(result.current.selectedRouteSegment).toBeNull();
  });

  it("並べ替えていても、新しい結果はおすすめの順へ戻す", () => {
    const rendered = renderResults();
    generated(rendered);
    act(() => rendered.result.current.setSort("distance"));

    act(() => rendered.result.current.replaceWithGenerated([SECOND, FIRST], 31));

    expect(rendered.result.current.sort).toBe("recommended");
    expect(rendered.result.current.entries.map((entry) => entry.route.id)).toEqual(["r2", "r1"]);
  });
});

describe("続きの結果", () => {
  it("印を全部の候補で付け直し、押していた区間を外す。編集で作ったルートは残す", () => {
    const rendered = renderResults();
    generated(rendered, [{ ...FIRST, is_lightest: true }, SECOND]);
    act(() => rendered.result.current.addEdit(EDITED, FIRST));
    pressSegment(rendered);
    const lighter = { ...SECOND, distance_km: 33 };

    act(() =>
      rendered.result.current.mergeMore({ routes: [], renewed: [lighter], best: { is_lightest: "r2" } }, false),
    );

    const { result } = rendered;
    expect(result.current.routes).toEqual([
      { ...FIRST, is_lightest: false },
      { ...lighter, is_lightest: true },
      EDITED,
    ]);
    expect(result.current.selectedCandidate).toEqual(EDITED);
    expect(result.current.selectedRouteSegment).toBeNull();
  });

  it("編集の元が軽いルートに差し替わっても、編集は元にした時のルートと比べる", () => {
    const rendered = renderResults();
    generated(rendered);
    act(() => rendered.result.current.addEdit(EDITED, FIRST));

    const lighter = { ...FIRST, distance_km: 29 };
    act(() => rendered.result.current.mergeMore({ routes: [], renewed: [lighter], best: {} }, false));

    expect(rendered.result.current.generated[0]).toEqual(lighter);
    expect(rendered.result.current.selectedEdit?.origin).toEqual(FIRST);
  });

  it("起きたことの札は、続きを頼み直すか生成し直すと消える", () => {
    const rendered = renderResults();
    const { result } = rendered;
    const renew = () => act(() => result.current.mergeMore({ routes: [], renewed: [SECOND], best: {} }, false));
    generated(rendered);
    renew();
    expect([...result.current.news]).toEqual([["r2", "renewed"]]);
    act(() => result.current.clearNews());
    expect(result.current.news.size).toBe(0);

    renew();
    generated(rendered);
    expect(result.current.news.size).toBe(0);
  });
});

describe("選ぶ", () => {
  it("選んだ候補が区間の内訳を持つときだけ、区間まで確定したと返す", () => {
    const rendered = renderResults();
    generated(rendered, [FIRST, makeRouteCandidate({ id: "detailed", segments: [SEGMENT.segment] })]);
    expect(rendered.result.current.hasDetail).toBe(false);

    act(() => rendered.result.current.selectRoute("detailed"));

    expect(rendered.result.current.hasDetail).toBe(true);
  });

  it("編集で作ったルートは元を上書きせず、作った順の番号のidで足して選び、押した区間を外す", () => {
    const rendered = renderResults();
    generated(rendered);
    pressSegment(rendered);

    act(() => rendered.result.current.addEdit(EDITED, SECOND));

    const { result } = rendered;
    expect(result.current.routes).toEqual([FIRST, SECOND, EDITED]);
    expect(result.current.generated).toEqual([FIRST, SECOND]);
    expect(result.current.selectedCandidate).toEqual(EDITED);
    expect(result.current.selectedEdit).toEqual({ route: EDITED, originId: "r2", origin: SECOND });
    expect(result.current.selectedRouteSegment).toBeNull();
  });

  it("編集で作ったルートをさらに編集したものの元はその編集。生成した候補を選び直すと編集として返さない", () => {
    const rendered = renderResults();
    generated(rendered);
    act(() => rendered.result.current.addEdit(EDITED, FIRST));

    act(() => rendered.result.current.addEdit(EDITED_NEXT, EDITED));

    const { result } = rendered;
    expect(result.current.routes.map((route) => route.id)).toEqual(["r1", "r2", "edited-1", "edited-2"]);
    expect(result.current.selectedEdit?.origin?.id).toBe("edited-1");

    act(() => result.current.selectRoute("r1"));
    expect(result.current.selectedEdit).toBeNull();
  });

  it("前の描画で受け取った口で足しても、その後に足した編集・入れ替えた一覧を前へ戻さない", () => {
    const rendered = renderResults();
    generated(rendered);
    const { addEdit } = rendered.result.current;

    act(() => addEdit(EDITED, FIRST));
    act(() => addEdit(EDITED_NEXT, SECOND));
    expect(rendered.result.current.edits.map((edit) => [edit.route.id, edit.originId])).toEqual([
      ["edited-1", "r1"],
      ["edited-2", "r2"],
    ]);

    generated(rendered);
    act(() => addEdit(EDITED, SECOND));
    expect(rendered.result.current.routes.map((route) => route.id)).toEqual(["r1", "r2", "edited-1"]);
    expect(rendered.result.current.selectedRouteId).toBe("edited-1");
  });

  it("編集で作った経路と同じ道の候補は、選んで押した区間を外し、同じ道で選んだと返す。選び直すと返さない", () => {
    const rendered = renderResults();
    generated(rendered);
    pressSegment(rendered);

    act(() => rendered.result.current.showRoute(SECOND, true));

    const { result } = rendered;
    expect(result.current.selectedCandidate).toEqual(SECOND);
    expect(result.current.reusedRouteId).toBe("r2");
    expect(result.current.selectedRouteSegment).toBeNull();

    act(() => result.current.selectRoute("r2"));
    expect(result.current.reusedRouteId).toBeNull();
  });
});
