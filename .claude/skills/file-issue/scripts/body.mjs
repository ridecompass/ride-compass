// issue の本文を書き直す。--pull で今の本文（頭のゲートの印を除いたもの）をファイルへ出し、読んだ時の本文を <ファイル>.orig に取っておく。
// 直したファイルを渡すと、本文が読んだ時から変わっていれば（ゲートや担当が書いた）上書きせずに断り、行き先がどれにも当たらない項目・言葉が
// あれば断る（tools/flow-gate/src/body.js: misboundSteps）。書く前に、書いたあとの本文でゲートの決め方を下見し（tools/flow-gate/src/gate.js: preview）、
// 行き先の無い項目・言葉が残れば、ゲートが実装担当へ渡すことを書いてから書く（行き先は着手した実装担当が書いてよい）。頭のゲートの印は今のものを残す。
// 使い方: node .claude/skills/file-issue/scripts/body.mjs <issue の番号> --pull <ファイル>
//         node .claude/skills/file-issue/scripts/body.mjs <issue の番号> <ファイル>
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { bot, closesUnder, config, isNumber, lacks, preview, usage } from "../../../../tools/flow-gate/src/bot.js";
import { bodyFacts, misboundSteps, norm, splitBody } from "../../../../tools/flow-gate/src/body.js";

const USAGE = "node .claude/skills/file-issue/scripts/body.mjs <issue の番号> [--pull] <ファイル>";
// gh の -q は本文の後ろに改行を足して出すので、落としてから比べ・書き戻す。
const trim = (body) => norm(body).replace(/\n+$/, "");
const read = (gh, number) => trim(gh(["issue", "view", number, "-R", config.tasks, "--json", "body", "-q", ".body"]));
const rest = (body) => splitBody(body).rest;

async function write(gh, number, file) {
  const orig = `${file}.orig`;
  if (!existsSync(orig)) return { error: `${orig} が無い（先に --pull で本文を読み出してから直す）` };
  const before = trim(readFileSync(orig, "utf8"));
  // 頭のゲートの印（回答のボタン）はゲートが持つので、今のものを残す。
  const after = trim(before.slice(0, before.length - rest(before).length) + rest(readFileSync(file, "utf8")));
  if (after === before) return { error: "本文が読んだ時と同じなので書かない" };
  const misbound = misboundSteps(after, Number(number));
  if (misbound.length) return { error: `書かない: ${misbound.join("・")} の行き先が、完了の条件の文の頭・#<番号>・見送り（<理由>）のどれにも当たらない（行き先を直してから打ち直す）` };
  let now;
  const { facts: f, decision: d } = await preview(gh, number, (f) => {
    now = trim(f.body);
    return { ...f, ...bodyFacts(after, Number(number)) };
  });
  if (closesUnder(f, d)) return { error: `書かない: 書くとゲートが閉じるが、担当の実行が動いている（${closesUnder(f, d)}。終わってから打ち直す）` };
  if (now !== before) return { error: `#${number} の本文が読んだあとに変わったので、上書きしない（--pull で読み直して直し直す）` };
  // REST で書けば1回で済む（gh issue edit は issue を引く1回と書く1回を打つ）。
  gh(["api", `repos/${config.tasks}/issues/${number}`, "-X", "PATCH", "-F", "body=@-", "--silent"], after);
  if (read(gh, number) !== after) return { error: `#${number}: 書いたあとに読み直すと本文が違う（同じ時に書いたものに上書きされた。--pull で読み直す）` };
  rmSync(orig);
  const left = lacks(d);
  return { done: `#${number}: 本文を書き直した${left ? `（${left}ので、ゲートは実装担当へ渡す）` : ""}` };
}

async function main() {
  const args = process.argv.slice(2);
  const pull = args[1] === "--pull";
  const [number, file] = [args[0], args[pull ? 2 : 1]];
  if (!isNumber(number) || !file || args.length !== (pull ? 3 : 2)) usage(USAGE);
  const gh = bot();
  if (pull) {
    const body = read(gh, number);
    writeFileSync(`${file}.orig`, body);
    writeFileSync(file, rest(body));
    console.log(`#${number} の本文を ${file} に出した（直したら node .claude/skills/file-issue/scripts/body.mjs ${number} ${file}）`);
    return;
  }
  const { error, done } = await write(gh, number, file);
  if (error) {
    console.error(error);
    process.exit(1);
  }
  console.log(done);
}

await main();
