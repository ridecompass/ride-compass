import type { UserEvent } from "@testing-library/user-event";

// ブラウザの当たり判定の写し。テスト環境は当たり判定を持たず、`pointer-events: none`の中の部品にも押しを届けてしまう。

/** 要素がブラウザの当たり判定に掛かるか（いちばん近い祖先の、`style`に書いた`pointer-events`で決める）。 */
export function hittable(element: HTMLElement): boolean {
  for (let at: HTMLElement | null = element; at !== null; at = at.parentElement) {
    if (at.style.pointerEvents !== "") return at.style.pointerEvents !== "none";
  }
  return true;
}

/**
 * 部品のある所を押す。部品が`pointer-events: none`の中にある間（Radix の`modal`の吹き出しが開いている間のほかの部品）は、
 * ブラウザと同じく押しを文書の根に当てる。
 */
export async function pressAt(user: UserEvent, element: HTMLElement) {
  if (hittable(element)) await user.click(element);
  else await user.pointer({ keys: "[MouseLeft]", target: document.documentElement });
}
