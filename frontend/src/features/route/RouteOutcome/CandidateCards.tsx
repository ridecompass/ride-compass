"use client";

import { Fragment, useLayoutEffect, useRef, type ReactNode } from "react";

import { ChoiceCard, ChoiceCards, ChoiceCardsDivider } from "@/components/ui/ChoiceCards/ChoiceCards";
import {
  AvoidedRoadMark,
  burdenColor,
  CandidateCardFigures,
  CandidateChangeFigures,
  CandidateMarkLegend,
  CandidateMarks,
  CandidateNewsTag,
} from "@/features/route/RouteOutcome/CandidateCardFigures";
import { CandidateSortMenu } from "@/features/route/RouteOutcome/CandidateSortControl";
import type { RouteFigures } from "@/features/route/routeEditDiff";
import type { CandidateSort, RouteListEntry } from "@/features/route/routeTabLabel";
import type { CandidateNews } from "@/features/route/useRouteResults";
import type { RouteCandidate } from "@/types/route";

/** カード1枚。`compared`が変わる所に区切りの線を引く。 */
interface CandidateCardEntry extends RouteListEntry<RouteCandidate> {
  /** 今のルートを変える候補か、今のルート。`section`は変わる区間だけの値で、帯の色を決める。`from`は差を書く元の今のルート
   * （今のルート自身のカードはnullで、`section`の値を書く）。 */
  readonly change?: { readonly section: RouteFigures; readonly from: RouteFigures | null };
  /** 一覧の編集したルートの、直接の元のルート。あれば値の代わりに元との差を書く（並べ方に関わらない）。 */
  readonly origin?: RouteFigures;
}

interface CandidateCardsProps {
  label: string;
  usage: string;
  entries: readonly CandidateCardEntry[];
  /** 並べ替えと印の対象の候補（backendが返した順）。 */
  compared: readonly RouteCandidate[];
  /** 候補のid→直前の「＋ 追加」で起きたこと。 */
  news?: ReadonlyMap<string, CandidateNews>;
  selectedId: string | null;
  onPress: (route: RouteCandidate) => void;
  sort: CandidateSort;
  onSort: (sort: CandidateSort) => void;
  /** 距離で並べるときの基準（周回で頼んだ距離。null なら短い順）。 */
  distanceGoalKm: number | null;
  /** 列の右端に固定して置くもの（列を横に送っても動かない）。 */
  trailing?: ReactNode;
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
  news,
  selectedId,
  onPress,
  sort,
  onSort,
  distanceGoalKm,
  trailing,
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
          <CandidateMarkLegend routes={compared} />
        </div>
      )}
      {/* 候補は1枚ずつのカードで横に並べ、幅に収まらない分は一覧の中だけを横へ送る。縦には動かないので、縦のなぞりは
          板・パネルのスクロールへ渡る（縦に動く所を1つにする）。 */}
      <div className="flex">
        <div className="min-w-0 flex-1">
          <ChoiceCards ref={listRef} aria-label={label}>
            {entries.map(({ route, name, compared: comparable, change, origin }, index) => {
              const selected = route.id === selectedId;
              return (
                <Fragment key={route.id}>
                  {index > 0 && comparable !== entries[index - 1].compared && <ChoiceCardsDivider />}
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
                    name={name}
                    marks={
                      <>
                        <CandidateNewsTag news={news?.get(route.id)} />
                        {comparing && comparable && <CandidateMarks route={route} />}
                      </>
                    }
                  >
                    {/* 1段目に所要時間と距離、2段目に並べ方に合わせた値を置く。 */}
                    <span className="grid grid-cols-[auto_auto] items-baseline justify-between gap-x-1.5 whitespace-nowrap">
                      {change !== undefined ? (
                        <CandidateChangeFigures
                          figures={change.from === null ? change.section : route}
                          from={change.from}
                        />
                      ) : origin !== undefined ? (
                        <CandidateChangeFigures
                          figures={route}
                          from={origin}
                          mark={<AvoidedRoadMark route={route} />}
                        />
                      ) : (
                        <CandidateCardFigures route={route} sort={comparing ? sort : null} />
                      )}
                    </span>
                  </ChoiceCard>
                </Fragment>
              );
            })}
          </ChoiceCards>
        </div>
        {trailing}
      </div>
    </>
  );
}
