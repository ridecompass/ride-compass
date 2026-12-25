# 地図: 静的レイヤー・道路表示（frontend）

## 責務

タイル焼き込み済みの静的道路属性（路面・道路種別・農道・林道の荒れ具合・トンネル・一方通行・自転車レーン・停止
要因POI・補給休憩POI・事故・立ち寄り先）と管理DBの道の区分で塗る道の線を、どの層をどう描くかの宣言として持つ。
宣言を地図へ当てる層は[地図: 宣言と地図への当て方](map-scene.md)、表示と絞り込みを操作する一覧は[地図: 地図に表示する情報の一覧と凡例](map-overlay-controls.md)、
地図を押したときと小窓は[地図: 押したときと地図の小窓](map-popups.md)、色と濃さは[地図: 配色と濃さ](map-colors.md)が持つ。

**対象ファイル**

| ファイル | 責務 |
|---|---|
| `lib/mapDisplay/roadTracks.ts` | 道の線の層（画面の設定が配る`road_classes.map_layers`）の凡例の行（区分・その他／該当なし・データなし）と、道の区分が入る行（`lib/mapDisplay/roadTracks.ts: roadTrackRowOf`）。地図の線・地図の凡例・区間の小窓の区分が同じ行を読むので、同じ道が地図と小窓で同じ色・呼び名になる |
| `lib/valueMembers.ts` | 1つの区間が並べて持つ値（区分の組・タグに並んだ値）を区切りで分ける（`lib/valueMembers.ts: valueMembers`）のと、地図のタイルの値が並んだ値のどれかを持つかの式（`lib/valueMembers.ts: hasMemberExpression`）。区切りはbackendの生成物から読む |
| `features/map/scene/groups/roadLines.ts` | 道路の線（例: 路面の種類・トンネル・自転車レーン）を、路面タイルに焼いた層の値と`roadTracks.ts`の行から式へ組んだ配色と、道路の色を避け方ごとにしている間に詳細設定の道路の避け方を塗る線（下記「詳細設定の道路の避け方」）。**線レイヤーで分類を運ぶのは色だけで、太さは情報を持たず、線種が運ぶのは値が無いこと（タグが無い道＝「データなし」の破線）だけ**——1本の線へ複数の分類を載せると、色の意味が他方のON/OFFで入れ替わる。同時表示は横へ平行に割り付けて分ける |
| `features/map/scene/groups/roadTiles.ts` | 道の区間の線のタイル（生成物`region-tile-config.json`の`road_layers`の層ごと）の配信先と地図のソースの宣言。同じタイルを読む部品はソースを分け合う |
| `features/map/scene/groups/inspected.ts` | 詳細を見ている1本の道の強調と、地点・点の小窓が指す所の印。押した道の答えの線の形を自分のソースで描き、道のタイルを読まない |
| `features/map/scene/groups/regulationLayers.ts` | 道に規制を描く層（下の「道に規制を描く層」）。どの層も宣言（`lib/mapDisplay/regulationLayers.ts: REGULATION_LAYERS`）を読む同じ部品で、縞（通れない道）・帯（一方通行の通れる向き）・曲がる所の印・一時停止の丸を描き |
| `lib/mapDisplay/regulationLayers.ts` | 道に規制を描く層の宣言（backend の`mapDisplay.regulation`）の形と並びと、宣言の行から描く値を引く判断。地図の描き方と凡例が同じ宣言を読む |
| `features/map/scene/groups/footpaths.ts` | 歩行者用の道の層（backend の`mapDisplay.footpath`）。ルートに使わない歩道・階段・歩道橋等を、道の種類ごとに線の形（太さ・破線・薄さ）を変えて、地の明るさで選ぶ1色で描く。道路の色を避け方ごとにしている間は、宣言の段（`avoidanceLevel`）の色で描く。凡例の行は`features/map/scene/legends.ts: footpathLegendAxes`が同じ宣言から作る |
| `lib/mapDisplay/pointLayers.ts` | 点で描く属性（`lib/mapDisplay/pointLayers.ts: POINT_LAYERS`）と、点の値が入る行（`lib/mapDisplay/pointLayers.ts: pointCategoryOf`）・大きさの軸と行の半径・点の名前（`lib/mapDisplay/pointLayers.ts: pointPlaceName`）・束ねた代表点の中の名前のある点（`lib/mapDisplay/pointLayers.ts: pointMembers`）。地図の点・地図の凡例・点のポップアップ・道のりのグラフの印が同じ宣言を読むので、同じ点が地図とグラフで同じ色・呼び名になる |
| `features/map/scene/groups/points.ts` | 停止要因POI・補給休憩POI・事故・立ち寄り先の分類・配色・点の絵と枠・描き始める縮尺と積む順・束ねた点の数の文字と、同じタイルを分け合う条件・ルートの近くだけに絞る条件（下記「ルートの近くの点」） |
| `features/map/scene/groups/pointBasemapPois.ts` | 点の層の行が出ている間に基礎地図から隠す店・施設の種類 |
| `lib/mapDisplay/sidePoints.ts` | 近くの点の距離の上限（backendの`domain/map_display.py: SEGMENT_NEARBY_POINT_MAX_DISTANCE_M`を生成物から読む）・選んでいるルートの線と、点の位置をそれに当てた道のりと道からの距離（`lib/mapDisplay/sidePoints.ts: routeSide`） |
| `features/map/layers/pointIcon.ts` | 絵記号で描く点の、地図へ登録する画素。形は見本（`components/PointIconSwatch/PointIconSwatch.tsx`）の宣言を読む。**単体テストは持たない**（`sdfIcon.ts`と同じく、テスト環境のcanvasは2D描画を実装せず、形は座標の宣言そのもの） |
| `components/PointIconSwatch/PointIconSwatch.tsx` | 地図の点の見本。点の絵の形（行の色の角丸四角の枠に載せる白い線の絵記号と、枠を持たない標識の絵）の宣言と、
それを描く部品の列（`components/PointIconSwatch/PointIconSwatch.tsx: pointIconParts`）を持ち、地図へ登録する画素（`pointIcon.ts`）と見本（`PointIconSwatch`）が同じ列を描く。地図の凡例と区間の近くの施設のチップ（ルートの機能）が出すので共有の層に置く。部品の列を描く口（SVG は`IconPartsSvg`、地図の画素は`pointIcon.ts: drawIconPart`）は、天気の印（`components/WeatherMarkSwatch/WeatherMarkSwatch.tsx`）も使う。絵記号の名前は源泉の行が持ち、描き方の無い名前は型検査が落とす |
| `features/map/scene/groups/areaRasters.ts` | 面（色別標高図・土地被覆・起伏の陰影） |
| `lib/mapDisplay/landcoverClasses.ts` | 土地被覆のクラス（表示名・色・割合列・地図に塗るか）。backendのレジストリ由来の生成物（`landcover-classes.json`）を読むだけの薄い層で、凡例（表示専用の凡例`readOnlyLegends.ts`）と道のりのグラフの「公園・水辺」の帯が共有する。色は地図タイルの塗りと同じ値のため、凡例と地図がずれない。**凡例は塗るクラスだけ**（`lib/mapDisplay/landcoverClasses.ts: LANDCOVER_PAINTED_CLASSES`）——塗らないクラスを並べると色見本があるのに地図のどこにも無い表になる |
| `features/map/layers/mapLayers.ts` | レイヤーカタログ本体（`MapLayerDescriptor[]`）・地図上チップの最上位グループ（`features/map/layers/mapLayers.ts: MAP_OVERLAY_GROUP_ORDER`が正本。現在は道路/環境/スポット）判定・レンズの層の除外判定（レンズの層はチップに出ないので、名前・アイコン・説明を持たず、idと源泉の宣言だけを持つ。判定は`features/map/layers/mapLayers.ts: isLensLayer`）・`features/map/layers/mapLayers.ts: deriveFetchLayerStatus`（MapLibreのソースイベントを経由しないレイヤーのデータ状態判定）。静的なレイヤーは源泉の宣言（生成物`mapDisplay.ts: mapDisplay.layers`）の並びを列挙して組み、足すのはアイコン（`components/ui/icons/mapLayerIcons.ts: MAP_LAYER_ICONS`）と表示専用の凡例（`features/map/layers/readOnlyLegends.ts: READ_ONLY_LEGENDS`）だけ。道の線の層は画面の設定の`road_classes.map_layers`から、レンズの層は費用の軸の一覧から組む（`features/map/layers/mapLayers.ts: buildMapLayers`）。名前・略名・説明・(i)の文は源泉が持ち、説明の差し込み口だけを実行時の値で埋める（下記「説明文に実行時の名前を書き込まない」）。**`layers/`は`scene/`を読まない**（`scene/`が`layers/`を読む一方向） |
| `features/map/layers/layerText.ts` | チップの説明の文の差し込み口を埋める（`features/map/layers/layerText.ts: fillLayerText`。値が空の口は前後の文ごと出さない）と、事故の収録年の言い方（`features/map/layers/layerText.ts: coverageYearsLabel`） |
| `features/map/layers/routeArrowIcon.ts`・`components/ui/icons/icons.tsx`・`components/ui/icons/layerIcons.tsx`・`components/ui/icons/lucideIcons.tsx`・`components/ui/icons/marks.tsx`・`components/ui/icons/mapLayerIcons.ts` | ルート矢印・アイコン集（下記「本モジュールとの関係」参照）。`icons.tsx`はアイコンの土台（大きさの受け口・線の様式）と、操作・地点の自前の形、`layerIcons.tsx`は地図のレイヤーと費用の軸の自前の形、`lucideIcons.tsx`はlucideの形の包み、`marks.tsx`は戻る・閉じる・開閉等の操作の印（大きさを印が持つ）、`mapLayerIcons.ts`は源泉が宣言するレイヤーごとのアイコンの表（「地図に表示する情報」の一覧と、区間の小窓の層の値のチップが同じ表を引く。レイヤーを足すと型が書き忘れを止める） |
| `components/ui/icons/axisIconPalette.tsx` | 費用の軸のアイコンの固定のパレット（軸の定義が持つ`icon_id`→形。`components/ui/icons/axisIconPalette.tsx: axisIconFor`）。軸の定義はキーを選ぶだけで、形を足すにはここへ1件足す（任意のSVGの登録は意匠の揃いと無害化の費用が高い）。知らない・未設定の`icon_id`は汎用のアイコンにする。レンズの一覧の行・負荷のタブの行・区間の小窓と道の小窓の負荷が引く（絵の部品は`components/ui/icons/axisIconPalette.tsx: AxisMark`） |
| `features/map/layers/basemapRoadWidth.ts` | 背景の地図が道を描く太さ（道の種類ごとの式）を、路面タイルの道の種別で引く1つの式にまとめる（縞・帯と詳細設定の道路の段の線の太さと、参考の層を道の縁の外へずらす量）。背景の地図の道の種類の対応（背景の地図の決まりの写し）を持つ |
| `features/map/layers/regulationPatterns.ts` | 道に規制を描く層の絵: 通れない道の縞と、一方通行の帯の模様（線に沿って繰り返す絵）と、曲がる所の標識の絵（通れる向きの組ごと）と、種類を描く絵ごとの凡例の見本。色と寸法は層の宣言から作る。**単体テストは持たない**（`sdfIcon.ts`と同じく、テスト環境のcanvasは2D描画を実装しない） |
| `features/map/layers/sdfIcon.ts` | 地図の記号に使う単色シルエット（例: ルート矢印・落雷の記号）の描画の土台。白で塗った絵を`sdf: true`で登録し、色はicon-colorで付ける。canvasの2D描画が使えなければ投げる——空の絵を黙って返すと記号が地図から消えるだけで誰も気づけない。**単体テストは持たない**（テスト環境のcanvasは2D描画を実装しない。絵の中身は座標の宣言そのもので、写してもなにも守らない） |
| `features/map/regionApi.ts`（`features/map/regionApi.ts: roadTileUrl`/`features/map/regionApi.ts: pointTileUrl`） | ベクタタイルのURLテンプレート（`features/map/regionApi.ts: lensTileUrl`は[地図: レンズ・ルート色分け](map-axis-coloring.md)の管轄）。道の区間の線のレイヤーはどれも1つの配信（backend `GET /api/region/road-tiles/{layer}/...`）で、点のレイヤーもどれも1つの配信（backend `GET /api/region/point-tiles/{layer}/...`）。どちらもURLはレイヤー名（生成物`region-tile-config.json`の`region-tile-config.json: road_layers`・`region-tile-config.json: point_layers`の鍵）で組み、source-layer名も同じ一覧から読む。道の区間の線のレイヤーは一覧の値ごとに配り始めるズーム・出典・時刻で変わるかを持ち、`features/map/scene/groups/roadTiles.ts: roadTilesFrom`が一覧を回して配信先を作る（出発時刻を含む路面タイルのコマの印は、時刻で変わるレイヤーのURLにだけ載せる）。層を足しても frontend の手書きは要らない |
| `lib/tileBaseUrl.ts` | タイル配信元オリジンの決定（既定はフロント自身のオリジン＝rewrites経由、`lib/tileBaseUrl.ts: NEXT_PUBLIC_TILE_BASE_URL`設定時はbackend直接）。路面/POI/事故タイル・国土地理院の標高タイル（地形の陰影）・JMA動的タイル（[動的気象レイヤー](dynamic-weather-layers.md)）が共通に使う |
| `lib/backendRewrites.ts` | rewritesの向け先の組み立て（タイル類は`BACKEND_INTERNAL_URL`へ）と、開発機の画面を本番のデータで開く切り替えの判断（切り替えが入った開発サーバーのときだけ、タイルとAPIの`/prod/…`を本番のbackendへ向ける）・同じ Wi-Fi の端末から開くときの開発機の LAN の住所 |
| `next.config.ts`（`frontend/`直下） | フロント自身のオリジンへ来たタイル類（路面・POI・事故等）の要求をbackendへ転送するrewrites（向け先は`lib/backendRewrites.ts`）と、その転送を打ち切るまでの時間（`experimental.proxyTimeout`）。開発機の画面を本番のデータで開く切り替え（[setup.md](../../architecture/setup.md)「開発機の画面を本番のデータで開く」）も読む。e2eのビルドで型の検査を外す設定（`typescript`）も持つ（[run-checks/SKILL.md](../../../.claude/skills/run-checks/SKILL.md)「E2E・画面の撮影の走らせ方」） |

## タイルの配信元（`lib/tileBaseUrl.ts`）

ベクタタイルはMapLibreがWeb Worker内でfetchするため、URLは常に絶対URLでなければならない
（相対パスはWorkerのベースURLで解決できない）。`tileBaseUrl()`が返すオリジンは、
`NEXT_PUBLIC_TILE_BASE_URL`が設定されていればその値（backendへ直接取りに行く。フロントの
ホスティング経由の往復を省く）、未設定ならフロント自身のオリジン（`next.config.ts`の
rewritesでbackendへプロキシ）。`window`をSSR時に参照しないよう、モジュール定数ではなく
呼び出し時に評価する関数になっている。適用範囲は路面/POI/事故のベクタタイルに限らず、
国土地理院の標高タイル（地形の陰影。URLは源泉が配る。`region-tile-config.json: gsi`）・土地被覆ラスタ（`regionApi.ts: landcoverTileUrl`）・JMA動的タイル
（`jmaDelivery.ts`のURLテンプレート）も同じ関数でオリジンを決める。JMAの`targetTimes`
JSONや落雷の地点のGeoJSONのようにアプリのfetch()で読む小さなデータも同じオリジンを使う
（タイルのURLは時刻一覧が返るまで決まらないため、ここでフロントのホスティングを経由すると
往復1つぶんが初回表示へ直列に乗る。[動的気象レイヤー](dynamic-weather-layers.md)「暗黙の前提」）。

基礎地図はこの関数を通らず、画面が配信元（OpenFreeMap）のスタイル（`components/BaseMap/basemapStyle.ts: BASEMAP_STYLE_URL`）を
直に読み、中のタイル・スプライト・グリフも配信元の住所のまま読む。国土地理院の色別標高図もこの関数を通らず、源泉が配る
地理院の住所（`region-tile-config.json: gsi.relief.tile_url`）を直に読む。

**暗黙の前提**: backend直接にすると、API呼び出し（`lib/apiBaseUrl.ts`）と同じオリジンに
タイル要求が載る。backend前段がHTTP/1.1のままだとブラウザのオリジン単位の同時接続数上限
（6本程度）をタイル要求が埋め、API呼び出しが詰まるため、HTTP/2以上（多重化）で応答できる
構成でのみ設定する。

## 表示状態の渡し方（レイヤー専用のpropを持たない）

`MapView`が受け取る静的レイヤーの表示状態は`look.layerVisibility`
（`MapLayerId`→boolean）1つで、**レイヤーを足してもこのpropは変わらない**。レンズの層の
表示は選んでいるレンズ（`features/map/scene/sceneInputs.ts: SceneLook.lens`）と周りを出すか（`features/map/scene/sceneInputs.ts: SceneLook.surroundingsShown`）で決まり、レンズごとのpropを持たない
（[design-principles.md](../../architecture/design-principles.md)構造仕様3）。

レイヤー専用のpropを増やす形だと、型宣言・分割代入・再描画対象の列挙・依存配列・可視状態の
対応表へ同じ名前を書き足すことになり、**1箇所でも忘れるとチップはONで凡例も出るのに地図には
何も出ない**（タイル要求すら飛ばないためネットワークを見ても気づけない）。

同じ形は動的気象レイヤーのフック（`features/map/useDynamicWeatherLayers.ts`）の境界にも効いていて、
そちらも`MapLayerVisibility`1つを受け取る。

最初は何も点いていない——「明示的にONにして初めて出る」が地図レイヤーの原則で、保存するのは利用者が触った層の真偽だけ
（触っていない層は出さない）。防災の情報も同じで、危険はヘッダーの警報・注意報の札が今の位置とルートについて知らせる。

## レイヤーを1枚足すときに触る場所

源泉（backendの`domain/map_display.py: _LAYER_SPECS`）へ描き方以外の宣言（種別・情報源・性質・名前・説明・(i)の文・最初に隠す行。
一次属性を描くレイヤーの名前は属性の名前で、書かない）を1件、
アイコンの表（`components/ui/icons/mapLayerIcons.ts: MAP_LAYER_ICONS`）へ1行足し（表示専用の凡例があれば`readOnlyLegends.ts`の`READ_ONLY_LEGENDS`へも）、そのレイヤーの描き方を
家族の宣言（`features/map/scene/groups/*.ts`。道路の線なら`roadLines.ts`、点なら`points.ts`、
面なら`areaRasters.ts`）へ足す。描き方の分類・色が源泉（backendの一次属性カタログ）の行で
決まる家族では、源泉へ1行足せば宣言が導かれる。新しい家族そのものを足すときだけ、
`buildScene.ts`の家族の並びへ1行足す。アイコン・表示専用の凡例は`mapLayers.ts`、情報源・説明は源泉の宣言、
重なりの段は家族の宣言が持ち、**描画側に
レイヤーidの対応表を持たない**——対応表に書き足す形だと、忘れても汎用の既定値で描けて
しまい「他のレイヤーと見分けが付かないアイコン」「状態ドットが永久に出ない」「初回描画だけ
重なりがずれる」という、画面を細かく見ないと気づけない壊れ方になる。アイコンの表はレイヤーの名前を
全部持つ型（`Record`）のため、書き忘れは型検査が落とす。源泉の宣言の過不足と説明の書き忘れは生成の時点で落ちる
（`map_display.py: MAP_LAYERS`）。

**描き方の宣言の書き忘れだけは機械が検知しない**。記述子だけ足すと、一覧の行はONになり凡例も
出るのに地図には何も出ない。

## 説明文に実行時の名前を書き込まない

レイヤーの説明は、何が分かるかの短い説明（`description`。行のtitle）と、それに続ける補足（`panelHint`）に分けて持ち、行の▾は
短い説明を頭の文に、補足（1文ずつ「・」の行）を次の行からつないで出す（`features/map/view/overlayChips.ts: overlayChips`）。補足は短い説明を繰り返さない。データの出どころの名前は
▾の説明に書かず、地図の出典の表示に任せる。説明は源泉（`domain/map_display.py: MapLayerSpec`。道の線の層は道の区分の定義の要約と補足）が文として持ち、実行時の応答（画面の設定・
費用の軸の一覧）から来る値だけを差し込み口（`domain/map_display.py: LayerTextSlot`。例: 事故の収録年・ルートの線を塗れるもの）にする
（[設計原則](../../architecture/design-principles.md)「1つの値の中で混ざるときは、部分ごとに問う」）。口を埋めるのは画面（`features/map/layers/mapLayers.ts: buildMapLayers`）で、値が空の口は前後の文ごと出さない。
ルートの説明が並べる塗れるものは、レンズの選択肢と同じ並び（総合と費用の軸のレンズ）の名前から作る——費用の軸は管理APIで
足し・改名されるため、名前を文に直書きすると運用で黙って嘘になる。

コードの宣言にある事実（凡例の行の名前・順序の色の両端の呼び名・点の大きさ・予測が届く先）も文に写さず、源泉が文を組むときに
宣言から引く（`map_display.py: _size_text`、`weather_elements.py: forecast_reach`）。道の線の層の説明と行の説明は、
管理DBの区分の名前と条件から組む（`domain/road_class_catalog.py: road_class_catalog`）。凡例の行の説明に、元のデータの名前
（OSM のタグ・Overture Maps の分類等）は書かない（使う人の判断に要らないため）。凡例の見本が示す見た目（色の灰・破線）と、画面の部品の名前・位置は文に書かない。

## 道路の線と道に規制を描く層（`scene/groups/roadLines.ts`・`scene/groups/regulationLayers.ts`）

「道路情報」の各層（画面の設定の`road_classes.map_layers`。分け方1つが層1つ）は**それぞれ独立した線レイヤー**で、同じベクタソースを
共有する。道ごとの層の値（区分の鍵か「データなし」）はbackendが決め、路面タイルに層のidのプロパティとして焼く（区分の外の道は
持たない。ルートの区間の帯も同じ値を持つ）。地図はタイルの値を読んで塗るだけで、区分の条件を当てない。路面タイルは
生成物`region-tile-config.json`の`road_layers`の路面タイルの`min_zoom`から読み、どのズームも値が同じでつながる道をつないだ
地物（フィーチャーごとの値を置くレンズ・押した道は`ROAD_TILE_MIN_ZOOM`から）。`scene/groups/roadLines.ts`は層ごとに色式・
不透明度式を宣言する——**どちらの色の意味も、もう一方のON/OFFでは変わらない**。太さは全レイヤー共通で源泉が配る値
（`mapDisplay.road.lineWidthPx`）を使い、線種は「データなし」の破線にだけ使う。凡例で隠した行は絞り込み（`filter`）で落とし、
データなしの道は実線から落として破線だけの線で描く。タイルの取得の状態は、出ている道の線の層のチップの状態ドットに出る。両方ONのときは
下記の並列トラックが横へ分ける。押した道の小窓が出す層の行は、押した所に近い道の答えの層の値（地図が今塗っている路面タイルのコマの印を送り、backend が同じ値で求める。古い印で断られたら小窓は開かず、コマの一覧を読み直す）から引く（`MapView/mapTaps.ts`）。

**詳細設定の道路の避け方**: 「地図に表示する情報」の道路の色を避け方ごとにしている間（[地図: 情報の一覧](map-overlay-controls.md)「道路の色」）、出している層の
凡例で隠していない行の道を、今の詳細設定の道路の避け方（`lib/roadAvoidance.ts: avoidanceLevelOf`。選んでいない行は既定の段）の色で不透明の線で塗り、
層の区分の色の線（実線・データなしの破線）は描かない。下の基礎地図はそのまま出す。詳細設定の道路が画面に見えているかによらず、塗る行が1つでもあれば塗る。段の名前・並び・色（明るい地と暗い地の別）は画面の設定の`road_classes.avoidance.levels`が配り、行の鍵は`<タイルのプロパティ>.<値>`なので、
画面は段も行も名指さない。道の値に当たる行の段を費用と同じに組んだ段（層の中は強い段（同じ強さなら行の並びで先）を取り、層どうしは段の数を足して、配られた段の数の
両端で止める。強さの順位と段の数は画面の設定の段の`strength`・`step`。段の数の無い段＝通らないは必ず効く）の色を式で決める。組むときは
塗らない行（凡例で隠した行・出していない層の行）も数え、塗る道を選ぶのは塗る行だけ——色は、ルートの探索がその道に掛ける段と同じになる。
同じ組み方をbackendの探索（`domain/road_avoidance.py: road_avoidance_masks`）も持つので、backendが出す表（`types/generated/road-avoidance-expectations.json`）の
全行で、この式の色がbackendの組んだ段の色になることを`roadLines.test.ts`が見る（testing-frontend.md「パターン11」）。色を
持たない段（通る）の道は、色の付く段より沈む灰（`palette.semantic.road_avoidance_unset`）で塗る（塗らないと、道があることも消える）。
選べない行（0次ハードフィルタ。いつも通れない道。行の`section`は路面タイルの`hard-filter`）も同じ式で通らないの色に塗る。この行は道の線の
層に無いので、区分を塗っている層が1つでもある間は、どの区分の道でも塗る（道の凡例には並べない。
`lib/roadAvoidance.ts: avoidanceChoiceOf`・`features/map/view/useRoadAvoidanceColoring.ts`）。道の区分と規制の決まりを名前で結ばない。自転車の通行規制の縞は上に重なるので、縞を出している間は縞が見える。
太さは背景の地図がその道を描く太さ（下の「背景の地図の道の太さ」）。チェックした行は端末に覚え（既定は無し）、
チェックした行が1つでもある間だけ塗る（`features/map/view/useRoadAvoidanceColoring.ts`）。一覧の段ごとのチェックを外した段は、組んだ段がその段になる道を
塗らない（[地図: オーバーレイ・凡例](map-overlay-controls.md)「道路の色」）。

**道に規制を描く層**（地図の層「自転車の通行規制」と「警察の規制情報（参考）」。backend の宣言`mapDisplay.regulation.layers`）:
どの層も同じ形の宣言を持ち、同じ部品（`features/map/scene/groups/regulationLayers.ts`・絵は`features/map/layers/regulationPatterns.ts`）で
描く。宣言は、読む道の区間の線のタイル（`roadLayer`。ルートが守る規制は路面タイル、参考の層は参考の層のタイル）と、行（規制の種類）を引く
プロパティ（`kindProperty`。ルートが守る規制は路面タイルが焼く0次ハードフィルタの名前、参考の層は種類の名前）と、種類ごとの名前・描く絵
（`mark`）・そのプロパティの値（`values`）と、層ごとの色・置き場所・曲がる所の描き方・押したときの文を持つ。行の値を持つ線には縞を、生成が
辿れる向きを持つ線（`mapDisplay.regulation.oneWayProperty`）には薄い帯と、その向きを指す山形を、道の線に沿って繰り返す絵（`line-pattern`）で
重ねる。辿れる向きを持つ道は通れるので、縞は描かない。置き場所は、ルートが守る規制は道の上に背景の地図の道の太さで、参考の層は道の縁の外
（区間の向きの左）へずらして細く（宣言の`beside`）描く。曲がる所は、ルートが守る規制は路面タイルが焼く標識の点（`turn.property`の通れる
向きの組と、`turn.bearingProperty`の入る向き）に、組ごとの丸に矢印の絵（組の全部と通れる向きは`turn.values`から作る）を入る向きに合わせて
回し、交差点の手前の左へずらして置き（ずらしは絵と一緒に回る）、参考の層は白抜きの丸で描く。一時停止は塗った丸。曲がる所と一時停止は
密な点なので、寄せた縮尺（`features/map/regionApi.ts: DENSE_POINT_MIN_ZOOM`）からだけ描く。道の線の層・レンズの線より上の段
（`restriction`）に、宣言の並びで描き、道の両側の線（ルートの好む・避けるの区間の印）と破線（値の無い道・つなぎ目）は使わない。
参考の層は、時間を決めた規制も時刻によらず描く。規制の線と印は押しても開かず、規制の中身は道と区間の小窓の「規制」のタブが出す（[地図: 押したときと地図の小窓](map-popups.md)）。
出典はその層のタイルのソースに付け、層を出している間だけ出る。小窓が規制を出している間は、層を出していなくても、同じ出典を付けた
何も描かない空のソースを読むレイヤーを出して出典を出す（`features/map/scene/groups/regulationLayers.ts: regulationGroup`。タイルのソースを読む
レイヤーで出すと、層を出していない間もタイルを引く）。凡例は層ごとに絞り込める行で、どの種類の値でもない縞の行（宣言の`rest`。
ルートが守る規制の、いつも通れない道）と、種類ごとの行を並べる（`scene/legends.ts: regulationLegendAxes`）。種類の行の名前は種類の
宣言が持ち、見本と説明は種類を描く絵が持つ。見本は地図と同じ色と形の模様を見本の高さへ縮めて繰り返す（標識・丸の行は、地図と同じ形を
地図と同じ大きさで見せる）。行を隠すと、縞と点の印は隠した種類の値を絞り込みで落とし（どの種類の値でもない縞の行は、どの種類の値でもない
縞を落とす）、帯と標識は、その絵で描く種類が全部隠れたときに層ごと出さない。絞り込みは表示だけを変え、ルートには効かない。最初に出す層は
宣言で決め（`domain/map_display.py: MapLayerSpec.initially_shown`）、種類の行は最初はどれも出す。表示の入り切りは、
利用者が触った層の値だけを端末に覚え、触っていない層は宣言の値で出す（`features/map/layers/mapLayers.ts: INITIAL_LAYER_VISIBILITY`の上に重ねる）。

**背景の地図の道の太さ**: 縞・帯と詳細設定の道路の段の線は、背景の地図がその道を描く太さ（縁取りを含む）で描く。地図が背景の地図を読み込むと、
道の種類ごとの太さの式を、路面タイルの道の種別で引く1つの式にまとめて状態に持つ（`features/map/layers/basemapRoadWidth.ts:
basemapRoadWidthExpression`。道の種類ごとに層を分けると、層の数だけ描く重さが増える）。太さは、層をまとめる前の配信元の層から読む（`features/map/layers/mapStyleOps.ts: deliveredBasemapLayers`）。背景の地図の道の種類の対応は背景の地図の決まりの
写しで、背景の地図の語彙を持つ画面に置く。式は太さから値を作る写しを受け、参考の層は同じ式で縞・帯と当たりの線を道の縁の外へずらす（参考の層の
タイルも道の種別を載せる）。背景の地図を読み込むまでと、太さの式を読めない背景の地図（書き方が変わった）では、縞・帯と段の線を
地図のライブラリの既定の太さで描き（縞は安全の印なので消さない）、参考の層は太さ0の道の脇へずらし、読めないことをログへ残す。

区分に当てはまらない道は2種類を分ける。**事実の無い道は「データなし」**（値が無い。薄い灰の破線、刻みは`mapDisplay.noDataDash`）、
**事実はあるが区分の外の道は「その他」**（値はある。薄い灰の実線）。分けるかは層が決め（`has_no_data`）、分けない層は「データなし」の
行も破線も持たず、区分の外の行を「該当なし」と呼ぶ。

**値のある道が少ない層は、値の無い道の行を最初は凡例で隠して始める**（層の`hide_missing_rows`）。郊外では路面のタグが無い道が
8〜10割あり、自転車レーンは当てはまる道が数％しか無いので、値の無い道の線が値のある道を埋もれさせる。隠す行の鍵は`scene/legends.ts: initiallyHiddenLegendKeys`が
層から決め（データなしを分ける層ならデータなし、分けない層なら該当なし。天気のチップの、源泉が最初は隠すとした要素の行も同じ関数が足す）、隠した行の保存先の既定にする。保存先は利用者が
触った軸だけを空の並びも含めて覚え、触っていない軸（あとから足した層も）は最初に隠す行のまま読む
（`view/useMapView.ts`が保存値を最初に隠す行の上に重ねる）——空にした軸を保存先から消すと、出した行が次の訪問でまた隠れる。

## 並列トラック分離（`scene/groups/roadLines.ts`）

同じ道路ジオメトリへ複数の線を重ねると、後から描いた方が前を覆い隠す。`line-offset`で
道路と平行な複数トラックへ横並びに分離する——**出ている本数から対称に割り付ける**ので、
どれかをOFFにすると残りが自動で中央（実際の道路の位置）へ寄り直す。間隔は線の太さより
狭くして隣どうしをわずかに重ねる（離すと1本の道が複数に見える）。

## 出典表記（`domain/map_display.py: ALWAYS_SHOWN_ATTRIBUTIONS`）

MapLibreはソースへ渡した`attribution`を**そのソースが地図に載っている間だけ**出す。レンズ・
ルートの計算・常設の表示（ヘッダーの天気・警戒度バッジ）へ常時使っているデータ（道路網・標高・事故・土地被覆・
気象庁の観測と警報・風のMSM・暑さ指数・地点の検索で引く住所の区画等）の出典をソース側へ付けると、
そのレイヤーを消した瞬間に出典も消える。常時使うデータの出典はbackendが一覧として宣言し（生成物`mapDisplay.ts: alwaysShownAttributions`）、`components/BaseMap/baseMap.ts: createBaseMap`が
AttributionControlの`customAttribution`へ渡して、どのレイヤーを出しているかと関係なく出す。データ源を足す人は
backendの同じ場所で出典も足す。ソース側の`attribution`に
残すのは、そのレイヤーを表示している間だけ関係する外部データ（色別標高図・参考の層の警察の台帳の交通規制等）。気象レイヤーはソース側に出典を
持たない——描くデータの提供元（気象庁・MSMを配るOpen-Meteo）は常設の表示でも常に使っており、常時表記が既に出している。

地理院・警察庁・気象庁の公共データ利用規約（PDL1.0）は、出典とは別に**加工した旨**の記載を求める。
MSMを配るOpen-MeteoのCC BY 4.0も、リンク付きのクレジット・ライセンスへのリンク・変更した旨を求める。
立ち寄り先（Overture Mapsの地点）の出典も同じ一覧に置く。出どころごとの表示が要り、行は出どころの表（`domain/map_display.py: OVERTURE_PLACE_SOURCES`）の全部から組む（取り込んだ版に無い出どころも並ぶが、多く出す側にだけ外れる）。FoursquareのApache 2.0が求める
ライセンスの写しとNOTICEの全文は、`frontend/public/licenses/`に置いたファイル（`/licenses/…`で配られる）へ行からリンクする。
標高タイルからは勾配を、事故点からは区間ごとの件数を、アメダスの観測と推計気象分布からは常設ヘッダーの天気を導き、警報の区域の境界は簡略化し、気象庁の配信タイルは欠けたズームを隣のズームから
補い、降水のタイルは色をアプリの段の色へ塗り替え、MSMの格子は地点・時刻へ補間しているため、常時表記はこの文言を含む。暑さ指数は最寄りの地点の予測値と
提供元のサイトが掲げる指針の段階で出す（値を変えない）ので、出典だけを書く。規約が示す書き方は記載例で、
書式（括弧・語順）は定めていない（警察庁ウェブサイト利用規約の「出典記載例」。2026-09-27に確認）ので、表記の括弧は
画面の文言の決まり（短い名前の補足は「（）」。`docs/architecture/design-principles.md`「UI仕様」）に従う。

基礎地図（OpenFreeMap / OpenMapTiles）は常時表記へ書かない——配信元のTileJSONが`attribution`を
持っており、MapLibreが同じ場所へ出す。書くと同じ出典が2回並ぶ。

表記は既定で折り畳まれている（ⓘのみ）。展開の状態は`styledata`/`sourcedata`のたびに畳み直す
（`components/BaseMap/baseMap.ts: createBaseMap`）。展開している間だけ、右下の出典の置き場を地図の下端の操作（元に戻すボタンの列・現在地ボタン）より
前に出す（`globals.css`）——出典は数行に折り返し、そのままでは操作の下に隠れて読めない。

## ルートの近くの点（`groups/points.ts`）

道に付く層（負荷で塗った周りの道と点の層）は、ルートを選んでいる間はルート沿いだけに出し、「地図に表示する情報」の「見た目」の表示する範囲で
地図全体（端末に保存する。既定はルート沿い）を選んでいる間だけ地図全体に出す。ルートの区間が確定するまでは地図全体に出し、ルート沿いは選べない。判定は地図の見え方（`features/map/view/useMapView.ts`）の1か所が持ち、
地図へは`features/map/scene/sceneInputs.ts: SceneLook.surroundingsShown`で渡す。地形・天気・災害の層は道の外に広がるものを見るので絞らない。

点の層は、ルート沿いだけに出す間、「地図に表示する情報」で出している層（見出しのチェックと内訳の行の両方に従う）の点のうち、選んでいるルート全体の線（地点の並びを編集している間は、編集している線）から
`lib/mapDisplay/sidePoints.ts: SIDE_POINT_MAX_DISTANCE_M`以内のものだけを描く。区間を選んでも、走行中でも、絞る線はルート全体のまま変えない
（通り過ぎた所の店へ戻る使い方も残す）。近いかは MapLibre の`distance`式で決める（backendへは問い合わせない）。絞り込みの線は候補を選び直したときだけ
組み直し、走っても当て直さない。点を押すと、点の位置をルートの線に当てて道からの距離を出し、走行中は現在地からの残りも出す。往復のように同じ道を
2度通るルートでは、走った距離から続く側に当てる（当て方は走行中の現在地と同じ`lib/routeProgress.ts: locateOnRoute`）。

## 道路の線に出す分類（`lib/mapDisplay/roadTracks.ts`）

タイルには区分へ束ねる前の事実の値が焼き込まれている（例: `surface`［路面の種類］・`highway`［道路種別］）。線の層・区分・
色・呼び名は管理DBの道の区分が持ち、画面の設定の`road_classes.map_layers`で配られる。画面は区分の条件をタイルの値へ当てて
線を塗り、層をグループへ入れる鍵（中分類）とアイコンの鍵も配られた値から引く——知らない中分類の層はどのグループにも入れず、
知らないアイコンの鍵には道路の絵を出す。区分を取れるまでは道の線の層を出さない。
地図の凡例・道のりのグラフの凡例・区間の小窓（「道路」のタブ）は、区分の略名（配られた`short_label`。無い区分は名前）を見せ、読み上げは名前のままにする
（`components/ui/ShortLabel/ShortLabel.tsx`）。道の小窓・条件の板の道路タブ・（i）の説明は名前で出す。

**線で描く分類を足すときは、「他の分類と独立して決まる事実」であること。** 粒度違い・合成の
再掲（路面の区分を2値へ粗く束ねたもの、区分と等級を合成したもの）は足さない——「路面の種類=砂利」
かつ「舗装/未舗装=未舗装」のような組み合わせは常に矛盾するか冗長になり、絞り込みとして
情報を増やさない。路面の種類（surfaceタグ）と農道・林道の荒れ具合（tracktypeタグ）は別のタグで、
片方だけが付いた道が多いため、別々の線として並べる。

**ユーザーが色分け軸を選ぶUIは持たない。** 絞り込みと色の選択を同じ画面へ同居させると、
絞り込んだ結果1色しか出ない軸を選べてしまう（情報量ゼロの表示になる）。

**分類は、OSMタグを網羅する体系ではなく「走りやすさの違いが出る単位」へ束ねたもの。**
凡例が一目で読める数に抑え、稀な値は分類を持たない側（薄い表示）へ落とす。**値が一覧に
無いのは見落としではなく、束ねないと決めた結果である。**束ね方は管理DBの区分そのもので、地図の行は区分を1行ずつ塗る。

**線の束ね方から、生のタグの値の呼び名を導出しない。** 線の行は複数の生タグ値を1行へ
束ねる（多対一。自転車レーンの行は複数のタグの組み合わせ）のに対し、道の窓の事実は1値につき1ラベルを要る。粒度が違うので、値ラベルは
`domain/material_catalog.py: MaterialSpec.value_labels`（生成物`material-catalog.json`）から引く。
区分は材料に持たないので、行の名前は区分が、材料の値の呼び名は材料カタログが持つ。

## 点で示すもの（`features/map/scene/groups/points.ts`）

トンネル・一方通行・停止要因POI・補給休憩POI・事故は、backendが既に1つの分類値
（`kind`=列挙文字列、`tunnel`/`oneway`/`involves_bicycle`/`fatal`=真偽値）へ変換済みの
プロパティを読む。道路の線の分類のように複数の生タグ値を束ねる必要はない。

分類値の一覧はbackendが正で、フロントは色とラベルを与えるだけ。**backendが種別を1つ足した
のにフロントが古いままだと、その地物は`baseFilter`に弾かれて地図から完全に消える**（凡例にも
出ないため「データが無い」としか見えない）ため、分ける条件は源泉の表示の行（生成物
`types/generated/primaryAttributes.ts: display_axes`の値）から導き、行と種別の一覧が一致することはbackendが
読み込みの時点に全種別で確かめる（`domain/primary_attributes.py: check_point_rows`）。凡例の行は種別と1対1ではない——利用者から見て区別する意味の無い種別（車道用の踏切と
歩道・自転車道用の踏切）は1行へまとめる。色分け式には各種別がそのまま載るため、地図の
見た目とポップアップの語彙は種別ごとに正しく出る。

**点の形も源泉が決める。** 点は先頭の軸の行が持つ絵記号の名前（`domain/registry.py: DisplayCategorySpec.glyph`。点の先頭の軸の行の全部が持つ）で描く。
名前のプロパティを持つレイヤー（補給・休憩等）は、行の色の枠に白い線の絵記号を載せる（例: コンビニ＝袋・トイレ＝WC）。
名前のプロパティを持たないレイヤー（停止要因・事故）は
枠を持たない、日本の道路標識に似せた絵で描く（例: 一時停止＝赤い逆三角に「止」、踏切＝黄色のひし形に電車。
絵の形は`components/PointIconSwatch/PointIconSwatch.tsx: POINT_GLYPHS`が持ち、色は`domain/display_palette.py: SEMANTIC_COLORS`の標識の色を読む）。
この層は、宣言した描き始める縮尺（`domain/registry.py: PrimaryAttributeSpec.point_min_zoom`）より引いた縮尺では描かない——道に沿って並ぶ
信号や事故を引いた縮尺で描くと、地図が絵で埋まる。
事故の「死亡事故か」は絵の大きさで示し（`lib/mapDisplay/pointLayers.ts: pointIconScales`。凡例の見本も同じ倍率を読む）、凡例の見本も地図と同じ絵で出す。
絵は行ごとにsceneの絵として宣言し（`scene/groups/points.ts: pointImagesOf`。出している層の分だけ宣言するので、隠した層の絵は描かない）、記号は行の値から絵の名前を引く——丸のレイヤー（`circle`）は
MapLibre の重なりの判定に加わらないので、点はどれも絵の印で描く。
近い点はタイルの側で凡例の行ごとに代表点へ束ねて届く（[静的道路属性](../backend/static-road-attributes.md)「点のタイル」）。
**重なる印は地図が省く**: 点の層は MapLibre の重なりの既定（ほかの記号とぶつかる印は描かない）を上書きしない（`scene/groups/points.ts: pointLook`）。
束ねは層ごと・凡例の行ごとなので、層をいくつも出すと1つの升に行の数だけ代表点が重なるが、地図はそのうち先に置いた印だけを描く。
省いた点は寄せて重ならなくなると出て、押せるのは描かれた点だけである。印は上に積んだ層から置かれるので、宣言の残す順
（`domain/registry.py: PrimaryAttributeSpec.point_priority`）の大きい層を上に積む（`scene/groups/points.ts: STACKED_POINT_LAYERS`）。
層どうしは停止要因 → 補給 → 立ち寄り先 → 事故の順に残す（走る前に知りたいのは、どこで止まるか）。
同じ層の中は、残す順の鍵（`symbol-sort-key`。小さい鍵の印から置かれる）で決める。宣言した軸（`domain/registry.py: PrimaryAttributeSpec.point_priority_axes`）が
あればその行の順（事故は死亡事故を先、その中で自転車の事故を先。補給の点は種類の行の順で、引いた地図でも自販機の束がコンビニを隠さない）、軸で決まらなければ束ねた点の数の多い印を先に残す（`scene/groups/points.ts: sortKeyExpression`）。
鍵が式なので、地図は層のタイルをまたいで鍵の順に置く（MapLibre の `src/style/pauseable_placement.ts` が、鍵が定数でない層のタイルの印をまとめて並べる）。
点は基礎地図の文字とも重なりを判定し、基礎地図より前面に積まれるので、点の印を残す。
2点以上を束ねた代表点には点の右へ数を出す（同じ印の文字なので、印が省かれれば数も出ない。数は押せない）。絵記号は点の先頭の軸の行の全部に、行ごとに違う絵で付ける——絵の無い行は描けず、一部の行だけ形が違うと、形が分類の意味を
持ってしまう（backendの`test_registry.py`が確かめる）。地図が行の値ごとに見本と同じ色・同じ絵記号の絵を引くことは
`scene/legends.test.ts`が確かめる。

**点の不透明度はレイヤーごとに源泉が宣言する**（一次属性の行の`point_opacity`、無ければ既定。`domain/map_display.py: POINT_OPACITY_BY_ATTR`。生成物`mapDisplay.point.opacityByLayer`）。
画面は自分の名前で引くだけで、点の種類の名前で分岐しない。点のレイヤーを足して宣言に無ければ、生成物の型で型検査が落ちる。

**死亡事故かは円の大きさでも示すが、絞り込みの軸としても独立に持つ。** 大きさは「死亡事故だけを
残す」操作にはならない。事故の相手の軸とANDで効く。

路面ポップアップ（`features/map/MapView/roadFacts.ts`）の`smoothness`の値→表示名も
同じ考え方で、正本はbackendの`domain/material_catalog.py: MaterialSpec.value_labels`。生成物
（`material-catalog.json`）から引く（手書きで持つと、同じ値を地図のポップアップと
backendの宣言で別の呼び方をすることになる）。

道路名（OSMの`name`/`ref`）は**対訳表を持たない固有名詞**のため、この経路には乗らない。
テキストとして先頭行へ出す（`roadFacts.ts`が取り出し、`RoadInspectorPopup.tsx`がReactで描く。どの道かを決める情報で、路面・属性はその道の性質）。
片方だけ持つwayが多いため、両方あるときだけ1行へ畳む。

| レイヤー | ソース | 独立/共有 |
|---|---|---|
| 道路の線（例: 路面の種類・道路の種類・トンネル） | `ROAD_LINE_SOURCE_ID`（同じソースを分け合う） | 独立レイヤー（並列トラック対象） |
| 点（例: 停止要因POI・補給休憩POI・事故） | 自分の`tile_kind`が指す点のタイルのソース（`points.ts: POINT_TILE_SOURCES`。生成物`region-tile-config.json`の`region-tile-config.json: point_layers`から1タイルに1つ作り、source-layerも同じ一覧から引く） | 同じタイルを2つ以上のレイヤーが分け合うとき（例: 停止要因と補給）は、先頭の軸の値の集合で分ける（`baseFilter`）。1つしか読まないタイル（例: 事故）は独立 |

停止要因POIは**バックエンドで交差点単位にまとめられた点**が届く（[静的道路属性](../backend/static-road-attributes.md)）。
1つの交差点に立つ複数の信号ノードは1点で、位置は交差点の真ん中になる。届く`kind`は取込時の
値だが、横断歩道位置に立つ信号（`crossing`＋`crossing=*signals*`）は信号として届くため、
凡例の「横断歩道」に残るのは信号を伴わない横断歩道だけである。まとめる単位は凡例の行で、
凡例で同じ行に入る近くの点（車道用と歩道・自転車道用の踏切）は1点で届く。補給休憩POIは交差点ではまとめない。
どちらも、そのあとタイルの升目で凡例の行ごとに束ねて届く（上記）。

自販機は「飲料自販機」と「自販機（種類不明）」の2つに分かれて届く。前者は`vending`タグで
飲食物と分かるもの、後者はタグが無く判断できないもので、口に入らないものを売る機械は
そもそも配られない（[静的道路属性](../backend/static-road-attributes.md)）。2つを別の行に
分けるのは、同じ確からしさに見せないため。

補給休憩の説明文（`domain/map_display.py`の`panel_hint`）は、コンビニがチェーンの店だけであることと、どれも閉店・撤去に
データが追いついていないことがあると書く（コンビニはOverture Mapsの地点のうちチェーンの店から、ほかはOSMから出る）。OSMの自販機・トイレ・給水・駐輪場は、
関東全域の抽出（2026-08）で5年以上編集されていないものが58〜59%あった（実地の確認日のタグ`check_date`・`survey:date`は
2〜11%にしか付かないので、最終編集日時で見た）。Overtureの地点は営業中かの情報をほぼ持たない。

点の色も[地図: 配色と濃さ](map-colors.md)「地図全体で共有する配色の読み方」に従う。負荷の材料になる
分類も、評価配色（緑〜赤）ではなく中立の色相で分ける。

各レイヤーの凡例の行は`scene/legends.ts`が宣言から出し、地図の絞り込み式は同じ宣言から
各グループ（`scene/groups/*.ts`）が組み立てる。同じタイルを分け合う点（停止要因・補給）は、
凡例で何も隠していない間も自分の種別だけを通す条件を常に持つ（`points.ts: baseFilter`）。
**凡例に出す行はどれも、チェックを外すとその行の地物だけが消える**（受け皿の「その他」「データなし」も含む）。
消せない行や隣の行まで巻き込む行があると凡例のチェックが地図と食い違うため、道の線・点・自転車の通行規制の凡例の全行に対して
`scene/legends.test.ts`がMapLibreと同じ評価器で確かめる（レンズの段は実行時の費用の軸の一覧から来るので、段の組み立てを
`view/lens.test.ts`と`groups/axisLines.test.ts`が見る）。
レンズの線は費用の軸の一覧（実行時フェッチ）から関数的に組み立てる（`features/map/costLens.ts: costLenses`）
——ビルド時静的リストの手書き列挙ではない。

## 面で出せるもの・出せないもの

**面（空間フィールド）として出せるのは、道と無関係にその場所の値が決まるものだけ。**
気象（降水・風・気温）は道が無い所にも値があるため面になる。一方、勾配・路面・道路種別は
**道（way）そのものの属性**で、「道から独立した勾配の面」という概念が存在しない。
道の属性を無理に格子へ均すと、1つのセルに登りと下りが同居して0付近へ潰れ、
値があるのに何も無いように見える。

## 交差点密度は地図上の独立可視化レイヤーとして提供しない

交差点のノードは地図に出ない。点のタイルが焼き込むのは分類器が種別（`node_kinds.kind`）を
付けた点だけで、ただの交差点はどの種別にも当たらない（交差点の数は道ごとの材料`intersection_count_per_km`としてだけ持つ）。

## 本モジュールとの関係が薄いファイル

- `routeArrowIcon.ts`（周回ルートの順回り/逆回り矢印、選択中ルートにのみ描画）は
  「選択中ルート」に紐づく動的データを扱う。対象ファイル表に含まれているが、責務としては
  [ページ構成](page-composition.md)・[地図: レンズ・ルート色分け](map-axis-coloring.md)に近い。
  区間クリック時の詳細の中身（到達予想・標高・負荷・道路のタブ）は区間の小窓の中身
  （`features/route/SegmentDetail/SegmentDetail.tsx`。[ルート設定・結果パネル](route-settings-and-results.md)「区間クリック詳細」）が持ち、
  地図上は、押された区間を`features/map/MapView/mapTaps.ts: openRouteSegment`が選んだ区間として渡し、
  `scene/groups/routes.ts`が区間の範囲を縁取る。押された区間から読み戻す`feature.properties`は、負荷の内訳等の
  入れ子のオブジェクトもオブジェクトのまま届く（MapLibre v6は内部表現へ移すときに印付きのJSON文字列へ
  直し、読み戻すときに自分で戻す。`maplibre-gl/src/util/vectortile_to_geojson.ts`）ので、読む側で戻さない。
- アイコン集（`components/ui/icons/`）はこのモジュール（`MapOverlayControls`のアイコン辞書）専用ではなく、
  [動的気象レイヤー](dynamic-weather-layers.md)の`WeatherPanel`からも
  使われる、地図関連UI全体で共有するアイコン集である。天気・警告・操作のような意味の決まった
  汎用の形はlucide-reactの形を同じ呼び方（`size`だけ・既定16px）と同じ線の太さの比へ包んで書き出し、
  費用の軸・レイヤー・区間の乗り換えのようなこのアプリ固有の概念の形だけを自前のSVGで持つ。組になって
  見分け方を決めている形（「戻す」と「すべて元に戻す」、一括操作の「重なり＋×」「漏斗＋×」「筆＋×」等）は、
  片方だけをlucideへ替えると組の意匠が崩れるので、組ごと自前に置く。
