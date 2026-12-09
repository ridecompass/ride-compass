/**
 * `SavedConditionsPanel.tsx`——「保存」タブの「いまの設定を保存」と、「設定」の保存した設定の一覧。
 * - 「いまの設定を保存」——押すと窓で保存する条件・難所・道路と出発地の扱いを並べ、
 *   名前の欄に仮の名前を入れて出し、そのまま・書き換えて保存でき、保存すると窓を閉じる。出発地は固定するかを選べ、選ぶまでは
 *   地図で置いたかで決まる。同じ名前があれば上書きと分かるように出す。
 * - 保存した設定の一覧——名前だけで並べる。
 *   「呼び出す」は窓で中身を見せて「反映する」を押したときだけ呼び出し、「消す」は確認の窓で「消す」を押したときだけ消す。
 *
 * ここで見ないもの:
 * - 説明の文の作り方（難所・道路の名前） → `savedConditions.test.ts`
 * - 保存・呼び出し・削除で条件と一覧がどう変わるか → `useSavedConditions.test.ts`
 * - (i)の奥の文（書いた文をそのまま出す）
 * - 無ければ無いと出して保存の仕方を(i)に置くこと（一覧の部品 `SavedList/SavedList.tsx` が持つ） → `SavedPlacesPanel/SavedPlacesPanel.test.tsx`
 *
 * 差し替えたもの: 画面の設定の応答（網の層）。
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  describeConditions,
  originDescription,
  type GenerationConditionsSnapshot,
  type SavedCondition,
} from "@/features/route/savedConditions";
import { costAxisCatalogFromResponse } from "@/hooks/useCostAxisCatalog";
import { translate } from "@/i18n/config";
import { EMPTY_CLIENT_CONFIG } from "@/lib/clientConfig";
import { serveClientConfig, serveCostAxisCatalog } from "@/testing/backendServer";
import { TWO_COST_AXES } from "@/testing/costAxes";

import SavedConditionsPanel, { SaveConditionsButton } from "./SavedConditionsPanel";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";

const CURRENT: GenerationConditionsSnapshot = {
  loop: true,
  distanceTargeted: true,
  distance: "40",
  maxRoutes: "8",
  waypoints: [],
  destination: null,
  costPreference: STANDARD_COST_PREFERENCE,
  roadAvoidance: {},
};
const LOOP: SavedCondition = { ...CURRENT, name: "朝の荒川", origin: null };
const POINT = { latitude: 35.1, longitude: 139.1 };
const TRIP: SavedCondition = {
  ...LOOP,
  name: "週末",
  loop: false,
  distanceTargeted: false,
  origin: POINT,
  waypoints: [POINT, POINT],
  destination: POINT,
  costPreference: { ...STANDARD_COST_PREFERENCE, multipliers: { vibration: 2 } },
};

const SAVE = translate("route.savedConditions.save");
const NAME = { name: translate("route.savedConditions.name") };
const SUBMIT = { name: translate("route.savedConditions.submit", { overwriting: "false" }) };
const FIX = { name: translate("route.savedConditions.originFix") };
const CURRENT_ORIGIN = { name: originDescription(false) };
const CANCEL = { name: translate("common.cancel") };
const recallButton = (name: string) => ({ name: translate("route.savedList.recall", { name }) });
const recallDialog = (name: string) => ({ name: translate("route.savedConditions.recallTitle", { name }) });

/** 窓に並べる説明（条件・倍率。道路の名前は画面の設定に依り、ここでは見ない）。 */
const descriptionOf = (conditions: GenerationConditionsSnapshot) =>
  describeConditions(conditions, EMPTY_CLIENT_CONFIG, costAxisCatalogFromResponse(TWO_COST_AXES));

function renderSaveButton(
  saved: SavedCondition[] = [],
  { originManual = false, originLocated = true }: { originManual?: boolean; originLocated?: boolean } = {},
) {
  const onSave = vi.fn();
  render(
    <SaveConditionsButton
      saved={saved}
      current={CURRENT}
      suggestedName="周回 40km"
      originManual={originManual}
      originLocated={originLocated}
      onSave={onSave}
    />,
  );
  return { onSave };
}

function renderPanel(saved: SavedCondition[] = []) {
  const handlers = { onRecall: vi.fn(), onRemove: vi.fn() };
  render(<SavedConditionsPanel saved={saved} {...handlers} />);
  return handlers;
}

/** 「いまの設定を保存」の窓を開いて、窓を返す。 */
async function openSaveDialog() {
  await userEvent.click(screen.getByRole("button", { name: SAVE }));
  return screen.getByRole("dialog", { name: SAVE });
}

beforeEach(() => {
  serveClientConfig();
  serveCostAxisCatalog();
});

describe("保存", () => {
  it("押すまで中身を出さず、押すと窓で、いまの設定の条件と倍率を並べる", async () => {
    renderSaveButton();
    expect(screen.queryByText(descriptionOf(CURRENT).route)).not.toBeInTheDocument();

    const dialog = await openSaveDialog();

    expect(within(dialog).getByText(descriptionOf(CURRENT).route)).toBeInTheDocument();
    expect(await within(dialog).findByText(descriptionOf(CURRENT).costPreference)).toBeInTheDocument();
  });

  it("仮の名前が入った欄をそのまま保存でき、書き換えればその名前で保存し、保存すると窓を閉じる", async () => {
    const { onSave } = renderSaveButton();
    let dialog = await openSaveDialog();
    expect(within(dialog).getByRole("textbox", NAME)).toHaveValue("周回 40km");

    await userEvent.click(within(dialog).getByRole("button", SUBMIT));
    expect(onSave).toHaveBeenLastCalledWith("周回 40km", false);
    expect(screen.queryByRole("dialog")).toBeNull();

    dialog = await openSaveDialog();
    const nameField = within(dialog).getByRole("textbox", NAME);
    await userEvent.clear(nameField);
    await userEvent.type(nameField, "夕方{Enter}");
    expect(onSave).toHaveBeenLastCalledWith("夕方", false);

    dialog = await openSaveDialog();
    expect(within(dialog).getByRole("textbox", NAME)).toHaveValue("周回 40km");
  });

  it("同じ名前の設定があれば、保存のボタンが上書き保存になる", async () => {
    renderSaveButton([LOOP]);
    const dialog = await openSaveDialog();
    const nameField = within(dialog).getByRole("textbox", NAME);

    await userEvent.clear(nameField);
    await userEvent.type(nameField, "朝の荒川");

    expect(
      within(dialog).getByRole("button", { name: translate("route.savedConditions.submit", { overwriting: "true" }) }),
    ).toBeInTheDocument();
  });

  it.each([
    ["地図で置いた出発地は、既定で固定する", { originManual: true }, true, false],
    ["現在地のままなら、既定で呼び出した時の現在地", { originManual: false }, false, false],
    ["分からない出発地は、地図で置いても固定できない", { originManual: true, originLocated: false }, false, true],
  ])("出発地: %s", async (_, origin, fixed, fixDisabled) => {
    const { onSave } = renderSaveButton([], origin);
    const dialog = await openSaveDialog();

    expect(within(dialog).getByRole("radio", fixed ? FIX : CURRENT_ORIGIN)).toBeChecked();
    expect(within(dialog).getByRole("radio", FIX)).toHaveProperty("disabled", fixDisabled);
    await userEvent.click(within(dialog).getByRole("button", SUBMIT));
    expect(onSave).toHaveBeenLastCalledWith("周回 40km", fixed);
  });

  it("現在地のままでも出発地を固定して保存でき、保存すると選び直す前の既定へ戻る", async () => {
    const { onSave } = renderSaveButton();
    let dialog = await openSaveDialog();

    await userEvent.click(within(dialog).getByRole("radio", FIX));
    await userEvent.click(within(dialog).getByRole("button", SUBMIT));

    expect(onSave).toHaveBeenLastCalledWith("周回 40km", true);
    dialog = await openSaveDialog();
    expect(within(dialog).getByRole("radio", CURRENT_ORIGIN)).toBeChecked();
  });
});

describe("保存した設定", () => {
  it("行は名前と操作だけを出し、条件・出発地・倍率・除外は呼び出しの窓で読める", async () => {
    renderPanel([LOOP, TRIP]);

    const trip = screen.getAllByRole("listitem")[1];
    expect(trip.textContent).toBe(
      `週末${translate("route.savedList.recallLabel")}${translate("route.savedList.removeLabel")}`,
    );

    await userEvent.click(screen.getByRole("button", recallButton("週末")));

    const dialog = screen.getByRole("dialog", recallDialog("週末"));
    expect(within(dialog).getByText(descriptionOf(TRIP).route)).toBeInTheDocument();
    expect(await within(dialog).findByText(descriptionOf(TRIP).costPreference)).toBeInTheDocument();
  });

  it("窓の「反映する」を押したときだけ呼び出し、反映したことを出す", async () => {
    const { onRecall } = renderPanel([LOOP, TRIP]);
    const dialog = () => screen.getByRole("dialog", recallDialog("週末"));

    await userEvent.click(screen.getByRole("button", recallButton("週末")));
    await userEvent.click(within(dialog()).getByRole("button", CANCEL));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onRecall).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", recallButton("週末")));
    await userEvent.click(within(dialog()).getByRole("button", { name: translate("route.savedConditions.apply") }));

    expect(onRecall).toHaveBeenCalledExactlyOnceWith(TRIP);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("週末");
  });

  it("「消す」で、確認の窓の「消す」を押したときだけその行の名前を消す", async () => {
    const { onRemove, onRecall } = renderPanel([LOOP, TRIP]);
    const confirmDialog = () =>
      screen.getByRole("dialog", { name: translate("route.savedList.removeTitle", { name: "週末" }) });
    const removeButton = { name: translate("route.savedList.remove", { name: "週末" }) };

    await userEvent.click(screen.getByRole("button", removeButton));
    await userEvent.click(within(confirmDialog()).getByRole("button", CANCEL));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onRemove).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", removeButton));
    await userEvent.click(
      within(confirmDialog()).getByRole("button", { name: translate("route.savedList.removeConfirm") }),
    );

    expect(onRemove).toHaveBeenCalledExactlyOnceWith("週末");
    expect(onRecall).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
