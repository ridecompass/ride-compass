import { renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";

import { useHardSpotWords } from "@/features/route/RouteEditPanel/useHardSpotWords";
import { serveClientConfig, serveCostAxisCatalog } from "@/testing/backendServer";
import { avoidanceRow, clientConfigResponse, roadClassCatalog } from "@/testing/clientConfig";
import { vocabulary } from "@/types/generated/vocabulary";

it("坂は上る高さと勾配を、道の区分で決まる難所はその区分の名前と長さを言う", async () => {
  const gravel = avoidanceRow("surface.gravel", "surface", { label: "砂利" });
  serveClientConfig(clientConfigResponse({ road_classes: roadClassCatalog({ avoidance: { rows: [gravel] } }) }));
  serveCostAxisCatalog();
  const { result } = renderHook(() => useHardSpotWords());
  const spot = { start_km: 1, end_km: 1.3, elevation_gain_m: 10.4, steepest_percent: 6 };

  await waitFor(() => {
    expect(result.current({ ...spot, kind: "climb", axis_id: vocabulary.climbAxisId, road_class: null })).toEqual({
      name: "登坂",
      amount: "10m 最大6%",
    });
    expect(result.current({ ...spot, kind: "slip", axis_id: null, road_class: gravel.key })).toEqual({
      name: "砂利",
      amount: "300m",
    });
  });
});
