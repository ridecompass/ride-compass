"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/Button/Button";
import { SearchPlaceIcon } from "@/components/ui/icons/lucideIcons";
import { fieldBoxClass, fieldInputClass } from "@/components/ui/Input/Input";
import { RemoveMark } from "@/components/ui/icons/marks";
import { PREDICTION_MIN_LENGTH, type usePlaceLookup } from "@/features/route/PlaceSearch/usePlaceLookup";
import { cn } from "@/lib/cn";

/** 住所・施設の名前を打つ欄。Enter で引いて欄から外れ（キーボードを閉じる）、打った後は右の✕で消して欄へ戻る。 */
export default function SearchForm({
  ref,
  title,
  chooseResult,
  lookup,
  placeholder,
  className,
}: {
  ref: React.RefObject<HTMLInputElement | null>;
  /** 置く地点の呼び名（欄の読み上げに出す）。 */
  title: string;
  /** 候補を選ぶと何が起きるか（「目的地にします」等）。 */
  chooseResult: string;
  lookup: ReturnType<typeof usePlaceLookup>;
  placeholder: string;
  /** 置き場での伸び縮み。 */
  className: string;
}) {
  const t = useTranslations("route.search");
  return (
    <form
      role="search"
      className={cn("flex h-8 items-center gap-1.5 px-2", fieldBoxClass, className)}
      onSubmit={(event) => {
        event.preventDefault();
        lookup.submit();
        ref.current?.blur();
      }}
    >
      <SearchPlaceIcon />
      <input
        ref={ref}
        type="search"
        aria-label={t("input", { title })}
        placeholder={placeholder}
        enterKeyHint="search"
        className={cn(fieldInputClass, "flex-auto self-stretch [&::-webkit-search-cancel-button]:appearance-none")}
        {...lookup.inputProps()}
        data-usage={t("inputUsage", { min: String(PREDICTION_MIN_LENGTH), result: chooseResult })}
      />
      {lookup.text.trim() !== "" && (
        <Button
          variant="ghost"
          size="iconSm"
          onClick={() => {
            lookup.clear();
            ref.current?.focus();
          }}
          aria-label={t("clear")}
          className="flex-none text-foreground"
          usage={t("clearUsage")}
        >
          <RemoveMark />
        </Button>
      )}
    </form>
  );
}
