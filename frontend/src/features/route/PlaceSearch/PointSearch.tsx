"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { DialogRoot, ScreenDialogContent } from "@/components/ui/Dialog/Dialog";
import { LocateIcon } from "@/components/ui/icons/icons";
import {
  OverviewMapIcon,
  PlaceHistoryIcon,
  SavedPlaceIcon,
  SavePlaceIcon,
  SearchPlaceIcon,
  SelectedSpotIcon,
} from "@/components/ui/icons/lucideIcons";
import { PopoverArrow, PopoverContent } from "@/components/ui/Popover/Popover";
import { textVariants } from "@/components/ui/Text/Text";
import ErrorText from "@/features/route/ErrorText/ErrorText";
import CandidatesMap from "@/features/route/PlaceSearch/CandidatesMap";
import KnownPlaces, { PlaceRow } from "@/features/route/PlaceSearch/KnownPlaces";
import { PREDICTION_MIN_LENGTH, type usePlaceLookup } from "@/features/route/PlaceSearch/usePlaceLookup";
import { placeOnMapUsage } from "@/features/route/pointNames";
import { historyMatching, savedPlaceAt, savedPlacesMatching } from "@/features/route/savedPlaces";
import { usePlaceHistory } from "@/features/route/usePlaceHistory";
import type { SavedPlacesState } from "@/features/route/useSavedPlaces";
import { useCloseOnBack } from "@/hooks/useCloseOnBack";
import { translate } from "@/i18n/config";
import { cardinalLabel } from "@/lib/cardinalLabel";
import { cn } from "@/lib/cn";
import { formatAlongDistance, haversineKm } from "@/lib/geoDistance";
import { bearingDeg } from "@/lib/localPlane";
import type { Coordinates, PlaceCandidate } from "@/types/route";

import { fieldBoxClass, fieldInputClass } from "@/components/ui/Input/Input";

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
 * 地点の行を押すと開く、その地点を探す小窓（呼ぶ側が `Popover` と目印を持つ）。打つ前は「現在地」「地図で指定」と、☆と名前でいまの地点を保存する
 * チップを出し、保存した地点・検索の履歴を打った文字で絞って出し、打つと住所・施設の候補を出す（候補の☆でその地点を保存する）。候補を押すと、その地点に置いて
 * 閉じる。保存した地点と履歴は、行のごみ箱でその場で消せる。開いた時点で、PC は小窓そのものへフォーカスを移す（Tab で中へ進める）。
 * ✕・選ぶ・ブラウザの「戻る」で閉じる（小窓の外と Escape は、呼ぶ側の `Popover` が閉じる）。
 * `savedOnly` なら、欄・履歴と保存のほかのチップを出さず、いまの地点の保存と保存した地点だけを出す（キーボードは出さない）。
 * スマホの住所・施設の検索は、小窓でなく画面いっぱいに開き（`SearchScreen`）、欄へ移ってキーボードを出す。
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
  const typed = lookup.text.trim() !== "";
  const savedMatches = savedPlacesMatching(savedPlaces.places, lookup.text);
  const historyMatches = historyMatching(history.places, savedPlaces.places, lookup.text);
  const placedSaved = placed === null ? null : savedPlaceAt(savedPlaces.places, placed);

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
  const savedList = (listClassName?: string) => (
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
  const historyList = (listClassName?: string) => (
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
    <form
      role="search"
      className={cn("flex h-8 items-center gap-1.5 px-2", fieldBoxClass, className)}
      onSubmit={(event) => {
        event.preventDefault();
        lookup.submit();
        inputRef.current?.blur();
      }}
    >
      <SearchPlaceIcon />
      <input
        ref={inputRef}
        type="search"
        aria-label={t("input", { title })}
        placeholder={placeholder}
        enterKeyHint="search"
        className={cn(fieldInputClass, "flex-auto self-stretch [&::-webkit-search-cancel-button]:appearance-none")}
        {...lookup.inputProps()}
        data-usage={t("inputUsage", { min: String(PREDICTION_MIN_LENGTH), result: chooseResult })}
      />
      {typed && (
        <Button
          variant="ghost"
          size="iconSm"
          onClick={() => {
            lookup.clear();
            inputRef.current?.focus();
          }}
          aria-label={t("clear")}
          className={cn("flex-none", "text-foreground")}
          usage={t("clearUsage")}
        >
          ✕
        </Button>
      )}
    </form>
  );

  if (isMobile && !savedOnly) {
    return (
      <SearchScreen
        name={t("find", { title })}
        inputRef={inputRef}
        searchForm={searchForm(t("find", { title }), "min-w-0 flex-auto")}
        onClose={onClose}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {typed ? (
          <Candidates
            lookup={lookup}
            savedPlaces={savedPlaces}
            here={here}
            onChoose={chooseFound}
            chooseResult={chooseResult}
            listClassName={SCREEN_LIST}
          />
        ) : (
          <>
            <div className={cn("flex flex-col", SCREEN_LIST)}>
              <Button variant="menu" disabled={onHere === null} onClick={chooseHere} usage={t("hereUsage", { title })}>
                <LocateIcon />
                {tCommon("here")}
              </Button>
              {placing && (
                <Button
                  variant="menu"
                  onClick={onClose}
                  usage={t("onMapUsage", { placeOnMap: placeOnMapUsage(title) })}
                >
                  <SelectedSpotIcon />
                  {t("onMap")}
                </Button>
              )}
            </div>
            {savedList(SCREEN_LIST)}
            {historyList(SCREEN_LIST)}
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
        <Button
          variant="ghost"
          size="close"
          className="flex-none"
          aria-label={t("close")}
          onClick={onClose}
          usage={t("closeUsage")}
        >
          ✕
        </Button>
      </div>
      {!savedOnly && searchForm(t("placeholder"), "flex-none")}
      {!typed && (!savedOnly || placed !== null) && (
        <div className="flex flex-wrap gap-1">
          {!savedOnly && (
            <Button disabled={onHere === null} onClick={chooseHere} usage={t("hereUsage", { title })}>
              <LocateIcon />
              {tCommon("here")}
            </Button>
          )}
          {placing && !savedOnly && (
            <Button onClick={onClose} usage={t("onMapUsage", { placeOnMap: placeOnMapUsage(title) })}>
              <SelectedSpotIcon />
              {t("onMap")}
            </Button>
          )}
          {placed !== null && (
            <Button
              aria-label={t("save", { name: placed.name })}
              aria-pressed={placedSaved !== null}
              onClick={() => (placedSaved !== null ? savedPlaces.remove(placedSaved) : savedPlaces.save(placed))}
              usage={t("savePlacedUsage", { title })}
            >
              {placedSaved !== null ? <SavedPlaceIcon /> : <SavePlaceIcon />}
              <span className="max-w-45 truncate">{placed.name}</span>
            </Button>
          )}
        </div>
      )}
      {savedList()}
      {savedOnly && savedPlaces.places.length === 0 && (
        <p role="status" className={cn(textVariants({ variant: "hint" }), "px-1")}>
          {t("noSaved")}
        </p>
      )}
      {!savedOnly && historyList()}
      {typed && (
        <Candidates
          lookup={lookup}
          savedPlaces={savedPlaces}
          here={here}
          onChoose={chooseFound}
          chooseResult={chooseResult}
        />
      )}
    </PopoverContent>
  );
}

/** 画面いっぱいの検索の一覧の並べ方: 行の内の余白を画面の端の側へ出し、行の印を見出しと同じ左端にそろえる。 */
const SCREEN_LIST = "-ml-2";

/**
 * スマホの住所・施設の検索の画面（画面いっぱいに開き、条件の板と重ねない）。頭の行に「‹」（閉じて条件の板へ戻る）と打つ欄を置き、その下を
 * 送れる中身にする。開くと欄へ移ってキーボードを出し、中の欄でない所を押しても欄から外れない（キーボードを出したまま一覧を押せる）。
 * Escape でも閉じる。
 */
function SearchScreen({
  name,
  inputRef,
  searchForm,
  onClose,
  onCloseAutoFocus,
  children,
}: {
  /** 画面の読み上げの名前。 */
  name: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  searchForm: React.ReactNode;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  children: React.ReactNode;
}) {
  const t = useTranslations("route.search");
  return (
    <DialogRoot
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <ScreenDialogContent
        title={name}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        onMouseDown={(event) => {
          if (event.target !== inputRef.current) event.preventDefault();
        }}
      >
        {/* 「‹」の右に続く欄の左端を、下の一覧の名前の左端にそろえる。 */}
        <div className="flex flex-none items-center gap-0.5 px-2 py-2">
          <Button
            variant="ghost"
            size="close"
            className="flex-none"
            aria-label={t("close")}
            onClick={onClose}
            usage={t("closeUsage")}
          >
            ‹
          </Button>
          {searchForm}
        </div>
        <div className="flex min-h-0 flex-auto flex-col gap-4 overflow-y-auto px-3 pb-4">{children}</div>
      </ScreenDialogContent>
    </DialogRoot>
  );
}

/** 現在地`here`から地点`place`への直線の距離と方角（「北東 3.2km」）。 */
function fromHereText(here: Coordinates, place: Coordinates): string {
  const bearing = bearingDeg([here.longitude, here.latitude], [place.longitude, place.latitude]);
  return translate("route.search.fromHere", {
    direction: cardinalLabel(bearing),
    distance: formatAlongDistance(haversineKm(here, place) * 1000),
  });
}

/**
 * 打った文字で引いた住所・施設の候補（名前と、辺りと現在地からの距離と方角）。行を押すと置き、右の☆でその地点を保存する（保存した地点なら
 * 保存をやめる）。一覧の上の「地図を表示」で、一覧の上に候補を番号のピンで並べた地図を出し、行にも同じ番号を付ける（「リストを表示」で戻す）。
 */
function Candidates({
  lookup,
  savedPlaces,
  here,
  onChoose,
  chooseResult,
  listClassName,
}: {
  lookup: ReturnType<typeof usePlaceLookup>;
  savedPlaces: SavedPlacesState;
  here: Coordinates | null;
  onChoose: (candidate: PlaceCandidate) => void;
  chooseResult: string;
  /** 一覧に足す並べ方。 */
  listClassName?: string;
}) {
  const t = useTranslations("route.search");
  const [onMap, setOnMap] = useState(false);
  const { search } = lookup;
  if (lookup.query === "" || (search.isFetching && !search.isPlaceholderData && search.data === undefined)) {
    return (
      <p role="status" className={cn(textVariants({ variant: "hint" }), "px-1")}>
        {lookup.query === "" ? t("minLength", { min: String(PREDICTION_MIN_LENGTH) }) : t("searching")}
      </p>
    );
  }
  if (search.isError) return <ErrorText>{search.error.message}</ErrorText>;
  const candidates = search.data ?? [];
  if (candidates.length === 0) {
    return (
      <p role="status" className={cn(textVariants({ variant: "hint" }), "px-1")}>
        {t("noCandidates")}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <Button
        variant="text"
        size="sm"
        className="self-end"
        onClick={() => setOnMap(!onMap)}
        usage={t("showMapUsage", { result: chooseResult })}
      >
        <OverviewMapIcon />
        {t(onMap ? "showList" : "showMap")}
      </Button>
      {onMap && <CandidatesMap candidates={candidates} here={here} onChoose={onChoose} />}
      <ul aria-label={t("candidates")} className={cn("flex flex-col gap-0.5", listClassName)}>
        {candidates.map((candidate, index) => {
          const saved = savedPlaceAt(savedPlaces.places, candidate);
          return (
            <PlaceRow
              key={`${candidate.name}:${candidate.latitude}:${candidate.longitude}`}
              place={candidate}
              icon={SelectedSpotIcon}
              number={onMap ? index + 1 : undefined}
              fromHere={here === null ? null : fromHereText(here, candidate)}
              usage={t("candidateUsage", { result: chooseResult })}
              onChoose={onChoose}
              action={{
                name: saved !== null ? t("unsave", { name: saved.name }) : t("save", { name: candidate.name }),
                usage: t("saveCandidateUsage"),
                icon: saved !== null ? <SavedPlaceIcon /> : <SavePlaceIcon />,
                pressed: saved !== null,
                onClick: () => (saved !== null ? savedPlaces.remove(saved) : savedPlaces.save(candidate)),
              }}
            />
          );
        })}
      </ul>
    </div>
  );
}
