// 撮影（scripts/capture.mjs）が開く版の取り出しと、作業ツリーのビルドを使い回してよいかの見分け。

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { fail, frontendRoot, run } from "./shell.mjs";

/** <git の版> の frontend を一時の置き場へ取り出して依存を入れ、そのディレクトリと版の commit を返す。置き場はプロセスの終わりに消す。 */
export function checkoutRef(ref) {
  let commit;
  try {
    commit = execFileSync("git", ["rev-parse", "--verify", `${ref}^{commit}`], {
      cwd: frontendRoot,
      encoding: "utf-8",
    }).trim();
  } catch {
    fail(`--app の版が無い: ${ref}（git fetch origin の後に打ち直す）`);
  }
  // 置き場は実行ごとに別に作り、撮り終えたら（途中で止まっても）消す: 版1つで 1GB 近くあり、残すと開発機の空きを食い尽くす。
  // 実行ごとに分けるのは、同じ版を並行して撮るほかの実行の置き場を消さないため。
  const root = mkdtempSync(path.join(os.tmpdir(), `ridecompass-capture-${commit.slice(0, 12)}-`));
  process.on("exit", () => {
    // 投げると、後に登録したほかの後始末（起こした backend を止める等）が走らない。
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    } catch (error) {
      console.error(`[capture] 版の置き場を消せない（手で消す）: ${root}: ${error.message}`);
    }
  });
  // 既定では、シグナル（Ctrl+C・kill・端末を閉じる）で止まると exit の後始末が走らない。
  // SIGBREAK は Windows にしか無い。
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"].filter((name) => name in os.constants.signals))
    process.once(signal, () => process.exit(128 + os.constants.signals[signal]));
  const dir = path.join(root, "frontend");
  mkdirSync(dir);
  // git archive はサブディレクトリから打つとその下へ絞るので、リポジトリの根から打つ。
  const archive = spawnSync("git", ["archive", `${commit}:frontend`], {
    cwd: path.dirname(frontendRoot),
    maxBuffer: 1 << 30,
  });
  if (archive.status !== 0) fail(`${ref} の frontend を取り出せない: ${archive.stderr}`);
  // 展開の先は引数でなく作業ディレクトリで渡す: Git Bash の GNU tar は `C:` を含むパスを別のマシンの名前と読んで開けない。
  const extract = spawnSync("tar", ["-x", "-f", "-"], { cwd: dir, input: archive.stdout });
  if (extract.status !== 0) fail(`${ref} の frontend を展開できない: ${extract.stderr}`);
  console.log(`[capture] ${ref}（${commit.slice(0, 12)}）の依存を入れる: ${dir}`);
  if (run("npm", ["ci", "--prefer-offline", "--no-audit", "--no-fund"], { cwd: dir }) !== 0) fail("依存を入れられない");
  return { dir, commit, source: commit };
}

/**
 * 作業ツリーの frontend の中身の指紋。git が無視しないファイル（コミットしていない変更・まだ足していないファイルも）の
 * パスと中身から作り、ビルドを使い回してよいかを見分ける。
 */
export function worktreeFingerprint() {
  const hash = createHash("sha256");
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: frontendRoot,
    encoding: "utf-8",
  });
  for (const file of [...new Set(files.split("\0").filter(Boolean))].sort()) {
    const full = path.join(frontendRoot, file);
    hash.update(`${file}\0`);
    // 消したがまだコミットしていないファイルは、git が一覧に出すが中身が無い。
    hash.update(existsSync(full) ? readFileSync(full) : "(消した)");
    hash.update("\0");
  }
  return hash.digest("hex");
}
