// 辞書（messages/ja.json）の鍵のうち、製品のコードのどこからも引かれないものを列挙し、1件でもあれば落ちる（next-intl の公式の文書が
// 「Linting messages」に挙げる `orphan-message` と同じ性質を、型から数える）。
//
//   node scripts/unused-messages.mjs
//
// 読み手は src の .ts・.tsx のうち、テスト（*.test.ts(x)）・テストの足場を除いたものの中の、訳し手（`useTranslations`・`getTranslations`・
// `createTranslator` が返す関数と、その `rich`・`markup`・`raw`・`has`）の呼び出し。引いた鍵は、第1引数の型（字句の型の合併。
// テンプレートで組んだ鍵も型検査器が合併に開く）を訳し手の名前空間の下に置いて決める。鍵が字句の型に開けない呼び出し
// （`string` に広がった鍵）は、どの鍵を読むかが決まらないので、それも落ちる理由として出す。名前空間（下に鍵を持つ鍵）を引いた
// 呼び出しは、その下の鍵を全部読んだとみなす。
// 公式が挙げる `orphan-message` の道具（@eloqnt/cli）はベータで、別名の訳し手とテンプレートの鍵の扱いを文書に持たないので、型検査器で自前に数える。
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const frontendRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.dirname(frontendRoot);
const population = JSON.parse(readFileSync(path.join(repoRoot, "scripts", "repo_population.json"), "utf-8"));
const messages = JSON.parse(readFileSync(path.join(frontendRoot, "messages", "ja.json"), "utf-8"));

const leaves = [];
const collect = (node, prefix) => {
  for (const [key, value] of Object.entries(node)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === "object") collect(value, full);
    else leaves.push(full);
  }
};
collect(messages, "");

const excluded = population.scaffold.map((dir) => path.resolve(repoRoot, dir) + path.sep);
const tsconfig = ts.parseJsonConfigFileContent(
  ts.readConfigFile(path.join(frontendRoot, "tsconfig.json"), ts.sys.readFile).config,
  ts.sys,
  frontendRoot,
);
const srcRoot = path.join(frontendRoot, "src") + path.sep;
const sources = tsconfig.fileNames
  .map((file) => path.resolve(file))
  .filter(
    (file) =>
      file.startsWith(srcRoot) &&
      /\.tsx?$/.test(file) &&
      !/\.test\.tsx?$/.test(file) &&
      !excluded.some((dir) => file.startsWith(dir)),
  );
const program = ts.createProgram(sources, { ...tsconfig.options, incremental: false, noEmit: true });
const checker = program.getTypeChecker();

/** 訳し手なら名前空間（根なら ""）、そうでなければ null。訳し手の型は next-intl（use-intl）の `Translator<辞書, 名前空間>`。 */
function translatorNamespace(type) {
  if (type.aliasSymbol?.name !== "Translator") return null;
  const declared = type.aliasSymbol.declarations?.[0]?.getSourceFile().fileName ?? "";
  if (!/[\\/]node_modules[\\/](use-intl|next-intl)[\\/]/.test(declared)) return null;
  const namespace = type.aliasTypeArguments?.[1];
  if (!namespace || namespace.flags & ts.TypeFlags.Never) return "";
  return namespace.isStringLiteral() ? namespace.value : null;
}

const read = new Set();
const unresolved = [];
for (const file of sources) {
  const source = program.getSourceFile(file);
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.expression : node.expression;
      const namespace = translatorNamespace(checker.getTypeAtLocation(callee));
      if (namespace !== null) {
        const argument = checker.getTypeAtLocation(node.arguments[0]);
        const keys = (argument.isUnion() ? argument.types : [argument]).map((type) =>
          type.isStringLiteral() ? type.value : null,
        );
        if (keys.includes(null)) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          unresolved.push(
            `${path.relative(frontendRoot, file).replaceAll("\\", "/")}:${line + 1}\t${node.getText(source).slice(0, 80)}`,
          );
        } else for (const key of keys) read.add(namespace ? `${namespace}.${key}` : key);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

const unused = leaves.filter((leaf) => ![...read].some((key) => leaf === key || leaf.startsWith(`${key}.`)));
if (unused.length > 0) {
  console.log(`読み手の無い辞書の鍵 (${unused.length}) — messages/ja.json から消すか、読む所を直す`);
  for (const leaf of unused) console.log(`  ${leaf}`);
}
if (unresolved.length > 0) {
  console.log(`鍵が字句の型に開けない呼び出し (${unresolved.length}) — 引く鍵の型を辞書の鍵の合併にする`);
  for (const line of unresolved) console.log(`  ${line}`);
}
if (unused.length + unresolved.length > 0) process.exit(1);
