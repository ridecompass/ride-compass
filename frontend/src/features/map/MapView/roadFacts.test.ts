// @vitest-environment node
// 道をクリックしたときに出す「この道の事実」の組み立て（純関数）。
import { describe, expect, it } from "vitest";
import materialCatalog from "@/types/generated/material-catalog.json";
import regionExpectations from "@/types/generated/region-expectations.json";

import { featureKeyRange, featureKeysOverlap, roadDisplayName, roadFactRows } from "./roadFacts";

/** 項目名は材料カタログの名前（テストでも書き写さない）。 */
const materialOf = (materialId: string) => materialCatalog.find((m) => m.material_id === materialId)!;
const labelOf = (materialId: string) => materialOf(materialId).name;
/** 材料の値のうち、呼び名を持つ最初の1つ（値も呼び名も書き写さない）。 */
const labeledValueOf = (materialId: string): [string, string] =>
  Object.entries(materialOf(materialId).value_labels ?? {}).find(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  )!;

describe("featureKeyRange", () => {
  // 鍵の読み戻しの答えは backend が出す表（生成物`region-expectations.json`の`parse_feature_key`）が持つ。
  it("backend と同じ道と区間の範囲に読み戻す", () => {
    const rows = regionExpectations.parse_feature_key;
    expect(rows.length).toBeGreaterThan(0);
    for (const { key, parsed } of rows) {
      expect(featureKeyRange(key), key).toEqual(
        parsed === null ? null : { way: parsed[0], first: parsed[1], last: parsed[2] },
      );
    }
  });
});

describe("featureKeysOverlap", () => {
  // 押した線の鍵と路面タイルの地物の鍵は、それぞれ別の値が同じ続いた区間をつなぐので、範囲が一致するとは限らない。重なれば同じ
  // 区間の層の値を読める。
  it.each([
    ["12-3", "12-0-5", true],
    ["12-2-4", "12-4-9", true],
    ["12-2-4", "12-5-9", false],
    ["12-3", "123-3", false],
    ["12", "12-0", false],
  ])("押した線%sとタイルの地物%sが同じ道の重なる区間か: %s", (pressed, baked, expected) => {
    expect(featureKeysOverlap(pressed, baked)).toBe(expected);
  });
});

describe("roadDisplayName", () => {
  it("nameとrefの両方があれば1つへ畳む", () => {
    expect(roadDisplayName({ name: "明治通り", ref: "R305" })).toBe("明治通り[R305]");
  });
});

describe("roadFactRows", () => {
  it("路面の種類は常に出す（不明も含めて、その道の性質として読めるようにする）", () => {
    const [value, label] = labeledValueOf("surface");
    expect(roadFactRows({ surface: value })).toEqual([{ label: labelOf("surface"), value: label }]);
    expect(roadFactRows({})).toEqual([{ label: labelOf("surface"), value: "不明" }]);
  });

  it("該当しない項目は行ごと出さない（「なし」が並ぶと該当する項目が埋もれる）", () => {
    const labels = roadFactRows({ tunnel: true }).map((row) => row.label);
    expect(labels).toEqual([labelOf("surface"), labelOf("has_tunnel")]);
  });

  it("値は呼び名で出し、対訳の無い値は生値のまま出す", () => {
    const [value, label] = labeledValueOf("tracktype");
    const rows = roadFactRows({ tracktype: value, smoothness: "未知の値" });
    expect(rows.find((row) => row.label === labelOf("tracktype"))?.value).toBe(label);
    expect(rows.find((row) => row.label === labelOf("smoothness"))?.value).toBe("未知の値");
  });
});
