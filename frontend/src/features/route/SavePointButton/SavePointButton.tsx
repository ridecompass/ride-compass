"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/Button/Button";
import { SavedPlaceIcon, SavePlaceIcon } from "@/components/ui/icons/lucideIcons";
import { savedPlaceAt } from "@/features/route/savedPlaces";
import { toggleSaved, type SavedPlacesState } from "@/features/route/useSavedPlaces";
import type { PlaceCandidate } from "@/types/route";

/**
 * 地図の選んでいる地点のピンの横に添える「指定した地点を保存」。押すとその地点をこの端末に保存し（星を塗る）、もう一度押すと保存をやめる。
 */
export default function SavePointButton({
  place,
  savedPlaces,
}: {
  place: PlaceCandidate;
  savedPlaces: SavedPlacesState;
}) {
  const t = useTranslations("route");
  const saved = savedPlaceAt(savedPlaces.places, place);
  return (
    <Button
      variant="float"
      size="sm"
      className="gap-1 whitespace-nowrap"
      aria-pressed={saved !== null}
      onClick={() => toggleSaved(savedPlaces, place, saved)}
      usage={t("search.saveCandidateUsage")}
    >
      {saved !== null ? <SavedPlaceIcon /> : <SavePlaceIcon />}
      {t("pointRow.savePlaced")}
    </Button>
  );
}
