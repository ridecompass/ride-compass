// 完了の条件の行に印を付ける。条件は文の頭で指し、ゲートと同じ読み方で、残りの条件のうちちょうど1つに当たる行にだけ付ける
// （tools/flow-gate/src/body.js: checkByText。ユーザーが確かめる行は断る）。合わなければ書かずに理由を出して 1 で終わる。
// 書く前に、印を付けたあとの本文でゲートの決め方を下見し（tools/flow-gate/src/gate.js: preview）、行き先の無い項目・言葉が残って
// ゲートが確かめを問わず・閉じずに実装担当へ戻すなら断る。読んでから書くまでに本文が変わっていたら（ゲートや担当が書いた）、上書きせずに
// 打ち直させる。書いたあとに読み直し、印が残っていなければ（同じ時に書いたものに上書きされた）そう出して 1 で終わる。
// 使い方: node .claude/skills/task-work/scripts/check.mjs <issue の番号> <条件の文の頭> [<条件の文の頭> ...]
import { bot, closesUnder, config, isNumber, lacks, preview, usage } from "../../../../tools/flow-gate/src/bot.js";
import { bodyFacts, checkByText, misboundSteps, norm, remaining } from "../../../../tools/flow-gate/src/body.js";

// 印を付けて、書いたことか書かなかった理由を返す。
async function check(gh, number, heads) {
  // gh の -q は本文の後ろに改行を足して出すので、落としてから比べ・書き戻す（落とさないと印を付けるたびに末尾へ改行が積もる）。
  const trim = (body) => norm(body).replace(/\n+$/, "");
  const read = () => trim(gh(["issue", "view", number, "-R", config.tasks, "--json", "body", "-q", ".body"]));
  let before;
  let result;
  const { facts: f, decision: d } = await preview(gh, number, (f) => {
    before = trim(f.body);
    result = checkByText(before, heads);
    return result.body ? { ...f, ...bodyFacts(result.body, Number(number)) } : f;
  });
  // 当たらない行き先が残ると、条件が全部済んでもゲートが閉じずに実装担当へ戻すので、印を付ける前に直させる。
  const misbound = misboundSteps(before, Number(number));
  if (misbound.length) return { error: `印を付けない: ${misbound.join("・")} の行き先が、完了の条件の文の頭・#<番号>・見送り（<理由>）のどれにも当たらない（行き先を直してから打ち直す）` };
  if (result.problems) return { error: `印を付けない: ${result.problems.join("・")}` };
  if (closesUnder(f, d)) return { error: `印を付けない: 付けるとゲートが閉じるが、担当の実行が動いている（${closesUnder(f, d)}。終わってから打ち直す）` };
  if (lacks(d)) return { error: `印を付けない: ${lacks(d)}ので、印を付けるとゲートが確かめを問わず・閉じずに実装担当へ戻す（行き先を書いてから打ち直す）` };
  if (read() !== before) return { error: `#${number} の本文が読んだあとに変わったので、上書きしない（打ち直す）` };
  // REST で書けば1回で済む（gh issue edit は issue を引く1回と書く1回を打つ）。
  gh(["api", `repos/${config.tasks}/issues/${number}`, "-X", "PATCH", "-F", "body=@-", "--silent"], result.body);
  const left = remaining(read()).filter((c) => heads.some((h) => c.text.startsWith(h.trim())));
  if (left.length) return { error: `#${number}: 書いたあとに読み直すと ${left.map((c) => `「${c.text.slice(0, 20)}」`).join("・")} に印が無い（同じ時に書いたものに上書きされた。打ち直す）` };
  return { done: `#${number}: ${heads.length}行に印を付けた` };
}

async function main() {
  const [number, ...heads] = process.argv.slice(2);
  if (!isNumber(number) || !heads.length) usage("node .claude/skills/task-work/scripts/check.mjs <issue の番号> <条件の文の頭> [<条件の文の頭> ...]");
  const { error, done } = await check(bot(), number, heads);
  if (error) {
    console.error(error);
    process.exit(1);
  }
  console.log(done);
}

await main();
