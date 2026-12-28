"use client";

import { Fragment, useLayoutEffect, useRef } from "react";

import { RouteEditIcon } from "@/components/ui/icons/icons";
import { ChoiceCard, ChoiceCards, ChoiceCardsDivider } from "@/components/ui/ChoiceCards/ChoiceCards";
import {
  burdenColor,
  CandidateCardFigures,
  CandidateChangeFigures,
  CandidateMarkLegend,
  CandidateMarks,
  candidateMarks,
} from "@/features/route/RouteOutcome/CandidateCardFigures";
import { CandidateSortMenu } from "@/features/route/RouteOutcome/CandidateSortControl";
import type { RouteFigures } from "@/features/route/routeFigures";
import type { CandidateSort } from "@/features/route/routeTabLabel";
import type { RouteCandidate } from "@/types/route";

/** カード1枚。`compared`は、並べ替えと印の対象か（比べる相手のいる候補）。対象が変わる所に区切りの線を引く。 */
interface CandidateCardEntry {
  readonly route: RouteCandidate;
  readonly name: string;
  readonly compared: boolean;
  /** 名前の前に付ける編集の印の意味。無ければ付けない。 */
  readonly editedMeaning?: string | null;
  /** 今のルートを変える候補か、今のルート。`section`は変わる区間だけの値で、帯の色を決める。`from`は差を書く元の今のルート
   * （今のルート自身のカードはnullで、`section`の値を書く）。 */
  readonly change?: { readonly section: RouteFigures; readonly from: RouteFigures | null };
}

interface CandidateCardsProps {
  label: string;
  usage: string;
  entries: readonly CandidateCardEntry[];
  /** 印を付ける候補。おすすめの順。 */
  compared: readonly RouteCandidate[];
  selectedId: string | null;
  onPress: (route: RouteCandidate) => void;
  sort: CandidateSort;
  onSort: (sort: CandidateSort) => void;
  /** 距離で並べるときの基準（周回で頼んだ距離。null なら短い順）。 */
  distanceGoalKm: number | null;
}

/**
 * 候補のカードの1段と、その上の並べ方・印の凡例。「ルートの候補」と「ルート編集」の候補の両方が使う。カードは所要時間と並べ方に
 * 合わせた値・印を持ち、開かずに見比べられる。
 */
export function CandidateCards({
  label,
  usage,
  entries,
  compared,
  selectedId,
  onPress,
  sort,
  onSort,
  distanceGoalKm,
}: CandidateCardsProps) {
  // 選んだカードを一覧の見える範囲へ送る（地図や元のルートを表示するボタンで選び直したとき・編集で作った経路と同じ道だったので
  // 選んだとき・並べ替えたとき）。送るのは一覧の横だけで、板やパネルを縦に動かさない（下の中身を読んでいる最中に上へ飛ばない）。
  const listRef = useRef<HTMLUListElement>(null);
  const selectedCardRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    const card = selectedCardRef.current;
    if (!list || !card) return;
    const listBox = list.getBoundingClientRect();
    const cardBox = card.getBoundingClientRect();
    // 右端は薄めた幅（一覧の右の余白）を除いた所までを見える範囲にする。
    const visibleRight = listBox.right - parseFloat(getComputedStyle(list).paddingRight || "0");
    if (cardBox.left < listBox.left) list.scrollLeft -= listBox.left - cardBox.left;
    else if (cardBox.right > visibleRight) list.scrollLeft += cardBox.right - visibleRight;
  }, [selectedId, sort]);
  const comparing = compared.length > 1;
  const marksOf = candidateMarks(compared, distanceGoalKm);
  return (
    <>
      {/* 比べる相手がいる間だけ、並べ方のボタンと印の凡例を出す。 */}
      {comparing && (
        <div className="-mb-2 flex flex-wrap items-center justify-between gap-x-2">
          <CandidateSortMenu
            sort={sort}
            onSort={onSort}
            distanceGoalKm={distanceGoalKm}
            perKm={compared[0].order.per_km}
          />
          <CandidateMarkLegend distanceGoalKm={distanceGoalKm} />
        </div>
      )}
      {/* 候補は1枚ずつのカードで横に並べ、幅に収まらない分は一覧の中だけを横へ送る。縦には動かないので、縦のなぞりは
          板・パネルのスクロールへ渡る（縦に動く所を1つにする）。 */}
      <ChoiceCards ref={listRef} aria-label={label}>
        {entries.map(({ route, name, compared: sorted, editedMeaning, change }, index) => {
          const selected = route.id === selectedId;
          const marks = marksOf.get(route.id) ?? [];
          return (
            <Fragment key={route.id}>
              {index > 0 && sorted !== entries[index - 1].compared && <ChoiceCardsDivider />}
              {/* 段の中の空白は見た目には出ず、読み上げの名前でだけ項目を区切る。 */}
              <ChoiceCard
                ref={selected ? selectedCardRef : undefined}
                selected={selected}
                usage={usage}
                onClick={() => onPress(route)}
                bandColor={burdenColor(
                  route.penalty,
                  change === undefined
                    ? route.penalty_seconds_per_km
                    : change.section.penalty.burden_seconds / change.section.distance_km,
                )}
                marks={marks.length > 0 && <CandidateMarks marks={marks} distanceGoalKm={distanceGoalKm} />}
              >
                {/* 1段目の左に名前、右に所要時間、2段目に並べ方に合わせた値を置き、名前の右の空きを詰める。 */}
                <span className="grid grid-cols-[auto_auto] items-baseline gap-x-1.5 whitespace-nowrap">
                  <span className="text-caption inline-flex items-center gap-1 font-normal">
                    {editedMeaning && (
                      <span role="img" aria-label={editedMeaning} title={editedMeaning} className="inline-flex">
                        <RouteEditIcon />
                      </span>
                    )}
                    {name}
                  </span>{" "}
                  {/* 並べ替えるのは比べる相手のいる候補だけなので、編集で作ったルートと1本だけの候補は並べ方の値を出さない。 */}
                  {change === undefined ? (
                    <CandidateCardFigures route={route} sort={sorted && comparing ? sort : null} />
                  ) : (
                    <CandidateChangeFigures
                      figures={change.from === null ? change.section : route}
                      from={change.from}
                    />
                  )}
                </span>
              </ChoiceCard>
            </Fragment>
          );
        })}
      </ChoiceCards>
    </>
  );
}
