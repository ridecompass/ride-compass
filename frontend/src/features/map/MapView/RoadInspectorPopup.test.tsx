/**
 * `RoadInspectorPopup.tsx`——上の帯（線の見本・名前・要約）と、開いたら道の事実と OSM のタグを取りに行き、事実は渡された描き方で、
 * タグは OSM の表記のまま出すこと。
 *
 * ここで見ないもの:
 * - 道の事実のタブ（標高・道路）の中身 → ページが区間の小窓と同じ部品で描く。押した道で負荷のタブが出ないことは
 *   `app/page.popups.test.tsx`が見る
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse } from "msw";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { PopupHeader } from "@/components/MapPopup/MapPopupParts";
import { onBackend } from "@/testing/backendServer";
import { setDebugEnabled } from "@/lib/debugLog";
import { inspectorResult } from "@/testing/roadInspector";
import materialCatalog from "@/types/generated/material-catalog.json";
import type { SectionFacts } from "@/types/route";
import RoadInspectorPopup from "./RoadInspectorPopup";
import type { RoadAtProperties } from "./roadFacts";
import { translate } from "@/i18n/config";

/** 路面の種類の呼び名を持つ値の1つ（書き写さず材料カタログから引く）。 */
const SURFACE = materialCatalog.find((material) => material.material_id === "surface")!;
const [SURFACE_VALUE, SURFACE_LABEL] = Object.entries(SURFACE.value_labels ?? {}).find(
  (entry): entry is [string, string] => typeof entry[1] === "string",
)!;

/** 路面の種類を持つ1本の道。 */
const SURFACED_ROAD: RoadAtProperties = { feature_key: "1-0", way_id: 4242, surface: SURFACE_VALUE };

/** ページの代わりに、道の事実を上の帯と道のりだけで描く（受け取った事実で描いたかを見分ける）。 */
const drawSection = (section: SectionFacts | null, label: string, lead: ReactNode) => (
  <PopupHeader label={label}>
    {lead}
    {section !== null && <span>{`${section.distance_km}km`}</span>}
  </PopupHeader>
);

function renderPopup(properties: RoadAtProperties = SURFACED_ROAD) {
  return render(
    <RoadInspectorPopup
      properties={properties}
      tracks={[{ key: "residential", label: "住宅街の道", color: "#123456" }]}
      section={drawSection}
    />,
  );
}

const header = () => screen.getByRole("group", { name: translate("map.roadInspector.header") });

describe("RoadInspectorPopup", () => {
  it.each([
    ["名前のある道は名前と要約", { ...SURFACED_ROAD, name: "明治通り" }, `明治通り${SURFACE_LABEL}`],
    // 地図の道の色の凡例の名前（「データなし」等）で呼ぶと、道の名前と読み違える。
    ["名前の無い道は要約だけ", SURFACED_ROAD, SURFACE_LABEL],
  ])("上の帯は、事実が届く前も届いた後も%s", async (_, properties, text) => {
    onBackend("POST", "/api/region/road-inspector", () => Response.json(inspectorResult()));
    renderPopup(properties);

    expect(header().textContent).toBe(text);
    expect(await screen.findByText("0.09km")).toBeInTheDocument();
    expect(header().textContent).toBe(`${text}0.09km`);
  });

  it("OSM のタグは畳み、way id と highway を含む全部のタグを OSM の表記のまま出す（読み替えると OSM の側で同じタグを探せない）", async () => {
    const user = userEvent.setup();
    onBackend("POST", "/api/region/road-inspector", () =>
      Response.json(inspectorResult({ highway: "residential", tags: { surface: SURFACE_VALUE, toll: "yes" } })),
    );
    renderPopup();
    await screen.findByText("0.09km");

    const summary = screen.getByText(translate("map.roadInspector.osmTags"));
    expect(screen.getByText("residential")).not.toBeVisible();
    await user.click(summary);

    const rows = Array.from(summary.closest("details")!.querySelectorAll("dl > div")).map((row) =>
      Array.from(row.children).map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      ["way", "4242"],
      ["highway", "residential"],
      ["surface", SURFACE_VALUE],
      ["toll", "yes"],
    ]);
  });

  it("取れなかったと出し、再試行で取り直す（開いたままで止まらない）", async () => {
    const user = userEvent.setup();
    let answered = 0;
    onBackend("POST", "/api/region/road-inspector", () =>
      answered++ === 0 ? new HttpResponse(null, { status: 500 }) : Response.json(inspectorResult()),
    );
    renderPopup();

    await user.click(await screen.findByRole("button", { name: translate("common.retry") }));

    expect(await screen.findByText("0.09km")).toBeInTheDocument();
  });

  // 一般の利用者には読めない値なので既定では出さず、デバッグログONなら、地図で押した1本をそのままbackendの調査へ渡せるよう出す。
  it.each([
    [false, []],
    [true, [translate("map.roadInspector.featureKey", { key: "4242-0-3" })]],
  ])("デバッグログが%sなら、フィーチャーの鍵として出すのは%j", (debug, shown) => {
    setDebugEnabled(debug);
    onBackend("POST", "/api/region/road-inspector", () => Response.json(inspectorResult()));
    renderPopup({ feature_key: "4242-0-3" });

    const key = translate("map.roadInspector.featureKey", { key: "4242-0-3" });
    expect(screen.queryAllByText(key).map((element) => element.textContent)).toEqual(shown);
    setDebugEnabled(false);
  });
});
