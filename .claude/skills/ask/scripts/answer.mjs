// チャットで決めたことを、今の問いへの答えの形で記録する。組み立てと照らしは回答フォームと同じ（tools/flow-gate/src/questions.js:
// answerProblem・answerBody）。合わなければ書かずに理由を出して 1 で終わる。書く前に、答えたあとの事実でゲートの決め方を下見し
// （tools/flow-gate/src/gate.js: preview）、行き先の無い項目・言葉が残ってゲートが確かめを問わず・閉じずに実装担当へ戻すなら断る。
// 使い方: node .claude/skills/ask/scripts/answer.mjs <issue の番号> --next <続ける|保留|見送り> [--plan <選んだ案>] [--yes <行>]... [--no <行>]... [--text <書いた文のファイル>]
//   --next は回答フォームの「この issue を」。--yes は確かめること・済ませることのうちユーザーが YES と答えた行（行ごとに1つ。済ませることのほかの行は NO）。
//   確かめることを続けるときは、どの行も --yes か --no で名指す（答えていない行を NO と書かない）。--yes・--no・--plan は、行と案を文の頭で指す（ちょうど1つに当たる頭だけを受ける）。
//   確かめることの値は、答えと同じ1回の要求で本文の約束へ書く（回答フォームと同じ。tools/flow-gate/src/questions.js: withValues）。書いた文のファイルには、ユーザーの言葉の引用を「- 「…」」で始まる行に書く（続けるときに NO の行があれば要る。ゲートはこの引用だけを本文の「ユーザーの言葉」に足す。
//   tools/flow-gate/src/questions.js: quotesOf）。
import { readFileSync } from "node:fs";
import { bot, closesUnder, comment, config, graphqlData, isNumber, lacks, preview, usage } from "../../../../tools/flow-gate/src/bot.js";
import { norm } from "../../../../tools/flow-gate/src/body.js";
import { bodyFacts } from "../../../../tools/flow-gate/src/body.js";
import { answerBody, answerProblem, askerOf, byHeads, isQuestion, latestQuestion, withValues } from "../../../../tools/flow-gate/src/questions.js";

// 本文と、コメントと書いた者を新しい方から1ページ読む。今の問いは末尾にあるので、読んだ中に問いが無いときだけ前のページを足す。
const READ = "query($owner:String!,$name:String!,$number:Int!,$before:String){repository(owner:$owner,name:$name){issue(number:$number){id body " +
  "comments(last:100,before:$before){pageInfo{hasPreviousPage startCursor} nodes{body author{login}}}}}}";
function read(gh, number) {
  const { owner, name } = config.repos.tasks;
  const issue = (before) => graphqlData(gh, READ, { owner, name, number: Number(number), before }).repository.issue;
  const first = issue(null);
  let { nodes, pageInfo } = first.comments;
  while (!nodes.some((c) => isQuestion(c.body)) && pageInfo.hasPreviousPage) {
    const earlier = issue(pageInfo.startCursor).comments;
    nodes = [...earlier.nodes, ...nodes];
    pageInfo = earlier.pageInfo;
  }
  return { id: first.id, body: first.body, nodes };
}

const USAGE = "node .claude/skills/ask/scripts/answer.mjs <issue の番号> --next <続ける|保留|見送り> [--plan <選んだ案>] [--yes <行>]... [--no <行>]... [--text <書いた文のファイル>]";

async function main() {
  const [number, ...rest] = process.argv.slice(2);
  const opts = { yes: [], no: [] };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--next" && rest[i + 1] !== undefined) opts.next = rest[++i];
    else if (rest[i] === "--plan" && rest[i + 1] !== undefined) opts.plan = rest[++i];
    else if (rest[i] === "--yes" && rest[i + 1] !== undefined) opts.yes.push(rest[++i]);
    else if (rest[i] === "--no" && rest[i + 1] !== undefined) opts.no.push(rest[++i]);
    else if (rest[i] === "--text" && rest[i + 1] !== undefined) opts.text = norm(readFileSync(rest[++i], "utf8")).trim();
    else opts.bad = rest[i];
  }
  if (!isNumber(number) || opts.bad) usage(USAGE);
  const gh = bot();
  // ゲートと同じ読み方（読めない問いは、回答内容を無いものとして読む）。
  const { id, body, nodes } = read(gh, number);
  const asked = nodes.findLast((c) => isQuestion(c.body));
  const asker = asked && askerOf(config, asked.author?.login);
  const q = latestQuestion(nodes.map((c) => c.body), config.questionForms, asker);
  if (!q || q.answer) {
    console.error(`#${number} に、答えていない問いがありません`);
    process.exit(1);
  }
  // 確かめることを続けるときだけ、行ごとに YES か NO かを名指させる（済ませることは YES でない行を NO と読む）。
  if (q.header !== "### 確かめること" && !opts.no.length) opts.no = null;
  const problem = answerProblem(q, Object.assign(opts, byHeads(q, opts)));
  if (problem) {
    console.error(`答えを書かない: ${problem}`);
    process.exit(1);
  }
  const after = withValues(body, q, opts.yes);
  // 答えは Claude が書くので、ゲートは読んだものとして当てる（src/facts.js: readFacts の answerRead）。
  const answered = latestQuestion([...nodes.map((c) => c.body), answerBody(q, opts)], config.questionForms, asker);
  const { facts: f, decision: d } = await preview(gh, number, (f) => ({ ...f, ...bodyFacts(after, Number(number)), question: answered, answerRead: true }));
  if (closesUnder(f, d)) {
    console.error(`答えを書かない: 答えるとゲートが閉じるが、担当の実行が動いている（${closesUnder(f, d)}。終わってから打ち直す）`);
    process.exit(1);
  }
  if (lacks(d)) {
    console.error(`答えを書かない: ${lacks(d)}ので、答えるとゲートが確かめを問わず・閉じずに実装担当へ戻す（行き先を書いてから打ち直す）`);
    process.exit(1);
  }
  if (after === body) comment(gh, number, answerBody(q, opts));
  else graphqlData(gh, "mutation($i:ID!,$b:String!,$e:String!){c:addComment(input:{subjectId:$i,body:$b}){clientMutationId} e:updateIssue(input:{id:$i,body:$e}){clientMutationId}}",
    { i: id, b: answerBody(q, opts), e: after });
  console.log(`#${number}: 「${q.text}」への答えを書いた`);
}

await main();
