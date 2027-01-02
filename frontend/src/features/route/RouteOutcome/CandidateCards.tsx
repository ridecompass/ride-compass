"use client";

import { Fragment, useLayoutEffect, useRef, type ReactNode } from "react";

import { ChoiceCard, ChoiceCards, ChoiceCardsDivider } from "@/components/ui/ChoiceCards/ChoiceCards";
import {
  burdenColor,
  CandidateCardFigures,
  CandidateChangeFigures,
  CandidateNewsTag,
  FastestTag,
} from "@/features/route/RouteOutcome/CandidateCardFigures";
import type { RouteFigures } from "@/features/route/routeEditDiff";
import type { RouteListEntry } from "@/features/route/routeTabLabel";
import type { CandidateNews } from "@/features/route/useRouteResults";
import type { RouteCandidate } from "@/types/route";

/** カード1枚。`compared`が変わる所に区切りの線を引く。 */
interface CandidateCardEntry extends RouteListEntry<RouteCandidate> {
  /** 今のルートを変える候補か、今のルート。`section`は変わる区間だけの値で、帯の色を決める。`from`は差を書く元の今のルート
   * （今のルート自身のカードはnullで、`section`の値を書く）。 */
  readonly change?: { readonly section: RouteFigures; readonly from: RouteFigures | null };
  /** 一覧の編集したルートの、直接の元のルート。あれば値の代わりに元との差を書く。 */
  readonly origin?: RouteFigures;
}

interface CandidateCardsProps {
  label: string;
  usage: string;
  entries: readonly CandidateCardEntry[];
  /** 候補のid→直前の「＋ 追加」で起きたこと。 */
  news?: ReadonlyMap<string, CandidateNews>;
  selectedId: string | null;
  onPress: (route: RouteCandidate) => void;
  /** 列の右端に固定して置くもの（列を横に送っても動かない）。 */
  trailing?: ReactNode;
}

/**
 * 候補のカードの1段。「ルートの候補」と「ルート編集」の候補の両方が使う。カードは所要時間と距離と「最速」の札だけを持ち、ほかの値は
 * 選んだ候補の中身が出す。
 */
export function CandidateCards({ label, usage, entries, news, selectedId, onPress, trailing }: CandidateCardsProps) {
  // 選んだカードを一覧の見える範囲へ送る（地図や元のルートを表示するボタンで選び直したとき・編集で作った経路と同じ道だったので
  // 選んだとき）。送るのは一覧の横だけで、板やパネルを縦に動かさない（下の中身を読んでいる最中に上へ飛ばない）。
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
  }, [selectedId]);
  // 比べる相手がいる間だけ、「最速」の札を出す。
  const comparing = entries.filter(({ compared }) => compared).length > 1;
  return (
    <div className="flex">
      {/* 候補は1枚ずつのカードで横に並べ、幅に収まらない分は一覧の中だけを横へ送る。縦には動かないので、縦のなぞりは
          板・パネルのスクロールへ渡る（縦に動く所を1つにする）。 */}
      <div className="min-w-0 flex-1">
        <ChoiceCards ref={listRef} aria-label={label}>
          {entries.map(({ route, name, compared, change, origin }, index) => {
            const selected = route.id === selectedId;
            return (
              <Fragment key={route.id}>
                {index > 0 && compared !== entries[index - 1].compared && <ChoiceCardsDivider />}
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
                      {comparing && compared && route.is_fastest && <FastestTag />}
                    </>
                  }
                >
                  <span className="flex flex-col whitespace-nowrap">
                    {change !== undefined ? (
                      <CandidateChangeFigures
                        figures={change.from === null ? change.section : route}
                        from={change.from}
                      />
                    ) : origin !== undefined ? (
                      <CandidateChangeFigures figures={route} from={origin} />
                    ) : (
                      <CandidateCardFigures route={route} />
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
  );
}
