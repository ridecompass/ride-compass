// issue を止める: ステータスを保留にするだけ。保留を見たゲートが、その issue の担当の実行を取り消し、以後は振り出さない
// （tools/flow-gate/src/decide.js の保留の扱い）。保留を解くのはユーザーの決定だけで、チャットでもらった決定を記録した者が
// `--release` で保留から出す: ユーザーの言葉を書き、今の問いの最新の答えが保留なら続けるの答えを足し（ゲートは最新の答えを当てるので、前の答えの保留へ戻さない）、
// ステータスを待機にする（ゲートが事実から決め直す）。3つを1回の要求で書く。
// 使い方: node .claude/skills/dev-session/scripts/stop.mjs <issue の番号> [--release <ユーザーの言葉の引用を含む文のファイル>]
import { readFileSync } from "node:fs";
import { bot, config, graphqlData, isNumber, usage } from "../../../../tools/flow-gate/src/bot.js";
import { norm } from "../../../../tools/flow-gate/src/body.js";
import { batch } from "../../../../tools/flow-gate/src/github.js";
import { answerBody, askerOf, isQuestion, latestQuestion } from "../../../../tools/flow-gate/src/questions.js";

const USAGE = "node .claude/skills/dev-session/scripts/stop.mjs <issue の番号> [--release <ユーザーの言葉の引用を含む文のファイル>]";
const [number, flag, file, ...extra] = process.argv.slice(2);
const release = flag === "--release";
if (!isNumber(number) || extra.length || (flag !== undefined && !release) || (release && !file)) usage(USAGE);
const words = release ? norm(readFileSync(file, "utf8")).trim() : "";
if (release && !words) usage(USAGE);
const gh = bot();
const [owner, name] = config.tasks.split("/");
// 今の問いは最近のコメントにある（ゲートも最近のコメントで読む。src/facts.js: readFacts）。
const { repository: { issue } } = graphqlData(gh, "query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){issue(number:$n){id comments(last:100){nodes{body author{login}}}}}}",
  { o: owner, r: name, n: Number(number) });
const nodes = issue.comments.nodes;
const asked = nodes.findLast((c) => isQuestion(c.body));
const q = asked && latestQuestion(nodes.map((c) => c.body), config.questionForms, askerOf(config, asked.author?.login));
// 言葉は答えの欄に入れず別のコメントにする（確かめの問いへ続けると答えた文は、ゲートが直したい所として本文へ足す。src/facts.js: readFacts の fix）。
// 答えの無い問いには答えない（ユーザーが答えていない問いを、保留を解く言葉で答えたことにしない）。
const resumed = q?.answer?.decision === "保留";
const comments = release ? [words, ...(resumed ? [answerBody(q, { next: "続ける" })] : [])] : [];
// ステータスはゲートが書くのと同じ形（tools/flow-gate/src/gate.js の issueFieldUpdates）。GitHub は並べた順に書く。
graphqlData(gh, ...batch([...comments.map((body) => ["addComment", "AddCommentInput", { subjectId: issue.id, body }]),
  ["updateIssue", "UpdateIssueInput", { id: issue.id, issueFieldUpdates: [{ fieldName: config.fields.status.name, operation: "SET", value: release ? "待機" : "保留" }] }]]));
console.log(release ? `#${number}: 言葉を書き${resumed ? "、続けるの答えを足し" : ""}、保留から出した（ゲートが事実から決め直す）` : `#${number}: 保留にした（担当の実行はゲートが取り消す）`);
