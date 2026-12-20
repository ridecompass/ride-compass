/**
 * `components/DebugConsole/DebugConsole.tsx`——デバッグモードの間だけ浮かべる、記録したログの一覧。
 *
 * 見るもの: デバッグモードでないときは何も出さないこと、見出しの件数（出している数/全数）、記録が無いとき・
 * 絞って0件のときの案内、レベルの下限での絞り込み、1行の中身、コピーで渡る文字（出している行だけ）と
 * コピーの結果・失敗の表示、クリア（記録が変わると描き直すこと）、開き直したときに一番下まで送ること。
 *
 * ここで見ないもの:
 * - 記録の上限・記録の時刻の書式・デバッグモードの保存 → `lib/debugLog.ts`
 * - コピー済みの表示が戻るまでの時間・失敗の文言の組み立て → `hooks/useCopyToClipboard.ts`
 * - パネルの開閉・置き方と閉じるボタン → `components/FloatingPanel/FloatingPanel.tsx`（本物を描き、開閉と閉じる操作は
 *   そのまま渡す）
 *
 * 一番下まで送る先の高さ（`scrollHeight`）はテスト環境に無いレイアウトの実寸なので、使うテストだけテストが決める。
 * 記録は本物の`lib/debugLog.ts`へ書く。状態はモジュールが持つので、テストごとに空にしてデバッグモードを戻す。
 * 記録の時刻を決めるため、時計（`Date`）だけを止める。クリップボードはテスト環境のものを使う。
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { translate } from "@/i18n/config";
import { clearDebugLog, debugLog, setDebugEnabled } from "@/lib/debugLog";
import DebugConsole from "./DebugConsole";

const AT = new Date(2026, 9, 1, 9, 5, 7, 42);
const TIME = "09:05:07.042";

function renderConsole() {
  return render(<DebugConsole open onClose={vi.fn()} />);
}

function logThree() {
  debugLog("map", "タイルを読んだ", { z: 12 });
  debugLog("api", "応答が遅い", undefined, "warn");
  debugLog("api", "生成に失敗", null, "error");
}

/** 見出し（出している数/全数）。 */
function heading(visible: number, total: number) {
  return screen.getByText(translate("common.debugConsole.title", { visible: String(visible), total: String(total) }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AT);
  vi.spyOn(console, "debug").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  setDebugEnabled(true);
});

afterEach(() => {
  setDebugEnabled(false);
  clearDebugLog();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("DebugConsole", () => {
  it("デバッグモードでなければ、開いていても何も出さない", () => {
    setDebugEnabled(false);

    const { container } = renderConsole();

    expect(container).toBeEmptyDOMElement();
  });

  it("記録が無いときは待っている旨を出し、コピーは押せない", () => {
    renderConsole();

    expect(heading(0, 0)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: translate("common.debugConsole.copy", { copied: "false" }) }),
    ).toBeDisabled();
  });

  it("1行に時刻・分類・文言と、詳細があればその中身を出す", () => {
    logThree();

    renderConsole();

    expect(heading(3, 3)).toBeInTheDocument();
    expect(screen.getByText("タイルを読んだ").parentElement?.textContent).toBe(`${TIME} [map] タイルを読んだ {"z":12}`);
    expect(screen.getByText("応答が遅い").parentElement?.textContent).toBe(`${TIME} [api] 応答が遅い`);
    expect(screen.getByText("生成に失敗").parentElement?.textContent).toBe(`${TIME} [api] 生成に失敗`);
  });

  it("下限を「警告以上」にすると、そのレベル以上の行だけを出す", async () => {
    logThree();
    renderConsole();

    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: translate("common.debugConsole.level") }),
      "warn",
    );

    expect(screen.queryByText("タイルを読んだ")).not.toBeInTheDocument();
    expect(screen.getByText("応答が遅い")).toBeInTheDocument();
    expect(screen.getByText("生成に失敗")).toBeInTheDocument();
    expect(heading(2, 3)).toBeInTheDocument();
  });

  it("絞って1行も残らなければ、全数を添えて戻し方を出す", async () => {
    debugLog("map", "タイルを読んだ");
    debugLog("map", "移動した");
    renderConsole();

    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: translate("common.debugConsole.level") }),
      "error",
    );

    expect(
      screen.getByText(
        translate("common.debugConsole.noMatch", { all: translate("common.debugConsole.levels.info"), total: "2" }),
      ),
    ).toBeInTheDocument();
  });

  it("コピーすると出している行だけを1行ずつ渡し、コピーしたことを名前で出す", async () => {
    logThree();
    renderConsole();
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: translate("common.debugConsole.level") }),
      "warn",
    );

    await userEvent.click(
      screen.getByRole("button", { name: translate("common.debugConsole.copy", { copied: "false" }) }),
    );

    expect(await navigator.clipboard.readText()).toBe(`${TIME} [api] 応答が遅い\n${TIME} [api] 生成に失敗`);
    expect(
      await screen.findByRole("button", { name: translate("common.debugConsole.copy", { copied: "true" }) }),
    ).toBeInTheDocument();
  });

  it("コピーの詳細は中身をJSONで渡す", async () => {
    debugLog("map", "タイルを読んだ", { z: 12, ok: true });
    renderConsole();

    await userEvent.click(
      screen.getByRole("button", { name: translate("common.debugConsole.copy", { copied: "false" }) }),
    );

    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe(`${TIME} [map] タイルを読んだ {"z":12,"ok":true}`),
    );
  });

  it("コピーに失敗すると、その理由を出す", async () => {
    debugLog("map", "タイルを読んだ");
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("書き込みを拒否"));
    renderConsole();

    await userEvent.click(
      screen.getByRole("button", { name: translate("common.debugConsole.copy", { copied: "false" }) }),
    );

    expect(await screen.findByText(/書き込みを拒否/)).toBeInTheDocument();
  });

  it("コピーしてすぐに次のコピーが失敗したら、コピーしたことを名前から消す", async () => {
    debugLog("map", "タイルを読んだ");
    renderConsole();
    await userEvent.click(
      screen.getByRole("button", { name: translate("common.debugConsole.copy", { copied: "false" }) }),
    );
    await screen.findByRole("button", { name: translate("common.debugConsole.copy", { copied: "true" }) });
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("書き込みを拒否"));

    await userEvent.click(
      screen.getByRole("button", { name: translate("common.debugConsole.copy", { copied: "true" }) }),
    );

    expect(await screen.findByText(/書き込みを拒否/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: translate("common.debugConsole.copy", { copied: "false" }) }),
    ).toBeInTheDocument();
  });

  it("クリアを押すと記録が空になり、待っている旨に戻る", async () => {
    logThree();
    renderConsole();

    await userEvent.click(screen.getByRole("button", { name: translate("common.debugConsole.clear") }));

    expect(heading(0, 0)).toBeInTheDocument();
  });

  it("閉じて開き直すと、新しい記録を待たずに一番下（最新の行）まで送る", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(480);
    logThree();
    const view = render(<DebugConsole open onClose={vi.fn()} />);
    view.rerender(<DebugConsole open={false} onClose={vi.fn()} />);

    view.rerender(<DebugConsole open onClose={vi.fn()} />);

    const list = screen.getByText("生成に失敗").closest<HTMLElement>(".overflow-y-auto");
    expect(list?.scrollTop).toBe(480);
  });
});
