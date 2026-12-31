// 問いと答えの形（.claude/skills/ask/SKILL.md「問い」）。問いの頭は「## 問い（<ラベル>）」で、ラベルごとの形は tools/flow-gate/question_forms/ のファイルが持つ。
import { conditions, confirmConditions, markLines, norm } from "./body.js";

export const isQuestion = (t) => /^## 問い/.test(norm(t));
// 判断材料の節（行頭の「**<名前>**:」から次の節の前まで）の名前と中身。
const sectionsOf = (text) => {
  const heads = [...text.matchAll(/^\*\*([^*]+)\*\*: ?/gm)];
  return heads.map((m, i) => ({ name: m[1], value: text.slice(m.index + m[0].length, heads[i + 1]?.index ?? text.length).trim() }));
};

// 問い: 頭の行「## 問い（<ラベル>）」・問いの文1行・（あれば）回答内容の節（SECTIONS のどれか1つを1行1つ。行の下に字下げした属性の行
// 「- <名前>: <値>」を置ける）・（あれば）<details> の判断材料。読めなければ、読めなかった所を文にした例外を投げる。
const SECTIONS = ["### 案", "### 確かめること", "### 済ませること"];
const ATTRIBUTE = /^\s+- ([^:]+): (.+)$/;
function parseQuestion(text) {
  const all = norm(text).trim();
  const cut = all.indexOf("<details>");
  const [head, question, header, ...lines] = (cut < 0 ? all : all.slice(0, cut)).split("\n").filter((l) => l.trim());
  const kind = /^## 問い（(.+)）\s*$/.exec(head ?? "")?.[1];
  if (!kind) throw new Error("頭の行は「## 問い（<ラベル>）」");
  if (!question || /^\s*(#|- )/.test(question)) throw new Error("頭の行の次に、問いの文を1行で書く");
  if (header !== undefined && !SECTIONS.includes(header.trim())) throw new Error(`回答内容の節は ${SECTIONS.map((x) => `「${x}」`).join("")} のどれか（「${header.trim()}」）`);
  const rows = [];
  for (const line of lines) {
    const a = ATTRIBUTE.exec(line);
    if (a && rows.length) rows.at(-1).attrs.push([a[1].trim(), a[2].trim()]);
    else if (/^- \S/.test(line)) rows.push({ text: line.slice(2).trim(), attrs: [] });
    else throw new Error(`回答内容の節の行は「- 」で始める（「${line.trim()}」）`);
  }
  const material = cut < 0 ? "" : /^<details>\s*<summary>[^<]*<\/summary>([\s\S]*?)<\/details>$/.exec(all.slice(cut))?.[1].trim();
  if (material === undefined) throw new Error("判断材料は「<details><summary>判断材料</summary>」で始めて「</details>」で閉じ、そのあとに行を書かない");
  return { kind, text: question.trim(), header: header?.trim() ?? null, rows, material };
}

// ラベルごとの形（tools/flow-gate/question_forms/ のファイルの中身）をラベルで引けるようにする。「## 問い」の行より前は形の決まり（「出す者: <ゲートか Claude>」）、
// そこから下が問いの骨組み。骨組みの回答内容の節が、そのラベルで書く節（無ければ書かない）。判断材料の節が、そのラベルの節とその並び。値の全体が
// 「<…>」の所（問いの文・節の行・判断材料の中身）は書く者が埋め、ほかは決まった値。
const HOLE = /^<[\s\S]*>$/;
export function loadForms(texts) {
  const forms = {};
  for (const t of texts) {
    const all = norm(t);
    const at = all.search(/^## 問い/m);
    let q;
    try {
      q = parseQuestion(at < 0 ? "" : all.slice(at));
    } catch (e) {
      throw new Error(`問いの形が読めない（${all.split("\n")[0]}）: ${e.message}`);
    }
    forms[q.kind] = { by: /^出す者: (.+)$/m.exec(all.slice(0, at))?.[1].trim() ?? null, header: q.header, text: HOLE.test(q.text) ? null : q.text, sections: sectionsOf(q.material) };
  }
  return forms;
}
// 問いの頭の行と、問いの組み立て（rows は回答内容の節の行と属性、material は判断材料の節の名前と中身の並び）。
export const questionHead = (kind) => `## 問い（${kind}）`;
const render = (kind, text, header, rows, material) => [`${questionHead(kind)}\n${text}`,
  header && [header, ...rows.flatMap((r) => [`- ${r.text}`, ...r.attrs.map(([n, v]) => `  - ${n}: ${v}`)])].join("\n"),
  `<details><summary>判断材料</summary>\n\n${material.map((s) => `**${s.name}**: ${s.value}`).join("\n\n")}\n</details>`].filter(Boolean).join("\n\n");

// 問いの書き手（ゲートか Claude）。ゲートは App の名義で書く（GraphQL は名義を [bot] の付かない形で返す）。
export const askerOf = (config, login) => (login === config.gateBot.replace(/\[bot\]$/, "") ? "ゲート" : "Claude");
// 問いが読めるか。読めない所を返す（空なら読める）。読めるのは、頭の行・問いの文・節の形が取れ、ラベルを知っていて、回答内容の節がラベルの書く節
// だけ（1行1つ以上）で、書き手（by。渡したときだけ）がラベルの出す者のもの。回答内容の節の見出しが、フォームに出すものと答えに書くものを決める。
// ゲートと回答フォームは読める問いを読み、形の決まりに外れた所は無いものとして扱う（推奨の無い案は印を付けない等）。
export function readProblems(forms, text, by = null) {
  let q;
  try {
    q = parseQuestion(text);
  } catch (e) {
    return [e.message];
  }
  const f = forms[q.kind];
  if (!f) return [`ラベルは ${Object.keys(forms).join("・")} のどれか（「${q.kind}」）`];
  return [(q.header !== f.header || (f.header && !q.rows.length)) && (f.header ? `${q.kind}は「${f.header}」を1行1つ以上書く` : `${q.kind}は回答内容の節を書かない`),
    by && f.by !== by && `${q.kind}の問いは${f.by}だけが出す`].filter(Boolean);
}
// 問いがラベルの形に合うか。合わない所を返す（空なら合う）。問いを出す前に照らす（.claude/skills/ask/scripts/ask.mjs）。読めるかに加えて照らすのは、
// 決まった問いの文・判断材料の節の名前と順と、案の決まり（2つ以上。どの案にも「推奨」か「理由」を1つ。推奨はちょうど1つ）。
export function checkQuestion(forms, text, by = null) {
  const unread = readProblems(forms, text, by);
  if (unread.length) return unread;
  const q = parseQuestion(text);
  const f = forms[q.kind];
  const want = f.sections.map((s) => s.name);
  const reasons = q.rows.map((r) => r.attrs.filter(([n]) => n === "推奨" || n === "理由"));
  const plans = q.header === "### 案";
  return [f.text && q.text !== f.text && `${q.kind}の問いの文は「${f.text}」`,
    plans && q.rows.length < 2 && "案は2つ以上",
    plans && reasons.some((r) => r.length !== 1) && "どの案にも「- 推奨:」か「- 理由:」を1つ",
    plans && reasons.flat().filter(([n]) => n === "推奨").length !== 1 && "推奨はちょうど1つ",
    JSON.stringify(sectionsOf(q.material).map((s) => s.name)) !== JSON.stringify(want) && `判断材料の節は ${want.join("・")} をこの順に1つずつ`].filter(Boolean);
}

// 答えのない問いのラベルを見せる印（ゲートだけが付け外しする。回答フォームのラベルの欄には出さない）。
const LABEL = "問い: ";
export const questionLabel = (kind) => `${LABEL}${kind}`;
export const isQuestionLabel = (name) => name.startsWith(LABEL);

// 次遷移（回答フォームの「この issue を」のボタンの言葉）。キーは答えの「次遷移:」の行とゲートの決め方の名前。完了は次遷移に無く、約束が全部
// 果たされたらゲートが事実から決める。
export const NEXT = { 続ける: "続ける", 保留: "保留する", 見送り: "見送る" };
const plansOf = (q) => (q.header === "### 案" ? q.rows.map((r) => r.text) : []);
// YES／NO で答える回答内容の節（既定は NO）。確かめることの値は本文のユーザーが確かめる約束の値で、答えと一緒に本文へ書く（withValues）。
// 済ませることは約束ではないので、値を答えに書く。
const valued = (q) => q.header === "### 確かめること" || q.header === "### 済ませること";
export const withValues = (body, q, yes) => (q.header !== "### 確かめること" ? body
  : markLines(body, conditions(body).filter((c) => c.verify === "ユーザー" && q.rows.some((r) => r.text === c.text)).map((c) => [c.index, yes.includes(c.text)])));
// 答えの入力が問いに足りているか（回答フォームと、答えの記録 .claude/skills/ask/scripts/answer.mjs が同じに照らす）。足りなければ理由。
// 次遷移はいつも要り、案は問いの案のどれかか、選ばない（選ばずに次遷移だけでも受ける）。YES の行は問いの YES／NO で答える行のどれか。
// 確かめを続けるのは、NO の行を直すためなので、YES の行か直したい所の文が要る（どちらも無いと、担当は何を直すか読めない）。
// no（NO と答えた行）は答えの記録だけが渡す。続けるときだけ、どの行も YES か NO かを名指させ、NO の行の直したい所のユーザーの言葉の引用（quotesOf）を
// 求める（保留・見送りは直す行を担当へ渡さないので、名指さずに受ける。名指さない行は NO のまま本文に残る）。
export function answerProblem(q, { next, plan, yes = [], no = null, text = "" }) {
  if (!Object.hasOwn(NEXT, next ?? "")) return `この issue をどうするか（${Object.values(NEXT).join("・")}）を選んでください。`;
  if (plan && !plansOf(q).includes(plan)) return plansOf(q).length ? `案にない答えです（案: ${plansOf(q).join(" / ")}）。` : "この問いに案はありません。";
  const rows = valued(q) ? q.rows.map((r) => r.text) : [];
  if ([...yes, ...(no ?? [])].some((c) => !rows.includes(c))) return `問いにない行です（文の頭がちょうど1つに当たる行: ${rows.join(" / ") || "YES／NO で答える行はありません"}）。`;
  if (no && next === "続ける") {
    const unnamed = rows.filter((r) => yes.includes(r) === no.includes(r));
    if (unnamed.length) return `YES か NO の片方だけで名指してください: ${unnamed.join(" / ")}`;
    if (no.length && !quotesOf(text, rows).length) return "NO の行の直したい所を、ユーザーの言葉の引用（「- 「…」」で始まる行）で書いてください。";
  }
  if (q.header === "### 確かめること" && next === "続ける" && !yes.length && !text) return "続けるなら、YES の行か、直したい所を書いてください。";
  return null;
}
// 文の頭で指した YES・NO の行と案を、問いの行のちょうど1つへ当てて全文にする。当たらないか2つ以上に当たる頭は全文として残し、answerProblem が断る。
export function byHeads(q, { plan, yes = [], no = null }) {
  const full = (head) => {
    const hits = q.rows.map((r) => r.text).filter((t) => t.startsWith(head.trim()));
    return hits.length === 1 ? hits[0] : head;
  };
  return { plan: plan && full(plan), yes: yes.map(full), no: no && no.map(full) };
}
// 書いた文の、ユーザーの言葉の引用（「- 「…」」で始まる行の、外側の「」の中身。入れ子の「」は中身に含める）。地の文の「」は語の名指しなので
// 拾わない。問いの行の文そのものの引用は、直したい所ではないので除く。
export function quotesOf(text, rows = []) {
  return text.split("\n").filter((l) => /^\s*- 「/.test(l)).map((l) => {
    const from = l.indexOf("「");
    let depth = 0;
    for (let i = from; i < l.length; i++) {
      if (l[i] === "「") depth++;
      else if (l[i] === "」" && --depth === 0) return l.slice(from + 1, i).trim();
    }
    return "";
  }).filter((t) => t && !rows.includes(t));
}
// 確かめの答えの直したい所を、本文の「ユーザーの言葉」の1行にする。Claude が書いた答えは、条件の引用や見出しを含むので、ユーザーの言葉の
// 引用だけを並べる（引用が無ければ全文）。回答フォームの答えはユーザーが書いた文そのものなので、全文を「」で囲む。
export function fixWords(text, rows, byClaude) {
  const quotes = byClaude ? quotesOf(text, rows) : [];
  const flat = (t) => t.replace(/\s+/g, " ").trim();
  return quotes.length ? quotes.map((t) => `「${flat(t)}」`).join("") : byClaude ? flat(text) : `「${flat(text)}」`;
}
// 答えのコメント（.claude/skills/ask/SKILL.md「答え」の形）。次遷移・選んだ案・コメントの3つの欄を、空でも省かずに置く。済ませることは、行ごとに値を
// 「- YES: <行>」「- NO: <行>」で並べる。コメントは「コメント:」の行のあとに形を付けずにそのまま置き、ゲートは読まない。
export function answerBody(q, { next, plan, yes = [], labels = "", text = "" }) {
  return ["## 回答", `**${q.text}**`, "", `次遷移: ${next}`, `選んだ案: ${plan || (plansOf(q).length ? "選ばなかった" : "なし（問いに案が無い）")}`,
    ...(q.header === "### 済ませること" ? ["済ませること:", ...q.rows.map((r) => `- ${yes.includes(r.text) ? "YES" : "NO"}: ${r.text}`)] : []), ...(labels ? [`ラベル: ${labels}`] : []), text ? `コメント:\n${text}` : "コメント: なし"].join("\n");
}
// 確かめの答えの直したい所を本文に足した印（あとに答えの URL を添える）。足したかは本文の字面でなくこの印で読む（担当が行き先へ結ぶときに行を書き換えてよい）。
export const FIXED = "確かめの答えに書いた直したい所を、本文の「ユーザーの言葉」に足しました";
export const isAnswer = (t) => /^## 回答\n/.test(norm(t));
// 答えのコメントを読む: 決定（次遷移）・コメント（回答内容の欄は遷移先が読み、ゲートは読まない）。決まった欄は最初の「コメント:」の行より前にだけあり、そのあとは全部コメント
// （コメントの中に欄に似た行があっても、欄として読まない）。コメントが無いのは「コメント: なし」の1行のときだけ。次遷移が無いか、決まった値で
// ない答えは、決定を続けるとし、頭のあとを全部コメントとして Claude へ渡す（黙って捨てない）。
function parseAnswer(text) {
  const lines = norm(text).split("\n");
  if (!isAnswer(text)) return null;
  const k = lines.findIndex((l) => /^コメント:/.test(l));
  const fixed = k < 0 ? [] : lines.slice(0, k);
  const next = fixed.map((l) => /^次遷移: (.+)$/.exec(l)?.[1].trim()).find(Boolean);
  if (!Object.hasOwn(NEXT, next ?? "")) return { decision: "続ける", text: lines.slice(/^\*\*.+\*\*$/.test(lines[1] ?? "") ? 2 : 1).join("\n").trim() };
  const said = lines[k] === "コメント: なし" && k === lines.length - 1 ? "" : [lines[k].replace(/^コメント:\s*/, ""), ...lines.slice(k + 1)].join("\n").trim();
  return { decision: next, text: said };
}
export const answerText = (text) => parseAnswer(text)?.text ?? "";

// 分けてよいと認めた題名: issue のコメント（古い順）の「分割」の問いのうち、次の答えの決定が続けるものの、判断材料の「分けるもの」に「」で
// 囲んで並べた題名（次の問いまでの最新の答えで読む）。答えの無い問い・続けると答えなかった問いの題名は入れない。
export function approvedSplitTitles(comments) {
  const head = questionHead("分割");
  return comments.flatMap((c, i) => {
    if (!norm(c).startsWith(head)) return [];
    const after = comments.slice(i + 1);
    const end = after.findIndex(isQuestion);
    const reply = (end < 0 ? after : after.slice(0, end)).findLast(isAnswer);
    if (!reply || parseAnswer(reply).decision !== "続ける") return [];
    const listed = /^\*\*分けるもの\*\*: (.+)$/m.exec(norm(c))?.[1] ?? "";
    return [...listed.matchAll(/「([^」]+)」/g)].map((m) => m[1].trim());
  });
}

// コメントの並びから今の問いと、その最新の答え（無ければ null。保留を解く言葉は、保留の答えのあとに足した答えで記録する）。by は今の問いの書き手（渡したときだけ、ラベルの出す者と照らす）。問いは、ラベルの形と、
// 回答内容の節の行（rows）を持つ。読めない問いも答えを待つ問いで、読めない所（problems）を持ち、ラベルの形を持たず、回答内容を無いものとする
// （回答フォームは書く欄と次遷移だけで答えを受け、ゲートはその次遷移で決める）。
export function latestQuestion(comments, forms, by = null) {
  const i = comments.findLastIndex(isQuestion);
  if (i < 0) return null;
  const problems = readProblems(forms, comments[i], by);
  const p = problems.length ? looseQuestion(comments[i]) : parseQuestion(comments[i]);
  return { kind: forms[p.kind] ? p.kind : null, text: p.text, material: p.material, header: p.header, rows: p.rows, form: problems.length ? null : forms[p.kind], problems,
    answer: comments.slice(i + 1).map(parseAnswer).findLast(Boolean) ?? null };
}

// 読めない問いから読めるだけ読む: 頭の行のラベル・問いの文（頭の次の空でない行）・判断材料。
function looseQuestion(text) {
  const all = norm(text).trim();
  const lines = all.split("\n");
  return { kind: /^## 問い(?:（(.+)）)?/.exec(lines[0])?.[1] ?? null, text: lines.slice(1).find((l) => l.trim())?.trim() ?? "", header: null, rows: [],
    material: /<details>\s*<summary>[^<]*<\/summary>([\s\S]*?)<\/details>/.exec(all)?.[1].trim() ?? "" };
}

// ゲートが出す問い（形の「出す者」がゲートのもの）。形の決まった値をそのまま使い、問いの文は text（続行の相手の番号）、確かめることはユーザーが
// 確かめる条件（conds。src/body.js: confirmConditions）の文と、その条件を行き先にしたユーザーの言葉と、見る所と要点（書かれていない条件も
// 隠さずにそう出す）と、最後にマージした Pull Request（pr。src/facts.js: readFacts の lastMerged）とそのコメントに貼った画像で埋める。
// 見る所と要点の画像は書いた時点のもので、直したあとの画面は最後にマージした Pull Request にある。
const NO_LOOK = "書かれていません";
export const confirmRows = (conds, pr = null) => conds.map((c) => ({ text: c.text, attrs: [...(c.words ?? []).map((w) => ["ユーザーの言葉", w]),
  ["見る所と要点", c.look ?? NO_LOOK],
  ...(pr ? [["最後にマージした Pull Request", [`[#${pr.number}](${pr.url})`, ...pr.images.map((u, k) => `[画像${k + 1}](${u})`)].join(" ")]] : [])] }));
export const askText = (kind, forms, { conds = [], pr = null, text = forms[kind].text } = {}) =>
  render(kind, text, forms[kind].header, confirmRows(conds, pr), forms[kind].sections);

// 待つ相手（前提・子）が見送りで閉じたときの続行の問いの文。相手の番号を入れ、同じ文の問いが既にあれば二度は問わない
// （答えで「続ける」を選んだあとも、相手は見送りのまま残るため）。
export const droppedQuestion = (numbers) => `待っていた ${numbers.map((n) => `#${n}`).join("・")} が見送りで閉じました。この issue を続けますか？`;
// 続行の問いの文から、問うた相手の番号（その問いでなければ null）。
export function droppedOf(text) {
  const numbers = /^待っていた (\S+) が/.exec(text)?.[1].split("・").map((n) => Number(n.slice(1)));
  return numbers && droppedQuestion(numbers) === text ? numbers : null;
}
