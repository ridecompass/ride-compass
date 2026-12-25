// issue の本文の読み書き（本文の頭の回答のボタンの印・完了の条件・折り畳み・やることと言葉の行き先・チェックの印）。書き方は .claude/skills/file-issue/SKILL.md「issue の形」。
export const norm = (t) => (t ?? "").replace(/\r\n/g, "\n");
const BLOCK = /^<!-- flow-gate -->\n([\s\S]*?)<!-- \/flow-gate -->\n*/;
const BUTTON = /^\[!\[回答する\]\([^)]*\/button\.svg\)\]\([^)]*\/answer\?issue=\d+\)$/;

// 本文の頭の回答のボタン（GitHub の画面にボタンは足せないので、リンク付きの画像。画像とフォームの道は src/index.js が開ける）。
export const answerUrl = (config, number) => `${config.urls.form}/answer?issue=${number}`;
// 印の間にゲートの書かない行があれば、黙って消さずに印の外の先頭へ出す。foreign はその行。
export function splitBody(body) {
  const foreign = (BLOCK.exec(norm(body))?.[1] ?? "").split("\n").filter((l) => l.trim() && !BUTTON.test(l.trim()));
  const rest = norm(body).replace(BLOCK, "");
  return { foreign, rest: foreign.length ? `${foreign.join("\n")}\n\n${rest}` : rest };
}
const bodyRest = (body) => splitBody(body).rest;
// 本文のうちコードの外の文: ``` と ~~~ の囲みの行は空の行にし、行の中の `…` は消す（行の数は変えないので、行の番号は本文と同じ）。
// 本文へ正規表現を当てる読み方はこれを通す（コードの中の綴りは記号やタグを語っているだけで、見出しや印ではない）。
const FENCE = /^\s*(```|~~~)/;
const INLINE = /(`+)(?!`).*?(?<!`)\1(?!`)/g;
export function prose(text) {
  let fenced = false;
  return norm(text).split("\n").map((line) => {
    if (FENCE.test(line)) {
      fenced = !fenced;
      return "";
    }
    return fenced ? "" : line.replace(INLINE, "");
  }).join("\n");
}
export const withButton = (body, config, number) =>
  `<!-- flow-gate -->\n[![回答する](${config.urls.gate}/button.svg)](${answerUrl(config, number)})\n<!-- /flow-gate -->\n\n${bodyRest(body)}`;
// 完了の条件（.claude/skills/file-issue/SKILL.md「issue の形」）。1つの条件はチェックの行から、それより深く字下げした続きの行まで
// （Markdown と同じく、続きの間の空行も同じ条件に数える）。続きの行のうち「- 確かめる: 」「- 見る所と要点: 」で始まる行だけが属性で、ほかは条件の文の続き。
// 見る所と要点は、ユーザーが確かめる条件の判断に要る中身（見る先へのリンクと、何が作られ・何が分かったか）で、ゲートは読まずに確かめの問いへ写す。
// 属性を行の外に置くのは、文の中の記号と混ざらないため。index はチェックの行が本文（bodyRest）の何行目か（印はこの行に付ける）。
const CHECK = /^(\s*)- \[([ x])\] (.+)$/;
const ATTR = /^- (確かめる|見る所と要点): (.+)$/;
const indent = (l) => /^\s*/.exec(l)[0].length;
export function conditions(body) {
  const lines = bodyRest(body).split("\n");
  const bare = prose(bodyRest(body)).split("\n");
  const all = [];
  for (let i = 0; i < lines.length; i++) {
    const m = bare[i].trim() && CHECK.exec(lines[i]);
    if (!m) continue;
    const c = { index: i, text: [m[3].trim()], done: m[2] === "x", verify: "Claude", look: null };
    for (;;) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j >= lines.length || CHECK.test(lines[j]) || indent(lines[j]) <= m[1].length) break;
      i = j;
      const t = lines[i].trim();
      const a = ATTR.exec(t);
      if (a?.[1] === "確かめる") c.verify = a[2].trim() === "ユーザー" ? "ユーザー" : "Claude";
      else if (a) c.look = a[2].trim();
      else c.text.push(t);
    }
    all.push({ ...c, text: c.text.join(" ") });
  }
  return all;
}
// 本文の畳んだ節（.claude/skills/file-issue/SKILL.md「issue の形」）。節は字下げの無い <details> の行から、入れ子の <details> を数えて対になる
// </details> の行までで、入れ子は節の中身に数える。name は節の頭の <summary> の中身（<details> と同じ行でも次の行でもよい。無ければ undefined）、
// lines は頭と終わりの間の行、from・to は頭と終わりの行の番号（閉じない節の to は本文の行の数）。閉じない節は本文の終わりまで。
// コードの中の綴りは開き・閉じに数えない（prose）。
const OPEN = /<details[\s>]/g;
const CLOSE = /<\/details>/g;
export function folds(body) {
  const lines = bodyRest(body).split("\n");
  const all = [];
  let depth = 0;
  let from = -1;
  prose(bodyRest(body)).split("\n").forEach((l, i) => {
    if (!depth && l.startsWith("<details")) {
      from = i;
      all.push({ name: /^<details>\s*<summary>(.+?)<\/summary>/.exec(lines.slice(i, i + 2).join("\n"))?.[1], lines: lines.slice(i + 1), from: i, to: lines.length });
    }
    depth = Math.max(0, depth + (l.match(OPEN)?.length ?? 0) - (l.match(CLOSE)?.length ?? 0));
    if (!depth && from >= 0) {
      Object.assign(all.at(-1), { lines: lines.slice(from + 1, i), to: i });
      from = -1;
    }
  });
  return all;
}
// 行き先を持つ項目（.claude/skills/file-issue/SKILL.md「issue の形」）: 本文の「やること」の節の字下げの無い番号付きの行と、「ユーザーの言葉」の
// 節の字下げの無い箇条の行。項目は次の項目の前までで、字下げした続きの行のうち「- 行き先: 」で始まる行が行き先。「やること」の字下げの無い
// 箇条の行（前提の1行等）は項目に数えない。section は節の名前、name は節と項目の文の頭（番号を振り直した並びが節に2つあっても見分ける。
// 言葉は引用の「」の部分）、text は項目の文。
const STEP = /^(\d+)\. (.+)$/;
const WORD = /^- (.+)$/;
const TO = /^- 行き先: (.+)$/;
const KINDS = [["やること", (l) => STEP.exec(l), (m) => `やることの ${m[1]}「${m[2].slice(0, 20)}」`, (m) => m[2]],
  ["ユーザーの言葉", (l) => !TO.test(l) && WORD.exec(l), (m) => `ユーザーの言葉の ${(/^「[^」]*」/.exec(m[1])?.[0] ?? m[1]).slice(0, 22)}`, (m) => m[1]]];
function items(body) {
  const all = [];
  const fs = folds(body);
  for (const [section, head, name, text] of KINDS) {
    let last = null;
    for (const l of fs.find((f) => f.name === section)?.lines ?? []) {
      const m = head(l);
      const t = TO.exec(l.trim());
      if (m) all.push(last = { section, name: name(m), text: text(m).trim(), to: [] });
      else if (t && indent(l) && last) last.to.push(t[1].trim());
    }
  }
  return all;
}
// 行き先の行が当たらない理由（当たれば null）。当たるのは、今の完了の条件の文の頭に当たる「完了の条件「<条件の文の頭>」」か、ほかの issue の
// 「#<番号>」か、理由を添えた「見送り（<理由>）」。理由は、直す担当が知らせだけで行を直せるように、どの形のどこが外れたかを言う。
const conditionHead = (to) => /^完了の条件「(.+)」$/.exec(to)?.[1];
function naming(body, number) {
  const texts = conditions(body).map((c) => c.text);
  return (to) => {
    if (to.startsWith("完了の条件「")) {
      const c = conditionHead(to);
      if (!to.endsWith("」")) return "「」の後ろに文が続くか、「」が閉じていない（行き先の行には行き先だけを書く）";
      if (!c) return "「」の中が空";
      return texts.some((t) => t.startsWith(c)) ? null : "今の完了の条件に、この頭で始まる文が無い";
    }
    const n = /^#(\d+)(?!\d)/.exec(to);
    if (n) return Number(n[1]) !== number ? null : "この issue 自身の番号";
    if (to.startsWith("見送り（")) return /^見送り（.+）$/.test(to) ? null : "（<理由>）の理由が空か、後ろに文が続くか、閉じていない";
    return "完了の条件「<条件の文の頭>」・#<番号>・見送り（<理由>）のどの形でもない";
  };
}
// 行き先を名指していない項目の name（ゲートは、これが残る間は完成で閉じない）。
export function unboundSteps(body, number) {
  const missed = naming(body, number);
  return items(body).filter((s) => s.to.every(missed)).map((s) => s.name);
}
// 行き先を書いたのに、どれも当たらない項目（name と、行ごとに当たらない理由を並べた why）。書いた時点で照らす（起票の new-issue.mjs・
// 本文を書く body.mjs・条件に印を付ける check.mjs）ほか、ゲートが行き先の無い項目を知らせるときに添える。行き先がまだ無い項目は数えない
// （起票のときに決まらなければ、着手した実装担当が書く）。
export function misboundSteps(body, number) {
  const missed = naming(body, number);
  return items(body).filter((s) => s.to.length && s.to.every(missed)).map((s) => ({ name: s.name, why: s.to.map((t) => `「${t}」は${missed(t)}`).join("・") }));
}
export const misboundText = (list) => list.map((s) => `${s.name}（${s.why}）`).join("・");
// 本文（bodyRest）の行を書き換えた本文。本文の頭の回答のボタンは残す。
const withRest = (body, lines) => (splitBody(body).foreign.length ? "" : (BLOCK.exec(norm(body))?.[0] ?? "")) + lines.join("\n");
// 本文の完了の条件の行に値（チェック）を書いた本文。marks は [条件の行, 済んだか] の並び。同じ文の条件が2つあっても、指した行にだけ付ける。
export function markLines(body, marks) {
  const lines = bodyRest(body).split("\n");
  for (const [k, done] of marks) lines[k] = lines[k].replace(/- \[[ x]\] /, done ? "- [x] " : "- [ ] ");
  return withRest(body, lines);
}
// 「ユーザーの言葉」の節の終わりへ行（line）を足した本文。節が無ければ、本文の形の並び（.claude/skills/file-issue/SKILL.md「issue の形」）で言葉より
// 後に来る節のうち最初のものの前に作る（どれも無ければ本文の終わり）。
const AFTER_WORDS = ["やること", "決めること", "完了の条件", "経緯"];
export function withWord(body, line) {
  const lines = bodyRest(body).split("\n");
  const fs = folds(body);
  const own = fs.find((f) => f.name === "ユーザーの言葉");
  if (own) {
    let k = own.to - 1;
    while (k > own.from && !lines[k].trim()) k--;
    lines.splice(k + 1, 0, ...(/^\s*- /.test(lines[k]) ? [line] : ["", line]));
  } else {
    const at = fs.find((f) => AFTER_WORDS.includes(f.name))?.from ?? lines.length;
    lines.splice(at, 0, "<details><summary>ユーザーの言葉</summary>", "", line, "", "</details>", "");
  }
  return withRest(body, lines);
}
export const remaining = (body) => conditions(body).filter((c) => !c.done);
// 本文から読む事実（本文・残りの条件・行き先を名指していない項目）。下見（src/gate.js: preview）は、書いたあとの本文をこれで事実へ入れる。
export const bodyFacts = (body, number) => ({ body, remaining: remaining(body), unbound: unboundSteps(body, number) });
// ユーザーが確かめる残りの条件と、それぞれを行き先にしたユーザーの言葉の文（words。確かめの問いで見る所と要点の前に並べる）。
export function confirmConditions(body) {
  const words = items(body).filter((s) => s.section === "ユーザーの言葉");
  const names = (c) => (to) => {
    const h = conditionHead(to);
    return Boolean(h) && c.text.startsWith(h);
  };
  return remaining(body).filter((c) => c.verify === "ユーザー").map((c) => ({ ...c, words: words.filter((w) => w.to.some(names(c))).map((w) => w.text) }));
}
// 起こす前にユーザーがチャットで着手を決めた issue の本文の行「採否の答え: 「<ユーザーの言葉>」（<出典>）」。ゲートはこの行のある issue に
// 採否を問わない（src/decide.js: adoptable）。行を置くのは起票のスクリプトで、担当の実行の中では置かない（.claude/skills/file-issue/scripts/new-issue.mjs）。
const ADOPTED = /^採否の答え: 「[^」\n]+」（[^）\n]+）\s*$/m;
export const adoptedOf = (body) => ADOPTED.test(prose(body));
export const adoptedLine = (said) => `採否の答え: ${said.trim()}`;
// 見る所と要点が無いか、書く者が埋める印（「<…>」・「（…で埋める）」）が残るか。ゲートは、当たる条件があれば確かめを問わない。
// 自動のリンク（<https://…>）とコードの中の綴りは印に数えない。
export const unfilled = (c) => !c.look || /<(?!https?:)[^<>\n]+>|（[^）\n]*で埋める）/.test(prose(c.look));
// Claude が条件の文の頭で指した行に印を付けた本文（.claude/skills/task-work/scripts/check.mjs）。指せるのは残りの条件のうちちょうど1つに
// 当たるものだけで、ユーザーが確かめる行（ユーザーが値を入れる）は指せない。
// 本文の頭の回答のボタンは残す。合わなければ problems を返し、本文は返さない。
export function checkByText(body, heads) {
  const left = remaining(body);
  const problems = [];
  const indexes = [];
  for (const h of heads) {
    const hit = left.filter((c) => c.text.startsWith(h.trim()));
    if (!h.trim()) problems.push("空の頭では指せない");
    else if (hit.length !== 1) problems.push(`「${h}」に当たる残りの条件が ${hit.length} 個（1個に決まる頭で指す）`);
    else if (hit[0].verify === "ユーザー") problems.push(`「${h}」はユーザーが確かめる条件（ユーザーが値を入れる）`);
    else indexes.push(hit[0].index);
  }
  return problems.length ? { problems } : { body: markLines(body, indexes.map((k) => [k, true])) };
}
