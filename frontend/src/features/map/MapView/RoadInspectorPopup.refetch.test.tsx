/**
 * `RoadInspectorPopup.tsx`——開いている間に利用者の値・走行の条件が変わったとき、押した道の難所を取り直すか、前の難所を
 * 出し続けるか。
 *
 * ここで見ないもの: 難所と事実の中身の出し方 → `RoadInspectorPopup.test.tsx`
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { onBackend } from "@/testing/backendServer";
import { inspectorResult, RIDE, serveInspector } from "@/testing/roadInspector";
import RoadInspectorPopup from "./RoadInspectorPopup";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";
import { translate } from "@/i18n/config";

const props = {
  properties: { feature_key: "1-0" },
  track: null,
  ...RIDE,
};

/** 既定の応答（道の向きの合計が12秒）が出たときの合計の文。 */
const SHOWN = "+12秒";

describe("難所の利用者の値", () => {
  it("つまみや倍率を変えたら、前の値で取った難所を見せずに取り直す", async () => {
    serveInspector(inspectorResult());
    const { rerender } = render(<RoadInspectorPopup {...props} />);
    await screen.findByText(SHOWN);

    rerender(<RoadInspectorPopup {...props} costPreference={{ ...STANDARD_COST_PREFERENCE, strength: 2 }} />);

    expect(screen.queryByText(SHOWN)).not.toBeInTheDocument();
    expect(await screen.findByText(SHOWN)).toBeInTheDocument();
  });
});

describe("難所の走行の条件", () => {
  const CONDITIONS = RIDE.conditions;

  it("開いている間に出発時刻のコマが進んでも、開いたときの条件で取った難所を出し続ける", async () => {
    serveInspector(inspectorResult());
    const { rerender } = render(<RoadInspectorPopup {...props} conditions={CONDITIONS} />);
    await screen.findByText(SHOWN);

    rerender(<RoadInspectorPopup {...props} conditions={{ ...CONDITIONS, lensFrame: "v1-2026092410" }} />);

    expect(screen.getByText(SHOWN)).toBeInTheDocument();
  });

  it("コマの一覧が届く前に開いたら、届いたときに今のコマで取る", async () => {
    serveInspector(inspectorResult());
    const { rerender } = render(<RoadInspectorPopup {...props} conditions={{ ...CONDITIONS, lensFrame: undefined }} />);

    rerender(<RoadInspectorPopup {...props} conditions={CONDITIONS} />);

    expect(await screen.findByText(SHOWN)).toBeInTheDocument();
  });

  it("開いている間にコマが切れて断られたら、読み直した一覧の今のコマで取り直す", async () => {
    serveInspector(inspectorResult());
    onBackend("POST", "/api/region/road-inspector", ({ body }) =>
      (body as { road_surface_frame?: string }).road_surface_frame === CONDITIONS.roadSurfaceFrame
        ? Response.json({ detail: "古いコマ" }, { status: 409 })
        : Response.json(inspectorResult()),
    );
    const { rerender } = render(<RoadInspectorPopup {...props} conditions={CONDITIONS} />);
    await screen.findByText(translate("map.roadInspector.failed"), { exact: false });

    rerender(<RoadInspectorPopup {...props} conditions={{ ...CONDITIONS, roadSurfaceFrame: "1-def" }} />);

    expect(await screen.findByText(SHOWN)).toBeInTheDocument();
  });

  it("同じ道を同じ条件・利用者の値で開き直したときは、取り直さずに前の難所を出す", async () => {
    serveInspector(inspectorResult());
    const first = render(<RoadInspectorPopup {...props} conditions={CONDITIONS} />);
    await screen.findByText(SHOWN);
    first.unmount();

    render(<RoadInspectorPopup {...props} conditions={{ ...CONDITIONS }} />);

    expect(screen.getByText(SHOWN)).toBeInTheDocument();
  });
});
