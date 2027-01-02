import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef, type ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { translate } from "@/i18n/config";
import { formatJstDateTime, parseJstLocalValue } from "@/lib/time";
import { jst } from "@/testing/jst";
import type { AmedasObservation, AreaForecast, GridPointHours } from "@/types/weather";

import WeatherPanel from "./WeatherPanel";

const NOW = jst("2026-09-24T12:00");

const TEMPERATURE = translate("conditions.weather.temperature");
const PRECIPITATION = translate("conditions.weather.precipitation");
const WEATHER = translate("conditions.weather.weather");
/** 読み上げだけに出す項目の名前（「気温:」等）。 */
const stat = (term: string) => translate("conditions.weather.stat", { term }).trim();
/** 開いた小窓の、今の観測値（気温・風・降水量の順）。 */
const currentValues = () =>
  within(screen.getByRole("dialog"))
    .getAllByRole("definition")
    .map((value) => value.textContent);
const chart = () => screen.getByRole("slider");
const readout = () => document.querySelector("[data-chart-readout]")!.textContent;
/** 項目の名前で始まる読み上げの文を持つ要素。 */
const statStartingWith = (term: string) => screen.getByText((content) => content.startsWith(stat(term)));

const observation = (overrides: Partial<AmedasObservation> = {}) =>
  ({
    station_name: "東京",
    observed_at: "2026-09-24T11:50:00+09:00",
    temperature_c: 21.44,
    apparent_temperature_c: 19.96,
    wind_speed_ms: 3.25,
    wind_direction: { deg: 90, label: "東" },
    max_gust_ms: 12.34,
    precipitation_10min_mm: 0,
    precipitation_24h_mm: 2.5,
    weather_code: 0,
    twilight: { sunrise: "2026-09-24T05:30:00+09:00", sunset: "2026-09-24T17:40:00+09:00" },
    tomorrow_twilight: { sunrise: "2026-09-25T05:31:00+09:00", sunset: "2026-09-25T17:38:00+09:00" },
    ...overrides,
  }) as AmedasObservation;

/** 今日の12時から明日の24時までの値。今日は15時が一番高く、14時から15時までに1.2mm降る。 */
const gridPointHours = (overrides: Partial<GridPointHours> = {}): GridPointHours => {
  const hours = Array.from({ length: 37 }, (_, index) => 12 + index);
  return {
    distance_km: 3.24,
    bearing_deg: 45,
    times: hours.map((hour) => `2026-09-${24 + Math.floor(hour / 24)}T${String(hour % 24).padStart(2, "0")}:00`),
    temperature_c: hours.map((hour) => 25 - Math.abs(hour - 15) / 2),
    precipitation_mm: hours.map((hour) => (hour === 15 ? 1.2 : 0)),
    latest_run_end: "2026-09-26T12:00",
    ...overrides,
  };
};

const areaForecast = (overrides: Partial<AreaForecast> = {}): AreaForecast => ({
  reported_at: "2026-09-24T11:00:00+09:00",
  slots: (
    [
      ["24T12:00", "24T15:00", "clear", 3, 5, "none"],
      ["24T15:00", "24T18:00", "cloudy", 6, 9, "hard"],
      ["24T18:00", "24T21:00", "clear", 10, 14, "severe"],
    ] as const
  ).map(([start, end, weather, from, to, hardness]) => ({
    start: `2026-09-${start}:00+09:00`,
    end: `2026-09-${end}:00+09:00`,
    weather,
    weather_label: weather,
    wind_direction_deg: 90,
    wind_direction_label: "東",
    max_wind_from_ms: from,
    max_wind_to_ms: to,
    wind_hardness: hardness,
  })),
  rain_chances: [{ start: "2026-09-24T12:00:00+09:00", end: "2026-09-24T18:00:00+09:00", percent: 30 }],
  advisories: [{ label: "強風（注意報級）", start: "2026-09-24T18:00:00+09:00", end: "2026-09-24T21:00:00+09:00" }],
  valid_area: null,
  ...overrides,
});

type Props = ComponentProps<typeof WeatherPanel>;

function panelProps(props: Partial<Props>): Props {
  return {
    mapBearingDeg: 0,
    amedas: null,
    error: null,
    hours: null,
    hoursError: null,
    forecast: null,
    forecastError: null,
    riding: null,
    barRef: createRef(),
    onShowRainRadar: () => {},
    ...props,
  };
}

function renderPanel(props: Partial<Props> = {}) {
  const view = render(<WeatherPanel {...panelProps(props)} />);
  return {
    ...view,
    update: (next: Partial<Props>) => view.rerender(<WeatherPanel {...panelProps({ ...props, ...next })} />),
  };
}

async function openPanel(props: Partial<Props> = {}) {
  const view = renderPanel({ amedas: observation(), hours: gridPointHours(), forecast: areaForecast(), ...props });
  await userEvent.click(screen.getByRole("button"));
  return view;
}

beforeEach(() => {
  vi.setSystemTime(NOW);
});

describe("WeatherPanel 取得の状態", () => {
  it("観測値が無く失敗したら「未取得」の印を出し、押すと理由を出す", async () => {
    renderPanel({ error: "混雑しています" });
    const mark = screen.getByRole("button");
    expect(mark).toHaveTextContent(translate("conditions.warning.notFetchedMark"));
    expect(mark.getAttribute("aria-label")).toContain(mark.textContent);
    await userEvent.click(mark);
    expect(await screen.findByText(/混雑しています/)).toBeInTheDocument();
  });

  it("観測値があれば、直近の失敗でも観測値を出す", () => {
    renderPanel({ amedas: observation(), error: "混雑しています" });
    expect(screen.getByText(stat(TEMPERATURE)).parentElement).toHaveTextContent("21.4℃");
  });

  it("観測値も失敗も無ければ何も出さない", () => {
    const { container } = renderPanel();
    expect(container).toBeEmptyDOMElement();
  });
});

describe("WeatherPanel 観測値", () => {
  it("気温・風速と風向・10分間の降水量を小数1桁で出す", () => {
    renderPanel({ amedas: observation({ precipitation_10min_mm: 1.25 }) });
    expect(screen.getByText(stat(TEMPERATURE)).parentElement).toHaveTextContent("21.4℃");
    expect(screen.getByText(translate("common.windFrom", { direction: "東" }).trim()).parentElement).toHaveTextContent(
      "3.3m/s",
    );
    expect(screen.getByText(stat(PRECIPITATION)).parentElement).toHaveTextContent("1.3mm");
  });

  it.each([
    { missing: "なし", overrides: {}, expected: ["項目", "|", "項目", "|", "項目", "|", "項目"] },
    {
      missing: "風・降水量・天気",
      overrides: { wind_speed_ms: null, precipitation_10min_mm: null, weather_code: null },
      expected: ["項目"],
    },
  ])("区切り線は、出ている項目どうしの間にだけ出る（欠け: $missing）", ({ overrides, expected }) => {
    renderPanel({ amedas: observation(overrides) });
    const row = screen.getByRole("button").firstElementChild!;
    const shown = Array.from(row.children).map((child) =>
      child.getAttribute("aria-hidden") === "true" ? "|" : "項目",
    );
    expect(shown).toEqual(expected);
  });

  it("天気はbackendが実測から導いたコードで出し、日の出から日の入りまでを昼とする", () => {
    const { unmount } = renderPanel({ amedas: observation() });
    const dayIcon = statStartingWith(WEATHER).parentElement!.innerHTML;
    unmount();
    vi.setSystemTime(jst("2026-09-24T20:00"));
    renderPanel({ amedas: observation() });
    expect(statStartingWith(WEATHER).parentElement!.innerHTML).not.toBe(dayIcon);
  });

  it("日の出・日の入りが分からなければ昼として扱う", () => {
    vi.setSystemTime(jst("2026-09-24T20:00"));
    const { unmount } = renderPanel({ amedas: observation({ twilight: null }) });
    const unknown = statStartingWith(WEATHER).parentElement!.innerHTML;
    unmount();
    vi.setSystemTime(NOW);
    renderPanel({ amedas: observation() });
    expect(statStartingWith(WEATHER).parentElement!.innerHTML).toBe(unknown);
  });
});

describe("WeatherPanel 走行中", () => {
  it("帯には風だけを出し、風の向きが分からなくても押して開ける", async () => {
    const { update } = renderPanel({ amedas: observation(), riding: { moving: false } });
    expect(screen.getByRole("button")).toHaveTextContent(/^東.*3\.3m\/s$/);

    update({ amedas: observation({ wind_direction: null, wind_speed_ms: 0.1 }) });
    await userEvent.click(screen.getByRole("button"));
    expect(currentValues()).toHaveLength(3);
  });

  it("開いたまま動き出したら閉じる。動いている間に開いたものは閉じない", async () => {
    const { update } = await openPanel({ riding: { moving: false } });
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    update({ amedas: observation(), riding: { moving: true } });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button"));
    update({ amedas: observation(), riding: { moving: false } });
    update({ amedas: observation(), riding: { moving: true } });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("WeatherPanel 開いた中身", () => {
  it("今の気温・風・降水量に、体感・最大瞬間風速・24時間の降水量を添える", async () => {
    await openPanel({ amedas: observation({ precipitation_10min_mm: 1.25 }) });

    expect(currentValues()).toEqual([
      expect.stringMatching(/^21\.4℃.*20\.0/),
      expect.stringMatching(/^東 3\.3m\/s.*12\.3/),
      expect.stringMatching(/^1\.3mm.*2\.5/),
    ]);
  });

  it("欠けた観測値は「-」にし、添える値は書かない", async () => {
    await openPanel({
      amedas: observation({
        temperature_c: null,
        apparent_temperature_c: null,
        wind_speed_ms: null,
        wind_direction: null,
        max_gust_ms: null,
        precipitation_10min_mm: null,
        precipitation_24h_mm: null,
      }),
    });

    expect(currentValues()).toEqual(["-℃", "-m/s", "-mm"]);
  });

  it("今日と明日を切り替えると、図とその日の日の出・日没が変わる", async () => {
    await openPanel();
    expect(readout()).toContain("17:40");
    expect(chart()).toHaveTextContent("25.0°");
    expect(chart()).toHaveTextContent("1.2mm");
    expect(chart()).toHaveTextContent("強風（注意報級）");

    await userEvent.click(screen.getByRole("radio", { name: translate("conditions.forecast.tomorrow") }));

    expect(readout()).toMatch(/05:31.*17:38/);
    expect(chart()).not.toHaveTextContent("強風（注意報級）");
  });

  it("風の帯は、気象庁の段をそのまま書き、走りにくさで色を分ける", async () => {
    await openPanel();
    const bands = Array.from(chart().querySelectorAll("[data-wind]"));
    expect(bands.map((band) => [band.getAttribute("data-wind"), band.textContent])).toEqual([
      ["none", "3〜5"],
      ["hard", "6〜9"],
      ["severe", "10〜14"],
    ]);
  });

  it("触れた所に一番近い時刻の値を出し、左右のキーで隣の時刻へ移り、日を切り替えると消える", async () => {
    await openPanel();
    vi.spyOn(chart(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 330, 180));

    // 横軸（20〜330）は12時から24時まで。19時は20 + 310 * 7/12。
    fireEvent.pointerDown(chart(), { clientX: 203 });
    expect(readout()).toMatch(/^19.*23\.0℃0\.0mm.*10〜14m\/s$/);

    fireEvent.keyDown(chart(), { key: "ArrowLeft" });
    expect(readout()).toMatch(/^18.*23\.5℃/);

    await userEvent.click(screen.getByRole("radio", { name: translate("conditions.forecast.tomorrow") }));
    expect(chart().querySelector("[data-chosen]")).toBeNull();
  });

  it("取り直した値の先頭の時刻が進んでも、選んだ時刻は変わらない", async () => {
    const { update } = await openPanel();
    fireEvent.keyDown(chart(), { key: "ArrowRight" });
    fireEvent.keyDown(chart(), { key: "ArrowRight" });
    expect(readout()).toMatch(/^13.*24\.0℃/);

    const later = gridPointHours();
    update({
      amedas: observation(),
      forecast: areaForecast(),
      hours: {
        ...later,
        times: later.times.slice(1),
        temperature_c: later.temperature_c.slice(1),
        precipitation_mm: later.precipitation_mm.slice(1),
      },
    });
    expect(readout()).toMatch(/^13.*24\.0℃/);
  });

  it("前の日に取った観測値が残っていても、日の出・日没はその日の分を出し、無い日の分は出さない", async () => {
    vi.setSystemTime(jst("2026-09-25T08:00"));
    await openPanel();
    expect(readout()).toContain("17:38");

    await userEvent.click(screen.getByRole("radio", { name: translate("conditions.forecast.tomorrow") }));
    expect(readout()).toBe("");
    expect(chart().querySelector("[data-night]")).toBeNull();
  });

  it.each([
    {
      case: "朝と夜の2つに分かれる",
      spans: [
        ["24T12:00", "24T15:00"],
        ["24T21:00", "25T00:00"],
      ],
    },
    {
      case: "間が狭い2つに分かれる",
      spans: [
        ["24T12:00", "24T15:00"],
        ["24T16:00", "25T00:00"],
      ],
    },
    { case: "終わりの1つだけ", spans: [["24T21:00", "25T00:00"]] },
  ])("注意報級の名前は、時間帯が$case日も図の中に収まる", async ({ spans }) => {
    const label = "雷（注意報級）";
    await openPanel({
      forecast: areaForecast({
        advisories: spans.map(([start, end]) => ({
          label,
          start: `2026-09-${start}:00+09:00`,
          end: `2026-09-${end}:00+09:00`,
        })),
      }),
    });
    const center = Number(within(chart()).getByText(label).getAttribute("x"));
    // 7字×11px の幅の字が、時刻の横軸（20〜330）の中にある。
    expect(center).toBeGreaterThanOrEqual(20 + 38.5);
    expect(center).toBeLessThanOrEqual(330 - 38.5);
  });

  it.each([
    { case: "計算値だけ取れない", props: { hours: null, hoursError: "混雑しています" }, chartShown: true },
    { case: "予報だけ取れない", props: { forecast: null, forecastError: "混雑しています" }, chartShown: true },
    {
      case: "どちらも取れない",
      props: { hours: null, hoursError: "混雑しています", forecast: null, forecastError: "混雑しています" },
      chartShown: false,
    },
  ])("$case ときも、今の観測値と取れた分の図を出す", async ({ props, chartShown }) => {
    await openPanel(props);
    expect(currentValues()).toHaveLength(3);
    expect(screen.queryByRole("slider") !== null).toBe(chartShown);
  });

  it("値の時刻が今日の残り1時間だけでも、明日の予報が無くても、図を描ける", async () => {
    vi.setSystemTime(jst("2026-09-24T23:30"));
    await openPanel({
      hours: gridPointHours({ times: ["2026-09-24T23:00"], temperature_c: [18], precipitation_mm: [0] }),
    });
    expect(chart()).toHaveTextContent("18.0°");
    expect(chart().innerHTML).not.toMatch(/NaN|Infinity/);

    await userEvent.click(screen.getByRole("radio", { name: translate("conditions.forecast.tomorrow") }));
    expect(chart().innerHTML).not.toMatch(/NaN|Infinity/);
  });

  it.each([
    ["2026-09-25T20:00", true],
    ["2026-09-26T01:00", false],
  ])("最新の計算の終わりが%sなら、前に出た計算の値の時刻を知らせる: %s", async (latestRunEnd, shown) => {
    await openPanel({ hours: gridPointHours({ latest_run_end: latestRunEnd }) });
    const notice = formatJstDateTime(parseJstLocalValue(latestRunEnd));
    expect(screen.getByRole("dialog").textContent!.includes(notice)).toBe(shown);
  });

  it("値の出所（観測所と時刻・計算値の地点の方位と距離）を、(i)を押すと出す", async () => {
    await openPanel({ amedas: observation({ station_name: "練馬", observed_at: "2026-09-24T02:50:00Z" }) });
    const sources = translate("common.infoOf", { name: translate("conditions.forecast.sources") });
    await userEvent.click(screen.getByRole("button", { name: translate("common.info.show", { name: sources }) }));
    expect(screen.getByRole("dialog")).toHaveTextContent(/練馬.*11:50.*北東3\.2/);
  });

  it("雨雲レーダーを押すと、地図に雨雲を出して閉じる", async () => {
    const onShowRainRadar = vi.fn();
    await openPanel({ onShowRainRadar });
    await userEvent.click(screen.getByRole("button", { name: translate("conditions.forecast.rainRadar") }));
    expect(onShowRainRadar).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
