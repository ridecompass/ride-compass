// タスクのあるべき姿を、事実だけから1つの決め方で決める。GitHub に触れない。facts は src/facts.js: readFacts が組む。
// 決め方は2階: 1階（status・table・waiting）が成果物の事実と関係性からステータス（次に結果を出す者の行為）を決め、2階（owner）がその結果だけを
// 読んで担当者（ボールの持ち主）を決める。2階は前提や日時を読み直さない。見回りも、振り出すかを1階の結果（dispatchKind）で決める。
// ライフサイクル（docs/conventions/flow.md「issue のライフサイクル」）: issue は自分の約束（完了の条件と、作る側の完了の定義）が全部果たされ、
// 本文の「やること」の項目と「ユーザーの言葉」の行が全部行き先を名指したら終わる。
// 担当の実行は、状態か約束のどちらかを動かして終わる。どちらも動かさずに終わったらイレギュラーとしてユーザーに渡す。
// 返すのは、ゲートが保つ値の全部（ステータス・欄「実行の status」・開き閉じ・種類・担当者・本文・問いのラベル・PR をレビュー可能にするか・出す問い・
// 取り消す実行・前提を外す・張り直す後の issue）と、閉じず・確かめを問わずに実装担当へ渡す理由（unbound・hollow。道具が書く前に下見で引く。src/gate.js: preview）。
// ゲートは今の値と違う所だけを書くので、同じ事実からは何度決めても同じになる。
import { adoptedOf, bodyFacts, confirmConditions, misboundSteps, misboundText, splitBody, unfilled, withButton, withWord } from "./body.js";
import { DROPPED } from "./facts.js";
import { APPLIED, FIXED, confirmRows, droppedOf, questionLabel } from "./questions.js";

// 読むのに要求の要る事実（src/facts.js: readFacts の later）は、決め方が使うときだけ読む。まだ読んでいなければ Need を投げ、src/gate.js: settle が
// 読んでから決め直す（決め方の順番を、事実を読む側に写さない）。
export class Need extends Error {
  constructor(fact) {
    super(fact);
    this.fact = fact;
  }
}
const need = (f, fact) => {
  if (f[fact] === undefined) throw new Need(fact);
  return f[fact];
};

const WAIT = ["回答", "保留"]; // ユーザーの番（担当者の欄にユーザーを入れる）
const DISPATCH = ["実装", "検証"]; // 振り出す担当の種類（ステータスの値と同じ名前）

// 1階の待ち: 関係性で待つもの（前提・子が開いている・着手可能日時が先・親が保留か閉じた）。
const waiting = (f) => f.blocked || f.future || f.held;
// 2階: 持ち主（次に結果を出す者）。担当者と振り出しは、どちらもここから導く。ユーザーに問わないと進めない間（回答・保留）はユーザー、
// 検査・待機は事実が動くのを待つ（担当者は Claude）。実装・検証は、対話作業と開発機のセッションが触っている issue なら開発機のセッションが
// 進め（ユーザーが開いたときにしか動かないので、ラベル「開発機で作業中」が無い間はユーザー）、ほかは担当。完了は持ち主なし。
function holder(status, f) {
  if (status === "完了") return null;
  if (WAIT.includes(status)) return "ユーザー";
  if (!DISPATCH.includes(status)) return "Claude"; // 検査・待機は事実が動くのを待つ
  return f.dialog || f.dev ? (f.dev ? "開発機" : "ユーザー") : "担当";
}
const owner = (status, f, config) => {
  const h = holder(status, f);
  return h === null ? [] : h === "ユーザー" ? [config.user] : [config.claude];
};
// 振り出す担当の種類（無ければ null。src/patrol.js が読む）。持ち主が担当で、担当の実行がまだ無いもの。見回りが読むステータスは前に決めた値
// なので、待つ相手（1階の待ち）を今の事実で当て直してから見る。
export const dispatchKind = (f) => (f.open && !f.runs.length && holder(held(f, { status: f.status }).status, f) === "担当" ? f.status : null);

export function decide(given, config) {
  const f = withFix(given);
  // 種類は作るときに決まり、対話作業の境目をまたいで変わらない。境目の向こうへ変わったら、こちら側の最後の種類へ戻す。
  const mine = (t) => (t === config.dialogType) === f.dialog;
  const type = mine(f.type) ? f.type : (f.types.findLast(mine) ?? (f.dialog ? config.dialogType : null));
  const question = f.question && !f.question.answer && !alive(f, f.question, config) ? null : f.question;
  const s = status({ ...f, question }, config);
  const body = splitBody(f.body).rest;
  // 見送りで閉じる・閉じた issue の開いた PR は、もう確かめもマージもしないので閉じる。
  const dropping = (s.closeAs ?? (f.open ? null : f.closedAs)) === "NOT_PLANNED";
  // 答えの無い問いがある間（回答のボタンを置く間）は、その問いのラベル（いま出す問いがあればそのラベル）をラベルで見せる。
  const asking = s.status === "回答" || (s.status !== "完了" && question && !question.answer);
  const kind = s.ask ? (s.ask.dropped ? "続行" : s.ask) : question?.kind;
  return { type, status: s.status, run: runStatus(f, s.status), open: s.status !== "完了", closeAs: s.closeAs, ask: s.ask ?? null, cancel: s.cancel ?? [],
    unblock: unblocked(f, s.status), reblock: reblocked(f, s.status),
    unbound: s.unbound ?? [], hollow: s.hollow ?? [],
    closePr: dropping && f.pr ? f.pr.id : null, notice: [f.fixed, notice(f, s), s.told].filter(Boolean).join("\n\n") || null,
    ready: s.status === "検証" && Boolean(f.pr?.draft), assignees: owner(s.status, f, config),
    questionLabel: asking && kind ? questionLabel(kind) : null, body: asking ? withButton(body, config, f.number) : body };
}

// 確かめの問いに、確かめる条件を残して（NO と答えて）直したい所を書いたら、そのユーザーの言葉（src/facts.js: readFacts の fix.words）を本文に足し、
// 足した印のコメント（fixed）を同じ書き込みで置く。足したかは印で読む（fixAdded）。足した言葉は行き先を持たないので、実装担当へ渡り（rows）、担当が言葉を行き先の条件へ結ぶ。
function withFix(f) {
  if (!f.fix || !f.remaining.length || need(f, "fixAdded")) return f;
  const source = `[確かめの答え](${f.fix.url})`;
  const body = withWord(f.body, `- ${f.fix.words}（${source}）`);
  return { ...f, ...bodyFacts(body, f.number), fixed: `${FIXED}（${source}）。` };
}

// 前提を外す後の issue: 自分の変更が master に入り、残る約束がユーザーの確かめだけで、行き先の無い項目と言葉も無ければ、後が依る中身はもう
// master にあるので、開いた後の issue の前提から自分を外す（確かめを待たせない）。Claude の残り（本番への書き込み・測り・確かめで足した直し等）が
// あれば、後がそれに依りうるので外さず、外したあとにできたら、外したままの後の issue（unblockedByGate）へ張り直す。
// マージより前に済ませる本番への書き込みは、それを持つ対話作業の issue（Pull Request を持たないので、閉じるまで外れない）を前提に張って渡す。
const handedOver = (f) => f.merged && f.remaining.every((c) => c.verify === "ユーザー") && !f.unbound.length;
const unblocked = (f, status) => (status !== "完了" && handedOver(f) ? f.blocking : []);
const reblocked = (f, status) => (status !== "完了" && f.merged && !handedOver(f)
  ? f.unblockedByGate.filter((b) => !f.blocking.some((x) => x.number === b.number)) : []);

// 欄「実行の status」: ステータスが指す種類の、動いている実行の status（GitHub の値のまま。無ければ null）。検査は、最も新しい検査の実行の status。
function runStatus(f, status) {
  if (status === "検査") return (f.pr ? f.pr.checks : f.deploy).stage.toLowerCase(); // 検査は走っている実行があるときだけ
  return f.runs.find((r) => r.kind === status)?.status ?? null;
}

// 答えの無い問いが生きているか。ゲートが出した問いは、同じ事実から決め直して同じ問いが出る間だけ生きる（その問いを一度問うたこと・担当の実行・
// 保留・読まれていない文は、問いを出す事実に数えない。ほかの問いを問うたことは数える）。無くなった問いは読まず、表で決め直す。担当が出した問いは、
// ゲートが中身を読まないので答えるまで生きる。
function alive(f, q, config) {
  if (q.form?.by !== "ゲート") return true;
  if (q.form.text && q.text !== q.form.text) return false; // 決まった文が変わった問いは、今の文で問い直す
  // 確かめの問いは、本文の確かめる条件（文・ユーザーの言葉・見る所と要点）か最後にマージした Pull Request が変わったら、今の値で問い直す
  // （問いの読み方は空白を詰める）。
  const rows = (list) => JSON.stringify(list.map((r) => [r.text, ...r.attrs.flat()].map((x) => x.replace(/\s+/g, " ").trim())));
  if (q.kind === "確かめ" && rows(q.rows) !== rows(confirmRows(confirmConditions(f.body), f.lastMerged))) return false;
  const dropped = droppedOf(q.text);
  // 採否の問いを出したことと、出したのが定時の決め直しだったことは、問いを出す事実に数えない。
  const once = { ...(q.kind === "採否" && { adoptAsked: false, recheck: true }), ...(dropped && { droppedAsked: false }) };
  const s = status({ ...f, ...once, question: null, unread: false, runs: [], status: null }, config);
  return dropped ? String(s.ask?.dropped?.toSorted()) === String(dropped.toSorted()) : s.ask === q.kind;
}

// 受け入れなかった書き込みは、黙らずに1つのコメントで知らせる（形に合わない問い・印の間の見知らぬ行・形の合わない着手可能日時・
// 事実へ戻したユーザーのボードの移動）と、行き先の無い項目で閉じず・確かめを問わなかった理由（unbound はその項目）と、埋めていない見る所と要点で
// 確かめを問わなかった理由（hollow はその条件）と、親が閉じたので閉じた子の理由。最新のコメントが同じ知らせなら書かない。
// unbound・hollow の知らせは実装担当へ渡すと言うので、待つ相手がいて待機になる間は出さない。行き先を書いたのに当たらない項目は、行と理由を添える
// （添えた中身が変われば、新しく知らせる）。
const MISSED = "行き先を書いたのに当たらない";
function notice(f, { status, unbound, hollow }) {
  const missed = misboundSteps(f.body, f.number);
  const unboundNotice = `${unboundText(unbound ?? [])}ので、確かめを問わず、完了の条件が全部済んでも完成で閉じず、実装担当へ渡します（\`- 行き先: 完了の条件「<条件の文の頭>」\`・\`#<番号>\`・\`見送り（<理由>）\`）。` +
    (missed.length ? `\n\n${MISSED}: ${misboundText(missed)}` : "");
  const text = [f.badQuestion.length && `この問いは形が外れているので、回答フォームは回答内容を出さずに、書く欄と次遷移だけで答えを受けます: ${f.badQuestion.join("・")}`,
    splitBody(f.body).foreign.length && "本文の先頭の印の間に、ゲートの書かない行があったので、消さずに印の外へ出しました。",
    // 直るまで続く知らせは、最近のコメントに同じ知らせがあれば重ねない（値が変われば新しく知らせる）。
    f.badStart && !f.comments.some((c) => c.includes(`「${f.badStart}」`)) &&
      `着手可能日時「${f.badStart}」は暦にある日時として読めないので受け付けず、その間は振り出しません（\`YYYY-MM-DD HH:MM\` か \`YYYY-MM-DD\`。日本時間）。`,
    f.moved && f.status && status !== f.status && `ステータスを「${f.status}」にしましたが、事実から「${status}」に戻しました（ユーザーが直接決められるのは、保留と、完了（完了の条件が全部済んだときの完成か、見送り）だけです）。`,
    status === "実装" && unbound?.length && !f.comments.some((c) => c.includes(unboundNotice) && c.includes(MISSED) === missed.length > 0) && unboundNotice,
    status === "実装" && hollow?.length && !f.comments.some((c) => c.includes(hollowText(hollow))) &&
      `${hollowText(hollow)}ので、確かめを問わずに実装担当へ渡します（見る先へのリンクと、何が作られ・何が分かったかで埋める。画像も含めて「- 見る所と要点: 」と同じ1行に書く。下の行へ字下げした続きは、条件の文に読む）。`,
    f.dead && f.open && `親 #${f.parent.number} が閉じたので、見送りで閉じます。`,
  ].filter(Boolean).join("\n\n");
  return text && text !== f.comments.at(-1) ? text : null;
}

export const unboundText = (names) => `本文の ${names.join("・")} が行き先を名指していない`;
export const hollowText = (conds) => `完了の条件 ${conds.map((c) => `「${c.text.slice(0, 20)}」`).join("・")} の見る所と要点が無いか、埋めていない印が残る`;

// 入口で採否を問う issue: Claude が起こした issue は、何をするかがユーザーの判断なので問う。Claude の裁量（分けるか・分割元を付けるか・開発機で持つか）では外れない。
// 外れるのは、親か分割元でユーザーが「分割」の問いに続けると答え、その問いに並べた題名で起こした子・切り出し（splitApproved）と、
// 起こす前にユーザーがチャットで着手を決め、その言葉を本文の「採否の答え」の行に持つ issue（adoptedOf）と、作ったときの種類が不具合の issue
// （直すかの判断が残らない。あとから種類を変えても入口は変わらない）と、採否の問いを待っていない開いた issue の前提の対話作業（その issue をすると
// ユーザーが決めた仕事の残り）。相手が採否を待つ間と、相手が無い対話作業は問う（まだ問うていなければ、相手が閉じた・外れたあとにも問う）。
export const adoptable = (f, config) => f.author === config.claude && !adoptedOf(f.body) && [...f.types, f.type].find(Boolean) !== config.bugType
  && !(f.dialog && f.blocking.some((b) => !b.adopting));

function status(f, config) {
  // 完了は、完成（完了の条件が全部済んだ）か見送りでだけ受ける。条件が残ったまま完成で閉じたら、誰が閉じても開き直して決め直す。
  // ボードで完了へ動かしても、開いているなら下で事実から決め直す。ユーザー（かゲート）が見送り（重複を含む）で閉じたら、動いている担当の実行はもう要らないので
  // 取り消す。Claude が閉じたか、Claude が書いた見送りの答えでゲートが閉じたなら、
  // 閉じたのは動いている担当自身でありうる（後始末を残すため取り消さない）。完成で閉じた直後も、最後のチェックを
  // 書いた担当の後始末が残るので取り消さない。
  if (!f.open && !f.unread && !(f.closedAs === "COMPLETED" && f.remaining.length)) {
    return { status: "完了", cancel: DROPPED.includes(f.closedAs) && !f.closedByClaude ? f.runs.map((r) => r.id) : [] };
  }
  // 子は、親の要望が満たされた・やめたら、要らない。持っている実行も取り消す。
  if (f.dead) return { status: "完了", closeAs: "NOT_PLANNED", cancel: f.runs.map((r) => r.id) };
  // 約束が全部果たされたら、どの時点でも完了（PR・前提・子・担当の実行・マージの検査に関係なく）。ユーザーが置いた保留と、Claude がまだ読んで
  // いないユーザーの文（答えの文・コメント）は待つ。動いている担当の実行は要らないので取り消す。ただし最後のチェックを Claude が書いたなら、
  // 書いたのは動いている担当自身で、終わりの後始末（手番の記録と終わりのコメント）を残すために取り消さない。本文の「やること」の項目か
  // 「ユーザーの言葉」の行に行き先を名指していないものが残る間は、手を付けずに残った項目・言葉が消えないよう閉じない（下の rows で実装担当へ渡す）。
  if (!f.remaining.length && !f.unbound.length && f.status !== "保留" && !f.unread) {
    return { status: "完了", closeAs: "COMPLETED", cancel: f.editedByClaude ? [] : f.runs.map((r) => r.id) };
  }
  // 持たれている間は決め直さない。ユーザーが保留へ置いたら、持っている実行を取り消す。1つのタスクを触るのは1者だけなので、同じ issue の実行が
  // 2本以上あれば（振り出した直後で一覧にまだ出ていない間に、もう一度振り出した等）、いちばん古いものを残してほかを取り消す。
  if (f.runs.length) return f.status === "保留" ? { status: "保留", cancel: f.runs.map((r) => r.id) }
    : { status: f.runs.some((r) => r.kind === "実装") ? "実装" : "検証", cancel: f.runs.slice(1).map((r) => r.id) };
  if (f.status === "保留") return { status: "保留" }; // ユーザーが置いた保留は、ユーザーが出すまで保つ
  // 入口: 採否を問う issue（adoptable）には、一度だけ問う。対話作業は、定時の決め直しでだけ問う（前提の関係は作ったあとの別の要求で張られ、
  // 張ってもゲートに出来事が届かないので、作ったときの出来事（開いた・種類・ラベル・欄）では、張られる前の事実を読みうる）。
  if (adoptable(f, config) && (!f.dialog || f.recheck) && !need(f, "splitApproved") && !need(f, "adoptAsked")) return { status: "回答", ask: "採否" };
  // ユーザーが書いた文（答えの文・コメント）を Claude がまだ読んでいなければ、Claude の番にする（閉じていれば開き直す）。ゲートは文の中身を読まない。
  if (f.unread) return { status: "実装" };
  // 答えの無い問いは、答えを待つ。
  const q = f.question;
  if (q && !q.answer) return { status: "回答" };
  // 答えは、書いた文があれば Claude が読んだあとに当て、当てたことを一度だけ知らせる。答えのあとにユーザーがステータスを変えたか開き直したら、
  // 次の決定はそちらなので、その答えは当てない。
  const a = q?.answer;
  if (!a || (a.text && !f.answerRead) || (["保留", "見送り"].includes(a.decision) && need(f, "superseded"))) return table(f);
  const told = a.text && !f.answerApplied ? `${APPLIED}（${a.decision}）。` : null;
  if (a.decision === "見送り") return { status: "完了", closeAs: "NOT_PLANNED", told };
  if (a.decision === "保留") return { status: "保留", told };
  // 続けるの遷移先は Claude: 答え（回答内容）を Claude が読むまでは実装。
  return f.answerRead ? { ...table(f), told } : { status: "実装", told };
}

// 次に結果を出すのが担当でも、待つ相手（着手可能日時・親の保留か閉じ）がある間は、担当は作らないので待機。
const held = (f, t) => (DISPATCH.includes(t.status) && waiting(f) ? { ...t, status: "待機" } : t);

// 検査は、走っている間は検査、合格していなければ（不合格か、検査の実行が1本も無い）実装（検査が始まる形で push するのも、直すのも実装担当）。
const unchecked = (c) => ({ status: c.stage && c.stage !== "COMPLETED" ? "検査" : "実装" });

// 1階: 成果物の事実と関係性から、次に結果を出す者の行為を決める（上から最初に当たる行）。次に結果を出すのが、いま手放した担当と
// 同じ種類のまま（状態が動かず）、その実行で約束も動いていなければ、担当は責務を果たさずに終えた。Claude の利用の上限・認証で止まった実行は
// 担当の責務の外なので、そのままの種類に残し、見回りが止めを解いてから振り直す（src/patrol.js: stopReason）。
const table = (f) => {
  const t = held(f, rows(f));
  return f.ended && t.status === f.ended.kind && !f.ended.quota && !need(f, "ranMoved") ? { status: "回答", ask: "イレギュラー" } : t;
};
function rows(f) {
  // 約束が全部果たされても閉じなかった（行き先の無い項目か言葉が残る）なら、行き先を書くのは実装担当。
  if (!f.remaining.length) return { status: "実装", unbound: f.unbound };
  const pr = f.pr;
  if (pr) {
    // 検証担当の差し戻しと、master とのぶつかり（取り込むのは実装担当。検証担当はマージの手前で当たって差し戻すだけになる）。
    if (pr.backToDraft || pr.conflicting) return { status: "実装" };
    return pr.checks.passed ? { status: "検証" } : unchecked(pr.checks); // 下書きかどうかによらず、検査の結果を待つ間は手放す
  }
  // 待つ相手（前提・子）が開いている間は、確かめも完了もしない。見送りで閉じた相手がいれば、続けるかを一度だけ問う。
  if (f.blocked) return { status: "待機" };
  if (f.dropped.length && !need(f, "droppedAsked")) return { status: "回答", ask: { dropped: f.dropped } };
  // 作る側の完了（自分か子の変更を含む master の検査が通り、本番に出た）も約束のうち。マージのあとの残りは、本番に出てから扱う（本番に出る前に確かめを問わない。原則2）。
  // 落ちても実装へ戻さず、後の実行が通るまで検査で待つ。落ちた master を直すのは、ゲートが起こす master の落ちの issue の担当（src/gate.js: masterFailure）で、
  // 落ちた理由がこの変更の誤りかをゲートは見分けられず、この issue の担当にはできることが無いことが多い（原則9）。
  const deploy = need(f, "deploy");
  if (deploy && !deploy.passed) return { status: "検査" };
  // 見る所と要点に埋めていない印が残る条件は、ユーザーが本文を開かずに答えられないので問わず、埋めるのは実装担当。行き先の無い項目か
  // 言葉が残る間も、全部に YES と答えても閉じないので問わず、行き先を書くのは実装担当。
  // 開発機で持っている間（ラベル「開発機で作業中」）は、結果を issue に書いてラベルを外すまで問わない。
  if (f.remaining.every((c) => c.verify === "ユーザー")) {
    if (f.dev) return { status: "実装" };
    if (f.unbound.length) return { status: "実装", unbound: f.unbound };
    const hollow = f.remaining.filter(unfilled);
    return hollow.length ? { status: "実装", hollow } : { status: "回答", ask: "確かめ" };
  }
  return { status: "実装" };
}
