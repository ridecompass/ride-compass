"use client";

import { useTranslations } from "next-intl";
import { useRef } from "react";

import { Button, CloseButton } from "@/components/ui/Button/Button";
import { LocateIcon } from "@/components/ui/icons/icons";
import { PlaceHistoryIcon, SavedPlaceIcon, SavePlaceIcon, SelectedSpotIcon } from "@/components/ui/icons/lucideIcons";
import { PopoverArrow, PopoverContent } from "@/components/ui/Popover/Popover";
import { textVariants } from "@/components/ui/Text/Text";
import Candidates from "@/features/route/PlaceSearch/Candidates";
import KnownPlaces, { StatusText } from "@/features/route/PlaceSearch/KnownPlaces";
import SearchForm from "@/features/route/PlaceSearch/SearchForm";
import SearchScreen, { searchFillsScreen } from "@/features/route/PlaceSearch/SearchScreen";
import type { usePlaceLookup } from "@/features/route/PlaceSearch/usePlaceLookup";
import { placeOnMapUsage } from "@/features/route/pointNames";
import { historyMatching, savedPlaceAt, savedPlacesMatching } from "@/features/route/savedPlaces";
import { usePlaceHistory } from "@/features/route/usePlaceHistory";
import { toggleSaved, type SavedPlacesState } from "@/features/route/useSavedPlaces";
import { useCloseOnBack } from "@/hooks/useCloseOnBack";
import { cn } from "@/lib/cn";
import type { Coordinates, PlaceCandidate } from "@/types/route";

/** 画面いっぱいの検索の一覧の並べ方: 行の内の余白を画面の端の側へ出し、行の印を見出しと同じ左端にそろえる。 */
const SCREEN_LIST = "-ml-2";

interface PointSearchProps {
  /** 置く地点の呼び名（見出しと欄の読み上げに出す）。 */
  title: string;
  /** 保存した地点から選ぶ小窓にするか（欄・履歴と保存のほかのチップを出さず、キーボードも出さない）。 */
  savedOnly: boolean;
  /** 見出しの地点の印。 */
  mark: React.ReactNode;
  /** 候補を選ぶと何が起きるか（「目的地にします」等）。 */
  chooseResult: string;
  /** 欄の中身と候補の引き方。 */
  lookup: ReturnType<typeof usePlaceLookup>;
  /** 保存した地点の一覧と保存・削除（打つ前に出し、候補の☆で保存する）。 */
  savedPlaces: SavedPlacesState;
  /** スマホか。スマホの住所・施設の検索は画面いっぱいに開いて欄へ移り、キーボードを出す。PC は行の右に開き、行を三角で指す。 */
  isMobile: boolean;
  /** 地図をタップすると、この地点を置けるか（置けない間は「地図で指定」を出さない）。 */
  placing: boolean;
  /** 最後に取れた現在地（取れていなければ null）。住所・施設の候補に、ここからの距離と方角を添え、地図に印を出す。 */
  here: Coordinates | null;
  /** いま置いている地点（置いていなければ null で、保存のチップを出さない）。 */
  placed: PlaceCandidate | null;
  /** 候補・保存した地点・履歴から選んだ地点を、この地点として置く。 */
  onChoose: (candidate: PlaceCandidate) => void;
  /** 現在地をこの地点にする（現在地を取れていなければ null で、押せない）。 */
  onHere: (() => void) | null;
  /** 小窓を閉じる（「地図で指定」も、閉じて地図を見せる）。 */
  onClose: () => void;
  /** 閉じたときにフォーカスを戻す（目印は押した部品ではないので、Radix は戻す先を知らない）。 */
  onCloseAutoFocus: (event: Event) => void;
}

/**
 * 地点の行を押すと開く、その地点を探す小窓（呼ぶ側が `components/ui/Popover/Popover.tsx: Popover` と目印を持つ）。打つ前は「現在地」「地図で指定」と、☆と名前でいまの地点を保存する
 * チップを出し、保存した地点・検索の履歴を打った文字で絞って出し、打つと住所・施設の候補を出す（候補の☆でその地点を保存する）。候補を押すと、その地点に置いて
 * 閉じる。保存した地点と履歴は、行のごみ箱でその場で消せる。開いた時点で、PC は小窓そのものへフォーカスを移す（Tab で中へ進める）。
 * ✕・選ぶ・ブラウザの「戻る」で閉じる（小窓の外と Escape は、呼ぶ側の `components/ui/Popover/Popover.tsx: Popover` が閉じる）。
 * `savedOnly` なら、欄・履歴と保存のほかのチップを出さず、いまの地点の保存と保存した地点だけを出す（キーボードは出さない）。
 * スマホの住所・施設の検索は、小窓でなく画面いっぱいに開き（`features/route/PlaceSearch/SearchScreen.tsx: SearchScreen`）、欄へ移ってキーボードを出す。
 */
export default function PointSearch({
  title,
  savedOnly,
  mark,
  chooseResult,
  lookup,
  savedPlaces,
  isMobile,
  placing,
  here,
  placed,
  onChoose,
  onHere,
  onClose,
  onCloseAutoFocus,
}: PointSearchProps) {
  const t = useTranslations("route.search");
  const tSaved = useTranslations("route.savedPlaces");
  const tCommon = useTranslations("common");
  const contentRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const history = usePlaceHistory();
  // 候補を引き始めるまで（打ちかけ・変換中）は、打つ前の一覧を打った文字で絞って出したままにし、引いたら候補に替える。
  const typed = lookup.query !== "";
  const savedMatches = savedPlacesMatching(savedPlaces.places, lookup.text);
  const historyMatches = historyMatching(history.places, savedPlaces.places, lookup.text);
  const placedSaved = placed === null ? null : savedPlaceAt(savedPlaces.places, placed);
  const fillsScreen = searchFillsScreen(isMobile, savedOnly);
  const listClassName = fillsScreen ? SCREEN_LIST : undefined;

  useCloseOnBack(true, onClose);

  function choose(candidate: PlaceCandidate) {
    onChoose(candidate);
    onClose();
  }
  /** 住所・施設の候補か履歴を選ぶ（履歴に残す。保存した地点は保存した一覧から出すので残さない）。 */
  function chooseFound(candidate: PlaceCandidate) {
    history.remember(candidate);
    choose(candidate);
  }

  function chooseHere() {
    onHere?.();
    onClose();
  }

  /** 保存した地点（打った文字で絞る）。 */
  const savedList = (
    <KnownPlaces
      label={tSaved("storedName")}
      icon={SavedPlaceIcon}
      places={savedMatches}
      usage={t("savedUsage", { result: chooseResult })}
      onChoose={choose}
      listClassName={listClassName}
      forget={{
        name: (place) => t("unsave", { name: place.name }),
        usage: t("unsaveUsage"),
        onForget: savedPlaces.remove,
      }}
    />
  );
  /** 検索の履歴（打った文字で絞り、保存した地点と同じ位置を除く）。 */
  const historyList = (
    <KnownPlaces
      label={t("historyName")}
      icon={PlaceHistoryIcon}
      places={historyMatches}
      usage={t("historyUsage", { result: chooseResult })}
      onChoose={chooseFound}
      listClassName={listClassName}
      forget={{
        name: (place) => t("forgetHistory", { name: place.name }),
        usage: t("forgetHistoryUsage"),
        onForget: history.forget,
      }}
    />
  );
  /** 住所・施設の名前を打つ欄（`className`は置き場での伸び縮み）。 */
  const searchForm = (placeholder: string, className: string) => (
    <SearchForm
      ref={inputRef}
      title={title}
      chooseResult={chooseResult}
      lookup={lookup}
      placeholder={placeholder}
      className={className}
    />
  );

  const candidates = (
    <Candidates
      lookup={lookup}
      savedPlaces={savedPlaces}
      here={here}
      onChoose={chooseFound}
      chooseResult={chooseResult}
      listClassName={listClassName}
    />
  );

  /** 「現在地」と、地図をタップして置けるなら「地図で指定」（画面いっぱいは一覧の行、小窓はチップ）。 */
  const placeButtons = (variant?: "menu") => (
    <>
      <Button variant={variant} disabled={onHere === null} onClick={chooseHere} usage={t("hereUsage", { title })}>
        <LocateIcon />
        {tCommon("here")}
      </Button>
      {placing && (
        <Button variant={variant} onClick={onClose} usage={t("onMapUsage", { placeOnMap: placeOnMapUsage(title) })}>
          <SelectedSpotIcon />
          {t("onMap")}
        </Button>
      )}
    </>
  );

  if (fillsScreen) {
    return (
      <SearchScreen
        name={t("find", { title })}
        inputRef={inputRef}
        searchForm={searchForm(t("find", { title }), "min-w-0 flex-auto")}
        onClose={onClose}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {typed ? (
          candidates
        ) : (
          <>
            <div className={cn("flex flex-col", SCREEN_LIST)}>{placeButtons("menu")}</div>
            {savedList}
            {historyList}
          </>
        )}
      </SearchScreen>
    );
  }

  return (
    <PopoverContent
      ref={contentRef}
      side={isMobile ? "top" : "right"}
      align={isMobile ? "center" : "start"}
      sideOffset={8}
      aria-label={t(savedOnly ? "findSaved" : "find", { title })}
      scroll
      className={cn("flex flex-col gap-1 px-2 py-1.5", isMobile ? "w-(--radix-popover-trigger-width)" : "w-88")}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        contentRef.current?.focus();
      }}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      {!isMobile && <PopoverArrow width={14} height={7} />}
      <div className="flex items-center gap-2">
        {mark}
        <span className={cn(textVariants({ variant: "note" }), "flex-auto")}>{title}</span>
        <CloseButton className="flex-none" aria-label={t("close")} onClick={onClose} usage={t("closeUsage")} />
      </div>
      {!savedOnly && searchForm(t("placeholder"), "flex-none")}
      {!typed && (!savedOnly || placed !== null) && (
        <div className="flex flex-wrap gap-1">
          {!savedOnly && placeButtons()}
          {placed !== null && (
            <Button
              aria-label={t("save", { name: placed.name })}
              aria-pressed={placedSaved !== null}
              onClick={() => toggleSaved(savedPlaces, placed, placedSaved)}
              usage={t("savePlacedUsage", { title })}
            >
              {placedSaved !== null ? <SavedPlaceIcon /> : <SavePlaceIcon />}
              <span className="max-w-45 truncate">{placed.name}</span>
            </Button>
          )}
        </div>
      )}
      {savedList}
      {savedOnly && savedPlaces.places.length === 0 && <StatusText>{t("noSaved")}</StatusText>}
      {!savedOnly && historyList}
      {typed && candidates}
    </PopoverContent>
  );
}
