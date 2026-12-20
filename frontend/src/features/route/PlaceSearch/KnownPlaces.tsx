"use client";

import { useTranslations } from "next-intl";

import { List } from "@/components/ui/List/List";
import { Button } from "@/components/ui/Button/Button";
import type { MapIconComponent } from "@/components/ui/icons/icons";
import { DeleteSavedIcon } from "@/components/ui/icons/lucideIcons";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import type { PlaceCandidate } from "@/types/route";

/** 候補の番号の印（地図のピンと、地図の下の一覧の行が同じ形で、どの行がどのピンかを番号と色で結ぶ）。 */
export const CANDIDATE_NUMBER_CLASS =
  "inline-flex flex-none items-center justify-center rounded-full bg-accent font-bold text-white tabular-nums leading-none";

/** 地点の名前と、あれば次の行に辺りと現在地からの距離と方角（同じ名前のチェーンの店を見分ける。名前より控えめにする）。長い名前は折り返す。 */
function PlaceName({ place, fromHere }: { place: PlaceCandidate; fromHere: string | null }) {
  const t = useTranslations("route.search");
  const note =
    place.area !== null && fromHere !== null
      ? t("areaFromHere", { area: place.area, fromHere })
      : (place.area ?? fromHere);
  return (
    <span className="flex min-w-0 flex-auto flex-col">
      <span className="break-words">{place.name}</span>
      {note !== null && <span className={cn("font-normal", textVariants({ variant: "note" }))}>{note}</span>}
    </span>
  );
}

interface PlaceRowProps {
  place: PlaceCandidate;
  icon: MapIconComponent;
  /** 渡すと、絵の代わりに地図のピンと同じ番号の印を出す。 */
  number?: number;
  /** 現在地からの直線の距離と方角（「北東 3.2km」）。渡すと辺りに添える。 */
  fromHere?: string | null;
  /** 行の使い方の説明。 */
  usage: string;
  onChoose: (place: PlaceCandidate) => void;
  /** 行の右に置く、その地点への操作。 */
  action: {
    /** 読み上げの名前（どの地点への操作かを含める）。見えるのは絵だけ。 */
    name: string;
    usage: string;
    icon: React.ReactNode;
    /** 渡すと押して切り替える形（保存したか）にする。 */
    pressed?: boolean;
    onClick: () => void;
  };
}

/** 地点を探す小窓の一覧の1行（保存した地点・検索の履歴・住所と施設の候補）。行を押すと選び、右の操作でその地点を変える。 */
export function PlaceRow({ place, icon: Icon, number, fromHere = null, usage, onChoose, action }: PlaceRowProps) {
  return (
    <li className="flex items-center gap-0.5">
      <Button
        variant="menu"
        className="min-w-0 flex-auto py-1 whitespace-normal"
        onClick={() => onChoose(place)}
        usage={usage}
      >
        {number === undefined ? (
          <Icon />
        ) : (
          <span className={cn(CANDIDATE_NUMBER_CLASS, "size-5 text-caption")}>{number}</span>
        )}
        <PlaceName place={place} fromHere={fromHere} />
      </Button>
      <Button
        variant="ghost"
        size="iconSm"
        className="flex-none"
        aria-label={action.name}
        aria-pressed={action.pressed}
        onClick={action.onClick}
        usage={action.usage}
      >
        {action.icon}
      </Button>
    </li>
  );
}

interface KnownPlacesProps {
  /** 一覧の名前（「保存済みの地点」「検索の履歴」。見出しに出す）。 */
  label: string;
  icon: MapIconComponent;
  places: readonly PlaceCandidate[];
  /** 行の使い方の説明。 */
  usage: string;
  onChoose: (place: PlaceCandidate) => void;
  /** 行ごとに置く、一覧から消すごみ箱の名前・使い方と、消す操作。 */
  forget: {
    name: (place: PlaceCandidate) => string;
    usage: string;
    onForget: (place: PlaceCandidate) => void;
  };
  /** 一覧（行の並び）に足す並べ方（行の内の余白を外へ出し、印を見出しの左端にそろえる等）。 */
  listClassName?: string;
}

/** 前に知った地点（保存した地点・検索の履歴）の見出しと一覧。行を押すと選び、右のごみ箱で消す。空なら見出しも出さない。 */
export default function KnownPlaces({ label, icon, places, usage, onChoose, forget, listClassName }: KnownPlacesProps) {
  if (places.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <p className={cn(textVariants({ variant: "note" }), "px-1")}>{label}</p>
      <List aria-label={label} className={listClassName}>
        {places.map((place) => (
          <PlaceRow
            key={`${place.latitude},${place.longitude}`}
            place={place}
            icon={icon}
            usage={usage}
            onChoose={onChoose}
            action={{
              name: forget.name(place),
              usage: forget.usage,
              icon: <DeleteSavedIcon />,
              onClick: () => forget.onForget(place),
            }}
          />
        ))}
      </List>
    </div>
  );
}

/** 一覧の代わりに出す、いまの状態の文（探している・候補が無い等）。 */
export function StatusText({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className={cn(textVariants({ variant: "hint" }), "px-1")}>
      {children}
    </p>
  );
}
