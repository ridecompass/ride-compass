/**
 * 走行モードのボタン（`features/ride/RideModeButton/RideModeButton.tsx`）——入切を示し、走行モードの間に
 * 押すと案内を終えるか、休む（休んでいれば続きから走る）かを選ばせ（押し直すと選ばずに閉じる）、始められなかった理由と、画面を点けたままにできない端末であることを横に出す。
 *
 * ここで見ないもの: 止まっている間に押すと始めること・走っている間に押して休む・案内を終えること・入切の `aria-pressed` → `app/page.rideControl.test.tsx`、
 * スマホの向きを読む許しを求め直す札 → `page.ride.test.tsx`
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { translate } from "@/i18n/config";

import RideModeButton from "./RideModeButton";

type Props = Omit<
  Parameters<typeof RideModeButton>[0],
  "choosing" | "onChoosingChange" | "wakeNoticeClosed" | "onWakeNoticeClose"
>;

// 選びと知らせを閉じたかは呼ぶ側が持つので、ここで持って渡す。
function Controlled(given: Props) {
  const [choosing, setChoosing] = useState(false);
  const [wakeNoticeClosed, setWakeNoticeClosed] = useState(false);
  return (
    <RideModeButton
      {...given}
      choosing={choosing}
      onChoosingChange={setChoosing}
      wakeNoticeClosed={wakeNoticeClosed}
      onWakeNoticeClose={() => setWakeNoticeClosed(true)}
    />
  );
}

function props(overrides: Partial<Props> = {}): Props {
  return {
    status: "following",
    error: null,
    onDismissError: () => {},
    screenWakeLock: "off",
    onRequestHeading: null,
    onPress: () => {},
    onRest: () => {},
    onResume: () => {},
    noticeHost: null,
    ...overrides,
  };
}

describe("RideModeButton", () => {
  it("休んでいる間は、押すと「再開」か案内を終えるかを選ばせ、選んだ方だけを知らせて閉じる", async () => {
    const handlers = { onPress: vi.fn(), onRest: vi.fn(), onResume: vi.fn() };
    render(<Controlled {...props({ status: "resting", ...handlers })} />);
    const button = screen.getByRole("button");

    await userEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(screen.getByRole("button", { name: translate("ride.resume") }));
    expect(handlers.onResume).toHaveBeenCalledTimes(1);
    expect(handlers.onPress).not.toHaveBeenCalled();
    expect(handlers.onRest).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: translate("ride.mode.end") })).toBeNull();

    await userEvent.click(button);
    await userEvent.click(screen.getByRole("button", { name: translate("ride.mode.end") }));
    expect(handlers.onPress).toHaveBeenCalledTimes(1);
    expect(handlers.onResume).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: translate("ride.resume") })).toBeNull();
  });

  it("選びを開いている間にボタンを押し直すと、何も選ばずに閉じる", async () => {
    const handlers = { onPress: vi.fn(), onRest: vi.fn(), onResume: vi.fn() };
    render(<Controlled {...props({ status: "resting", ...handlers })} />);
    const button = screen.getByRole("button");

    await userEvent.click(button);
    await userEvent.click(button);

    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: translate("ride.resume") })).toBeNull();
    expect(Object.values(handlers).every((handler) => handler.mock.calls.length === 0)).toBe(true);
  });

  it("画面を点けたままにできない端末では、文を出し、閉じても印と読み上げの説明は残す。頼めていれば何も出さない", async () => {
    const { rerender } = render(<Controlled {...props({ screenWakeLock: "held" })} />);
    const button = screen.getByRole("button");
    expect(screen.queryByRole("status")).toBeNull();
    expect(button).not.toHaveAttribute("aria-description");

    rerender(<Controlled {...props({ screenWakeLock: "unavailable" })} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: translate("common.close") }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(button).toHaveAttribute("aria-description");
  });
});
