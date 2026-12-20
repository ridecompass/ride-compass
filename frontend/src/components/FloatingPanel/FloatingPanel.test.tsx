/**
 * `components/FloatingPanel/FloatingPanel.tsx`——開発者向けパネルと使い方の説明の案内の、画面に浮かぶ殻。
 *
 * 見るもの: 閉じている間は何も出さないこと、閉じるボタン（✕。名前は見出しから作る）と Esc で閉じる操作が上がること
 * （上に吹き出しを開いている間の Esc は、吹き出しだけを閉じること）、
 * 開いたときに横は画面の中央・縦は指定の高さへ置くこと、画面の大きさが変わったら画面の中へ寄せ直すこと。
 *
 * ここで見ないもの: 見出し・見出しの操作・中身・本文の高さの上限・重なり順——受け取ったものをそのまま置くだけ。
 * つまみでのドラッグと、画面の外へ出ないこと——react-rndの振る舞い。幅（`widthRem`と画面幅の小さいほう）
 * ——幅の式は`min()`の中にCSS変数を持ち、テスト環境（happy-dom）はその宣言を捨てて残さない。
 *
 * 描いた幅はテスト環境に無いレイアウトの実寸なので、`getBoundingClientRect`の幅をテストが決める。
 */
import { translate } from "@/i18n/config";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Popover, PopoverContent } from "@/components/ui/Popover/Popover";

import FloatingPanel from "./FloatingPanel";

function panel(props: Partial<React.ComponentProps<typeof FloatingPanel>> = {}) {
  return (
    <FloatingPanel
      open
      onClose={vi.fn()}
      title="デバッグログ"
      headerButtons={null}
      topRem={4}
      widthRem={22}
      maxHeightPx={420}
      {...props}
    >
      <p>本文</p>
    </FloatingPanel>
  );
}

function renderPanel(props: Partial<React.ComponentProps<typeof FloatingPanel>> = {}) {
  const onClose = vi.fn();
  const view = render(panel({ onClose, ...props }));
  return { onClose, view };
}

/** パネルを置いている位置（react-rndが付ける`translate`）。 */
function panelPosition(): { x: number; y: number } {
  const positioned = screen
    .getByRole("separator", { name: translate("common.floatingPanel.drag") })
    .closest<HTMLElement>('[style*="translate"]');
  const match = positioned?.style.transform.match(/translate\((-?[\d.]+)px, *(-?[\d.]+)px\)/);
  if (!match) throw new Error("パネルの位置が見つからない");
  return { x: Number(match[1]), y: Number(match[2]) };
}

function stubPanelWidth(width: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, width, 100));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("FloatingPanel", () => {
  it("閉じている間は何も出さない", () => {
    const { view } = renderPanel({ open: false });

    expect(view.container).toBeEmptyDOMElement();
  });

  it("閉じるボタン（✕。名前は見出しから作る）を押すと、閉じる操作が上がる", async () => {
    const { onClose } = renderPanel();

    await userEvent.click(
      screen.getByRole("button", { name: translate("common.floatingPanel.closeOf", { title: "デバッグログ" }) }),
    );

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Esc で閉じる操作が上がる。上に吹き出しを開いている間の Esc は、吹き出しだけを閉じる", async () => {
    const onClose = vi.fn();
    render(
      <>
        {panel({ onClose })}
        <Popover defaultOpen>
          <PopoverContent aria-label="吹き出し">中身</PopoverContent>
        </Popover>
      </>,
    );

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "吹き出し" })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("開くと、横は画面の中央・縦は指定の高さ（rem）へ置く", () => {
    stubPanelWidth(200);

    renderPanel({ topRem: 2 });

    const rootFontSizePx = parseFloat(getComputedStyle(document.documentElement).fontSize);
    expect(panelPosition()).toEqual({ x: (window.innerWidth - 200) / 2, y: 2 * rootFontSizePx });
  });

  it("閉じて開き直すと、中央へ置き直す", () => {
    stubPanelWidth(200);
    const { view, onClose } = renderPanel();
    const centered = panelPosition();

    view.rerender(panel({ open: false, onClose }));
    stubPanelWidth(400);
    view.rerender(panel({ onClose }));

    expect(panelPosition()).toEqual({ x: (window.innerWidth - 400) / 2, y: centered.y });
  });

  it("画面が狭くなって（端末の回転等）はみ出したら、画面の中へ寄せ直す", () => {
    stubPanelWidth(200);
    renderPanel({ topRem: 30 });
    const placed = panelPosition();
    expect(placed.x + 200).toBeLessThanOrEqual(window.innerWidth);

    vi.spyOn(window, "innerWidth", "get").mockReturnValue(placed.x + 100);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(placed.y + 50);
    fireEvent(window, new Event("resize"));

    expect(panelPosition()).toEqual({ x: placed.x - 100, y: placed.y - 50 });
  });
});
