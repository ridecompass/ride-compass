// 開発機の対話のセッションがタスクを持つ: ラベル「開発機で作業中」（flow.config.json: devLabel）を付ける。付いている間、ゲートは担当へ振り出さない。
// 先に付けてから担当の実行（flow.config.json: workflow）を読み、その issue の実行が動いていれば、ラベルを外して断る（読んでから付けると、
// その間に振り出された実行を見落とす）。触り終えたら --release で外す。外す前に、外したあとの事実でゲートの決め方を下見し（src/gate.js: preview）、
// 行き先の無い項目・言葉か、見る所と要点が無いか埋めていない確かめる条件が残れば（ゲートが確かめを問わず・閉じずに実装担当へ戻す）、外さずに断る。
// ただし作る前のタスク（対話作業でなく、Pull Request が開いてもマージされてもいない）の見る所と要点は、作った担当が Pull Request を出すときに
// 埋めるので断らない。
// 外したら、ゲートが決めるステータスを出す（前提が開いていて待機になる等を、その場で見せる）。
// 使い方: node .claude/skills/dev-session/scripts/hold.mjs <issue の番号> [--release]
import { execFileSync } from "node:child_process";
import { bot, config, graphqlData, isNumber, lacks, preview, usage } from "../../../../tools/flow-gate/src/bot.js";
import { runOf } from "../../../../tools/flow-gate/src/facts.js";

const USAGE = "node .claude/skills/dev-session/scripts/hold.mjs <issue の番号> [--release]";
const [number, flag] = process.argv.slice(2);
if (!isNumber(number) || (flag !== undefined && flag !== "--release")) usage(USAGE);
const gh = bot();
const label = (op, issue, id) => graphqlData(gh, `mutation($i:ID!,$l:[ID!]!){${op}(input:{labelableId:$i,labelIds:$l}){clientMutationId}}`, { i: issue, l: [id] });
if (flag === "--release") {
  const { facts: f, decision: d } = await preview(gh, number, (x) => ({ ...x, dev: false, labels: x.labels.filter((l) => l !== config.devLabel) }));
  const why = lacks(d, f.dialog || f.pr || f.merged);
  if (why) {
    console.error(`#${number}: ${why}ので、外すとゲートが確かめを問わず・閉じずに実装担当へ戻す。本文を直してから打ち直す`);
    process.exit(1);
  }
  label("removeLabelsFromLabelable", f.id, f.ids.labels[config.devLabel]);
  console.log(`#${number}: ラベル「${config.devLabel}」を外した（ゲートはステータスを「${d.status}」に決める）`);
  process.exit(0);
}
const [owner, name] = config.tasks.split("/");
const { repository: r } = graphqlData(gh, "query($o:String!,$r:String!,$n:Int!,$l:String!){repository(owner:$o,name:$r){issue(number:$n){id} label(name:$l){id}}}",
  { o: owner, r: name, n: Number(number), l: config.devLabel });
label("addLabelsToLabelable", r.issue.id, r.label.id);
// 担当の実行はコードのリポジトリにあり、置き場の名義では読めないので、gh の既定の名義で読む（打つ側が GH_TOKEN を付けていても外す）。
const { GH_TOKEN: _, ...env } = process.env;
const runs = JSON.parse(execFileSync("gh", ["run", "list", "-R", config.code, "-w", config.workflow, "--limit", "100", "--json", "displayTitle,status,url"],
  { encoding: "utf8", env }));
const live = runs.filter((x) => x.status !== "completed" && runOf(x.displayTitle)?.number === Number(number));
if (live.length) {
  label("removeLabelsFromLabelable", r.issue.id, r.label.id);
  console.error(`#${number}: 担当の実行が動いているので持たない（${live.map((x) => `${x.status} ${x.url}`).join("・")}）。終わってから打ち直す`);
  process.exit(1);
}
console.log(`#${number}: ラベル「${config.devLabel}」を付けた（担当へ振り出されない）`);
