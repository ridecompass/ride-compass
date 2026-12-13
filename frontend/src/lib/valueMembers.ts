import { mapDisplay } from "@/types/generated/mapDisplay";

/** 1つの区間が2つ以上の値（区分の組・タグに並んだ値）を持つときの、値の区切り。 */
const SEPARATOR = mapDisplay.valueSeparator;

/** 値`value`に並んだ値（区切りで分け、前後の空白と空の値を落とす）。 */
export function valueMembers(value: string): readonly string[] {
  return value
    .split(SEPARATOR)
    .map((member) => member.trim())
    .filter((member) => member !== "");
}

/** 地図のタイルの値`value`（式）が、並んだ値のどれかに`member`を持つかの式。 */
export function hasMemberExpression(value: unknown, member: string): unknown[] {
  return ["in", `${SEPARATOR}${member}${SEPARATOR}`, ["concat", SEPARATOR, value, SEPARATOR]];
}
