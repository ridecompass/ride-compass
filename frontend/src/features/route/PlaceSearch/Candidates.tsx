"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { OverviewMapIcon, SavedPlaceIcon, SavePlaceIcon, SelectedSpotIcon } from "@/components/ui/icons/lucideIcons";
import { List } from "@/components/ui/List/List";
import ErrorText from "@/features/route/ErrorText/ErrorText";
import CandidatesMap from "@/features/route/PlaceSearch/CandidatesMap";
import { PlaceRow, StatusText } from "@/features/route/PlaceSearch/KnownPlaces";
import { PREDICTION_MIN_LENGTH, type usePlaceLookup } from "@/features/route/PlaceSearch/usePlaceLookup";
import { savedPlaceAt } from "@/features/route/savedPlaces";
import { toggleSaved, type SavedPlacesState } from "@/features/route/useSavedPlaces";
import { translate } from "@/i18n/config";
import { cardinalLabel } from "@/lib/cardinalLabel";
import { formatAlongDistance, haversineKm } from "@/lib/geoDistance";
import { bearingDeg } from "@/lib/localPlane";
import type { Coordinates, PlaceCandidate } from "@/types/route";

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
export default function Candidates({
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
      <StatusText>
        {lookup.query === "" ? t("minLength", { min: String(PREDICTION_MIN_LENGTH) }) : t("searching")}
      </StatusText>
    );
  }
  if (search.isError) return <ErrorText>{search.error.message}</ErrorText>;
  const candidates = search.data ?? [];
  if (candidates.length === 0) return <StatusText>{t("noCandidates")}</StatusText>;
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
      <List aria-label={t("candidates")} className={listClassName}>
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
                onClick: () => toggleSaved(savedPlaces, candidate, saved),
              }}
            />
          );
        })}
      </List>
    </div>
  );
}
