"use client";

import { useTranslations } from "next-intl";

import { Button, MapCtrlLabel, mapCtrlEdge } from "@/components/ui/Button/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { RideZoomIcon } from "@/components/ui/icons/icons";
import { ZoomInIcon, ZoomOutIcon } from "@/components/ui/icons/lucideIcons";
import { cn } from "@/lib/cn";
import { LENS_LINK_CLASS, LENS_LINK_DESCRIPTION } from "@/lib/lensLink";
import { useMapOverlayEdge } from "@/hooks/useMapOverlayEdge";

import { headingOf } from "../mapHeading";
import { nearestRideZoomStep, RIDE_ZOOM_STEPS } from "../MapView/rideZoom";
import HeadingDial, { Needle } from "./HeadingDial";

interface MapNavigationControlProps {
  /** 地図の向き（地図の上が真北から時計回りに何度か）。 */
  bearing: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  /** ダイヤルで地図の向きを変えた。 */
  onBearingChange: (bearing: number) => void;
  /** 北を上に戻す。 */
  onResetNorth: () => void;
  /** いまの「負荷の色分け」の周りの道の塗りが、走行中の進む向きで決まっている。 */
  linked: boolean;
  /** 走行モードの間だけ渡る。拡大・縮小の代わりに倍率のボタンを出し、方位磁針はダイヤルを開かず、現在地を追っている間は北が上と
   * 進む向きが上を切り替え、追っていない間は北が上に戻す。 */
  ride: {
    headingUp: boolean;
    following: boolean;
    onCompass: () => void;
    /** 走り始めの倍率を受けるまではnull。 */
    zoomBase: number | null;
    onNextZoom: () => void;
  } | null;
}

/** 地図の右上の列: 拡大・縮小（走行モードの間は倍率のボタン）と、地図の北を指す方位磁針。方位磁針を押すと、地図の向きを回す
 * ダイヤルが開く。 */
export default function MapNavigationControl({
  bearing,
  onZoomIn,
  onZoomOut,
  onBearingChange,
  onResetNorth,
  linked,
  ride,
}: MapNavigationControlProps) {
  const t = useTranslations("map.navigation");
  const mapOverlayEdge = useMapOverlayEdge();
  const heading = headingOf(bearing);
  // 北が上でないことを縁で示す（走行モードの間は、進む向きが上の間）。
  const turned = ride !== null ? ride.headingUp : heading.degrees !== 0;
  const compassProps = {
    variant: "mapCtrl",
    size: "mapCtrl",
    className: cn(
      "rounded-t-none border-t border-border shadow-none",
      turned && "inset-ring-2 inset-ring-accent",
      linked && LENS_LINK_CLASS,
    ),
    "aria-description": linked ? LENS_LINK_DESCRIPTION : undefined,
    children: (
      <>
        <Needle bearing={bearing} />
        <MapCtrlLabel>{t("headingShort")}</MapCtrlLabel>
      </>
    ),
  } as const;
  return (
    <div
      className={cn(
        "absolute top-(--map-ctrl-margin) right-(--map-ctrl-margin) z-(--z-map-control) flex flex-col rounded-sm",
        mapCtrlEdge,
      )}
      {...mapOverlayEdge("right")}
    >
      {ride !== null ? (
        <RideZoomButton zoomBase={ride.zoomBase} onNextZoom={ride.onNextZoom} />
      ) : (
        <>
          <Button
            variant="mapCtrl"
            size="mapCtrl"
            className="rounded-b-none shadow-none"
            aria-label={t("zoomIn")}
            usage={t("zoomInUsage", { gesture: t("zoomGesture") })}
            onClick={onZoomIn}
          >
            <ZoomInIcon />
          </Button>
          <Button
            variant="mapCtrl"
            size="mapCtrl"
            className="border-t border-border rounded-none shadow-none"
            aria-label={t("zoomOut")}
            usage={t("zoomOutUsage", { gesture: t("zoomGesture") })}
            onClick={onZoomOut}
          >
            <ZoomOutIcon />
          </Button>
        </>
      )}
      {ride !== null ? (
        <Button
          {...compassProps}
          aria-label={t(rideCompassLabel(ride))}
          usage={t("rideCompassUsage")}
          onClick={ride.onCompass}
        />
      ) : (
        <Popover>
          <PopoverTrigger asChild>
            <Button {...compassProps} aria-label={t("compass")} usage={t("compassUsage")} />
          </PopoverTrigger>
          <PopoverContent className="p-2" side="left" align="start" sideOffset={8}>
            <HeadingDial
              bearing={bearing}
              heading={heading}
              onBearingChange={onBearingChange}
              onResetNorth={onResetNorth}
            />
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}

/** 走行中の方位磁針のボタンの名前の ID。見えている「向き」を含める。追っていない間は、押すと北が上に戻る。 */
function rideCompassLabel({
  headingUp,
  following,
}: {
  headingUp: boolean;
  following: boolean;
}): "northUpFromHeadingUp" | "headingUpFromNorthUp" | "northUpReset" {
  if (headingUp) return "northUpFromHeadingUp";
  return following ? "headingUpFromNorthUp" : "northUpReset";
}

/** 走行モードの倍率のボタン: 押すたびに基準の倍率を中→遠→近と回す。絵は基準の倍率にいちばん近い段。 */
function RideZoomButton({ zoomBase, onNextZoom }: { zoomBase: number | null; onNextZoom: () => void }) {
  const t = useTranslations("map.navigation");
  const tCommon = useTranslations("common");
  const step = nearestRideZoomStep(zoomBase ?? RIDE_ZOOM_STEPS[0].zoom);
  return (
    <Button
      variant="mapCtrl"
      size="mapCtrl"
      className="rounded-b-none shadow-none"
      aria-label={t("rideZoom", { step: t(`rideZoomSteps.${step.reach}`) })}
      usage={t("rideZoomUsage", {
        steps: RIDE_ZOOM_STEPS.map(({ reach }) => t(`rideZoomSteps.${reach}`)).join(tCommon("listSeparator")),
      })}
      onClick={onNextZoom}
    >
      <RideZoomIcon reach={step.reach} />
      <MapCtrlLabel>{t("rideZoomShort")}</MapCtrlLabel>
    </Button>
  );
}
