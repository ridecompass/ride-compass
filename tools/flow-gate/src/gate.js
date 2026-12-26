// ゲート: GitHub の出来事から決め直すタスクを決め、事実を全部読み（src/facts.js）、あるべき姿を決め（src/decide.js）、今と違う所だけを書く。
// ステータスと、変わってはいけない値（種類・担当者・本文のボタンと条件）を書くのはゲートだけ。GitHub への要求は、1件につき読む1回と書く1回
// （と、取り消す実行ごとに1回。Actions の取り消しは1回にまとめる口が無い）。
import { Need, decide } from "./decide.js";
import { batch } from "./github.js";
import { byName, masterRuns, readFacts, recentRuns, subjectTasks } from "./facts.js";
import { NO_GRANDCHILD, makesGrandchild } from "./family.js";
import { fieldValues } from "./fields.js";
import { confirmConditions, norm } from "./body.js";
import { askText, droppedQuestion, isQuestionLabel } from "./questions.js";

// 決めた問い（種類の名前か、見送りの相手を持つもの）の文。確かめに並べる条件は、書く本文（決めた本文）から取る。
const askBody = (ask, config, body, pr) => (ask.dropped ? askText("続行", config.questionForms, { text: droppedQuestion(ask.dropped) })
  : askText(ask, config.questionForms, { conds: confirmConditions(body), pr }));

// 今と違う所だけの書き込み（[GraphQL の書き込みの名前, 入力の型, 入力]）。GitHub は1回の要求に並べた書き込みを、並べた順に1つずつ行う。
// 本文（ボタン）は問いのコメントより先に書く（問いの通知から開いたときにボタンがあるように）。閉じるのは最後。
function writesOf(f, d, config) {
  const ops = [];
  const issue = {};
  if (d.open && !f.open) issue.stateInput = { value: "OPEN" };
  if (d.type !== f.type) issue.issueTypeId = d.type ? f.ids.types[d.type] : null;
  if (d.body !== norm(f.body)) issue.body = d.body;
  if (String(d.assignees) !== String(f.assignees)) issue.assigneeIds = d.assignees.map((login) => config.ids[login]);
  // 答えの無い問いのラベルは、決めた1つ（無ければ無し）に揃える。ほかのラベルはそのまま残す（ラベルは並びごと置き換えで書く）。
  const labels = [...f.labels.filter((n) => !isQuestionLabel(n)), ...(d.questionLabel ? [d.questionLabel] : [])];
  if (String([...labels].sort()) !== String([...f.labels].sort())) issue.labelIds = labels.map((n) => f.ids.labels[n]);
  const fields = [["status", d.status, f.status], ["run", d.run, f.run]].filter(([, want, now]) => (want ?? null) !== (now ?? null));
  if (fields.length) issue.issueFieldUpdates = fields.map(([key, value]) =>
    (value ? { fieldName: config.fields[key].name, operation: "SET", value } : { fieldName: config.fields[key].name, operation: "CLEAR" }));
  if (Object.keys(issue).length) ops.push(["updateIssue", "UpdateIssueInput", { id: f.id, ...issue }]);
  for (const body of [d.ask && askBody(d.ask, config, d.body, f.lastMerged), d.notice]) if (body) ops.push(["addComment", "AddCommentInput", { subjectId: f.id, body }]);
  for (const b of d.unblock) {
    ops.push(["removeBlockedBy", "RemoveBlockedByInput", { issueId: b.id, blockingIssueId: f.id }], ["addComment", "AddCommentInput", { subjectId: b.id,
      body: `#${f.number} の変更が master に入り、#${f.number} に残るのはユーザーの確かめだけなので、前提（blocked by #${f.number}）を外しました。` }]);
  }
  for (const b of d.reblock) {
    ops.push(["addBlockedBy", "AddBlockedByInput", { issueId: b.id, blockingIssueId: f.id }], ["addComment", "AddCommentInput", { subjectId: b.id,
      body: `#${f.number} に確かめのほかの残りができたので、外した前提（blocked by #${f.number}）を張り直しました。` }]);
  }
  if (d.closePr) ops.push(["closePullRequest", "ClosePullRequestInput", { pullRequestId: d.closePr }]);
  if (d.ready) ops.push(["markPullRequestReadyForReview", "MarkPullRequestReadyForReviewInput", { pullRequestId: f.pr.id }]);
  if (!d.open && f.open) ops.push(["closeIssue", "CloseIssueInput", { issueId: f.id, stateReason: d.closeAs }]);
  return ops;
}
// 1つのタスクの事実を読み、あるべき姿を決める（GitHub へは読むだけ）。change は、読んだ事実を決める前に変える関数。
async function judge(gh, config, number, runs, change) {
  let f = change(await readFacts(gh, config, number, runs));
  // 決め方が使う事実だけを、使うときに読んで決め直す（src/decide.js: Need）。読む口には change のあとの事実を渡す（下見が変えた本文で読む）。
  for (;;) {
    try {
      return { f, d: decide(f, config) };
    } catch (e) {
      if (!(e instanceof Need)) throw e;
      f = { ...f, [e.fact]: await f.later[e.fact](f) };
    }
  }
}
// 下見: 流れのスキルに同梱したスクリプトが書く前に、書いたあとの事実（change が今の事実から組む）ならゲートがどう決めるかを引く。
// 決め方はゲートと同じ judge で、書かない。返すのは、変えたあとの事実（facts）と決めた姿（decision。src/decide.js: decide）。
export async function preview(gh, config, number, change) {
  const { f, d } = await judge(gh, config, number, await recentRuns(gh, config), change);
  return { facts: f, decision: d };
}
// 1つのタスクを決め直して、今と違う所だけを書く。runs は出来事1件につき1回読んだ担当の実行の一覧（src/facts.js: recentRuns）。
// moved は、ユーザーがステータスの欄を変えた出来事で決め直すとき（戻したら知らせる）。recheck は、定時の決め直し（src/flow.js: handle）のとき。
export async function settle(gh, config, number, runs, { moved = false, recheck = false } = {}) {
  const { f, d } = await judge(gh, config, number, runs, (x) => ({ ...x, moved, recheck }));
  const ops = writesOf(f, d, config);
  if (ops.length) await gh.gql(...batch(ops));
  // 取り消しは、もう終わった・取り消し中の実行なら済んでいる（GitHub は 409 を返す）。
  await Promise.all(d.cancel.map((id) => gh.rest("POST", `/repos/${config.code}/actions/runs/${id}/cancel`).catch((e) => {
    if (!/: 409 /.test(e.message)) throw e;
  })));
  // 張り直した後の issue は、今の前提の一覧（near）に無いので足す。
  return { ...f, ...d, closedNow: f.open && !d.open, near: [...f.near, ...d.reblock.map((b) => b.number)] };
}

// 事実を変える出来事だけを、決まった置き場から受ける。ゲート自身の書き込みのこだまは受けない（ゲートが閉じた issue の先は、閉じたその場で決め直す。src/flow.js: handle）。
const ACTIONS = { issues: ["opened", "closed", "reopened", "typed", "untyped", "labeled", "unlabeled", "edited", "assigned", "unassigned", "field_added", "field_removed"],
  issue_comment: ["created"], pull_request: ["opened", "closed", "reopened", "synchronize", "converted_to_draft", "ready_for_review"],
  workflow_run: ["requested", "in_progress", "completed"],
  sub_issues: ["sub_issue_added", "sub_issue_removed"] }; // 親子1本につき親の側と子の側の2つが届くので、親の側だけを受ける
const REPO = { issues: "tasks", issue_comment: "tasks", pull_request: "code", workflow_run: "code", sub_issues: "tasks" };
const OWN = ["workflow_run"]; // ゲート自身の出来事でも受けるもの（起こした担当の実行）
export const ignored = (config, name, p) => !ACTIONS[name]?.includes(p.action) || (REPO[name] && p.repository.full_name !== config[REPO[name]])
  || (p.sender.login === config.gateBot && !OWN.includes(name));
// 作業ブランチは接頭辞のあとが番号だけの枝（開発機の作業ツリーが使う、番号のあとに名前の付いた枝は、どの issue の出来事でもない）。
const branch = (config, ref) => (ref?.startsWith(config.branchPrefix) && /^\d+$/.test(ref.slice(config.branchPrefix.length)) ? [Number(ref.slice(config.branchPrefix.length))] : []);

// master の検査が落ちたと数える結論（取り消しは後の push に押されたもので、落ちに数えない）。
const FAILED = ["failure", "timed_out", "startup_failure"];
// master の最新のコミットの検査（push の実行）が落ちたら、落ちた master を直す issue を1件だけ置き、その番号を返す（開いていれば使い回す）。
// マージしたタスクは落ちても検査で待つ（src/decide.js: rows）ので、落ちた master の持ち主はこの issue の担当になる。最新でないコミットの落ちは、
// 後の実行が通れば覆うので置かない。打ち直した実行（run_attempt が2以上）の落ちも置かない（落ちを見て打ち直した者が持ち主で、直す issue が
// あればそれが持つ）。
async function masterFailure(gh, config, w) {
  if (!FAILED.includes(w.conclusion) || w.event !== "push") return null;
  if ((await gh.rest("GET", `/repos/${config.code}/commits/${config.base}`)).sha !== w.head_sha) return null;
  const { title } = config.masterFailure;
  const { owner: o, name: n } = config.repos.tasks;
  const r = await gh.gql(`query($o:String!,$n:String!,$q:String!){repository(owner:$o,name:$n){id issueTypes(first:50){nodes{id name}}}
    search(query:$q,type:ISSUE,first:10){nodes{...on Issue{number title}}}}`, { o, n, q: `repo:${config.tasks} is:issue is:open in:title "${title}"` });
  const found = r.search.nodes.find((x) => x.title === title);
  if (found) return found.number;
  if (w.run_attempt > 1) return null;
  const body = `master の検査（${config.checks.workflow}）の最新の実行が落ちている。落ちたジョブを読んで直す。` +
    "変更と関係なく揺れて落ちた・外の要因で落ちたなら、打ち直して通す（本番への書き込み待ち等で担当に直せなければ、原因を持つ issue を前提に張る）。" +
    "この issue が開いている間の別の落ちでは、新しい issue は起きない。条件にチェックを付ける前に、あとから落ちて終わった master の実行を見て、原因が別なら一緒に直す。\n\n" +
    "<details><summary>不具合: 起きていること</summary>\n\n" +
    `- 落ちた実行: ${w.html_url}（${w.display_title}）\n` +
    "- master の検査が通るまで、マージしたタスクは本番に出たと読まれず、検査で待つ（tools/flow-gate/src/decide.js）。\n\n</details>\n\n" +
    "<details><summary>完了の条件</summary>\n\n- [ ] 落ちた原因が無くなり、落ちたジョブが、直しか打ち直しを含む master の実行で通っている（そのあとにマージされた版の検査は待たない）\n\n</details>\n";
  const made = await gh.gql("mutation($in:CreateIssueInput!){createIssue(input:$in){issue{number}}}", { in: { repositoryId: r.repository.id, title, body,
    issueTypeId: byName(r.repository.issueTypes)[config.bugType], issueFields: fieldValues(config, [["size", "S"], ["priority", "高"]]) } });
  return made.createIssue.issue.number;
}

// master の検査の実行 w より前の push の実行のうち、w の直前から続けて取り消された実行の件名の issue（後の push に押されて取り消された変更は、
// 含む後の実行 w の結論で本番に出たかが決まる。src/facts.js: deployOf）。
async function cancelledBefore(gh, config, w) {
  const before = (await masterRuns(gh, config)).filter((r) => Date.parse(r.created_at) < Date.parse(w.created_at)).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const end = before.findIndex((r) => r.conclusion !== "cancelled");
  return (end < 0 ? before : before.slice(0, end)).flatMap((r) => subjectTasks(r.display_title));
}

// 出来事が指す issue。around は、閉じた・開き直したので矢印1本でつながる開いた issue（後・親・子）も決め直すとき。
const ROUTES = {
  issues(gh, config, p) {
    // ユーザーが欄（ステータス等）を変えた。ゲートが事実へ戻したら知らせる。
    if (p.action === "field_added" || p.action === "field_removed") return { numbers: [p.issue.number], moved: p.sender.login === config.user };
    return { numbers: [p.issue.number], around: p.action === "closed" || p.action === "reopened" };
  },
  // 親子が張られた・外された。孫になる張り方（src/family.js: makesGrandchild）は、張られた直後に外して子に知らせる（作る前に止める口は GitHub に無い）。
  async sub_issues(gh, config, p) {
    const [parent, child] = [p.parent_issue, p.sub_issue];
    if (p.action === "sub_issue_added") {
      const { owner: o, name: r } = config.repos.tasks;
      const x = (await gh.gql(`query($o:String!,$r:String!,$p:Int!,$c:Int!){repository(owner:$o,name:$r){p:issue(number:$p){parent{number}}
        c:issue(number:$c){subIssues(first:1){nodes{number}}}}}`, { o, r, p: parent.number, c: child.number })).repository;
      if (makesGrandchild(x.p.parent, x.c.subIssues.nodes.length)) {
        await gh.gql(`mutation($p:ID!,$c:ID!,$b:String!){removeSubIssue(input:{issueId:$p,subIssueId:$c}){clientMutationId}
          addComment(input:{subjectId:$c,body:$b}){clientMutationId}}`,
        { p: parent.node_id, c: child.node_id, b: `#${parent.number} との親子の関係を外しました。${NO_GRANDCHILD}` });
      }
    }
    return { numbers: [parent.number, child.number] };
  },
  issue_comment: (gh, config, p) => ({ numbers: [p.issue.number] }),
  pull_request: (gh, config, p) => ({ numbers: branch(config, p.pull_request.head.ref) }),
  // 検査の実行の出来事（申し込み・始まり・終わり）。作業ブランチの実行はブランチの名前から、master の実行（マージのコミットの検査）は
  // 実行の名前（コミットの件名。src/facts.js: subjectTasks）から、issue の番号を読む。master の検査の実行は、その変更を待つ親も決め直すので、
  // 矢印1本の先へ広げる。master の検査の実行が終わったら、その実行が含む前のコミットのうち実行が取り消されたもの（cancelledBefore）と、
  // master の最新の検査が落ちたなら落ちを直す issue（masterFailure）も決め直す。
  async workflow_run(gh, config, p) {
    const w = p.workflow_run;
    if (w.head_branch !== config.base) return { numbers: branch(config, w.head_branch) };
    const checks = w.path.endsWith(`/${config.checks.workflow}`);
    const done = checks && p.action === "completed";
    const failure = done ? await masterFailure(gh, config, w) : null;
    const covered = done && w.event === "push" ? await cancelledBefore(gh, config, w) : [];
    return { numbers: [...new Set([...subjectTasks(w.display_title), ...covered, ...(failure ? [failure] : [])])], around: checks };
  },
};
export const route = (gh, config, name, p) => ROUTES[name](gh, config, p);
