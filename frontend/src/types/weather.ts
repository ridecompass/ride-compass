import type { components } from "./generated/api";

type Schemas = components["schemas"];

// 表示範囲の中のMSMの格子点の予報。値の並びは`times`と揃う。
export type MsmGridForecast = Schemas["MsmGridForecast"];
// 最寄りのアメダス観測所の実測値。
export type AmedasObservation = Schemas["AmedasObservation"];
// 地点に最も近いMSMの格子点の、今の正時から明日の24時までの1時間ごとの値。値の並びは`times`と揃う。
export type GridPointHours = Schemas["GridPointHours"];
// 地点が入る地域の、気象庁の予報と注意報級の時間帯。
export type AreaForecast = Schemas["AreaForecast"];
export type Twilight = Schemas["Twilight"];
export type ValidArea = Schemas["ValidArea"];
