// 走行条件の札（`features/conditions/RideConditionBar/RideConditionChips.tsx`）へ渡す値の足場。
import { vi } from "vitest";

import type { RideConditionBarProps } from "@/features/conditions/RideConditionBar/RideConditionBar";

/** 呼ぶたびに新しい受け取り口を持つ、連動していない走行条件。見たい値はテストが渡す。 */
export function rideConditionsOf(
  overrides: Partial<RideConditionBarProps> & Pick<RideConditionBarProps, "departureTime">,
): RideConditionBarProps {
  return {
    onDepartureTimeChange: vi.fn(),
    onDepartureNow: vi.fn(),
    speedKmh: 20,
    onSpeedKmhChange: vi.fn(),
    linkedDeparture: false,
    linkedSpeed: false,
    ...overrides,
  };
}
