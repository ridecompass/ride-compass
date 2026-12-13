// @vitest-environment node
// 道をクリックしたときに出す「この道の事実」の組み立て（純関数）。
import { describe, expect, it } from "vitest";
import materialCatalog from "@/types/generated/material-catalog.json";

import { roadDisplayName, roadFactRows, roadTagRows } from "./roadFacts";

/** 項目名は材料カタログの名前（テストでも書き写さない）。 */
const materialOf = (materialId: string) => materialCatalog.find((m) => m.material_id === materialId)!;
const labelOf = (materialId: string) => materialOf(materialId).name;
/** 材料の値のうち、呼び名を持つ最初の1つ（値も呼び名も書き写さない）。 */
const labeledValueOf = (materialId: string): [string, string] =>
  Object.entries(materialOf(materialId).value_labels ?? {}).find(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  )!;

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
    // 橋・トンネルの no は「橋・トンネルではない」と明記した値で、当てはまらない事実。
    const labels = roadFactRows({ oneway: true, bridge: "no", tunnel: "no" }).map((row) => row.label);
    expect(labels).toEqual([labelOf("surface"), labelOf("oneway")]);
  });

  it("値は呼び名で出し、対訳の無い値は生値のまま出す", () => {
    const [value, label] = labeledValueOf("tracktype");
    const rows = roadFactRows({ tracktype: value, smoothness: "未知の値" });
    expect(rows.find((row) => row.label === labelOf("tracktype"))?.value).toBe(label);
    expect(rows.find((row) => row.label === labelOf("smoothness"))?.value).toBe("未知の値");
  });

  it("タグに並べた値（`;`）は値ごとの呼び名を並べる", () => {
    const [first, second] = Object.entries(materialOf("surface").value_labels ?? {});
    expect(roadFactRows({ surface: `${first![0]}; ${second![0]}` })[0]?.value).toBe(`${first![1]}・${second![1]}`);
  });
});

describe("roadTagRows", () => {
  it("側ごとのタグ（キーに`:`を含む）も材料の名前と対訳で読む", () => {
    const [value, label] = labeledValueOf("sidewalk_left");
    expect(roadTagRows({ "sidewalk:left": value })).toEqual({
      rows: [{ label: labelOf("sidewalk_left"), value: label }],
      raw: [],
    });
  });
});
