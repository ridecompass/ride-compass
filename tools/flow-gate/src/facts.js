// タスクの事実を読む（src/decide.js: decide が受ける形）。置き場の issue・書くのに要る ID（種類・ラベル）・コードのリポジトリの作業ブランチの PR と
// 検査を GraphQL の1回で、担当の実行は Actions の実行の一覧から読む。ゲートは issue の情報を持たない（持ち主は GitHub）。見回りの一覧も同じ読み方を使う。
import { originOf } from "./family.js";
import { FIELDS, startTime, valuesOf } from "./fields.js";
import { pages } from "./github.js";
import { bodyFacts, conditions, norm, prose, remaining } from "./body.js";
import { APPLIED, FIXED, answerText, approvedSplitTitles, askerOf, droppedQuestion, fixWords, isAnswer, isQuestion, latestQuestion, questionHead, questionLabel, readProblems } from "./questions.js";

// 対話作業か。種類は作るとき（最初に付いた種類）で決まり、あとから境目をまたいで変えても変わらない（types は今より前の種類の古い順）。
const dialogOf = (config, types, type) => [...types, type].find(Boolean) === config.dialogType;
// 矢印1本でつながる issue（前提・子・親）の読み方。1件を決め直すときも、振り出しの一覧も同じ（親の本文は、1件を決め直すときだけ要る）。
export const relationsOf = (body = false) => `blockedBy(first:20){nodes{number state stateReason}} subIssues(first:50){nodes{number state stateReason}}
 parent{number state stateReason ${body ? "body" : ""} labels(first:20){nodes{name}} ${FIELDS}
 timelineItems(last:1,itemTypes:[CLOSED_EVENT]){nodes{...on ClosedEvent{actor{login}}}}}`;
// 親が閉じて、子が要らなくなったか（流れの文書「終わる」: 親が見送りで閉じたか、ユーザーが完成で閉じた）。ゲートが親を完成で閉じても、
// 子は自分の約束で終わる。
const parentGone = (config, p) => p.state === "CLOSED"
  && !(p.stateReason === "COMPLETED" && p.timelineItems.nodes[0]?.actor?.login !== config.user);
// 完成でなく閉じた（見送り・重複）相手は、その結果を当てにできないので、続けるかを問う側に数える。
export const DROPPED = ["NOT_PLANNED", "DUPLICATE"]; // 見送りに数える閉じ方（重複も、この issue ではやらない）
const dropped = (x) => x.state === "CLOSED" && DROPPED.includes(x.stateReason);
// issue の欄とラベルから、欄と待ちを組む（1件を決め直すときも、振り出しの一覧も同じ）。子（親を持つ issue）は、優先度・着手可能日時・
// 急ぎ・保留を自分では持たず、親の値を見る（親が閉じて子が要らなくなっていれば（parentGone）、閉じるのを待つ子なので振り出さない）。待つ相手は前提と子で、どちらも同じに扱う。
export function taskOf(config, issue) {
  const now = new Date();
  const f = config.fields;
  const own = valuesOf(issue);
  const parent = issue.parent;
  const from = parent ? valuesOf(parent) : own;
  const text = from[f.start.name]?.trim();
  // 着手可能日時の読めない値は受け入れず（badStart はその値。ゲートが知らせる）、待つと決めた意図を守ってまだ先と読む。
  const start = startTime(text);
  const mine = own[f.start.name]?.trim();
  const waits = [...issue.blockedBy.nodes, ...issue.subIssues.nodes];
  const names = (i) => i.labels.nodes.map((l) => l.name);
  const labels = names(issue);
  return { status: own[f.status.name], run: own[f.run.name], priority: from[f.priority.name], type: issue.issueType?.name ?? null,
    open: issue.state === "OPEN", blocked: waits.some((w) => w.state === "OPEN"), dropped: waits.filter(dropped).map((w) => w.number),
    future: Boolean(text) && (!start || start > now), badStart: mine && startTime(mine) === null ? mine : null,
    urgent: names(parent ?? issue).includes(config.urgentLabel), held: Boolean(parent) && (parentGone(config, parent) || from[f.status.name] === "保留"),
    labels, dev: labels.includes(config.devLabel), dialog: issue.issueType?.name === config.dialogType, // 1件を決め直すときは、作ったときの種類で読み直す
    assignees: issue.assignees.nodes.map((a) => a.login) };
}
export const jstText = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 16).replace("T", " "); // 日本時間の「YYYY-MM-DD HH:MM」
// 担当の実行の名前「#<番号> <種類> <振り出しの識別子>」（claude-task.yml の run-name。手で起こした実行は識別子が無い）。
export function runOf(title) {
  const [, number, kind, key] = /^#(\d+) (\S+)(?: (\S+))?/.exec(title) ?? [];
  return number ? { number: Number(number), kind, key } : null;
}
// master のコミットの件名「tasks#<番号>: …」（複数は「tasks#<番号>・tasks#<番号>: …」。docs/conventions/flow.md「コミット」。Pull Request の題名がそのまま
// 件名になり、push で動いた実行の名前にもなる）の issue の番号。番号の無い件名はタスクでないコミットで、空。
export const subjectTasks = (subject) => /^(?:tasks#\d+・)*tasks#\d+: /.exec(subject ?? "")?.[0].match(/\d+/g).map(Number) ?? [];
// 担当のワークフロー（config.workflow）の近ごろの実行（新しい順に100本）。動いているか・枠が埋まっているかは、出来事1件につき1回ここから読む。
// status は GitHub の値のまま持つ（欄「実行の status」へ写す）。
export async function recentRuns(gh, config) {
  const { workflow_runs: runs } = await gh.rest("GET", `/repos/${config.code}/actions/workflows/${config.workflow}/runs?per_page=100&exclude_pull_requests=true`);
  return runs.map((r) => ({ ...runOf(r.display_title), id: r.id, status: r.status, active: r.status !== "completed", conclusion: r.conclusion,
    created: Date.parse(r.created_at), updated: Date.parse(r.updated_at) })).filter((r) => r.number);
}

// 検査は、コミットに付いた検査のワークフロー（flow.config.json: checks.workflow）の実行（check suite）のうち、最も新しく始まった1本を読む。
// 説明文を書き直すと同じコミットでもう1本走る（前の実行の終わりを待ってから始まる）。ほかのワークフロー（担当・必須でない検査）の実行は数えない。
const SUITES = "checkSuites(last:30){nodes{status conclusion createdAt workflowRun{file{path}}}}";
const checkRuns = (config, commit) => (commit?.checkSuites.nodes ?? []).filter((s) => s.workflowRun?.file?.path.endsWith(`/${config.checks.workflow}`));
const query = () => `query($to:String!,$tn:String!,$n:Int!,$co:String!,$cn:String!,$head:String!){
 t:repository(owner:$to,name:$tn){issueTypes(first:20){nodes{id name}} labels(first:100){nodes{id name}}
  issue(number:$n){id title state stateReason closedAt body author{login} editor{login} issueType{name} assignees(first:10){nodes{login}} labels(first:20){nodes{name}}
  comments(last:40){totalCount nodes{body url createdAt author{login}}} ${FIELDS} ${relationsOf(true)} blocking(first:20){nodes{id number state labels(first:20){nodes{name}}}}
  timelineItems(first:50,itemTypes:[ISSUE_TYPE_CHANGED_EVENT]){nodes{...on IssueTypeChangedEvent{prevIssueType{name} issueType{name}}}}
  closer:timelineItems(last:1,itemTypes:[CLOSED_EVENT]){nodes{...on ClosedEvent{actor{login}}}}
  blockings:timelineItems(last:50,itemTypes:[BLOCKING_ADDED_EVENT,BLOCKING_REMOVED_EVENT]){nodes{__typename
   ...on BlockingAddedEvent{actor{login} blockedIssue{id number state}} ...on BlockingRemovedEvent{actor{login} blockedIssue{id number state}}}}}}
 c:repository(owner:$co,name:$cn){pullRequests(headRefName:$head,first:5,orderBy:{field:CREATED_AT,direction:DESC}){nodes{
  id number url state isDraft mergeable merged createdAt mergedAt comments(last:30){nodes{body}} commits(last:1){nodes{commit{committedDate ${SUITES}}}}
  timelineItems(last:1,itemTypes:[CONVERT_TO_DRAFT_EVENT]){nodes{...on ConvertToDraftEvent{createdAt}}}}}}}`;

// 合格の結論（GitHub が必須の検査の合格に数えるもの: 成功・スキップ・中立）。
const PASSED = ["SUCCESS", "SKIPPED", "NEUTRAL"];
// Pull Request の先頭のコミットの検査。stage は最も新しい検査の実行の status（実行が無ければ null）、passed はその実行が終わって合格したか。
// 実行の結論は結論のジョブ（ci-ok）と同じ。
function checksOf(config, commit) {
  const last = checkRuns(config, commit).reduce((a, s) => (a && a.createdAt > s.createdAt ? a : s), null);
  return { stage: last?.status ?? null, passed: PASSED.includes(last?.conclusion) };
}
// 自分か子（numbers）の変更が本番に出たか（checksOf の形。待つものが無ければ null）。master の後のコミットは前の変更を全部含み、master の検査の
// 実行は通らなければ本番へ出さない（結論はデプロイも含む）ので、変更の入った時刻より後に作られた push の実行が、終わって合格していれば出た。
// 変更の入った時刻は、件名が numbers の番号の実行のうち一番新しいものが作られた時刻で、無ければ自分のマージの時刻（mergedAt）。その時刻より後の
// 実行がまだ無ければ（出来事が実行より先に届いた）待ち、一覧（新しい順に100本）より前に入った変更は待たない。
// master の push の検査の実行（新しい順に100本。GitHub の値のまま）。
export const masterRuns = async (gh, config) =>
  (await gh.rest("GET", `/repos/${config.code}/actions/workflows/${config.checks.workflow}/runs?branch=${config.base}&event=push&per_page=100`)).workflow_runs;
async function deployOf(gh, config, numbers, mergedAt) {
  const runs = (await masterRuns(gh, config)).map((r) => ({ created: Date.parse(r.created_at), status: r.status.toUpperCase(), passed: PASSED.includes(r.conclusion?.toUpperCase()),
    tasks: subjectTasks(r.display_title) }));
  const mine = runs.filter((r) => r.tasks.some((n) => numbers.includes(n)));
  const since = mine.length ? Math.max(...mine.map((r) => r.created)) : Date.parse(mergedAt);
  if (!(since >= Math.min(...runs.map((r) => r.created)))) return null;
  const after = runs.filter((r) => r.created >= since);
  if (!after.length) return { stage: "QUEUED", passed: false };
  return { stage: (after.find((r) => r.status !== "COMPLETED") ?? after[0]).status, passed: after.some((r) => r.passed) };
}

// 置き場のオーナーと名前（GraphQL の $o・$r）。
const repo = ({ repos: { tasks } }) => ({ o: tasks.owner, r: tasks.name });
// issue の全部のコメントの本文（古い順）。
const allComments = async (gh, config, number) => (await Array.fromAsync(pages(gh, `query($o:String!,$r:String!,$n:Int!,$a:String){repository(owner:$o,name:$r){issue(number:$n){
  comments(first:100,after:$a){pageInfo{hasNextPage endCursor} nodes{body}}}}}`, { ...repo(config), n: number }, (d) => d.repository.issue.comments))).map((c) => norm(c.body));

// since より後に、ユーザーがステータスを変えたか開き直したか（時系列を、見つかるまでページを送って読む）。
async function movedSince(gh, config, number, since) {
  for await (const e of pages(gh, `query($o:String!,$r:String!,$n:Int!,$s:DateTime!,$a:String){repository(owner:$o,name:$r){issue(number:$n){
    timelineItems(since:$s,first:100,after:$a,itemTypes:[ISSUE_FIELD_ADDED_EVENT,ISSUE_FIELD_CHANGED_EVENT,REOPENED_EVENT]){pageInfo{hasNextPage endCursor} nodes{
     ...on IssueFieldAddedEvent{actor{login} issueField{...on IssueFieldSingleSelect{name}}} ...on IssueFieldChangedEvent{actor{login} issueField{...on IssueFieldSingleSelect{name}}}
     ...on ReopenedEvent{actor{login}}}}}}}`, { ...repo(config), n: number, s: since }, (d) => d.repository.issue.timelineItems))
    if (e.actor?.login === config.user && (!e.issueField || e.issueField.name === config.fields.status.name)) return true;
  return false;
}

// 担当の終わりのコメントの形（.github/claude-task/after.js が書き、ゲートと回答フォームが読む）。見出しの kind は担当の種類。
export const endHead = (kind) => `### ${kind}担当の終わり`;
const END = /^### (\S+)担当の終わり/;
// 終わりのコメントの、担当が Claude の利用の上限・認証で止まった印の行（戻る時刻は、担当の最後の発言から読めたときだけ書く）。
const QUOTA = "利用の上限で止まった";
export const quotaLine = (reset) => `${QUOTA}: ${reset ?? "戻る時刻は読めなかった"}`;
const quotaOf = (body) => new RegExp(`^${QUOTA}: (.+)$`, "m").exec(body)?.[1] ?? null;
// 上限で止まった実行の戻る時刻（ミリ秒。その実行の終わりのコメントに書かれていなければ null）。
export async function quotaReset(gh, config, run) {
  const { comments } = (await gh.gql(`query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){issue(number:$n){comments(last:20){nodes{body}}}}}`,
    { ...repo(config), n: run.number })).repository.issue;
  const end = comments.nodes.map((c) => norm(c.body)).findLast((b) => END.test(b) && b.includes(`/actions/runs/${run.id}`));
  return Date.parse(end && quotaOf(end)) || null;
}
// 終わりのコメントの「読み始め」の行（担当の段が始まった時刻。それより前のユーザーの文を担当が読んでいる）。
export const readFromLine = (at) => `読み始め: ${at}`;
const readFromOf = (body) => /^読み始め: (\S+)$/m.exec(body)?.[1] ?? null;
// 終わりのコメントの「読み始めの完了の条件」の塊（担当の段が始まったときの本文の完了の条件を、文とチェックだけの1行ずつで写す）。本文が
// 読めなければ読めなかったと書き、ゲートは約束が動いたと読まない。
const START = "読み始めの完了の条件:";
export const startBlock = (body) => (body ? [START, ...conditions(body).map((c) => `- [${c.done ? "x" : " "}] ${c.text}`)].join("\n") : `${START} 読めなかった`);
// 最後に終わった担当（種類・読み始めの時刻・読み始めの完了の条件）。終わりのあとに答えがあれば、その終わりは答えで扱ったので null。
function endedOf(nodes) {
  const k = nodes.findLastIndex((n) => END.test(norm(n.body)));
  if (k < 0 || nodes.slice(k + 1).some((n) => isAnswer(n.body))) return null;
  const body = norm(nodes[k].body);
  const at = body.indexOf(`\n${START}\n`);
  return { kind: END.exec(body)[1], from: readFromOf(body) ?? nodes[k].createdAt, before: at < 0 ? null : conditions(body.slice(at + START.length + 2)),
    quota: quotaOf(body) !== null };
}
// その実行で約束が動いたか: 読み始めより今のチェックが多いか、読み始めの行のうち今の本文に無い行が、全部移管先（子・兄弟・この issue を
// 指す issue）の条件にある。消えた行があるときだけ移管先を読む（要求1回）。読み始めの条件が無ければ動いていない。
async function movedOf(gh, config, number, ended, now) {
  const done = (list) => list.filter((c) => c.done).length;
  if (!ended.before) return false;
  if (done(now) > done(ended.before)) return true;
  const gone = ended.before.filter((c) => !now.some((x) => x.text === c.text));
  if (!gone.length) return false;
  const { repository: { issue: i } } = await gh.gql(`query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){issue(number:$n){
    subIssues(first:50){nodes{body}} parent{subIssues(first:50){nodes{body}}}
    timelineItems(last:50,itemTypes:[CROSS_REFERENCED_EVENT]){nodes{...on CrossReferencedEvent{source{...on Issue{body}}}}}}}}`, { ...repo(config), n: number });
  const made = [...i.subIssues.nodes, ...(i.parent?.subIssues.nodes ?? []), ...i.timelineItems.nodes.map((x) => x.source).filter((x) => x?.body)]
    .flatMap((x) => conditions(x.body));
  return gone.every((c) => made.some((x) => x.text === c.text));
}

// 担当の実行の間（from より後）に、Claude が前提を張ったか。張って本番の出来事等を待つのは、待つ相手を名指して手放したことで、動いた担当に数える。
async function blockedDuring(gh, config, number, from) {
  const { repository: { issue: i } } = await gh.gql(`query($o:String!,$r:String!,$n:Int!,$s:DateTime!){repository(owner:$o,name:$r){issue(number:$n){
    timelineItems(since:$s,first:20,itemTypes:[BLOCKED_BY_ADDED_EVENT]){nodes{...on BlockedByAddedEvent{actor{login}}}}}}}`, { ...repo(config), n: number, s: from });
  return i.timelineItems.nodes.some((e) => e.actor?.login === config.claude);
}

// GraphQL の一覧の名前から ID を引く表。
export const byName = (list) => Object.fromEntries(list.nodes.map((x) => [x.name, x.id]));

// コメントに貼った画像（`![<見出し>](<URL>)`）の URL。
const IMAGE = /!\[[^\]\n]*\]\((https:\/\/[^)\s]+)\)/g;

// runs は出来事1件につき1回読んだ担当の実行の一覧（recentRuns）。
export async function readFacts(gh, config, number, runs) {
  const { tasks, code } = config.repos;
  const { t, c } = await gh.gql(query(), { to: tasks.owner, tn: tasks.name, n: number, co: code.owner, cn: code.name, head: `${config.branchPrefix}${number}` });
  const i = t.issue;
  const held = runs.filter((r) => r.number === number && r.active).sort((a, b) => a.created - b.created); // 古い順（2本目からは二重の実行）
  const open = c.pullRequests.nodes.find((p) => p.state === "OPEN");
  const head = open?.commits.nodes.at(-1);
  const drafted = open?.timelineItems.nodes[0]?.createdAt;
  const merged = c.pullRequests.nodes.find((p) => p.merged); // 新しいものから並ぶ
  const nodes = i.comments.nodes;
  const comments = nodes.map((n) => norm(n.body)); // 最近のコメント（同じ知らせを重ねないためにも読む）
  const last = comments.at(-1);
  // ユーザーが書いた文（答えなら決まった形の行のほかの文）を、Claude が読んだか。担当は、終わりのコメントの「読み始め:」の時刻より前のコメントを
  // 読んでいる（前の形の終わりのコメントは書いた時刻）。対話作業とラベル「開発機で作業中」の issue は開発機の対話のセッションが読んでから書くので、Claude のコメントがあれば
  // それより前を読んでいる。閉じたあとの文だけを数える（閉じるときに一緒に書いた文は、閉じる決定の一部）。
  const at = (n) => Date.parse(n.createdAt);
  const by = (n, login) => n.author?.login === login;
  const types = i.timelineItems.nodes.map((e) => e.prevIssueType?.name ?? null); // 今より前の種類（古い順）
  const dialog = dialogOf(config, types, i.issueType?.name ?? null);
  const task = taskOf(config, i);
  const reads = nodes.filter((n) => by(n, config.claude) && (dialog || task.dev || END.test(norm(n.body))))
    .map((n) => Date.parse(readFromOf(norm(n.body)) ?? n.createdAt));
  const lastRead = Math.max(0, ...reads);
  const closedAt = Date.parse(i.closedAt) || 0;
  const said = (n) => (isAnswer(n.body) ? answerText(n.body) : norm(n.body).trim());
  const unread = nodes.some((n) => by(n, config.user) && said(n) && at(n) > lastRead && (i.state === "OPEN" || at(n) > closedAt));
  // 今の問いへの答えを、Claude が読んだか・ゲートが当てたか（書いた文のある答えは、読んだあとに一度だけ当てる）。
  const asked = nodes.findLastIndex((n) => isQuestion(n.body));
  const answer = asked < 0 ? null : nodes.slice(asked + 1).find((n) => isAnswer(n.body));
  // Claude が書いた答え（.claude/skills/ask/scripts/answer.mjs）は、ユーザーの言葉を読んでから書くので、読んだに数える。
  const answerRead = Boolean(answer) && (by(answer, config.claude) || reads.some((x) => x > at(answer)));
  const answerApplied = Boolean(answer) && nodes.some((n) => at(n) > at(answer) && norm(n.body).startsWith(APPLIED));
  // 今の問いは、ラベルの形に合い、ラベルの出す者が書いたものだけを読む。
  const asker = asked < 0 ? null : askerOf(config, nodes[asked].author?.login);
  const latest = latestQuestion(comments, config.questionForms, asker);
  const question = latest && { ...latest, at: at(nodes[asked]) };
  // 確かめの問いに続けると答えて書いた文（直したい所）を本文の1行にしたものと、出典の答えのコメントの URL。
  const fix = latest?.kind === "確かめ" && latest.answer?.decision === "続ける" && latest.answer.text
    ? { words: fixWords(latest.answer.text, latest.rows.map((r) => r.text), by(answer, config.claude)), url: answer.url } : null;
  // ゲートが外したままの前提の、開いた後の issue（後ごとに最後の出来事を見る）。前提が差し戻ったら張り直す（src/decide.js: reblocked）。
  const lastEvent = new Map(i.blockings.nodes.filter((e) => e.blockedIssue).map((e) => [e.blockedIssue.number, e]));
  const unblockedByGate = [...lastEvent.values()].filter((e) => e.__typename === "BlockingRemovedEvent" && askerOf(config, e.actor?.login) === "ゲート"
    && e.blockedIssue.state === "OPEN").map((e) => ({ id: e.blockedIssue.id, number: e.blockedIssue.number }));
  // 子は、親が閉じて要らなくなり（parentGone）、開き直されないなら生きていない。条件が残ったまま完成で閉じた親は、ゲートが開き直す。
  const p = i.parent;
  const dead = Boolean(p) && parentGone(config, p) && !(p.stateReason === "COMPLETED" && remaining(p.body).length);
  // 一度でも出した問いか。最近のコメントに無く、それより前のコメントがあれば、さかのぼって全部を読む（答えたあとに問い直さない）。
  let older = null;
  const ever = async (has) => comments.some(has) || (i.comments.totalCount > nodes.length && (older ??= await allComments(gh, config, number)).some(has));
  const asking = task.dropped.length ? droppedQuestion(task.dropped) : null;
  // 作業ブランチで次の持ち主へ渡した最後の時刻（検査が始まった・マージした・下書きへ戻した）。担当の実行の間か問いのあとにこれが動いて
  // いれば、状態が動いた（検査の出ない push は検査へ渡していない）。
  const handed = Math.max(0, ...c.pullRequests.nodes.flatMap((x) => [x.mergedAt, x.timelineItems.nodes[0]?.createdAt,
    ...checkRuns(config, x.commits.nodes[0].commit).map((s) => s.createdAt)]).map((t) => Date.parse(t) || 0));
  const ended = endedOf(nodes);
  // 読むのに要求の要る事実は、決め方が使うときだけ読む（src/decide.js: Need。src/gate.js: settle が読んで決め直す）:
  // superseded は、答えのあとにユーザーがステータスを変えたか開き直したか（その答えはユーザーの次の決定で置き換わり、当て直さない）。答えのコメントが
  // 無ければ（下見が書く前の答えを当てた）、その答えが今の決定で、置き換えるものが無い。
  // adoptAsked・droppedAsked は、採否・続行の問いを一度でも出したか（最近のコメントに無く、それより前があれば全部を読む）。fixAdded は、確かめの答えの
  // 直したい所を本文に足した印（FIXED）を置いたか（同じ読み方）。
  // ranMoved は、最後に終わった担当の実行で状態か約束が動いたか（前提を張ったのも数える）。deploy は、自分か子の変更が本番に出たか
  // （deployOf。マージした issue と子を持つ issue だけが読む）。
  const later = { deploy: () => (merged || i.subIssues.nodes.length ? deployOf(gh, config, [number, ...i.subIssues.nodes.map((x) => x.number)], merged?.mergedAt) : null), superseded: () => Boolean(answer) && movedSince(gh, config, number, answer.createdAt), droppedAsked: () => ever((x) => x.includes(asking)),
    adoptAsked: () => ever((x) => x.startsWith(questionHead("採否"))),
    fixAdded: () => ever((x) => x.startsWith(FIXED) && x.includes(fix.url)),
    splitApproved: async () => {
      // 分割の問いは親か分割元に出る（子が大きすぎて兄弟に分けるときは、分割元の子で問う）。
      for (const from of [p?.number, originOf(norm(i.body))].filter(Boolean)) {
        if (approvedSplitTitles(await allComments(gh, config, from)).includes(i.title.trim())) return true;
      }
      return false;
    }, ranMoved: async (now) => handed > Date.parse(ended.from) || (await blockedDuring(gh, config, number, ended.from)) || movedOf(gh, config, number, ended, conditions(now.body)) };
  // editedByClaude は、本文を最後に書き換えたのが Claude か。closedByClaude は、最後に閉じたのが Claude か、Claude が書いた見送りの答えでゲートが閉じたか。
  const closer = i.closer.nodes[0]?.actor?.login;
  const closedByClaude = closer === config.claude || (askerOf(config, closer) === "ゲート" && Boolean(answer) && by(answer, config.claude) && latest?.answer?.decision === "見送り");
  return { ...task, later, author: i.author?.login, editedByClaude: i.editor?.login === config.claude, closedByClaude, parent: p && { number: p.number }, origin: originOf(norm(i.body)), merged: Boolean(merged),
    lastMerged: merged ? { number: merged.number, url: merged.url, images: merged.comments.nodes.flatMap((n) => [...prose(n.body).matchAll(IMAGE)].map((m) => m[1])) } : null,
    fix, unblockedByGate,
    // 開いた後の issue（adopting は、答えの無い採否の問いを待っているか。src/decide.js: adoptable）。
    blocking: i.blocking.nodes.filter((x) => x.state === "OPEN").map((x) => ({ id: x.id, number: x.number, adopting: x.labels.nodes.some((l) => l.name === questionLabel("採否")) })), unread, answerRead, answerApplied, number,
    id: i.id, closedAs: i.stateReason, ...bodyFacts(i.body, number), question, dead, types, dialog,
    ids: { types: byName(t.issueTypes), labels: byName(t.labels) }, handed, ended: ended && { kind: ended.kind }, runs: held,
    // 閉じた・開き直したときに決め直す、矢印1本でつながる開いた issue（後・親・子）。
    near: [...i.blocking.nodes, ...(p ? [p] : []), ...i.subIssues.nodes].filter((x) => x.state === "OPEN").map((x) => x.number),
    badQuestion: last && isQuestion(last) ? readProblems(config.questionForms, last, asker) : [], comments,
    pr: open && { id: open.id, draft: open.isDraft, checks: checksOf(config, head.commit), backToDraft: Boolean(drafted && drafted > head.commit.committedDate),
      conflicting: open.mergeable === "CONFLICTING" } }; // GitHub が計算中（UNKNOWN）の間は、ぶつかりに数えない
}
