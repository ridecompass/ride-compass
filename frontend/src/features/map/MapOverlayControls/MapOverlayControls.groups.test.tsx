/**
 * `MapOverlayControls.tsx`——「地図に表示する情報」の一覧が、レイヤーを源泉の群へ束ねて並べ、群をたため、群ごとに一覧に並べる項目を選べ、
 * どちらも次の訪問でも保つこと。開け閉めを触っていない群は、地図に出している項目が無ければたたんで出すこと。項目を選んだことの無い群は、
 * 並びの先頭から宣言の数だけを並べること。
 *
 * 群・カテゴリの名前と並びはbackendの宣言（生成物）から導き、テストでも書き写さない。
 *
 * ここで見ないもの: 行・▾の内訳・行の印・ルートの行・まとめての操作 → `MapOverlayControls.test.tsx`
 */
import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { categoriesOf, chip, LIST_NAME, ROAD, rowNames, setup } from "@/testing/mapOverlayControls";
import { MAP_OVERLAY_GROUP_INITIAL_ITEMS, MAP_OVERLAY_GROUP_ORDER } from "@/features/map/layers/mapLayers";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import { translate } from "@/i18n/config";

const ROAD_LABEL = MAP_OVERLAY_GROUP_LABELS[ROAD];
const INITIAL = MAP_OVERLAY_GROUP_INITIAL_ITEMS[ROAD];
const heading = () => within(screen.getByRole("dialog", { name: LIST_NAME })).getByRole("button", { name: ROAD_LABEL });
const chooser = () => screen.getByRole("button", { name: new RegExp(`^${translate("map.overlay.chooseItems")}`) });

afterEach(() => {
  window.localStorage.clear();
});

describe("群", () => {
  it("レイヤーを源泉の群へ束ね、群の並びで並べ、群の中の行は源泉のカテゴリの並びで並べる", async () => {
    const members = MAP_OVERLAY_GROUP_ORDER.flatMap((group) =>
      categoriesOf(group)
        .slice(0, MAP_OVERLAY_GROUP_INITIAL_ITEMS[group])
        .map((category) => chip(`member_${category}`, { category, on: true })),
    );
    expect(members.length).toBeGreaterThan(MAP_OVERLAY_GROUP_ORDER.length);
    const { list } = await setup([...members].reverse());

    expect(
      within(list)
        .getAllByRole("region")
        .map((section) => section.getAttribute("aria-label")),
    ).toEqual(MAP_OVERLAY_GROUP_ORDER.map((group) => MAP_OVERLAY_GROUP_LABELS[group]));
    expect(rowNames(list)).toEqual(members.map((member) => member.label));
  });

  it("群の見出しを押すと中身をたたみ、もう一度押すと開く。たたんだ群は次の訪問でも保つ", async () => {
    const first = await setup([chip("member", { on: true })]);
    expect(heading()).toHaveAttribute("aria-expanded", "true");

    await first.user.click(heading());

    expect(heading()).toHaveAttribute("aria-expanded", "false");
    expect(rowNames(first.list)).toEqual([]);
    first.unmount();

    const second = await setup([chip("member", { on: true })]);
    expect(rowNames(second.list)).toEqual([]);
    await second.user.click(heading());
    expect(rowNames(second.list)).toEqual(["member"]);
  });

  it("開け閉めを触っていない群は、地図に出している項目が無ければたたんで出し、開いた後はその開け閉めを次の訪問でも保つ", async () => {
    const first = await setup([chip("member")]);
    expect(heading()).toHaveAttribute("aria-expanded", "false");
    expect(rowNames(first.list)).toEqual([]);

    await first.user.click(heading());
    expect(rowNames(first.list)).toEqual(["member"]);
    first.unmount();

    await setup([chip("member")]);
    expect(heading()).toHaveAttribute("aria-expanded", "true");
  });

  it("項目を選んだことの無い群は、並びの先頭から宣言の数だけを並べ、並べていない数を「項目」に出す。地図に出している項目は先頭でなくても並べる", async () => {
    const names = Array.from({ length: INITIAL + 2 }, (_, i) => `m${i}`);
    const { list } = await setup(names.map((name, i) => chip(name, { on: i === INITIAL + 1 })));

    expect(rowNames(list)).toEqual([...names.slice(0, INITIAL), names[INITIAL + 1]]);
    expect(chooser()).toHaveAccessibleName(translate("map.overlay.chooseItemsWithHidden", { count: "1" }));
  });

  it("「項目」で外した項目は一覧に並べず（地図に出していればOFFにする）、次の訪問でも保ち、並べ直してもONにはしない", async () => {
    const first = await setup([chip("kept"), chip("dropped", { on: true })]);

    await first.user.click(chooser());
    await first.user.click(
      screen.getByRole("button", { name: translate("map.itemChooser.listItem", { label: "dropped" }) }),
    );
    await first.user.click(screen.getByRole("button", { name: translate("map.itemChooser.done") }));

    expect(first.props.onToggle.mock.calls).toEqual([["dropped", false]]);
    first.unmount();

    const second = await setup([chip("kept", { on: true }), chip("dropped")]);
    expect(rowNames(second.list)).toEqual(["kept"]);
    await second.user.click(chooser());
    expect(
      screen.getByRole("button", { name: translate("map.itemChooser.listItem", { label: "dropped" }) }),
    ).toHaveAttribute("aria-pressed", "false");
    await second.user.click(
      screen.getByRole("button", { name: translate("map.itemChooser.listItem", { label: "dropped" }) }),
    );
    await second.user.click(screen.getByRole("button", { name: translate("map.itemChooser.done") }));
    expect(rowNames(second.list)).toEqual(["kept", "dropped"]);
    expect(second.props.onToggle).not.toHaveBeenCalled();
  });
});
