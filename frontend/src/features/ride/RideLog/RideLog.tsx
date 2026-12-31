"use client";

import { useMutation, useMutationState, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { Callout } from "@/components/ui/Callout/Callout";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { List } from "@/components/ui/List/List";
import { Button, buttonVariants, MapCtrlLabel } from "@/components/ui/Button/Button";
import { RideModeIcon } from "@/components/ui/icons/lucideIcons";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { textVariants } from "@/components/ui/Text/Text";
import { errorMessage } from "@/lib/apiError";
import { cn } from "@/lib/cn";
import { formatDurationShort } from "@/lib/duration";
import { formatAlongDistance } from "@/lib/geoDistance";
import { getQueryClient } from "@/lib/queryClient";
import { formatJstDateTime, jstParts } from "@/lib/time";
import GoogleSignInButton from "@/components/GoogleSignInButton/GoogleSignInButton";
import { ACCOUNT_KEY, useAccountStatus, useGoogleSignIn } from "@/hooks/useAccountStatus";
import {
  deleteMyRide,
  listMyRides,
  myRideQuery,
  signOut,
  withdrawConsent,
  type RideDetail,
  type RideSummary,
} from "@/services/accountApi";

const RIDES_KEY = ["my-rides"] as const;

/** 走った線（休むごとに分けた線。点は[経度, 緯度]）。 */
type RideTrackCoordinates = RideDetail["track"]["coordinates"];

interface RideLogProps {
  /** 1件の走った線を描く地図。 */
  trackMap: (lines: RideTrackCoordinates) => ReactNode;
  /** 走行ログのルートを地図の画面で開く URL。 */
  rideAgainHref: (rideId: string) => string;
}

/** 走行ログのページの中身。自分の走りの一覧と1件の走った線を見せて1件ずつ消し、ログアウトと記録をやめる操作を置く。 */
export default function RideLog(props: RideLogProps) {
  const t = useTranslations();
  const account = useAccountStatus();
  const signIn = useGoogleSignIn();
  const status = account.data;

  if (account.error) return <ErrorText error={account.error} />;
  if (status === undefined) return <Loading />;
  if (!status.signed_in)
    return (
      <section className="flex flex-col gap-3">
        {/* ログインすると出る走行ログの一覧を薄い見本の行で見せ、その上にログインのボタンを重ねる（一覧がログインの向こうにある形。
            文は読み上げにだけ持たせる）。 */}
        <div className="relative">
          <div aria-hidden="true" className="flex flex-col opacity-70 blur-[1.5px]">
            <GhostRideRow />
            <GhostRideRow />
            <GhostRideRow />
            <GhostRideRow />
          </div>
          <div className="absolute inset-0 flex items-center justify-center">
            {status.google_client_id === null ? (
              <p className={cn(textVariants({ variant: "hint" }), "m-0 bg-surface px-2")}>
                {t("account.signInUnavailable")}
              </p>
            ) : (
              <GoogleSignInButton
                clientId={status.google_client_id}
                onCredential={(credential) => signIn.mutate(credential)}
              />
            )}
          </div>
        </div>
        <p className="sr-only">{t("ride.log.signInPrompt")}</p>
        {signIn.error && <ErrorText error={signIn.error} />}
      </section>
    );
  return (
    <>
      <RideList {...props} />
      <AccountSection consented={status.consented} />
    </>
  );
}

function RideList(props: RideLogProps) {
  const t = useTranslations("ride.log");
  const client = getQueryClient();
  const rides = useQuery({ queryKey: RIDES_KEY, queryFn: listMyRides }, client);
  const [openId, setOpenId] = useState<string | null>(null);

  if (rides.error) return <ErrorText error={rides.error} />;
  if (rides.data === undefined) return <Loading />;
  if (rides.data.length === 0) return <EmptyRides />;
  return (
    <List aria-label={t("list")}>
      {rides.data.map((ride) => (
        <li key={ride.id} className="flex flex-col gap-2">
          <Button
            usage={null}
            variant="menu"
            className="justify-between"
            aria-expanded={openId === ride.id}
            onClick={() => setOpenId(openId === ride.id ? null : ride.id)}
          >
            <RideLine ride={ride} />
          </Button>
          {openId === ride.id && (
            <RideOpened
              rideId={ride.id}
              {...props}
              onDeleted={() => setOpenId((open) => (open === ride.id ? null : open))}
            />
          )}
        </li>
      ))}
    </List>
  );
}

/** 走行ログの1行の形だけの見本（走りの印と、日時・距離・時間の場所の薄い棒）。 */
function GhostRideRow() {
  const bar = "h-2.5 rounded-full bg-border-strong";
  return (
    <span className="flex min-h-9 flex-auto items-center justify-between gap-3 px-2 text-muted">
      <span className="flex items-center gap-2">
        <RideModeIcon />
        <span className={cn(bar, "w-28")} />
      </span>
      <span className="flex gap-3">
        <span className={cn(bar, "w-10")} />
        <span className={cn(bar, "w-8")} />
      </span>
    </span>
  );
}

/**
 * 走りがまだ無い間の一覧: 空いた枠（走行ログの行の薄い見本）の左に、地図の「走行モード」のボタンと同じ形の入口を置く。押すと地図の画面へ
 * 戻る。文は読み上げにだけ持たせる。
 */
function EmptyRides() {
  const t = useTranslations();
  return (
    <div role="status" className="flex items-center gap-2 rounded-sm border border-dashed border-border-strong p-2">
      <Link
        href="/"
        aria-label={t("ride.mode.label")}
        className={buttonVariants({ variant: "mapCtrl", size: "mapCtrl" })}
      >
        <RideModeIcon />
        <MapCtrlLabel>{t("ride.mode.short")}</MapCtrlLabel>
      </Link>
      <span aria-hidden="true" className="flex flex-auto opacity-60">
        <GhostRideRow />
      </span>
      <span className="sr-only">{t("ride.log.empty")}</span>
    </div>
  );
}

function RideLine({ ride }: { ride: RideSummary }) {
  const started = new Date(ride.started_at);
  return (
    <>
      <span>
        {jstParts(started).year}/{formatJstDateTime(started)}
      </span>
      <span className="flex gap-3">
        <span>{formatAlongDistance(ride.distance_m)}</span>
        <span>{formatDurationShort(ride.duration_s)}</span>
      </span>
    </>
  );
}

function RideOpened({
  rideId,
  trackMap,
  rideAgainHref,
  onDeleted,
}: {
  rideId: string;
  rideAgainHref: RideLogProps["rideAgainHref"];
  trackMap: RideLogProps["trackMap"];
  onDeleted: () => void;
}) {
  const t = useTranslations("ride.log");
  const client = getQueryClient();
  const ride = useQuery(myRideQuery(rideId), client);
  const [confirming, setConfirming] = useState(false);
  const deleteKey = ["delete-ride", rideId];
  const remove = useMutation(
    {
      mutationKey: deleteKey,
      mutationFn: () => deleteMyRide(rideId),
      onSuccess: () => {
        onDeleted();
        client.removeQueries(myRideQuery(rideId));
        void client.invalidateQueries({ queryKey: RIDES_KEY });
      },
    },
    client,
  );
  // 消す要求は、走りを畳んで開き直しても続いているので、状態はこの部品の分でなく要求の置き場から読む。
  const deleting = useMutationState({ filters: { mutationKey: deleteKey }, select: (m) => m.state }, client).at(-1);

  return (
    <div className="flex flex-col gap-2">
      {ride.error ? (
        <ErrorText error={ride.error} />
      ) : ride.data === undefined ? (
        <Loading />
      ) : ride.data.track.coordinates.length === 0 ? (
        <p className={cn(textVariants({ variant: "hint" }), "m-0")}>{t("noTrack")}</p>
      ) : (
        trackMap(ride.data.track.coordinates)
      )}
      <div className="flex items-center gap-2">
        {ride.data?.route && (
          <Link href={rideAgainHref(rideId)} className={buttonVariants({ variant: "primary", size: "lg" })}>
            <RideModeIcon />
            {t("showOnMap")}
          </Link>
        )}
        <Button
          usage={null}
          variant="ghost"
          className="ml-auto"
          aria-haspopup="dialog"
          disabled={deleting?.status === "pending"}
          onClick={() => setConfirming(true)}
        >
          {t("delete")}
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        title={t("deleteTitle")}
        confirmLabel={t("deleteConfirm")}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          remove.mutate();
        }}
      >
        {t("deleteWarning")}
      </ConfirmDialog>
      {deleting?.error && <ErrorText error={deleting.error} />}
    </div>
  );
}

function AccountSection({ consented }: { consented: boolean }) {
  const t = useTranslations("ride.log");
  const tCommon = useTranslations("common");
  const client = getQueryClient();
  const refresh = () => {
    client.removeQueries({ queryKey: RIDES_KEY });
    void client.invalidateQueries({ queryKey: ACCOUNT_KEY });
  };
  const withdraw = useMutation({ mutationFn: withdrawConsent, onSuccess: refresh }, client);
  const logout = useMutation({ mutationFn: signOut, onSuccess: refresh }, client);

  return (
    <section className="flex flex-col gap-3 pt-4 border-t border-border">
      {consented ? (
        <div className="flex items-center gap-1">
          <Button usage={null} variant="ghost" disabled={withdraw.isPending} onClick={() => withdraw.mutate()}>
            {t("withdraw")}
          </Button>
          <InfoPopover triggerAriaLabel={tCommon("infoOf", { name: t("withdraw") })}>
            {t("withdrawWarning")}
          </InfoPopover>
        </div>
      ) : (
        <p className={cn(textVariants({ variant: "hint" }), "m-0")}>{t("withdrawn")}</p>
      )}
      <Button
        usage={null}
        variant="ghost"
        className="self-start"
        disabled={logout.isPending}
        onClick={() => logout.mutate()}
      >
        {t("signOut")}
      </Button>
      {withdraw.error && <ErrorText error={withdraw.error} />}
      {logout.error && <ErrorText error={logout.error} />}
    </section>
  );
}

function ErrorText({ error }: { error: unknown }) {
  return (
    <Callout role="alert" tone="danger">
      {errorMessage(error)}
    </Callout>
  );
}

function Loading() {
  const t = useTranslations("common");
  return <p className={cn(textVariants({ variant: "hint" }), "m-0")}>{t("loading")}</p>;
}
