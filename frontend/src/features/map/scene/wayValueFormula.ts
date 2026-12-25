/** backend が配る中立の式の木（費用の軸の一覧の `map_lens.formula`）を、MapLibre の式へ置き換える。**木を地図の式へ
 * 置き換えるのはここだけ**で、木の中身（どの材料をどう組むか）は持たない——節の種類ごとに置き換え方を1つずつ持つ。
 *
 * 値の約束は backend の `domain/way_value_formula.py` に従う: 値の無いことは NaN で、算術は NaN を伝え、比べは NaN を偽とし、
 * 真偽として読むときは NaN でも0でもない値を真とする。剰余は割られる数の符号に従う（JavaScript の `%` と同じ）。
 *
 * 節が引数を読む回数（場合分けのどの枝で読むものも数える）は、入れ子の深さだけ掛け合わさって式の大きさになり、大きすぎる式は
 * 地図の描画の裏の処理へ運ぶ間に画面を止めるので、どの節も引数を読む回数を少なく保つ。
 */
import type { components } from "@/types/generated/api";

export type WayValueFormula = components["schemas"]["WayValueFormula"];
type FormulaNode = WayValueFormula["value"];
type FormulaOp = FormulaNode["op"];
/** 種類 `Op` の節の型。1つの型が種類をいくつも持つ節（単項・二項）があるので、種類が重なる型を選ぶ。 */
type NodeOf<Op extends FormulaOp> = FormulaNode extends infer Node
  ? Node extends { readonly op: infer NodeOp }
    ? [Extract<NodeOp, Op>] extends [never]
      ? never
      : Node
    : never
  : never;
type ConditionName = NodeOf<"condition">["name"];

/** 式の木が読む走る条件の値。名前は木の `condition` の名前で、値の無い条件は鍵ごと無い。 */
export type WayConditions = Readonly<Record<string, number>>;

/** 値の無いこと。MapLibre の式に NaN の字句は無いので、0/0 で作る。 */
const NAN = ["/", 0, 0];

/** 置き換えた節。比べ・論理の節は真偽の式のまま持ち、数として読まれるときだけ 1/0 にする（真偽として読む側で
 * 1/0 を真偽へ戻す式を重ねない）。 */
type Converted =
  { readonly kind: "number"; readonly expr: unknown } | { readonly kind: "flag"; readonly expr: unknown };

/** 置き換えの途中の状態。 */
class Conversion {
  constructor(readonly conditions: WayConditions) {}

  number(node: FormulaNode): unknown {
    const converted = this.convert(node);
    return converted.kind === "number" ? converted.expr : ["case", converted.expr, 1, 0];
  }

  truth(node: FormulaNode): unknown {
    const converted = this.convert(node);
    // `to-boolean` は NaN と0を偽にする。
    return converted.kind === "flag" ? converted.expr : ["to-boolean", converted.expr];
  }

  private convert(node: FormulaNode): Converted {
    return (CONVERTERS[node.op] as (node: FormulaNode, conversion: Conversion) => Converted)(node, this);
  }
}

/** 値（数の式）が無いときに真になる式。NaN だけが `>=` を偽にするので、値を1回だけ読む（無限大は値に数える）。 */
export function missingExpression(value: unknown): unknown {
  return ["!", [">=", ["abs", value], 0]];
}

const numberOf = (expr: unknown): Converted => ({ kind: "number", expr });
const flagOf = (expr: unknown): Converted => ({ kind: "flag", expr });

function unary(operator: string) {
  return (node: NodeOf<"abs" | "sin" | "cos">, c: Conversion) => numberOf([operator, c.number(node.arg)]);
}

function arithmetic(operator: string) {
  return (node: NodeOf<"add" | "sub" | "mul" | "mod">, c: Conversion) =>
    numberOf([operator, c.number(node.left), c.number(node.right)]);
}

function comparison(operator: string) {
  return (node: NodeOf<"lt" | "le" | "ge">, c: Conversion) =>
    flagOf([operator, c.number(node.left), c.number(node.right)]);
}

/** 節の種類ごとの置き換え。種類が増えると、ここに無い種類として型検査が落ちる。 */
const CONVERTERS: { readonly [Op in FormulaOp]: (node: NodeOf<Op>, conversion: Conversion) => Converted } = {
  const: (node) => numberOf(node.value),
  feature: (node) => numberOf(["number", ["get", node.name], NAN]),
  condition: (node, c) => numberOf(c.conditions[node.name] ?? NAN),
  abs: unary("abs"),
  sin: unary("sin"),
  cos: unary("cos"),
  not: (node, c) => flagOf(["!", c.truth(node.arg)]),
  is_missing: (node, c) => flagOf(missingExpression(c.number(node.arg))),
  add: arithmetic("+"),
  sub: arithmetic("-"),
  mul: arithmetic("*"),
  mod: arithmetic("%"),
  lt: comparison("<"),
  le: comparison("<="),
  ge: comparison(">="),
  and: (node, c) => flagOf(["all", c.truth(node.left), c.truth(node.right)]),
  case: (node, c) => numberOf(["case", c.truth(node.when), c.number(node.then), c.number(node.otherwise)]),
};

/** 木を、地図の道1本について、道の材料（地物のプロパティ）から評価する数の式（値の無い道は NaN）へ置き換える。走る条件は
 * `conditions` の値を式へ埋め込む（条件が変わると式が変わる）。 */
export function wayValueExpression(formula: WayValueFormula, conditions: WayConditions): unknown {
  return new Conversion(conditions).number(formula.value);
}

/** 木が読む走る条件の名前（重ねずに、木で先に出た順）。条件の値が変わると、道の値も変わる。 */
export function formulaConditions(formula: WayValueFormula): ConditionName[] {
  const names = new Set<ConditionName>();
  // 節の子の欄は種類ごとに違うので、欄の名前を持たずに全部の値をたどる。
  const visit = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    const node = value as Partial<NodeOf<"condition">>;
    if (node.op === "condition" && node.name !== undefined) names.add(node.name);
    Object.values(value).forEach(visit);
  };
  visit(formula);
  return [...names];
}
