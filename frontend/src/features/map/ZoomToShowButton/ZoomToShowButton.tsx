"use client";

import { useTranslations } from "next-intl";
import { useRef, useState, type Ref } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Checkbox, type CheckboxProps } from "@/components/ui/Checkbox/Checkbox";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { ZoomRequiredIcon } from "@/components/ui/icons/lucideIcons";

/**
 * 今の拡大率では地図に描かないものの、チェックの代わりに置く拡大の印。押すと拡大するかを確かめ、「拡大」を選んだときだけ`onPress`で
 * 描ける拡大率まで地図を拡大する（押し間違えで地図が勝手に寄ると、見ていた所を見失う）。
 * 読み上げの名前は「拡大して表示」で、何を表示するか（`target`。行の名前）を説明に渡す。チェックと同じ四方の広さを持つ。
 */
function ZoomToShowButton({
  target,
  onPress,
  ref,
}: {
  target: string;
  onPress: () => void;
  ref: Ref<HTMLButtonElement>;
}) {
  const t = useTranslations("map");
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <Button
        ref={ref}
        variant="ghost"
        size="icon"
        aria-label={t("zoomToShow.label")}
        aria-description={target}
        usage={t("zoomToShow.usage")}
        aria-haspopup="dialog"
        aria-expanded={confirming}
        onClick={() => setConfirming(true)}
      >
        <ZoomRequiredIcon size={18} />
      </Button>
      <ConfirmDialog
        open={confirming}
        title={t("zoomToShow.confirmTitle", { target })}
        confirmLabel={t("navigation.zoomIn")}
        confirmVariant="primary"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          onPress();
        }}
      />
    </>
  );
}

/**
 * `onZoomToShow`を渡す間（今の拡大率では地図に描かない間）は拡大の印を、無ければチェックを置く。印に焦点があるまま描ける
 * 拡大率になってチェックに替わったら、焦点をそのチェックへ移す（印と一緒に焦点が消えて body に落ちると、キーボードと読み上げの
 * 利用者は画面の頭から辿り直すことになる）。
 */
export function ZoomOrCheckbox({
  target,
  onZoomToShow,
  ...checkbox
}: CheckboxProps & { target: string; onZoomToShow?: () => void }) {
  const carryFocus = useRef(false);
  if (onZoomToShow) {
    return (
      <ZoomToShowButton
        target={target}
        onPress={onZoomToShow}
        // ref の片付けで、印が焦点を持っていたかを覚える（印が DOM から外れたあとは、焦点が body に落ちていて分からない）。
        // react-dom は消す要素の ref を片付けてから DOM から外す。公式の文書はこの順を約束しないので、React を上げて
        // 焦点が移らなくなったら、`LegendCheckboxList.test.tsx` の焦点のテストが落ちる。
        ref={(button) => {
          if (!button) return;
          return () => {
            carryFocus.current = button === document.activeElement;
          };
        }}
      />
    );
  }
  return (
    <Checkbox
      {...checkbox}
      // `autoFocus`で渡すと描く間に ref を読むことになるので、付いた時点の ref で移す。
      ref={(box) => {
        if (!box || !carryFocus.current) return;
        carryFocus.current = false;
        box.focus();
      }}
    />
  );
}
