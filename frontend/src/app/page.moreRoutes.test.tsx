/**
 * `app/page.tsx`——候補の列の右端の「＋ 追加」で、並んだ候補の続きを探し、軽くなった候補を差し替え、新しい候補を列の後ろに足す流れ（生成・結果・候補の一覧の受け渡し）。
 *
 * 待つ間に走り出す・編集を始める・「クリア」したときに、後から届いた結果が案内・編集・消した候補を替えないことも見る。
 *
 * ここで見ないもの: 続きの要求と応答の形 → `features/route/routeApi.test.ts`。続きで何を探すか → backend のテスト。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得（`navigator.geolocation`）、地図の描画（`maplibre-gl`）。
 */
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { translate } from "@/i18n/config";
import { stopRideTrack } from "@/lib/rideTrack";
import { heldReplies } from "@/testing/backendServer";
import { installGeolocation } from "@/testing/geolocation";
import {
  FIRST,
  HERE,
  LOOP_CONDITIONS,
  SECOND,
  candidateCards,
  clearAll,
  generate,
  linesOn,
  renderHome,
  serveHome,
} from "@/testing/homePage";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

afterEach(() => {
  stopRideTrack(Date.now());
  localStorage.clear();
});

const moreButton = () => screen.queryByRole("button", { name: translate("route.generation.more") });

/** 生成して、続けて探せる候補`FIRST`を並べる。 */
async function generateContinuable(user: Parameters<typeof generate>[0]) {
  jobs.respond([FIRST], LOOP_CONDITIONS, undefined, [], true);
  await generate(user);
  await waitFor(() => expect(candidateCards()).toHaveLength(1));
}

describe("「＋ 追加」", () => {
  it("続けて探せない生成の結果には出さない", async () => {
    const { user } = renderHome();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    expect(moreButton()).toBeNull();
  });

  it("押すと続きを頼み、見つかった候補を前の候補の後ろに足して選ぶ。新しい候補が無ければ押せなくなり、そのことを窓で知らせる", async () => {
    const { user } = renderHome();
    await generateContinuable(user);

    jobs.respond([SECOND], LOOP_CONDITIONS, undefined, [], true);
    await user.click(moreButton()!);
    await waitFor(() => expect(candidateCards()).toHaveLength(2));
    // 続きは、並んだ候補を出した生成のジョブに頼む。
    expect(jobs.continued.map((request) => request.path)).toEqual(["/api/routes/generate/job-1/more"]);
    expect(candidateCards().map((card) => card.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
    expect(moreButton()).toBeEnabled();

    jobs.respond([], LOOP_CONDITIONS);
    await user.click(moreButton()!);
    const notice = await screen.findByRole("dialog", { name: translate("route.generation.noticeTitle.moreEmpty") });
    await user.click(within(notice).getByRole("button", { name: translate("common.close") }));
    expect(jobs.continued.at(-1)?.path).toBe("/api/routes/generate/job-2/more");
    expect(candidateCards()).toHaveLength(2);
    expect(moreButton()).toBeDisabled();
  });

  it("軽くなった候補は同じ位置で差し替えて「更新」、足した候補は「新」と出し、次に押すまで残す。差し替えだけなら選びは変えない", async () => {
    const { user } = renderHome();
    await generateContinuable(user);
    const renewedTag = translate("route.outcome.news.renewed");
    const addedTag = translate("route.outcome.news.added");

    const lighter = { ...FIRST, distance_km: FIRST.distance_km + 7 };
    jobs.respond([SECOND], LOOP_CONDITIONS, undefined, [], true, { renewed: [lighter] });
    await user.click(moreButton()!);
    await waitFor(() => expect(candidateCards()).toHaveLength(2));
    expect(candidateCards()[0]).toHaveTextContent(renewedTag);
    expect(candidateCards()[0]).toHaveTextContent(String(lighter.distance_km));
    expect(candidateCards()[1]).toHaveTextContent(addedTag);

    await user.click(candidateCards()[0]);
    jobs.respond([], LOOP_CONDITIONS, undefined, [], true, { renewed: [{ ...SECOND, id: SECOND.id }] });
    await user.click(moreButton()!);
    await waitFor(() => expect(candidateCards()[1]).toHaveTextContent(renewedTag));
    expect(candidateCards()[0]).not.toHaveTextContent(renewedTag);
    expect(candidateCards().map((card) => card.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("探している間は同じ場所が経過秒と ✕ になり、✕ でやめると押せる形に戻る。続きが失敗したら窓で知らせ、候補を残して押せる形に戻る", async () => {
    const { user } = renderHome();
    await generateContinuable(user);

    jobs.keepRunning();
    await user.click(moreButton()!);
    expect(await screen.findByRole("timer")).toBeInTheDocument();
    expect(moreButton()).toBeNull();
    await user.click(screen.getByRole("button", { name: translate("route.generation.cancel") }));
    expect(screen.queryByRole("timer")).toBeNull();
    await waitFor(() => expect(jobs.cancelled.map((request) => request.path)).toEqual(["/api/routes/generate/job-2"]));
    expect(moreButton()).toBeEnabled();

    jobs.fail("混み合っています。");
    await user.click(moreButton()!);
    const failed = await screen.findByRole("dialog", { name: translate("route.generation.noticeTitle.moreFailed") });
    await user.click(within(failed).getByRole("button", { name: translate("common.close") }));
    expect(candidateCards()).toHaveLength(1);
    expect(moreButton()).toBeEnabled();
  });

  it.each([
    {
      case: "時間が足りずに見つからなかった（まだ続けて探せる）",
      answer: () => jobs.respond([], LOOP_CONDITIONS, "時間内に見つかりませんでした。", [], true),
      enabled: true,
    },
    { case: "続きの材料が消えていた（410）", answer: () => jobs.expire(), enabled: false },
    {
      case: "続きの材料がもう使えずに失敗した（道路網・道の重さが変わった）",
      answer: () => jobs.fail("時間が経ったため続きを探せません。もう一度検索してください。", true),
      enabled: false,
    },
  ])(
    "続きで候補が足せなかったら窓で知らせ、まだ続けて探せるときだけ押せる形に残す: $case",
    async ({ answer, enabled }) => {
      const { user } = renderHome();
      await generateContinuable(user);

      answer();
      await user.click(moreButton()!);
      const failed = await screen.findByRole("dialog", { name: translate("route.generation.noticeTitle.moreFailed") });
      await user.click(within(failed).getByRole("button", { name: translate("common.close") }));
      expect(candidateCards()).toHaveLength(1);
      expect(moreButton()!.hasAttribute("disabled")).toBe(!enabled);
    },
  );

  it("探す間に走り出すと、届いた候補は列に足すだけで、案内しているルートと選びは替えない", async () => {
    installGeolocation(HERE);
    const { user } = renderHome();
    await generateContinuable(user);

    const held = heldReplies();
    jobs.answerWith(held.reply);
    await user.click(moreButton()!);
    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    const result = {
      routes: [SECOND],
      renewed: [],
      best: {},
      conditions: LOOP_CONDITIONS,
      no_candidates_reason: null,
      notices: [],
      has_more: true,
    };
    await held.answer(0, Response.json({ status: "done", result }));
    await waitFor(() => expect(jobs.continued).toHaveLength(1));
    expect(linesOn("route-selected")).toEqual([FIRST.geometry.coordinates]);
    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    await user.click(screen.getByRole("button", { name: translate("ride.mode.end") }));
    await waitFor(() => expect(candidateCards()).toHaveLength(2));
    expect(candidateCards().map((card) => card.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    expect(linesOn("route-selected")).toEqual([FIRST.geometry.coordinates]);
  });
});

describe("生成を待つ間の操作", () => {
  it("走り出すと、作っている生成をやめる", async () => {
    installGeolocation(HERE);
    const { user } = renderHome();
    await generateContinuable(user);

    jobs.keepRunning();
    await generate(user);
    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    await waitFor(() => expect(jobs.cancelled.map((request) => request.path)).toEqual(["/api/routes/generate/job-2"]));
    expect(linesOn("route-selected")).toEqual([FIRST.geometry.coordinates]);
  });

  it("編集を始めると、作っている生成をやめる", async () => {
    const { user } = renderHome();
    await generateContinuable(user);

    jobs.keepRunning();
    await generate(user);
    await user.click(screen.getByRole("button", { name: translate("route.edit.heading") }));
    await waitFor(() => expect(jobs.cancelled.map((request) => request.path)).toEqual(["/api/routes/generate/job-2"]));
  });

  it("「クリア」すると作っている生成をやめ、後から結果が届いても候補を戻さない", async () => {
    const { user } = renderHome();
    await generateContinuable(user);
    const held = heldReplies();
    jobs.answerWith(held.reply);
    await generate(user);
    await clearAll(user);
    await waitFor(() => expect(jobs.cancelled.map((request) => request.path)).toEqual(["/api/routes/generate/job-2"]));
    const result = {
      routes: [SECOND],
      renewed: [],
      best: {},
      conditions: LOOP_CONDITIONS,
      no_candidates_reason: null,
      notices: [],
      has_more: false,
    };
    await held.answer(0, Response.json({ status: "done", result }));
    // 何も無い間は一覧そのものを出さない。
    await new Promise((settle) => setTimeout(settle, 50));
    expect(screen.queryByRole("list", { name: translate("route.outcome.list") })).toBeNull();
  });
});
