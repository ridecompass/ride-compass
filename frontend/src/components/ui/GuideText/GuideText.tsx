import { Fragment, type ReactNode } from "react";
import { Parser, jaModel } from "budoux";

/** 説明の文の箇条書きの行の頭。 */
const LIST_MARK = "・";

/**
 * 文を言葉のまとまりに分ける。CSS の`word-break: auto-phrase`は iPhone の Safari と Firefox が対応しないので、Chrome がその中で使う
 * BudouX で分け、まとまりの間にだけ折り返してよい印（`wbr`）を置く。
 */
const PHRASES = new Parser(jaModel);

/** 地の文を、言葉のまとまりの間でだけ折り返せる形にする（折らない字の間は、囲む側が`break-keep`で決める）。 */
export function phrased(text: string): ReactNode {
  return PHRASES.parse(text).map((phrase, index) => (
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {phrase}
    </Fragment>
  ));
}

/** 1行の文。字の間では折らず（`break-keep`）、言葉のまとまりの間で折り返す。まとまりが行より長いときだけ、どこででも折る
 * （`wrap-anywhere`。はみ出さないように）。 */
function PhrasedLine({ text }: { text: string }) {
  return <span className="break-keep wrap-anywhere">{phrased(text)}</span>;
}

/**
 * 説明・案内の文。改行で段落を分け、「・」で始まる行を箇条書きにする（スマホで長い説明を、1文ずつ拾って読めるように）。
 * 改行の無い文は、囲む文の中にそのまま流す。段落も箇条書きも`span`で組み、`p`の中に置ける（`usage`の属性・backendとDBが配る
 * 文も同じ書き方で描けるように、書式は文字で持つ）。
 */
export function GuideText({ text }: { text: string }) {
  const lines = text.split("\n");
  if (lines.length === 1) return <PhrasedLine text={text} />;
  // 続く「・」の行を1つの箇条書きにまとめる。
  const blocks: { start: number; items: string[] | null; line: string }[] = [];
  lines.forEach((line, start) => {
    const list = line.startsWith(LIST_MARK) ? blocks.at(-1)?.items : undefined;
    if (list) list.push(line);
    else blocks.push({ start, line, items: line.startsWith(LIST_MARK) ? [line] : null });
  });
  return (
    <>
      {blocks.map(({ start, line, items }) =>
        items === null ? (
          <span key={start} className="block">
            <PhrasedLine text={line} />
          </span>
        ) : (
          <span key={start} role="list" className="block">
            {items.map((item, index) => (
              // 「・」と文を別の箱に並べ、折り返した2行目を文の頭（「・」の次の字）の真下から始める。字下げで寄せると、
              // 「・」の字の幅が1字分とずれたとき2行目が文の頭とそろわない。
              <span key={index} role="listitem" className="flex">
                <span className="shrink-0">{LIST_MARK}</span>
                <span className="min-w-0">
                  <PhrasedLine text={item.slice(LIST_MARK.length)} />
                </span>
              </span>
            ))}
          </span>
        ),
      )}
    </>
  );
}
