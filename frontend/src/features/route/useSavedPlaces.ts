"use client";

import { useTranslations } from "next-intl";
import { useCallback } from "react";

import { useStoredState } from "@/hooks/useStoredState";
import { withSavedPlace, type SavedPlace } from "@/features/route/savedPlaces";

// 保存先はこの端末のブラウザの中だけ。
export const SAVED_PLACES_STORAGE_KEY = "ridecompass:saved-places";

/** 保存した地点の一覧と、保存・削除。 */
export function useSavedPlaces() {
  const t = useTranslations("route.savedPlaces");
  const [places, setPlaces] = useStoredState<SavedPlace[]>(SAVED_PLACES_STORAGE_KEY, t("storedName"), []);

  const save = useCallback((place: SavedPlace) => setPlaces((prev) => withSavedPlace(prev, place)), [setPlaces]);

  const remove = useCallback(
    (place: SavedPlace) => setPlaces((prev) => prev.filter((saved) => saved.name !== place.name)),
    [setPlaces],
  );

  return { places, save, remove };
}

export type SavedPlacesState = ReturnType<typeof useSavedPlaces>;

/**
 * 地点`place`を保存する（保存した地点`saved`なら保存をやめる）。`place`が関数なら、保存するときだけ呼んで保存する地点を作る
 * （住所を引いてから保存する等）。
 */
export async function toggleSaved(
  savedPlaces: SavedPlacesState,
  place: SavedPlace | (() => Promise<SavedPlace>),
  saved: SavedPlace | null,
) {
  if (saved !== null) return savedPlaces.remove(saved);
  savedPlaces.save(typeof place === "function" ? await place() : place);
}
