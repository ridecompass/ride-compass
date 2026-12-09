"use client";

import { useMutation } from "@tanstack/react-query";
import Image from "next/image";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, type ReactNode } from "react";

import GoogleSignInButton from "@/components/GoogleSignInButton/GoogleSignInButton";
import { Button } from "@/components/ui/Button/Button";
import { cardVariants } from "@/components/ui/Card/Card";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { textVariants } from "@/components/ui/Text/Text";
import { ACCOUNT_KEY, useAccountStatus } from "@/hooks/useAccountStatus";
import { ApiHttpError } from "@/lib/apiClient";
import { errorMessage } from "@/lib/apiError";
import { cn } from "@/lib/cn";
import { rememberConsent } from "@/lib/consentMark";
import { getQueryClient } from "@/lib/queryClient";
import { endedRideIds, removeRideTrack } from "@/lib/rideTrackStore";
import { consentToTerms, signInWithGoogle, type AccountStatus } from "@/services/accountApi";
import { surface } from "@/components/ui/surface";

/**
 * Google でログインして今の規約の版に同意するまで、地図の画面の上に最初の画面を重ね、後ろの地図は触れなくする。最初の画面の
 * 「Google でログイン」は、規約への同意も兼ねる（押す前に、同意になることと集めるもの・使い道を同じ画面に書く）。ログインせずに使う
 * ボタンや、同意せずに使うボタンは置かない。同意のカードは、ログインしたあとに規約の版が上がった人にだけ出す。
 * `children` には済んだか（`open`）を渡す。自分の状態を読み終えたら同意済みかを端末に覚え、覚えている端末では、開き直したときの
 * 読み込み中の最初の画面を隠す（`lib/consentMark.ts`。開き直すたびのちらつきを防ぐ）。
 */
export default function AccountGate({ children }: { children: (open: boolean) => ReactNode }) {
  const account = useAccountStatus();
  const status = account.data;
  const open = Boolean(status?.signed_in && status.consented);
  const known = status !== undefined;
  useEffect(() => {
    if (known) rememberConsent(open);
  }, [known, open]);

  return (
    <>
      <div inert={!open} aria-hidden={!open || undefined} className="contents">
        {children(open)}
      </div>
      {!open && (
        <div
          data-account-gate={known || account.error ? "shown" : "loading"}
          className={cn(
            "fixed inset-0 z-[var(--z-floating-panel)] flex items-center justify-center overflow-y-auto p-4",
            surface.scrim,
          )}
        >
          {status?.signed_in ? <ConsentCard status={status} /> : <Welcome status={status} account={account} />}
        </div>
      )}
    </>
  );
}

const WELCOME_POINTS = ["loopOrGoal", "roads", "rideMode", "rideLog"] as const;

const CARD_CLASS = cn(cardVariants({ variant: "float" }), "flex w-full max-w-md flex-col gap-3 p-4");

// 自分の状態を読むまでも、アプリの説明と規約へのリンクは出す（ログインしなくても読めるホームページとして、Google のブランドの確認が求める）。
function Welcome({
  status,
  account,
}: {
  status: AccountStatus | undefined;
  account: ReturnType<typeof useAccountStatus>;
}) {
  const t = useTranslations();
  const client = getQueryClient();
  // ログインは同意を兼ねる。ログインした応答の版に、その場で同意を残す（済んでいれば残さない）。
  const signIn = useMutation(
    {
      mutationFn: async (credential: string) => {
        const signedIn = await signInWithGoogle(credential);
        if (signedIn.consented) return signedIn;
        await consentToTerms(signedIn.terms_version);
        return { ...signedIn, consented: true };
      },
      onSuccess: (next: AccountStatus) => {
        clearRidesBeforeConsent();
        client.setQueryData(ACCOUNT_KEY, next);
      },
      // ログインだけ済んで同意を残せなかったら、読み直して同意のカードで聞き直す。
      onError: () => void client.invalidateQueries({ queryKey: ACCOUNT_KEY }),
    },
    client,
  );
  return (
    <section aria-labelledby="welcome-title" className={CARD_CLASS}>
      <h1 id="welcome-title" className={cn(textVariants({ variant: "title" }), "m-0 flex items-center gap-2")}>
        <Image src="/icon.svg" alt="" width={36} height={36} unoptimized />
        {t("common.appName")}
      </h1>
      <p className={cn(textVariants({ variant: "body" }), "m-0")}>
        <GuideText text={t("account.welcome.lead")} />
      </p>
      <ul className={cn(textVariants({ variant: "body" }), "m-0 flex list-disc flex-col gap-1 pl-5")}>
        {WELCOME_POINTS.map((key) => (
          <li key={key}>
            <GuideText text={t(`account.welcome.points.${key}`)} />
          </li>
        ))}
      </ul>
      <p className={cn(textVariants({ variant: "body" }), "m-0 break-keep wrap-anywhere")}>
        {/* 折り返すのは句の間だけにする（ほかの文は GuideText が同じことをする）。 */}
        {t.rich("account.welcome.signInConsents", { wbr: () => <wbr />, legal: () => <LegalLinks /> })}
      </p>
      {account.error ? (
        <>
          <p role="alert" className={cn(textVariants({ variant: "error" }), "m-0")}>
            {errorMessage(account.error)}
          </p>
          <Button
            usage={t("account.welcome.retryUsage")}
            variant="primary"
            className="self-start"
            disabled={account.isFetching}
            onClick={() => void account.refetch()}
          >
            {t("account.welcome.retry")}
          </Button>
        </>
      ) : status === undefined ? (
        <p className={cn(textVariants({ variant: "hint" }), "m-0")}>{t("common.loading")}</p>
      ) : status.google_client_id === null ? (
        <p className={cn(textVariants({ variant: "hint" }), "m-0")}>{t("account.signInUnavailable")}</p>
      ) : (
        <GoogleSignInButton
          clientId={status.google_client_id}
          onCredential={(credential) => signIn.mutate(credential)}
        />
      )}
      {signIn.error && (
        <p role="alert" className={cn(textVariants({ variant: "error" }), "m-0")}>
          {errorMessage(signIn.error)}
        </p>
      )}
    </section>
  );
}

function ConsentCard({ status }: { status: AccountStatus }) {
  const t = useTranslations();
  const client = getQueryClient();
  const consent = useMutation(
    {
      mutationFn: () => consentToTerms(status.terms_version),
      onSuccess: () => {
        clearRidesBeforeConsent();
        client.setQueryData(ACCOUNT_KEY, { ...status, consented: true });
      },
      // 見せている間に規約の版が上がった（409）。今の版を読み直して見せ直す。
      onError: (error) => {
        if (error instanceof ApiHttpError && error.status === 409)
          void client.invalidateQueries({ queryKey: ACCOUNT_KEY });
      },
    },
    client,
  );

  return (
    <section aria-labelledby="consent-title" className={CARD_CLASS}>
      <h1 id="consent-title" className={cn(textVariants({ variant: "heading" }), "m-0")}>
        {t("account.consent.title")}
      </h1>
      <p className={cn(textVariants({ variant: "body" }), "m-0")}>
        {t("account.consent.lead", { appName: t("common.appName") })}
      </p>
      <ul className={cn(textVariants({ variant: "body" }), "m-0 flex list-disc flex-col gap-1 pl-5")}>
        <li>{t("account.consent.points.kept")}</li>
        <li>{t("account.consent.points.use")}</li>
        <li>{t("account.consent.points.notKept")}</li>
      </ul>
      <p className={cn(textVariants({ variant: "hint" }), "m-0")}>
        {t.rich("account.consent.readLegal", { legal: () => <LegalLinks /> })}
      </p>
      <Button
        usage={t("account.consent.agreeUsage", { terms: t("common.terms"), privacy: t("common.privacy") })}
        variant="primary"
        className="self-end"
        disabled={consent.isPending}
        onClick={() => consent.mutate()}
      >
        {t("account.consent.agree")}
      </Button>
      {consent.error && (
        <p role="alert" className={cn(textVariants({ variant: "error" }), "m-0")}>
          {errorMessage(consent.error)}
        </p>
      )}
    </section>
  );
}

// 同意する前に記録して端末に置いたままの走りは、同意の外なので送らずに消す。
function clearRidesBeforeConsent() {
  for (const id of endedRideIds()) removeRideTrack(id);
}

function LegalLinks() {
  const t = useTranslations();
  return t.rich("account.legalLinks", {
    terms: () => (
      <Link href="/terms" className="underline">
        {t("common.terms")}
      </Link>
    ),
    privacy: () => (
      <Link href="/privacy" className="underline">
        {t("common.privacy")}
      </Link>
    ),
  });
}
