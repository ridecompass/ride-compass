// 操作の印（戻る・閉じる・開閉・先へ進む・足す）。記号の文字で描くと字の大きさに縛られて小さく読めないので、形で描き、大きさは印が持つ
// （docs/modules/frontend/frontend-design-system.md「5-1. 押せる所とボタンの形」）。
import { ChevronDown, ChevronLeft, ChevronRight, Menu, Minus, Plus, X, type LucideIcon } from "lucide-react";
import { LUCIDE_STROKE_WIDTH } from "./icons";

/** 戻る・閉じる等、それだけで押す所になる印の大きさ。 */
const ACTION_MARK_PX = 20;
/** 名前に添える印（開閉・行の先へ進む・足す・行を消す）の大きさ。 */
const INLINE_MARK_PX = 16;

interface MarkProps {
  className?: string;
}

function mark(Icon: LucideIcon, size: number) {
  return function Mark({ className }: MarkProps) {
    // 押せる所の土台（`Button/Button.tsx: pressable`）は中の記号を字の1.2倍へ寄せるので、大きさは style で持つ（クラスでは詳細度で負ける）。
    return (
      <Icon
        aria-hidden="true"
        size={size}
        strokeWidth={LUCIDE_STROKE_WIDTH}
        className={className}
        style={{ width: size, height: size }}
      />
    );
  };
}

export const BackMark = mark(ChevronLeft, ACTION_MARK_PX);
export const CloseMark = mark(X, ACTION_MARK_PX);
/** 行を消す・欄を空にする印。閉じる印より小さくし、行の名前より目立たせない。 */
export const RemoveMark = mark(X, INLINE_MARK_PX);
export const MenuMark = mark(Menu, ACTION_MARK_PX);
/** 開閉の印。閉じた向き（下）で描き、開いたら呼ぶ側が回す。 */
export const DisclosureMark = mark(ChevronDown, INLINE_MARK_PX);
export const ForwardMark = mark(ChevronRight, INLINE_MARK_PX);
export const PreviousMark = mark(ChevronLeft, INLINE_MARK_PX);
export const AddMark = mark(Plus, INLINE_MARK_PX);
export const SubtractMark = mark(Minus, INLINE_MARK_PX);
