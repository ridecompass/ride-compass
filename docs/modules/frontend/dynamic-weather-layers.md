# 地図: 動的気象レイヤー（frontend）

## 責務

気象庁由来の時刻変化する気象データ（数値予報モデルMSMの格子点の風・降水、降水ナウキャスト/降水短時間予報・雷・竜巻・
キキクル・線状降水帯予測マップ・線状降水帯の雨域）を地図上に表示する共通機構と、各要素固有のデータ層。

**数値予報モデル（MSM）から作る表示は「予報」と呼ばない**。画面の文言（地図チップの説明・区間の風等）では
「モデルの計算値（予報ではなく誤差を含みうる）」と出し（地図のチップの説明は生成物の`mapDisplay.modelValueDisclaimer`を
同じ文として添える）、地図に描く値は格子点の値のまま格子点の位置に描いて、格子点の値であることを説明に書き、MSMの値から天気
（晴れ・雨等）を計算して出さない——気象庁の公式の説明が、どちらも予報業務の許可の対象と書いている
（[data-sources.md](../../architecture/data-sources.md)「気象業務法の予報業務許可」節）。気象庁が出したものを
そのまま重ねる表示（降水ナウキャスト・降水短時間予報・警報等）は、気象庁の呼び方のまま出してよい。

**対象ファイル**

| ファイル | 責務 |
|---|---|
| `features/map/layers/dynamicWeather.ts` | 共通契約（型・共有タイムライン・状態管理の型・純粋関数）と、災害のチップに載る要素（`features/map/layers/dynamicWeather.ts: DISASTER_ELEMENTS`。地図の凡例と表示専用の凡例が読む） |
| `lib/previousRun.ts` | 予報の値が前に出た予報のものか（backendが返す最新の予報の終わり`latest_run_end`から先か）の判定と、それを見せている所に添える、その時刻から先が前の予報の値だという但し書きの文。地図の天気・今日の値・道ごとの負荷の塗り・ルート結果が同じ文を使う |
| `lib/time.ts` | 画面に出す時刻の扱い（日本時間の暦と時刻・書式・日時の入力欄との変換）と、時刻の並びから最も近いコマを引く関数。気象レイヤーと出発時刻は同じ表記・同じ引き方を使う |
| `features/map/layers/weatherSources.ts` | 源泉の宣言（`mapDisplay.ts: mapDisplay.weatherElements`）を名前付きソースへ束ね、段を1本の時系列へつなぎ、源泉が要素ごとに宣言する規則で選んだ時刻に描くコマを選ぶ |
| `features/map/layers/jmaDelivery.ts` | 気象庁の配信の時刻一覧の取得と読み方・コマのタイルと地物（GeoJSON）のURL（源泉のパスのテンプレートをコマで埋める）（配信の遅れを持つ要素は、まだ配信されていないコマを前の`features/map/layers/jmaDelivery.ts: basetime`へずらして読む）・地物の取得・タイルのURLの読み戻し |
| `features/map/layers/precipitationNowcast.ts` | 降水の色の段と凡例と、MSMの格子点を中心にした升目の降水の塗り（gridFill） |
| `features/map/layers/windLayer.ts` | 風速の色の段と凡例と、MSMの格子点の風の矢印（gridMark） |
| `features/map/layers/jmaTileMasks.ts`・`hazardRanges.ts`・`features/map/useHazardRanges.ts` | 段で塗る災害の範囲の印（下の「段で塗る災害の範囲の印」） |
| `features/map/layers/weatherMarkIcon.ts` | 天気の印（風の矢印・落雷の地点・災害の範囲の印）の、地図へ登録する画素。形は`lib/mapDisplay/weatherMarks.ts`、部品の列は凡例の見本（`components/WeatherMarkSwatch/WeatherMarkSwatch.tsx`）と共有。**単体テストは持たない**（テスト環境のcanvasは2D描画を実装せず、形は座標の宣言そのもの） |
| `features/map/layers/jmaTileIndex.ts` | 在否インデックスの解釈（「空だと確認済み」の判定、純ロジック） |
| `features/map/layers/jmaTileProtocol.ts` | `jmatile://`スキームのMapLibreプロトコル。空と分かっているタイルをネットワークへ出さずに透明タイルで返し、配信の失敗を要素ごとに記録して購読できるようにする |
| `features/map/useJmaTileIndex.ts` | 在否インデックスの定期取得 |
| `features/map/scene/groups/weather.ts` | 動的気象の描き方。何を描くか（チップid・名前付きソース・描き方の種類・配信元）は源泉の`mapDisplay.ts: mapDisplay.weatherElements`をループして受け取り、要素ごとの見た目は`weatherDrawings.ts`から引く。ソース名（`features/map/scene/groups/weather.ts: weatherSourceId`）・ソースの宣言・レイヤー・記号の絵（sceneの`features/map/scene/groups/weather.ts: images`）はこの2つから導かれる。描画内容をソースの中身（タイルのURL・GeoJSON）へ移し、JMAタイルのURLへ`jmatile://`スキームを付ける |
| `features/map/scene/groups/weatherDrawings.ts` | 要素ごとの見た目（`features/map/scene/groups/weatherDrawings.ts: paint`・`features/map/scene/groups/weatherDrawings.ts: layout`・`features/map/scene/groups/weatherDrawings.ts: filter`・記号の絵）。配信元のラスタは共通の1つで、それ以外は`features/map/scene/groups/weatherDrawings.ts: DRAWINGS`が要素の鍵ごとに持つ |
| `features/map/scene/sceneInputs.ts`（`features/map/scene/sceneInputs.ts: weatherStateFrom`） | `features/map/scene/sceneInputs.ts: dynamicWeather`（チップid→名前付きソース→表示・中身）を宣言の入力へ移す |
| `features/map/layers/jmaDeliveryQueries.ts` | 表示中のソースが読む配信要素と時刻一覧のファイルの組（同じファイルを読む要素は1つの取得を共有し、取り直す間隔は最も速い系統に合わせる）・取得の結果の畳み方（一部のファイルだけ取れなくても残りで時系列を作る）・選んだコマの地物を取る鍵。取得そのものは`useDynamicWeatherLayers.ts`が持つ |
| `features/map/useDynamicWeatherLayers.ts`・`useWeatherGrid.ts`・`features/conditions/useWeatherConditions.ts` | 状態管理・フェッチ。動的気象は要素を名指さず、表示中の名前付きソースをループして段の種類（配信元のタイル・配信元の地物・MSMの格子点）ごとに1つずつの実装で描画内容を作る。取得の骨格（重複排除・定期の取り直し・読み込み中と失敗の状態）はTanStack Queryが持ち（[ページ全体構成](page-composition.md)「データ取得の骨格」）、配信元の時刻一覧・在否インデックス・MSMの格子点は`features/conditions/useWeatherConditions.ts: refetchInterval`で、現在地に追随する取得は`features/conditions/useWeatherConditions.ts: useWeatherConditions`内の`features/conditions/useWeatherConditions.ts: useLocationFetch`（キーに位置を持つ）で取り直す。取り直す間隔（アメダス・在否インデックス・MSMの格子点）はbackendの宣言が生成物`refresh-intervals.json`で配る（新しい値が出る間隔そのもの。配信元の時刻一覧の間隔は`jmaElements[].refreshIntervalMs`）。降水・風速の色の段と「降っていない」「無風」の境も生成物`weather-scales.json`から読み、画面は持たない |
| `features/conditions/WeatherPanel/`（`WeatherPanel.tsx`がバーと開け閉め、`WeatherDetail.tsx`が開いた中身、`ForecastChart.tsx`が1日の図、`forecastDay.ts`が図に並べる値、`amedasWeatherIcon.ts`が観測の天気の絵）・`features/conditions/WarningBadge/WarningBadge.tsx` | UI（警報バッジの出所ごとの段階の呼び名と色は、backendの宣言`domain/warning_display.py`が生成物`vocabulary.ts`で配る） |
| `features/conditions/routeWarningTimeline.ts` | ルートを通る時刻に当たる注意報級の時間帯を、backendが返す区域の通過と種別ごとの段から選ぶ（`features/conditions/routeWarningTimeline.ts: routeWarningTimelineItems`）。種別の鍵と名前は持たず、backendが返す種別を全部、backendが添える名前で出す。段は気象庁の3時間のコマのまま出し、コマの境を通る時刻で切り詰めない。続くコマは1つの時間帯につなぐ |
| `services/weatherApi.ts`・`types/weather.ts` | API呼び出し・型定義 |
| `features/map/MapOverview/MapOverview.tsx`・`overview.ts` | 地図の左下の全体図（下の「全体図」）。`overview.ts`は範囲・出す条件・下地の出し分けの純関数 |

## 共通契約

1. **表現の型は決まっている**: 地点・格子点に記号を出す（`gridMark`、落雷の地点・MSMの格子点の風の矢印）、MSMの格子点を
   中心にした升目を値の色で塗る（`gridFill`、降水）、配信元が描画済みの画像を
   重ねる`rasterTile`（気象庁ナウキャスト・降水短時間予報・雷・竜巻・キキクルの土砂/大雨/
   浸水・線状降水帯予測マップ）。加えて洪水キキクルのみ、配信元のMapbox Vector Tile
   （.pbf）をMapLibre標準のvectorソース+lineレイヤーでそのまま描画する`vectorTile`
   （feature-state・GeoJSON変換は不要）と、配信元がコマごとにGeoJSONで配る領域を塗らずに線で描く`outline`
   （線状降水帯の雨域。属性は読まない）。
2. **時刻は共有state1つ**: 表示時刻は走行条件の出発時刻そのもの（`features/conditions/useDepartureTime.ts`の
   `at`。旅程の出発時刻の札（`features/conditions/RideConditionBar/RideConditionChips.tsx`）が書き換え、選ぶまでは5分刻みの「今」へ追従する）で、
   このフックは状態を持たず受け取るだけにする——出発時刻は生成リクエストと専用配信軸も読む
   走行条件で、気象レイヤーの持ち物ではない。各ソースは、**源泉が要素ごとに宣言する規則**
   （`frameRule`、backendの`domain/weather_elements.py`）で選択時刻に対応する自分のコマを選ぶ
   （`weatherSources.ts: selectFrame`）。既定の規則（`nearest`）は`frameIndexForTime`で、
   選択時刻が自分のデータ範囲外なら何も描画しない。「現在」の単一値だけを配る要素
   （キキクル・線状降水帯予測マップ）はこのタイムラインに乗らない（下記「特殊系」参照）。
   **予測を持たず観測だけが届く要素（雷放電位置データ）は`observationIndexForTime`を
   使う**——配信の遅れ（実測5〜10分）のぶん共有時刻が最新フレームより後ろに来るのが常態で、
   範囲外で描かない規約をそのまま当てると常に何も描かれない。遅れのぶんは最新の観測を出し、
   それより先（利用者が出発時刻を選んだ等）を指していれば描かない
   （遅れの幅は源泉が規則の`window_minutes`で宣言する）。
   **利用者が出発時刻を選ぶまでは「今」へ張り付き、時間の経過とともに進む**（`steppedNow`、
   5分刻み）。選んだ後はその時刻を保ち、「今」ボタンで張り付きへ戻る（`useDepartureTime.ts: followNow`。
   **現在時刻を`useDepartureTime.ts: setAt`へ渡すのでは代用にならない**——その値でピン留め
   され、以後は追従しない）。張り付かせないと、
   実況由来のフレーム列は先頭が更新のたび前進するのに共有時刻だけが取り残され、
   `frameIndexForTime`が範囲外を返して降水・雷・竜巻・雷放電が黙って描画を止める
   （利用者からは「雨が降っていない」と区別がつかない）。進める刻みを5分より細かくしても、
   出発時刻として選べる値自体が5分刻みのためどのレイヤーが選ぶフレームも変わらない。backendが配る時刻で変わる値（路面
   タイル・レンズ）も、出発時刻を含むコマの印で取り（`features/map/useTimeFrames.ts`）、時刻そのものを鍵に持たない。
3. **データ取得の差異はデータ層で吸収**: `weatherSources.ts`が源泉の宣言から名前付きソースの
   段（1つにつきN個ありうる）を1本の時系列へつなぎ、`useDynamicWeatherLayers.ts`が段の種類
   （配信元のタイル・配信元の地物・MSMの格子点）ごとに1つずつの実装でコマの描画内容
   （`DynamicWeatherRenderPayload`）を作る。表示層（`MapView.tsx`とsceneの`groups/weather.ts`）は
   ペイロードの`kind`しか見ない。タイルかGeoJSONかは`dynamicWeather.ts: isTilePayload`の1か所で見分ける。
4. **MSMの格子点は、backendが返した格子点の位置と値だけから描く**: 風の矢印と降水の升目は1回の取得
   （`useWeatherGrid.ts`、backendの`GET /api/weather/msm-grid`）を共有する。取るのは表示中のチップがこの段を読み、地図の
   ズームが源泉の情報源の宣言（生成物`mapDisplay.layerDataSources`の`msmGrid`の`minZoom`）以上の間だけで、表示範囲
   （全体図を出すズームでは全体図が映す範囲との和）は地図を動かし終えてから取る（`hooks/useDebouncedValue.ts: MAP_FETCH_DEBOUNCE_MS`）。取る範囲の端は範囲の幅に応じた刻みへ外向きに
   丸め、刻みの中を動く間は取り直さない——走行中は現在地が届くたびに地図が動き、そのたびに取り直すとbackendの回数の上限に当たり、
   断られた間は格子点が消えて矢印が点滅する。取り直す間は前の範囲の格子点を出したままにする。矢印は格子点の位置に置き、升目は格子点を中心に応答の格子点どうしの間隔（`latitude_step_deg`・
   `longitude_step_deg`）の半分ずつ広げる——どちらも値を補間・平均せず、格子点の間の地点の値を作らない（上の「責務」）。
   どの格子点を残すか（間引き）はbackendが決め、本体の地図は選び直さない（全体図だけは下の「全体図」のとおりさらに間引く）。コマの時刻は応答の`times`で、選んだ時刻の値は
   その時刻の`times`の中の位置で引く。選んだコマの時刻が応答の`latest_run_end`から先なら、その値は前に出た予報のもので、チップの ▾ の中の凡例の上に
   但し書きを出す（`useDynamicWeatherLayers.ts`がチップごとに文を返し、`features/map/view/overlayChips.ts: overlayChips`がチップへ載せる）。

## 表示層の実装（`scene/groups/weather.ts`）

```
useDynamicWeatherLayers（フック、features/map/view/useMapView.ts経由）
  ├─ フェッチ・共有タイムライン計算・payload組み立て
  └─ dynamicWeather: Partial<Record<DynamicWeatherLayerId, DynamicWeatherGroupState>>
                     を MapView へ渡す
                            │
                            ▼
scene/sceneInputs.ts: weatherStateFrom  … `${チップid}/${名前付きソース}`で引ける形へ移す
                            │
                            ▼
scene/groups/weather.ts: mapDisplay.weatherElements（源泉の宣言）をループ
  for each 要素:
    見た目 = 描き方の鍵（チップ/ソース/描き方）で weatherDrawings.ts から引く（配信元のラスタは共通の1つ）
    ソース = 要素の宣言＋届いた中身（届く前は仮の中身）
    レイヤー: 表示 = visible かつ payload.kind が要素の描き方と一致するとき
                            │
                            ▼
scene/applyMapScene.ts  … 前回の宣言との差だけを地図へ当てる
```

他の地図の要素と同じ宣言の一部なので、スタイルを差し替えた後の作り直しも同じ道を通る
（[地図: 宣言と地図への当て方](map-scene.md)「スタイル取り直し後の作り直し」）。

ソース名は**チップid＋名前付きソース＋描き方**（`weatherSourceId`）、レイヤーidはそこへ
**描き方**を足したもの（[地図: 宣言と地図への当て方](map-scene.md)「ソース名とレイヤーidの決め方」）。
**描き方をソース名から落とさない**——同じ名前付きソースを描き方違いで2要素が名乗りうり、
落とすとソースが1本へ畳まれて、後から
名乗った側のレイヤーが種類の合わないソースを指し、そのレイヤーだけが黙って描かれない。
**チップidは源泉の語をそのまま使う**——ここで別の呼び名を付け直すと、源泉が知っているものに
画面だけの語彙が重なる。

**要素ごとに配信先が違うため、1要素＝1ソース**（同じソースへ相乗りできない）。1要素に何枚
重ねるかは自由で、見た目が`casing`を持つ線（線状降水帯の雨域の輪郭線）だけが、同じソースの縁取りの線を
同じ段で主の線の下へ1枚敷く。記号の縁取りは別レイヤーではなく、記号の絵に描き込む（下の「空タイル要求の間引き」の後の段落）。

## 色の段は帯で持ち、地図と凡例が同じ配列を読む

風速（`windLayer.ts: WIND_SPEED_COLOR_STOPS`）・降水強度（`precipitationNowcast.ts: PRECIPITATION_COLOR_STOPS`）の色の段は
**帯の下限＋色**で、地図はこの配列をそのまま`step`式へ組み立てて塗り（`features/map/scene/groups/weather.ts`）、凡例
（`WIND_SPEED_LEGEND_LEVELS`・`PRECIPITATION_INTENSITY_LEVELS`）はこの配列から帯の範囲を書き出す。気象庁のタイルで描く降水
（降水ナウキャスト・降水短時間予報）は、backendの中継が同じ段の色へ塗り替えて配る
（[気象・動的レイヤー](../backend/weather-dynamic-layers.md)「降水のタイルの塗り替え」）ので、MSMの格子点の升目の塗りも含めて、
地図に出る色と凡例の行は1対1で対応する。降水はいちばん弱い段の下限より弱い雨を塗らず（升目は塗りのfilterで落とし、気象庁のタイルは
中継が透明にする）、凡例はその行を持たずに見出し（`precipitationNowcast.ts: PRECIPITATION_LEGEND_HEADING`）で断る。

**連続補間（`interpolate`）で塗ってはいけない。** 凡例が並べられるのは帯ごとの色見本1つ
だけで、それは帯の端の色でしかない。帯の中ほどの値はどの見本とも違う色になり、「この色は
凡例のどれか」が答えられなくなる。

**凡例の行を束ねないこと。** 束ねた行は、地図が塗り分けている複数の帯を1つの色見本で代表する
ことになり、束ねた中の値がまた見本と食い違う。粒度を粗くしたいなら段自体を減らす。

## 空タイル要求の間引き（在否インデックス）

JMA動的タイルは疎で、平常時はほぼ全てのタイルが空である。`features/map/useJmaTileIndex.ts`が
backendの`GET /api/jma-tile-index`（[気象・動的レイヤー](../backend/weather-dynamic-layers.md)
「在否インデックス」節。応答の型は`types/route.ts`が再exportする生成型
`JmaTileIndexResponse`で、`features/map/layers/jmaTileIndex.ts`は構造を手書きしない）を定期取得し、`features/map/layers/jmaTileProtocol.ts`が`maplibregl.addProtocol`で
タイル要求を横取りする。「空だと確認済み」のタイルはネットワークへ出さず、透明PNG
（ベクタは0バイトのMVT）を返す。

**この空PNGは1x1で、MapLibreが`tileSize`ぶんへ引き伸ばす。不透明な画素が1つでも入ると
タイル全面がその色で塗られ、空タイルは全ズーム・全座標で返るため地図全体が塗り潰される。**
`jmaTileProtocol.test.ts`が画素を復号して不透明度0を検査する。

**空タイルの中身は要求のたびに作り直す**。MapLibreはタイルのデータをWorkerへtransferして
渡すため、返したArrayBufferはdetachedになる。共有のインスタンスを返すと2回目以降の
postMessageが`An ArrayBuffer is detached and could not be cloned`で失敗し、そのタイルが
描画されない。空タイルは404（疎な格子状タイルの正常系）でも返るため、使い回せば実機では
常時起きる。

そのためJMAタイルのURLは`jmatile://`スキームを付けた形でソースへ渡す
（`scene/groups/weather.ts`がソースの中身を組むときに付与）。届く前の仮のURL（`jmaPlaceholderTileUrl`）には
付けない——中身が届くまでレイヤーは非表示で、表示中のレイヤーを持たないソースのタイルは
要求されない。

**インデックスに載っていないタイルは「空」と見なす**（載っているのは中身のあるタイルだけ）。
そのためbackend側は、配信元が実データを持たず補間で埋めるズームについても在否を載せる必要が
ある——載せずにおくとクライアントがそこを一律「空」と見なし、補間が一度も動かないまま
そのズームだけ危険度が消える。

**取りこぼしより空振りを選ぶ**: 判断がつかない場合（インデックス未取得・要素のフレーム
（`basetime`・`validtime`・`member`。1つの`basetime`に実況と複数の予測が載るため3つで照合する）が
要求と違う・インデックスの網羅範囲外・URLを解釈できない）は必ず「取りに行く」へ倒す。
誤って省くと危険情報が地図から消えるため、省けるのは空だと確認済みの場合だけに限る。
取得に失敗した応答（404を含む）も空タイルとして返す——MapLibreは失敗タイルを再試行しない
ため、ここで例外にするとその位置が永久に空白になる。

JMAタイル系ソースの`minzoom`/`maxzoom`・ベクタのレイヤー名は、源泉の宣言の`tile`
（`mapDisplay.weatherElements`）から受け取る（正本は
[気象・動的レイヤー](../backend/weather-dynamic-layers.md)の`domain/jma_tile_specs.py`）。
配信元は要素ごとに実データを持つズームが異なり、上限を超えると空タイルが返って地図から色が
消えるため、この値を画面側へ書かない。

`gridMark`（`scene/groups/weatherDrawings.ts: markDrawing`）の縁取り（線の外の白い縁と、その外の暗い細線。風の矢羽根は暗い細線だけ）は、
主層と別のsymbolレイヤーではなく、記号の絵に描き込んで1層にまとめる（`features/map/layers/weatherMarkIcon.ts`。SDFの`icon-halo-*`は縁を
1色しか持てない）。色で段を示す記号（風の矢羽根）は、段ごとに線の色を描き込んだ絵を作り、`icon-image`を値の段で選ぶ。絵は見ている
端末の画面の細かさ（`devicePixelRatio`）で描く——細かく描いて地図で大きく縮めると、MapLibreの縮め方が粗いので細い縁がジグザグになる。
MapLibreはレイヤーの上から順にシンボルを配置するため、同位置・大きめのシンボルを別レイヤー（下）で重ねると
`icon-allow-overlap: false`下では常に「衝突」として全て落ちる——1層にまとめれば衝突判定は主層自身の1回だけになり、
縁取りは常に主層と同じ地点に出る。

## 段で塗る災害の範囲の印

雷ナウキャスト・竜巻発生確度・大雨／土砂災害／浸水キキクル（段で塗るラスタ）は、注意の段を中継がごく薄くして配る
（[気象・動的レイヤー](../backend/weather-dynamic-layers.md)「段で塗る災害のタイルの注意の段」）。災害の種類と段を読ませるため、範囲の中に印を描く。

- **画素は地図が取ったタイルから読む**: タイルの口（`jmaTileProtocol.ts`）が地図へ返す中身の写しを`jmaTileMasks.ts`が画素へ読み、
  画素ごとの段を覚える（コマのURLとタイルの座標で引く）。印のために配信元へ取りに行き直さない。段は、段の表（生成物
  `weather-scales.json`）の見分ける色`pixel_color`のいちばん近いものにする。見分け方は backend の塗り替えと同じで、生成物
  `jma-expectations.json`の`tile_pixel_level`で答え合わせする。
- **印は地図に固定した格子点に置く**（`hazardRanges.ts`・`useHazardRanges.ts`）: 画面で一定の間隔の格子点（世界の座標で数えるので、
  地図を動かしても印は動かない）のうち、範囲の中にある点に、その点の段の印を置く。範囲が画面を覆っても印は数個で済む。
  災害ごとに格子を印1つ分ずつ横へずらすので、重なった災害の印は横に並ぶ。地図の倍率は512pxのタイルで数えるので、配信元の
  タイル（一辺は宣言の`element.tile.rasterSizePx`）は、その一辺の比の分だけ倍率より上のズームで取られる（そのズームのタイルを読む）。
- **描き方**（`scene/groups/weather.ts`・`weatherDrawings.ts`）: 印は記号の段のいちばん上に積み、近くの風の矢印・落雷の印を間引かせる。
  印は、背景の形が段の重さ（注意報＝塗らない段は三角、警報＝塗る段は八角）、背景の塗りが段の色、中の絵が災害の種類で、要素ごと・
  段ごとに絵を作る。凡例は、災害ごとの行に中の絵、段ごとの行に背景の形と色を見せる。

## 1グループ=複数の名前付きソース

1つの`DynamicWeatherLayerId`（チップ単位）は、`DynamicWeatherSourceId`で識別される
複数の名前付きソースを同時に持てる。単一ソースのグループは`"main"`という1キーだけを持つ。

どのチップのどの名前付きソースが、どの段から・どの読み方で・どの規則で描かれるかは源泉の宣言
（生成物`mapDisplay.weatherElements`）が持ち、画面は一覧を持たない。代表例: 降水の`main`は配信元の
ラスタ2段（降水ナウキャスト→降水短時間予報）の先をMSMの格子点の升目の塗りが継ぎ、同じチップの
`linearRainband`は「現在」の単一値を窓の間だけ重ねる。風の矢印は走行方位に依存しない矢印のみで、
走行方位への依存を含む向かい風/追い風の強さは[地図: 軸・ルート色分け](map-axis-coloring.md)の
風のレンズが担う。

`disaster`（災害）は源泉がチップ`disaster`として宣言したソースを1チップへまとめたグループで、全ソースがそのチップ1つの入/切に
連動する（凡例で個別に隠したソースだけは描かない。`useDynamicWeatherLayers.ts: isShown`）。同じ段（描き方ごとに決まる。`scene/groups/weather.ts: LAYER_OF_KIND`）の中では源泉の宣言
（backendの`domain/weather_elements.py: WEATHER_ELEMENTS`）の並び順が重なり順になるため、面（キキクル3種・雷・竜巻のラスタ）を下に、局所的で見落としやすい線（洪水）・点
（落雷）を上に置く。面同士が重なった領域は混色し危険度5段階を読み取れなくなるが、危険度
ゼロの領域は配信元のタイルが透明のため平常時の地図の見た目は変わらない。**この並び順が
効くのは面どうし・線どうしの間だけである**——面は基礎地図の線・記号より下へ差し込まれ
（[地図: 宣言と地図への当て方](map-scene.md)参照）、線・点は最前面へ積まれるため、
面をどれだけ濃くしても線・点はその上に残る。気象庁は危険度を
ラスタ画像でしか配信せず現在の警戒レベルを返すAPIを持たないため、「重なっているなら最も
危険な1枚だけ出す」といった自動制御は実装できない。代わりに、チップの▾パネルの
「表示する情報」でソースを個別に間引ける——行（要素の呼び名）は源泉の要素の宣言
（backend `domain/weather_elements.py: WEATHER_ELEMENTS`の`label`）から`scene/legends.ts:
disasterSourceLegendAxis`が作り、隠したソースは他の凡例絞り込みと同じ保存先
（`useMapView`が持つ。チップidを鍵にする）へ入って、`hiddenSources`としてこのフックへ渡る。源泉が最初は隠すとした要素（`WEATHER_ELEMENTS`の`initially_hidden`。浸水キキクルと同じ範囲に同じ段を重ねる大雨キキクル）は、凡例の最初に隠す行（`scene/legends.ts: initiallyHiddenLegendKeys`）に入り、隠した状態で始まる。
ソースごとの`visible`だけでなく、非表示のソースが読む配信要素は、同じ配信要素を読む表示中の
ソースが無ければ取りに行かない（「表示中のものだけ叩く」方針）。取りに行く単位は配信要素
そのもので、画面は単位の対応表を持たない。時刻一覧を取る単位はファイルで、同じファイルを読む
配信要素どうしは1つの取得を共有する（下記）。

チップの説明文と表示専用の凡例も要素の宣言から組み立てる（説明はbackendの`domain/map_display.py`、凡例は`mapLayers.ts`）。説明は要素の`label`を、描くコマの規則
（`frameRule.kind`）ごとにまとめて並べ、規則ごとの言い回し（時刻に連動するか等）を同じ`map_display.py`が持つ。
凡例は要素が宣言する塗る段（`levelScale`。生成物`weather-scales.json`の鍵）ごとに1ブロックで、見出しはその段で塗る要素の
`label`の並び。段の数と名前は凡例に並ぶので説明文に書かない——要素を足す・名前や規則を変えると説明と凡例が追従し、
文だけが古くなることは無い。「表示する情報」の色見本も同じ`levelScale`の注意を促す段から引き、段を持たない要素
（落雷の地点）だけをソースの鍵で持つ（`scene/legends.ts`）。

**配信元の要素id・パスの系統・時刻一覧の在り処と読み方はデータ層も源泉から引く**（`jmaDelivery.ts`）。
データ層は要素を名指さず、配信元のパスの形も持たない。コマのURLは`mapDisplay.weatherElements`の
`jmaElements[].urlTemplate`（系統・要素id・拡張子まで埋まり、コマの項目`{basetime}`等とタイル座標`{z}/{x}/{y}`が
残ったテンプレート。項目名は`jmaDelivery.ts: JmaFrame`の項目名と同じ）をコマで埋めて作り、タイル座標は地図ライブラリが
埋める。時刻一覧は`jmaElements[].targetTimesPaths`から取る。要素idやパスの形が変われば画面は新しい形で
取りに行く（手で持っていると、古い形のタイルが404→空タイルとなり地図から黙って消える）。タイルのURLを読み戻す側
（在否インデックスの判定・配信の失敗の記録）も同じテンプレートに当てて読む（`jmaDelivery.ts: readJmaTileUrl`）——
どのテンプレートにも当たらないURLは読めないものとして扱い、取りに行く側へ倒す。
時刻一覧（`targetTimes*.json`）の中から自分の行を選ぶ`elements`の照合も同じ要素idを使う。
行をコマにする読み方（`reader`）も源泉が配信要素ごとに宣言する——同じ系統・同じファイルでも、
実況＋予測（その要素の行を`validtime`ごとに1コマへ絞って時刻順に並べ、最新の実況より前を捨てる。実況と予測のファイルを取った時点がずれて同じ`validtime`が2つ載ったら、実況を、次に新しい`basetime`を採る）・数値予報のラン（系列ごとに
有効時刻を複数持つ最新のランだけ）・「現在」の単一値（最新の1行）で並び方が違う。

**1つの名前付きソースが、選んだ時刻によって別の配信要素から届くことがある**——降水の`main`ラスタは
60分先までが降水ナウキャスト、その先15時間先までが降水短時間予報で、配信要素も系統も時刻一覧も違う。
源泉は`jmaElements`を時刻の段の順（近い時刻から）に並べ、同じ名前付きソースを名乗る後続の要素が
さらに先の段になる。`weatherSources.ts: sourceTimeline`は、各段について
前の段の最後のコマより後の時刻だけを継いで1本にする（近い時刻は精度の高い前の段が持ち、二重に
出さない。途中の段が取れていなければ、その前の段の直後から次の段が継ぐ）。MapLibreのソースは
1本のままURLだけが差し替わるので、ソースのズーム範囲は段の間で一致している必要があり、backendが
生成時に確かめる（食い違えば生成が落ちる）。同じ名前付きソースの要素はコマの規則も同じで、
backendのテストが全要素で確かめる。

時刻一覧はファイル（`jmaElements[].targetTimesPaths`の1つ）ごとにキャッシュのキーを持ち、同じファイルを読む要素
（キキクルの各要素、降水短時間予報と線状降水帯予測マップ）は1つの取得と1つの取り直しの周期を共有する——要素ごとに
取ると、後から表示した要素の周期がずれて同じファイルを周期ごとに2回取る。時刻一覧が複数のファイルに分かれる要素
（降水ナウキャストの実況と予測）は、`useDynamicWeatherLayers.ts`が読めたファイルの行を宣言の順につないで
`jmaFramesOf`で読み、一部のファイルだけ取れなければ残りで部分的な時系列を作る（全部取れなかったときだけ失敗）。

配信元から取るタイルでない段（`gridMark`の落雷の地点・`outline`の線状降水帯の雨域）は、タイルの段が既に手元にある
タイルURLテンプレートから同期的にペイロードを組み立てるのに対し、配信元が地物をコマごとのGeoJSONで
配るため、選んだコマが変わるたびに`jmaDelivery.ts: fetchJmaGeojson`を非同期に取りに行く。
`useDynamicWeatherLayers.ts`は取れた中身を配信要素と時刻の鍵で持ち、選んでいるコマの鍵と一致する
ときだけpayloadへ反映する——scrub中に古いフェッチが後から解決しても、直前の時刻のデータを新しい
時刻の表示へ混ぜない。取れなかったコマの地物は描かず、チップの状態を失敗にする（下の「データ取得状態」）——描かない
だけでは、落雷が無いことと地点を取れていないことが同じに見える。配信元の404も失敗に数える（次の段落）。

**配信の遅れを持つ要素は、時刻一覧のコマをそのまま取らない**——配信元はコマの地物を配信するまで404を返し、
配信した後は地物が無くても空の集まりを返す。線状降水帯の雨域は、時刻一覧が最新の`basetime`の実況と20分先までを載せる
間ずっとその`basetime`を配信しておらず（配信は`basetime`の約13.5分後、その約1分後に時刻一覧の最新が次の`basetime`へ
進む。2026-09-28の実測）、1つ前の`basetime`が実況と30分先までの予測を配っている。公式の画面はこれを要素ごとの
`dataDelay`（10分）で扱い、その要素の最新の`basetime`から遅れの幅に入るコマを、幅の端まで前の`basetime`へずらして読む
（実況のコマはずらした先の実況になる）。画面も同じずらし方をする（源泉の`jmaElements[].dataDelayMinutes`、
`jmaDelivery.ts: jmaFramesOf`）ので、時刻一覧の最新の予測の先端でも前の`basetime`の30分先の地物を描き、
取りに行くのは配信済みのコマだけになる。したがって地物の404は「取れていない」で、チップを失敗にする。

backendの中継は地物の404を覚えず、ブラウザにも覚えさせない（[気象・動的レイヤー（backend）](../backend/weather-dynamic-layers.md)
「配信前の地物の404は覚えない」）——時刻の食い違いで配信前のコマを取りに行く利用者がいても、配信された後の取得に当たらない。

落雷の地点は強弱を示す値を配信元が持たないため、記号の大きさはズームだけで決まる。風の矢印はズームの曲線に
風速の倍率（生成物の`mapDisplay.weather.windIconScaleRange`・`windFullScaleMs`）を掛け、「無風」の境未満の格子点は描かない
（`scene/groups/weatherDrawings.ts: markDrawing`）。

MSMの格子点の段（`origin`が`grid`）は、`useWeatherGrid`の応答の`times`のうち「今」が属する1時間より前を落としてコマにする
（`weatherSources.ts: gridStageFrames`）。値は選んだコマの時刻を`times`の中で引いた位置で読み、位置が無ければ描かない——
取り直しで先頭の時刻が進んだ応答でも、別の時刻の値を描かない。

## 新しい動的要素を追加する1本道

1. backend: `domain/weather_elements.py: WEATHER_ELEMENTS`へ宣言を1件足す（チップid・名前付き
   ソース・描き方の種類・出所（気象庁の配信要素idの並びか、MSMの格子点から描くなら読む値）・選んだ時刻に描くコマの規則、
   配信元が段の色を焼き込むなら塗る段`level_scale`）。配信元から取るなら`domain/jma_tile_specs.py: JMA_ELEMENTS`へ配信要素の宣言を1件足す
   （パスの系統・時刻一覧のファイルと読み方、タイルで描くならズームとベクタのレイヤー名、公式の画面の設定が
   `dataDelay`を持つなら配信の遅れ。宣言が無いと生成が落ちる）。
   新しいチップidを名乗ればチップも増える（`WEATHER_LAYER_GROUPS`はこの宣言から導かれ、
   生成物経由で`DynamicWeatherLayerId`・`MapLayerId`になる）。`scripts/export_openapi.py`で
   生成物（`mapDisplay.ts: weatherElements`）を作り直す。MSMの格子点から描く値を足すなら、`msm_client.py: FORECAST_VARIABLES`へ
   MSMの変数とその項目の対応を、`domain/msm_grid.py: MsmGridPointForecast`へ値の欄を足して
   `services/weather_service.py: WeatherService.get_msm_grid`で詰め、画面は`useDynamicWeatherLayers.ts: GRID_PAYLOAD`へ1つ足す
   （読む値の集合は生成物から導くため、足し忘れは型検査が落ちる）。MSMから描く要素の説明文は「予報」と呼ばない（上の「責務」）
2. `features/map/scene/groups/weatherDrawings.ts`: 配信元のラスタ（`rasterTile`）なら何も足さない
   （見た目は共通の1つ）。それ以外は`DRAWINGS`へ見た目（`paint`・`layout`・`filter`・記号）を
   1件足す——鍵は生成物から導かれるため、足し忘れると型検査が落ちる。ソース名・ソースの宣言・
   レイヤー・記号の絵の登録は`weather.ts`がここから導く
3. 新しいチップを足したときだけ: backendの`domain/map_display.py`へ種別・情報源（`ownFetch`）・
   性質（`dynamic`）・名前・説明を1件、`mapLayers.ts`へアイコン（表示専用の凡例があれば凡例も）を1行足す
4. 新しい種類を足したときだけ: 時刻一覧の読み方なら`jmaDelivery.ts`の読み方の表と、同じ読み方でプリウォームの
   フレームを選ぶbackendの`jma_tile_specs.py: read_target_times`（[動的気象レイヤー（backend）](../backend/weather-dynamic-layers.md)
   「定期プリウォーム」）と、両方が同じコマを出すことを確かめる表の場面（`scripts/cross_language_expectations.py: jma_expectations`）、コマの規則なら
   `weatherSources.ts: selectFrame`へ1つ足す
   （種類の集合は生成物から導くため、足し忘れは型検査が落ちる）。取得・時系列・描画内容・取得状態は
   宣言の一覧をループして作るため、要素を足すだけならフロントの手書き作業は無い。

契約テスト（`scene/scene.allLayers.contract.test.ts`の全部を載せた状態）の母集団も生成物の
`mapDisplay.weatherElements`で、1で足した要素はそのまま検査の対象になる。

## データ取得状態

動的気象のチップ（`DynamicWeatherLayerId`）全てが、`useDynamicWeatherLayers.ts`から
`mapLayers.ts: deriveFetchLayerStatus(loading, error, hasPayload, hasFetched)`という同じ
純粋関数を通り、`LayerDataStatus`（"loading"/"empty"/"error"、`mapLayers.ts`）を1つ返す
（判定順序はエラー中 > 読込中 > 未取得[undefined] > 読込済みだが値なし、
`useLayerDataStatus.ts: computeLayerDataStatus`と同じ）。チップの表示中のソースが読む配信要素の
読み取り結果（まだ無ければ読み込み中・失敗があれば失敗）と、配信元の地物を描くソース（落雷の地点・線状降水帯の
雨域等）が選んだコマの地物の取得（取っている間は読み込み中・失敗は失敗）と、MSMの格子点を読むソースがあれば
`useWeatherGrid`の状態から決め、`hasPayload`は選択中の共有時刻に対応するpayloadが`undefined`で
ないかで決まる。`hasFetched`は一度でも取得が完了したかで、初回取得前を「値なし（empty）」と
誤って見せないために要る。

配信元の時刻一覧はファイルごとに取り直す。間隔はそのファイルを読む表示中の配信要素のうち
最も更新の速い系統の更新間隔（源泉の`refreshIntervalMs`、`domain/jma_tile_specs.py:
JMA_REFRESH_INTERVAL_SECONDS`）に合わせる——遅い系統を早めに取り直すぶんには古い表示にならない。
取り直しに失敗している間は、そのファイルの前に届いた行で描き続け、失敗として数える（行を捨てると、まだ表示時刻を覆うコマまで消え、網が一瞬切れるたびに層が次の取り直しまで消える。古い一覧のコマは表示時刻から外れて描かれなくなる）。

**チップを消している間は「まだ取りに行っていない」**（`hasFetched`が偽）で、再び出したときは前に取った時刻一覧
（キャッシュに残る間。読み手が消えてから既定の5分）をすぐに出し、裏で取り直す——読み込み中を経ない。前の値は
定期の取り直しの周期の間に出している値と同じ種類の古さで、取り直しが届けば置き換わる。

**MapLibreのソースイベント経由の系統（`features/map/MapView/layerDataSources.ts: buildLayerDataSources`）は
動的気象レイヤーの対象外**——実際の外部フェッチはアプリ自身の取得（TanStack Query）で
行われ、結果を`map.getSource(id).setData(...)`/`setTiles(...)`で流し込むだけのため、
MapLibre側のソースイベントはフェッチの待ち時間・失敗を観測できない（`kind`が
raster/vectorTile[実タイル取得がMapLibre自身の責務]であっても、フレーム一覧
[targetTimes.json等]の取得自体は自前のJSフェッチのため、そちらが失敗すると
payloadが`undefined`のままレイヤーが非表示になり続け、MapLibre側には何のイベントも
発生しない）。`elevation`（国土地理院のラスタタイル、静的データで自前のJSフェッチ層を
持たない）だけがT87の対象のまま残る。

チップは複数の名前付きソースを束ねるため、表示中のソースのどれかが描けていれば空とせず、
どれかの取得が失敗していれば失敗、どれかがまだ取れていなければ読み込み中とする。

**タイルの配信そのものが落ちている状態は、この経路には現れない**——`jmaTileProtocol.ts`は
どの失敗も空タイルへ倒すため（上記「空タイル要求の間引き」参照）、MapLibreはタイルを
取得できたものとして扱い、フレーム一覧のフェッチも正常なまま。「平常時は透明」が正常系の
レイヤー（キキクル等）では、これが危険度ゼロと見分けられない。そのためプロトコルハンドラが
404以外の失敗を要素ごとに記録し（404は配信元が「空」と答えている＝配信は生きている）、
`useSyncExternalStore`で購読した記録を`dynamicWeather.ts: pointsAtFailedTiles`が
表示中のソースのpayloadのタイルURLと突き合わせ、当たったソースのあるチップは、取得の失敗と同じ
`deriveFetchLayerStatus`の入力（失敗の文）として`"error"`にする。記録は配信要素ごとに、
失敗したタイルのURLを源泉のテンプレートで読み戻したコマのテンプレート（payloadの`tileUrlTemplate`と同じ文字列。
basetime・validtimeを含む）で持つため、フレームが進んで取得できるようになれば自然に外れる。グループ配下を機械的に走査するので、要素やチップが
増えても足すコードは無い。

算出した`dynamicWeatherDataStatus`は`useMapView`が地図から上がる取得状態（ソースイベント側）と
マージし、地図上チップ（`MapOverlayControls`の状態ドット）へ渡す
（[地図: 地図に表示する情報の一覧と凡例](map-overlay-controls.md)「レイヤーのデータ取得状態」節参照）。

## 線状降水帯の雨域

`precipitationNowcast`チップの`linearRainbandArea`・`linearRainbandAreaForecast`（公式の画面の既定の表示
「代表楕円表示方式」が読む2つの配信要素）。下の線状降水帯予測マップと違い単一値ではなく、雷・竜巻と同じ時刻一覧に
実況と予測の行で載るため、共有タイムラインに乗る（`nearest`。取るコマは上の「配信の遅れを持つ要素」のとおりずらす）。どちらの配信要素も実況と予測の
両方の時刻に地物を持ち、公式の画面は2つを同じ見た目（赤い実線・白い縁取り・塗りなし）で重ねてどちらが実況かを
描き分けないため、画面もそうする（破線は公式の詳細表示の予測だけで、既定の表示は使わない）。色・太さは公式の
描画定義の値を源泉（`domain/weather_display.py`・`domain/map_display.py`）が持つ。▾パネルの凡例は、見出しに要素の名前を、行に
要素の説明（`domain/weather_elements.py: WeatherElement.description`。予測が届く先は予測の配信要素の宣言から組む）を出す。

## キキクル・線状降水帯予測マップ（特殊系）

他の動的気象レイヤーと異なり**未来方向の複数フレームを持たない**——気象庁側で実況と
短時間予測を統合済みの「現在の危険度」単一値のみを配信する（`validtime===basetime`）。

- キキクル4種（土砂災害・大雨・浸水・洪水）: `disaster`チップ配下の4ソースで、時刻
  スライダーとは連動しない——チップがONの間、選択中の共有時刻に関わらず`frames[0]`
  （現在値）があれば表示する。同じ`disaster`チップの雷・竜巻・落雷はスライダーに連動
  するため、1つのチップの中で連動する要素としない要素が同居する。
  地図上チップは複数同時にONにできるため、他の環境レイヤー
  （降水・標高図）を選んでも災害情報は地図に残る。
- 線状降水帯予測マップ: `precipitationNowcast`チップの4つ目のソース（`linearRainband`）。
  共有タイムラインの選択時刻が源泉のコマの規則の窓（`domain/weather_elements.py: _LINEAR_RAINBAND_WINDOW_MINUTES`）の範囲内のときだけ、
  他のソースと重ねて表示する（キキクルと異なりタイムラインと連動し続ける）。
  配信元は予測領域を**格子単位の単色（`rgb(255,40,0)`）で塗る**ため、地図上では矩形に
  見える。降水ナウキャストの細かい雨域と重なると描画不具合と受け取られやすいため、凡例の
  色をこの実際の塗り色へ合わせ、形状が予測領域であることを要素の説明（`WeatherElement.description`）に含めている
  （凡例の行はレイヤーカタログの`readOnlyLegend`が置く）。示すのは窓の間に発生するおそれ
  であり、**今まさに発生している線状降水帯の雨域とは別物**。

## 共有タイムラインのラベル

目盛りは`RideConditionBar/departureTimeline.ts: buildDepartureTimeline`が、気象レイヤーの
取得結果に依存せず作る（出発時刻はレイヤーが1つもONでなくても選べる必要があるため）。
刻みはスライダーの「5分｜1時間」の切り替えで選ぶ。5分刻みは「今」から60分先までを5分ずつ、1時間刻みは「今」と
その先の正時だけをMSMの予報を読む先（生成物`mapDisplay`の`weather.msmForecastHours`）まで並べ、刻みの中では1コマの幅を揃え、1時間刻みは5分刻みより広くする（線の間隔は`RideConditionBar/departureTimeline.ts: DEPARTURE_TICK_SPACING_PX`が刻みごとに持つ）。
どちらの刻みの時刻も降水ナウキャスト・降水短時間予報・MSMのフレームへ素直に対応する。刻みを切り替えると「今」へ戻し、
選んだ刻みは端末に覚える（覚えた値が無ければ1時間刻み）。表示ラベルは常に日付を含める
（1時間刻みのタイムラインは日付をまたぐため）。目盛りの時刻は長い線の下にだけ書き
（毎コマ書くと文字が重なる）、長い線の周期は`RideConditionBar/departureTimeline.ts: DEPARTURE_MAJOR_TICK_EVERY`が刻みごとに持つ。

**「今」の目盛りを選んだら、その時刻に固定せず「今」への追従へ戻す**（「現在」ボタンと同じ）。
固定すると、放置するうちに選んだ時刻が過去になり、先の時刻を描くレイヤー（「今」より前のコマを
落とす）の範囲から外れて表示が消える。時刻を選んでいない間の出発時刻は、5分刻みの「今」へ
追従する（`features/conditions/useDepartureTime.ts`）——画面を開いたまま放置しても置いていかれない。

## 全体図

本体の地図の左下に、今の画面のまわりを広く映す小さな丸い地図を添える。
今の画面より広い範囲の雨雲・風を見るためのもの。丸いのは、本体の地図と一緒に回っても映す範囲が変わらないようにするため——四角のまま回すと、
隅から格子点の風の矢印が数本ずつ出入りする。「×」は丸の外の右上の隅に置き、ほかの隅は本体の地図への触れを通す。

- **出す条件**: 気象の層を1つでも出していて、本体の地図のズームが`features/map/MapOverview/overview.ts: OVERVIEW_MIN_ZOOM`以上で、
  スマホで地図の下の板を開いていない間（`features/map/MapOverview/overview.ts: overviewShown`）。走行中も同じ条件で、走行中の地図の下端（`features/ride/RideBottom/RideBottom.tsx`）の上に積む。
  初めて開いた端末では丸いボタンに畳んだ状態から始め、開くと丸い地図を出し、「×」で畳む。開け閉めは端末に覚える。
  基礎地図が描けるまで（全体図の地図の`load`まで）は、丸の中央に本体の地図と同じ読み込み中の札を小さな形で出す（[地図: 宣言と地図への当て方](map-scene.md)「初期表示の読み込み中の札」）。
- **描くもの**: 下地は同じ基礎地図から、高速道路の本線のほかの道路・建物・店とその文字の層を消し、高速道路は細い線にし、地名を市・区・町と都道府県に絞る
  （`features/map/MapOverview/overview.ts: overviewBasemapEdits`。森・水・土地の塗りは残す）。地名は日本語だけの小さな字にする（`features/map/MapOverview/overview.ts: OVERVIEW_PLACE_LABEL`）。その上に、本体の地図と同じ
  `dynamicWeather`から気象の家族だけの scene（`features/map/scene/buildScene.ts: buildOverviewScene`）を描くので、色・時刻・中身は本体の地図と揃う。
  気象の記号は地名の場所を取らない（`features/map/MapOverview/overview.ts: overviewScene`）——上に描く風の矢印の記号が先に場所を取ると、地名が衝突で全部押し出される。場所を取らない記号は記号どうしでも間引かれないので、
  格子点に並ぶ記号（風の矢印）は、全体図のズームの上で重ならないように間引き、丸の中の格子点のものだけを描く（`features/map/MapOverview/overview.ts: overviewWeather`）。
  丸で絞るのは間引いたあと——先に絞ると、地図を動かすたびに残る記号が変わる。
  行・列の番号が粗い刻み（2の冪の倍数）の格子点から細かい刻みへ順に置き、置いた記号のどれとも、2つのうち大きい方の記号の1辺以上離れている記号だけを残す。
  最初の刻みは、格子点どうしが一番大きな記号の1辺以上離れる刻み。風の強い所は大きな矢印が疎らに、弱い所は小さな矢印が密に残る。
  記号の大きさは描き方の値から求め（`features/map/scene/groups/weather.ts: weatherMarkSizePx`）、
  格子点の間隔は応答の`latitude_step_deg`・`longitude_step_deg`を中身に持たせたもの。行・列の番号は緯度・経度0から数えるので、地図を動かしても粗い刻みの格子点は同じ所に残る。
- **倍で描いて縮める**: 全体図の地図は`features/map/MapOverview/overview.ts: OVERVIEW_RENDER_SCALE`倍の大きさの地図として描いてCSSで縮める。
  約20km四方を映す粗い段の基礎地図のタイルには区の名前が無く、1段細かい段から載るため。pxで決まる見た目（地名の字・気象の記号の大きさ等）は
  その倍にして見た目の大きさを保つ。ただし気象の記号は、小さな丸を埋めないよう本体の地図より小さく描く（`features/map/MapOverview/overview.ts:
  OVERVIEW_MARK_SCALE`倍。間引きもその大きさで数える）。基礎地図と配信元のタイルは1段細かい段のものを取る。
- **範囲**: 中心と向きは本体の地図に合わせ、ズームは本体の地図より4段引いた値（今の画面の16倍の幅）で、丸の径が約20kmより狭くならないようにする
  （`features/map/MapOverview/overview.ts: overviewZoom`）。ズーム13あたりまでは今の画面の枠がいつも同じ大きさで、それより寄せると下限に当たり枠が小さくなる。
  下限は、約5kmおきのMSMの格子点の風の矢印が全体図に数本は入る広さ。今の画面の範囲は真ん中の枠で示す。全体図は操作を受けない（`components/BaseMap/baseMap.ts: createBaseMap`の`inset`）。
- **格子点**: MSMの格子点は本体の地図と1回の取得を共有し、全体図を出すズームでは全体図の範囲まで広げて取る
  （`features/map/MapOverview/overview.ts: overviewBounds`）。広げる範囲は全体図の丸を覆う箱で、丸はどの向きでも同じ範囲なので向きによらない——走行中に進む向きが変わるたびに取り直さない。配信元のタイルは全体図の地図を描くズームのタイルを地図が取る。

## 常設ヘッダーの天候表示（`WeatherPanel`）

`WeatherPanel`（常設ヘッダー）は**観測**（アメダス実測値。天気の晴れ・くもりだけは地点の推計気象分布）のみで構成し（天気はbackendが観測から導いたWMOコードで届き、
`amedasWeatherIcon.ts`がコードを分類してアイコンを選ぶ——分類と名前はbackendの宣言〔`domain/weather_display.py: WEATHER_CATEGORIES`〕が
生成物`vocabulary.ts`で配り、画面が持つのは分類ごとのアイコン〔夜に絵を変える分類は夜のアイコンも〕だけ）。バーの風の矢印は、地図の上の基準で風下を指し、地図が今当てている向き（`MapViewport`の`bearing`）の分だけ戻して回す（`lib/cardinalLabel.ts: downwindOnMapDeg`）。
走行中のバーには、走りの数字の右に風だけを出す。

バー（走行中は風）を押すと、どちらの画面でも上のバーのすぐ下の同じ所に、同じ中身（`WeatherDetail.tsx`）が開く（390pxの幅ではバーへ
並べる余地が無く、並べると警報のバッジが画面の外へ押し出される）。走行中は曲がる所の案内を覆うので、止まっている間に開いたものは、動き出したら閉じる
（`features/ride/rideFix.ts: isMoving`）。動いている間に自分で開いたものは閉じない。

- 上に今の観測値: 気温（体感温度）・風（最大瞬間風速）・直近10分間の降水量（24時間の降水量）。
- 下に今日か明日の1枚の図（`ForecastChart.tsx`。並べる値は`forecastDay.ts: forecastDay`が切り出す）。今日は今の正時から、明日は0時から、
  24時までを1本の時刻の横軸に収める。気象庁の天気・降水確率・最大風速の段・注意報級の時間帯（`GET /api/weather/area-forecast`）は
  気象庁の区切りのまま、格子点の気温と降水量（`GET /api/weather`）は1時間ごとに描く。降水量はその時刻までの1時間の量なので、棒は前の時刻との間に
  立てる。図に触れると、一番近い時刻の値を日の出・日没の所に出す。
- 格子点の値は利用者の地点の値でも予報でもないので、「計算値」と書き、(i)に`mapDisplay.modelValueDisclaimer`と格子点の方位と距離を出す。
  (i)には観測所名と観測の時刻も出す。時刻が応答の`latest_run_end`から先を含むなら、そこから先は前に出た計算の値だと但し書きを出す。
- どちらかが取れなければ、取れた分だけを描き、取れなかった旨の1行を出す。

観測値と警告（`useWeatherConditions.ts`）の取得の失敗は、間隔ごとの取り直しが決着するまで出したままにする（値の無いまま取り直すと
取得の仕組みは失敗を消して読み込み中へ戻すので、そのまま出すと取り直しのたびに印が消えて回復したように見える）。

## 暗黙の前提

- 名前付きソースを描くかどうかの追加条件（線状降水帯予測マップの窓等）は源泉のコマの規則で
  決まり、`useDynamicWeatherLayers.ts`がpayloadの有無へ畳む。描き方の宣言
  （`scene/groups/weather.ts`）は渡された`visible`・`payload`をそのまま使うだけで、
  「なぜそうなのか」を一切知らない。
- `frameIndexForTime`の許容誤差（`FRAME_RANGE_EPSILON_MS`=1秒）は「複数フレームから
  該当する1枚を選ぶ」用途専用であり、「常に1枚だけの現在値スナップショットを表示し続ける」
  キキクル系の性質とは噛み合わない。新しい「現在値スナップショットのみ」を持つ要素は
  共有タイムラインに乗せてはならない。**フレーム列は持つが予測が無い（観測だけ）要素**は
  その中間で、共有タイムラインに乗せたまま`observationIndexForTime`で選ぶ。
- `scene/groups/weather.ts`は「visibleとpayloadのどちらか一方でも欠ければ非表示」を
  常に守る。フェッチ未完了・取得失敗・選択時刻がデータ範囲外のいずれでも、古いフレームが
  一瞬でも見えないようにするための設計であり、この判定を呼び出し側で緩めてはならない。
- **JMAプロキシ配下のURLはすべて`jmaDelivery.ts: jmaProxyUrl(path)`で組み立てる**
  （タイルテンプレート・時刻一覧・GeoJSON・`scene/groups/weather.ts`の届く前の仮のURLの
  区別なく）。配信オリジン（`lib/tileBaseUrl.ts: tileBaseUrl()`）を付けるかどうかを
  呼び出し側の判断に委ねると、付け忘れた箇所だけがフロントのホスティング経由になる。
  常に絶対URLにする理由:
  `vectorTile`（洪水キキクル）はMapLibreがWeb Worker内で取得するため相対パスだと
  `new Request(url)`がWorkerのbase URLに対して解決できず例外になり、`rasterTile`も
  backend直接配信（`NEXT_PUBLIC_TILE_BASE_URL`）ではページと別オリジンになるため絶対URLが
  要る（`features/map/regionApi.ts: roadTileUrl`等と同じ仕組み、
  [静的レイヤー](static-map-layers.md)「タイルの配信元」参照）。
  時刻一覧・GeoJSONはMapLibreではなくアプリ自身の`fetch()`で読むが、同じく絶対URLにする——
  **タイルURLは時刻一覧が返るまで確定しない**ため、ここでフロントのホスティングを経由すると
  往復1つぶんが初回表示のクリティカルパスへ直列に乗る。`tileBaseUrl()`は`window`を参照する
  ので、モジュール直下の定数ではなく呼び出し時に評価する関数
  （`jmaDelivery.ts: jmaProxyUrl(path)`。時刻一覧のパスとコマのパスのテンプレートは源泉の
  `jmaElements`が持つ）として持つ。
