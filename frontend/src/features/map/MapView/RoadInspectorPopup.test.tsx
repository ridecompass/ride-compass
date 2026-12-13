/**
 * `RoadInspectorPopup.tsx`——開いたら道の負荷を取りに行き、地図が塗る向きの区間の合計・負荷のある軸ごとの秒と、切り替えで元の事実を出すこと。
 *
 * ここで見ないもの:
 * - 負荷を利用者のいまの値で取りに行くこと → 受けた値をそのまま取得の口へ渡す1行の委譲（testing.md「そのテストは
 *   要るか」の1問目）。値を要求の項目へ載せることは`features/map/regionApi.test.ts`が見る
 * - 利用者の値・走行の条件が変わったときに負荷を取り直すか → `RoadInspectorPopup.refetch.test.tsx`
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { onBackend, serveCostAxisCatalog } from "@/testing/backendServer";
import { setDebugEnabled } from "@/lib/debugLog";
import { inspectorResult, lensDirection, RIDE, serveInspector } from "@/testing/roadInspector";
import { costAxisCatalog, costAxisEntry } from "@/testing/costAxes";
import materialCatalog from "@/types/generated/material-catalog.json";
import RoadInspectorPopup from "./RoadInspectorPopup";
import type { RoadAtProperties } from "./roadFacts";
import { translate } from "@/i18n/config";

/** 路面の種類の項目名と、呼び名を持つ値の1つ（書き写さず材料カタログから引く）。 */
const SURFACE = materialCatalog.find((material) => material.material_id === "surface")!;
const [SURFACE_VALUE, SURFACE_LABEL] = Object.entries(SURFACE.value_labels ?? {}).find(
  (entry): entry is [string, string] => typeof entry[1] === "string",
)!;

/** 路面の種類を持つ1本の道。 */
const SURFACED_ROAD: RoadAtProperties = {
  feature_key: "1-0",
  surface: SURFACE_VALUE,
};

function renderPopup(properties: RoadAtProperties = SURFACED_ROAD) {
  return render(<RoadInspectorPopup properties={properties} tracks={[]} {...RIDE} />);
}

describe("RoadInspectorPopup", () => {
  it.each([
    ["名前のある道は名前と要約", { ...SURFACED_ROAD, name: "明治通り" }, `明治通り${SURFACE_LABEL}`],
    // 地図の道の色の凡例の名前（「データなし」等）で呼ぶと、道の名前と読み違える。
    ["名前の無い道は要約だけ", SURFACED_ROAD, SURFACE_LABEL],
  ])("上の帯は、%s", (_, properties, header) => {
    serveInspector(inspectorResult());
    render(
      <RoadInspectorPopup
        properties={properties}
        tracks={[{ key: "residential", label: "住宅街の道", color: "#123456" }]}
        {...RIDE}
      />,
    );

    expect(screen.getByRole("group", { name: translate("map.roadInspector.header") }).textContent).toBe(header);
  });

  it("開いたら負荷を取りに行き、地図が塗る向きの区間の合計と負荷のある軸ごとの秒を出し、「元の値」に切り替えると軸ごとの元の事実を出す", async () => {
    const user = userEvent.setup();
    const direction = (climb: number) =>
      lensDirection(7, {
        axes: [
          { axis_id: "ascent", seconds: 4.4 },
          { axis_id: "friction", seconds: 2 },
          { axis_id: "headwind", seconds: 0.6 },
          { axis_id: "vibration", seconds: 0 },
        ],
        // 区分の事実は値を持たず、区分の名前だけを出す。事実の無い軸（向かい風）は届かない。
        facts: {
          ascent: { label: "登り", value: climb, unit: "m" },
          friction: { label: "砂利", value: null, unit: "" },
        },
      });
    serveInspector(
      inspectorResult({ painted: "against", along: direction(12), against: direction(0) }),
      costAxisCatalog(
        costAxisEntry("ascent", { label: "登坂" }),
        costAxisEntry("friction", { label: "路面の抵抗" }),
        costAxisEntry("headwind", { label: "向かい風" }),
        costAxisEntry("vibration", { label: "振動" }),
      ),
    );
    renderPopup();
    // 軸は絵で出し、名前は読み上げに残す。負荷の無い軸は出さない。軸の名前は一覧の応答から引くので、負荷と別に届くのを待つ。
    await waitFor(() =>
      expect(screen.getByRole("group", { name: translate("common.mapPopup.burdenBreakdown") })).toHaveTextContent(
        new RegExp(`^${translate("common.mapPopup.burden")}\\+7秒登坂\\+4秒路面の抵抗\\+2秒向かい風\\+1秒$`),
      ),
    );
    expect(screen.getByText(translate("map.roadInspector.against"))).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: translate("map.roadInspector.factsView") }));
    expect(await screen.findByRole("group", { name: translate("common.mapPopup.burdenBreakdown") })).toHaveTextContent(
      /^登坂登り 0m路面の抵抗砂利$/,
    );
  });

  it("属性は畳み、日本語の値だけを項目ごとに1度出し、英語の生の値と登録外のタグは「その他のタグ」にさらに畳む", async () => {
    const user = userEvent.setup();
    serveInspector({ ...inspectorResult(), tags: { surface: SURFACE_VALUE, toll: "yes", name: "明治通り" } });
    renderPopup();

    const attributes = screen.getByText(translate("map.roadInspector.attributes")).closest("details")!;
    expect(screen.getByText(SURFACE.name)).not.toBeVisible();
    // 畳みを開くと、負荷を取る前からタイルの事実が読める。
    await user.click(screen.getByText(translate("map.roadInspector.attributes")));
    expect(screen.getByText(SURFACE.name)).toBeVisible();

    const others = (await screen.findByText(translate("map.roadInspector.otherTags"))).closest("details")!;
    // 道路種別は負荷と一緒に届き、対訳で出す。タイルとタグの両方が持つ路面は1度だけ。
    const facts = attributes.querySelector(":scope > dl")!;
    const labels = Array.from(facts.querySelectorAll("dt")).map((dt) => dt.textContent);
    expect(labels).toContain("道路種別");
    expect(new Set(labels).size).toBe(labels.length);
    expect(facts.textContent).not.toMatch(/residential|yes/);
    expect(others.textContent).toContain("明治通り");
    expect(others.textContent).toContain("yes");
  });
});

describe("負荷を取れなかったとき", () => {
  it("取れなかったと出し、再試行で取り直す（開いたままで止まらない）", async () => {
    const user = userEvent.setup();
    serveCostAxisCatalog();
    let answered = 0;
    onBackend("POST", "/api/region/road-inspector", () =>
      answered++ === 0 ? new HttpResponse(null, { status: 500 }) : Response.json(inspectorResult()),
    );
    renderPopup();

    await user.click(await screen.findByRole("button", { name: translate("common.retry") }));

    expect(await screen.findByRole("group", { name: translate("common.mapPopup.burdenBreakdown") })).toHaveTextContent(
      translate("map.roadInspector.addedSeconds", { seconds: "12" }),
    );
  });
});

describe("風の予報を読めないとき", () => {
  it("出発時刻の風の予報が無ければ、今の風で求めずに風を読まないで取り、風に依らない負荷だけを合計なしで出す", async () => {
    const calm = lensDirection(null, { axes: [{ axis_id: "ascent", seconds: 4 }] });
    const sent = serveInspector(inspectorResult({ along: calm, against: calm }));
    render(
      <RoadInspectorPopup
        properties={SURFACED_ROAD}
        tracks={[]}
        costPreference={RIDE.costPreference}
        conditions={{ ...RIDE.conditions, lensFrame: null }}
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole("group", { name: translate("common.mapPopup.burdenBreakdown") })).toHaveTextContent(
        /^登坂\+4秒$/,
      ),
    );
    expect(sent.map(({ body }) => body)).toEqual([expect.objectContaining({ wind: false })]);
  });
});

describe("道の識別子", () => {
  // 一般の利用者には読めない値なので既定では出さず、デバッグログONなら、現地で確かめるときに押した道がどの OSM の道かを引けるよう
  // way id を、地図で押した1本をそのままbackendの調査へ渡せるようフィーチャーの鍵を出す。
  const SHOWN = [
    translate("map.roadInspector.wayId", { id: "4242" }),
    translate("map.roadInspector.featureKey", { key: "4242-0-3" }),
  ];
  it.each([
    [false, []],
    [true, SHOWN],
  ])("デバッグログが%sなら、出すのは%j", (debug, shown) => {
    setDebugEnabled(debug);
    serveInspector(inspectorResult());
    renderPopup({ feature_key: "4242-0-3", way_id: 4242 });

    expect(SHOWN.flatMap((text) => screen.queryAllByText(text)).map((element) => element.textContent)).toEqual(shown);
    setDebugEnabled(false);
  });
});
