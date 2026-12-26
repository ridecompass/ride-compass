# 地図: 宣言と地図への当て方（frontend）

## 責務

地図に載っているべきもの（ソース・レイヤー・絵）を宣言として組み、前回の宣言との差分だけを MapLibre へ当てる層。
描く層ごとの宣言の中身（道路の線・点・面）は[地図: 静的レイヤー・道路表示](static-map-layers.md)、色と濃さは[地図: 配色と濃さ](map-colors.md)が持つ。

**対象ファイル**

| ファイル | 責務 |
|---|---|
| `features/map/scene/mapSceneGroups.ts` | 家族（面・道路の線・点・レンズの線・ルート・気象）を「いまの状態から、載っているべきレイヤーの並びを返す」1つの形で宣言する型と、それらを1つのsceneへ畳む`features/map/scene/mapSceneGroups.ts: composeScene`（同じソースを名乗る家族を1本へまとめる） |
| `features/map/scene/sceneBuilders.ts` | sceneを組み立てる道具のうち、どの家族でも同じ形になるもの（ソース名・レイヤーidを作る唯一の口。型で縛り、手で文字列を組み立てられないようにする）等 |
| `lib/mapDisplay/interpolation.ts` | 地図の補間の式（`interpolate`）を、地図の外で値へ当てる（天気の記号の大きさ・背景の地図の道の太さを式から読み直す所が使う）。式の評価器は開発の依存にしか無いので、画面に積まずに自前で持つ |
| `features/map/scene/buildScene.ts` | 地図に載るもの全部を1つのsceneへ組み立てる唯一の口（`features/map/scene/buildScene.ts: buildMapScene`）。受け取るのは実行時にしか決まらない値だけで、見た目の値は各グループが持つ。家族を1つ足すのはここの並びへ1行足すこと |
| `features/map/scene/applyToMap.ts` | 画面の状態を地図へ当てる唯一の入口（状態→各家族の入力`features/map/scene/sceneInputs.ts: sceneInputsFrom`→`buildMapScene`→`features/map/scene/applyToMap.ts: applyScene`）。作り直しも同じ道を通り、空から当て直すだけが違う。**再描画で失われる表示状態（filter・visibility）を持つ描画は、ここから辿れる位置へ置く**——辿れないものは`setStyle()`後に作り直されない |
| `features/map/scene/sceneInputs.ts` | 画面の状態（`features/map/scene/sceneInputs.ts: SceneLook`）から、各家族の入力を組み、どのレイヤーを出すか・家族ごとの隠した行を導く。**入力の型はsceneの側で宣言する**（`MapView`のpropsから借りると、sceneと`MapView`が互いをimportし合う） |
| `features/map/scene/mapScene.ts` | 地図に載っているべきものの宣言の型（ソース・レイヤー・絵）と、重なりの段（`features/map/scene/mapScene.ts: MAP_SCENE_TIERS`）・押せるレイヤーの引き方 |
| `features/map/scene/applyMapScene.ts` | 宣言を地図へ当てる唯一の実装（`features/map/scene/applyMapScene.ts: addImage`/`features/map/scene/applyMapScene.ts: addSource`/`features/map/scene/applyMapScene.ts: addLayer`/`features/map/scene/applyMapScene.ts: setPaintProperty`/`features/map/scene/applyMapScene.ts: setFilter`）。前回の宣言との差分だけを当て、段の順に差し込む |
| `features/map/MapView/MapView.tsx`（静的レイヤーの箇所のみ） | 画面の状態をsceneの入力へ渡し、組んだ宣言を地図へ当てる配線。レイヤーの描画コードは持たない |
| `features/map/MapView/useMapScene.ts` | 地図に載るもの全部の入力から scene を組む唯一の口と、そこから押せるレイヤーを引く |
| `components/BaseMap/maplibreWorker.ts` | MapLibreのWorkerの場所を、ビルド前に静的配信へ複製したもの（`scripts/copy-maplibre-worker.mjs`）へ向ける。地図を作る前に呼ばないと、Workerがバンドラの解決できないURLを読みに行き、スタイル処理とタイル取得が止まる |
| `components/BaseMap/baseMap.ts` | 基礎地図のスタイル・出典の表記・MapLibreの部品の日本語の文言で地図を作る（`components/BaseMap/baseMap.ts: createBaseMap`）。一般の地図（`MapView.tsx`）・全体図・小さな静的地図が使い、載せるものは呼ぶ側が当てる。読み込み中の札を外す時（[初期表示の読み込み中の札](#初期表示の読み込み中の札initialtilesloading)）と、地図をずらし始める幅（`components/BaseMap/baseMap.ts: TAP_TOLERANCE_PX`。MapLibre の`clickTolerance`へ渡す）もここが持ち、押したかの判断（`mapGestures.ts`）が同じ値を読む。全体図（`features/map/MapOverview/MapOverview.tsx`）は`inset`で、操作を受けず出典の表記を持たない地図として作る（出典は同じ画面の本体の地図が出す）。基礎地図の文字は薄れさせずに出し入れする（MapLibre の`fadeDuration`を0にする）——薄れる間は地図全体を描き直し続けるので、ずらすたびに操作が重くなる |
| `components/BaseMap/baseMapStage.ts` | 地図がスタイルを一度でも取れたか・一度でも描けたかの印（`components/BaseMap/baseMapStage.ts: hasBaseMapStyle`・`components/BaseMap/baseMapStage.ts: hasBaseMapLoaded`）。`baseMap.ts`が付け、`mapStyleOps.ts`の、読み込みを待って実行する口が読む。`maplibre-gl`を実行時に読まないので、MapLibre の代役（`frontend/src/testing/mapTrace/recordingMap.ts`）も同じ関数で印を付ける |
| `components/BaseMap/basemapStyle.ts` | 基礎地図のスタイルの住所（`components/BaseMap/basemapStyle.ts: BASEMAP_STYLE_URL`）。地図ライブラリを読み込まないので、E2E（`frontend/e2e/apiMocks.ts`）も配信元への要求を差し替えるのに読む |
| `components/BaseMap/StaticMap.tsx` | 線の範囲へ寄せて出す小さな基礎地図の枠（地図を作る・描けるまで読み込み中の札・範囲へ寄せる・片付け）。地点の検索の候補の地図（`features/route/PlaceSearch/CandidatesMap.tsx`）と走行ログの地図（`features/map/RideTrackMap/RideTrackMap.tsx`）が使い、載せるもの（印・線）は呼ぶ側が作った地図へ当てる。線が変わったら地図を作り直す |
| `components/BaseMap/MapLoadingBadge.tsx` | 基礎地図が描けるまで地図の中央に出す読み込み中の札（一般の地図・全体図・小さな静的地図が使う） |
| `components/BaseMap/locationMark.ts` | 現在地の印の要素（青い点と白い縁、スマホが向いている方角の扇形）。一般の地図の走行モード（`useRideFollow.ts`）と地点の検索の候補の地図が使う |
| `features/map/layers/mapStyleOps.ts` | 地図インスタンスへの低水準操作（スタイル読み込み後の実行・面レイヤーの差し込み位置・基礎地図の細い道の縁取りの描き替え・基礎地図の道の線の層のまとめ・基礎地図の見え方・ズーム依存のicon-size式）。このアプリのどのレイヤーかを知らないものだけを置く。まとめる前の配信元の層は`features/map/layers/mapStyleOps.ts: deliveredBasemapLayers`が返す |
| `features/map/layers/basemapRoadLines.ts` | 基礎地図の道の線の層のうち、描いた画素を変えずにまとめられる組と、まとめた層の形を求める（`features/map/layers/basemapRoadLines.ts: mergeRoadLines`）。地図を触らない |

## 表示層の実装（`scene/applyMapScene.ts`）

このモジュールが扱う静的レイヤーの実際のMapLibre実装（`addSource`/`addLayer`/
`setPaintProperty`/`setFilter`呼び出し）はすべて`scene/applyMapScene.ts`にある。
`scene/groups/*.ts`は色分け式・分類の**宣言**のみを持ち、
DOM/MapLibreを一切知らない。`MapView.tsx`は画面の状態をsceneの入力へ渡すだけで、
レイヤーを直接は触らない。

**ソース・レイヤーは、足すたびの地図全体の検査を外して足す。** `Map.addSource`・`Map.addLayer`は検査を外す引数を持たず、
足すたびに地図全体を書き出して検査するので、層の数の2乗で時間が伸びる。`applyMapScene`は
`Map.style`の足す口へ`{ validate: false }`を渡し、`Map`の足す口と同じく`_update(true)`（MapLibreの`@internal`の口）で
描き直させる。検査を外した足す口は誤った式の層で例外を投げるので、`applyMapScene`はそれを拾って地図の誤りの出来事
（`map.on("error")`）にし、その1つだけを載せずに残りを足し続ける。宣言の誤りは`scene.allLayers.contract.test.ts`が出せるものを全部出した状態の宣言をMapLibreの検査に通して見る。
`Map.style`と`_update`の名前や形が変わると、本物の`Map`を`features/map/scene/applyMapScene.ts: MapSceneTarget`として渡す所が
型検査で落ち、振る舞いは`e2e/recording-map.spec.ts`が本物の地図で見る。

**記号の絵もsceneが宣言し、地図に同じidの絵が無いときだけ足す。** 記号のレイヤーが名指す絵は、そのレイヤーを
宣言するグループがsceneの`images`として返し、`applyMapScene`が記号のレイヤーより先に足す。足すかは前回の宣言ではなく
地図に有るか（`hasImage`）で決める——スタイルを差分で差し替えても絵は地図に残り、同じidを足し直すとMapLibreは
投げずに誤りの出来事を出す（`maplibre-gl/src/style/style.ts`の`addImage`）。宣言から外れた絵も地図から消さない。

**前回の宣言との差分は自前で取り、依存に既にある`@maplibre/maplibre-gl-style-spec`の`diff()`は使わない。**
`diff()`はスタイル全体どうしを比べて地図への操作の列を返すもので、このアプリの当て方と次の点で合わない
（`diff.ts`・`util/deep_equal.ts`、版は`frontend/package.json`）:

- **比べる相手がスタイル全体**。基礎地図のレイヤーまで含めた完成形を毎回組み、その中でこのアプリの面を
  道路網の手前へ挿す位置も組む側が決める必要があり、差し込み位置の判断（下記`areaLayerAnchor`）は残る。
- **タイルのURLが変わるとソースを作り直す**。GeoJSON以外のソースの変更は、ソースとそれを使うレイヤーを
  消して足し直す操作になる。`setTiles`で入れ替えれば残る取得済みのタイルを捨てることになる
  （`scene/sceneBuilders.ts: tilesContent`）。
- **比較が参照の一致を先に見ない**。`deepEqual`は同じオブジェクトどうしでも中身を全部たどるので、変わって
  いない大きなGeoJSON（ルートの形等）を状態が変わるたびに走査する。自前の比較は同じ参照なら
  そこで終える。

**面で塗るレイヤーは基礎地図の道路網より下に入る**（`mapStyleOps.ts`）。段が面なら
`areaLayerAnchor`の返す位置を`beforeId`にする——判断は`applyMapScene`1箇所にあり、
レイヤーごとに持たない。そのため下記の並び順が効くのは
**面どうし・線どうしの相対順**であって、面と線の間ではない（面をどれだけ濃くしても、
基礎地図の道路・地名とこのアプリの線レイヤーはその上に残る）。

差し込み位置は**基礎地図が道路網を描き始める最初のレイヤー**として導く。道路網は
`source-layer`が`transportation`のレイヤー群（OpenMapTilesスキーマの語彙で、基礎地図は
このスキーマのタイルを配る。名前は`features/map/layers/basemapRoadWidth.ts: ROAD_NETWORK_SOURCE_LAYER`だけが持つ）で、**並び順やレイヤーidからは導かない**——スタイルの配色や
見せ方が変わってもスキーマの名前は変わらないのに対し、並び順は相関でしかない。

導出を並び順に頼ると2通りに外れる。「最後に面を描いたレイヤーの次」では、基礎地図が道路より
後ろにも面を置く（建物）ため位置が道路の後ろまで下がり、面が道路を覆ったまま残る。
「線が最も長く連なる区間の先頭」では、トンネル（`tunnel_*`）と地上の道路（`road_*`）の
境目に入り、道路網がトンネル区間だけ面の下に沈んで**道が途切れて見える**。

道路網より後ろに残る面（歩行者areaの塗り・建物）は`prepareBasemap`が道路網の
手前へ動かす。動かさないと、道路の下へ潜らせた面が建物の不透明な塗りに穴を開けられる。

位置は`applyScene`がスタイルの読めた時点（`runWhenStyleLoaded`）で`prepareBasemap`がスタイルごとに1度だけ
決める。呼ぶ時機に縛りは無い——このアプリのレイヤーは`transportation`を名乗らないため、既に
載っていても位置は変わらず、道路網より後ろに積まれていたこのアプリの面も一緒に手前へ入る。
スタイルを取り直すときは`reloadStyle`で取り直し、新しいスタイルの`style.load`で解決済みの記録を落としてから
作り直しの`applyScene`を呼ぶ。記録を落とすのは読み込まれたあと——`map.setStyle()`は既定で今のスタイルとの差分を当て、
差分が届くまで`getStyle()`は今の（このアプリの層を足し、店・施設を隠した）スタイルを返すので、その間に決め直すと
隠した後の絞りを配信元の絞りとして記録する（`maplibre-gl`の`Map.setStyle`は、`diff: false`を渡さなければ取ったスタイルを今のスタイルとの差分として当てる）。
スタイルを取れなかったときは`style.load`が来ず今のスタイルが残るので、当て直さずに取り直しを終える（MapLibreはその失敗を、
取りに行ったURLを持つ`error`の出来事でだけ知らせる）。そのとき地図の読み込みの失敗の案内を出し、押し直せば取り直して、取れたら
案内を消す。取り直しの間のタイル1枚の失敗では案内を出さない（今のスタイルは残っている）。

**暗黙の前提**: 建物を道路の手前へ動かすと、面レイヤーを1枚も出していないときの基礎地図も
「建物の上に道路」へ変わる。この地図はpitchを持たないため影響は小さい。

**基礎地図の細い道の縁取りは、面の有無に関わらずいつも、配信元より濃く主要な道より目立たない灰で描く**（`palette.json: semantic.basemap_minor_road_casing`。
`prepareBasemap`がスタイルごとに1度、`mapStyleOps.ts: MINOR_ROAD_CASING_LAYER_ID`に当たる層の`line-color`を描き替える）。libertyは
引いた縮尺（z13.5より手前）の細い道を白い線を描かずに縁取りの線だけで描き、配信元の縁取りの薄い灰は、雨・色別標高図の面を
重ねた地とほぼ同じ明るさになる（面は道路網の下に入るので、縁取りは面を重ねた地に載る）。描き替えた色は、面なしの地と雨の各段を
重ねた地と土地被覆を重ねた地に対して線が見えるコントラスト比を割らないことを`tests/test_display_palette.py`が測る。災害の塗る段は
明るさが段ごとに大きく違い、どの1つの灰でも全部の段で比を保てないので測らない。暗くするほど主要な道（淡い縁取り）
より細い道が目立って地図の釣り合いが崩れるので、その比を割らない範囲で明るさを留める。色別標高図はタイルの画素ごとに
色が違うので、そこでは測らない。層はidで名指す——縁取りかどうかはスキーマの語彙（`class`）では分からず、配信元のスタイルの
層の並びにしか無い。スタイルが層を改名すると黙って当たらなくなる。

**基礎地図の階段は、歩行者用の道の層の階段と同じ形で描く**。libertyは階段（`transportation`の`subclass=steps`）を歩道と同じ白い破線で描き、
ほかの歩く道と見分けられない。`prepareBasemap`がスタイルごとに1度、歩く道の層（`mapStyleOps.ts: PATH_LAYER_ID`）の直後に、その層の絞りに重ねて階段だけを絞った線の層（橋・トンネルの階段は配信元の描き方のまま）
（`mapStyleOps.ts: BASEMAP_STEPS_LAYER_ID`）を足し、太さ・破線・濃さは`mapDisplay.footpath`の階段の宣言、色は歩く道の色を地の明るさで選ぶ
（`themeBasemap`が明るさを当てるたびに色を当て直す）。歩く道の層が無いスタイルでは足さない。

**基礎地図の道の線は、描いた画素を変えずに層の数を減らす**。MapLibreは層ごと・タイルごとに描く手間がかかるので、絞り込みだけが違う
道の線の層が並ぶほど地図を動かすのが重くなる。`prepareBasemap`は細い道の縁取りを描き替えたあと、並びが続く道の線の層のうち
まとめても描いた画素が変わらない組を、組の最後の層の位置で1つの層に置き換える（組の決め方は`features/map/layers/basemapRoadLines.ts: mergeRoadLines`）。
層ごとに違う値は道の種類（`class`）で引く式にし、層の前後は`line-sort-key`で保つ。地物ごとに引く値のうちズームでも変わるものは、
MapLibreがタイルのズームとその1つ上でだけ求めて間を結ぶので、ズームの区切りが整数でない値を持つ層はまとめない（まとめるとその前後の
ズームで太さ・濃さが変わる）。まとめた層のidは元の層のidを`+`でつないだもので、元の層のidで基礎地図の層を名指す処理
（道の太さの読み取り等）は、まとめる前の配信元の層を読む。

同じ`prepareBasemap`が、基礎地図の店・施設（`source-layer`が`poi`のレイヤー全部。libertyでは`poi_r1`・`poi_r7`・
`poi_r20`・`poi_transit`）の配信元の絞りを記録する。**このアプリの点の層の行が出ている間だけ、同じ種類の基礎地図の印を隠す**
（`applyScene`が scene を当てるたびに`mapStyleOps.ts: hideBasemapPois`へ、出ているレイヤーが名指した種類の和を渡す。
`scene/mapScene.ts: hiddenBasemapPois`）。立ち寄り先・補給休憩のチップを出していないとき・凡例でその群を隠したときは、基礎地図の
印と名前をそのまま出す。点の層の行（立ち寄り先の飲食店・自転車・景色・名所・宿と寺社、補給休憩のコンビニ）はOpenStreetMapでない
出どころから出すので、同じ種類を基礎地図（OpenStreetMap）と同時に出すとODbLの共有の義務がかかる（[データソース](../../architecture/data-sources.md)）。
出している間だけ隠す形は、OpenStreetMap財団の指針（Horizontal Map Layers Guideline）が共有の要らない例に名指した形（基礎地図から
同じ種類を除く）ではなく、同時に出さないので要らないと読んだ推測に立つ（法の専門家の判断ではない）。
行ごとに隠す種類は点の層の宣言の隣（`groups/pointBasemapPois.ts: BASEMAP_POIS_BY_ROW`。鍵は源泉の点の属性と行の鍵で型を縛る）が持ち、
`mapStyleOps.ts`は種類を知らない。値はOpenMapTilesのスキーマの値で、種類はスキーマが束ねた`class`（束ねる先の無い値は
`subclass`と同じ値）で名指し、`class`が粗すぎる種類だけ`subclass`（元のOSMのタグの値）で名指す（コンビニは店全体の`class=shop`に入る）。
銭湯・温泉はスキーマに値が無いので隠さない。病院・銀行・郵便局・学校と駅・バス・空港はどの行も名指さない。基礎地図の絞りが
式の形であること（libertyはそう書いている）を前提にする——旧い形の絞りと式は1つの`all`に混ぜられない。

重なり順は**宣言だけ**が決める（段の並びは`scene/mapScene.ts: MAP_SCENE_TIERS`）。
宣言が自分の段を持ち、`applyMapScene`が段の順に並べて当てる——**作る側の配列の並びは順序に関係せず、レイヤーを
足す人が挿す位置を選ばない**。同じ段の中はカタログに現れる順を保つ。

段は背面から順に、面で塗るもの・観測した事実の線・レンズの線・点データ・
ルート。この並びは「後から追加される側が先の側を塗り潰さない」ために決めてあり、たとえば
レンズの線は観測した事実の線より前面に来る。

**作る順に関わらず段の順になる**。`applyMapScene`は1枚足すたびに「段の順で自分より前面に
あり、かつ既に載っている最初のレイヤーの直下」へ差し込むため、宣言をどの順で並べても
結果は変わる余地が無い（初回描画だけ重なりがずれて再描画で直る、という形の不具合が
構造的に起きない）。段が決めるのはこのアプリが足したレイヤーどうしの前後だけで、
基礎地図に対する位置は`areaLayerAnchor`が決める（上記）。

## スタイル取り直し後の作り直し（`applyScene`の`reset`）

「地図を描き直す」は`map.setStyle()`でスタイル全体を差し替えるため、このアプリが
足したsource/layerは一度すべて消える。`MapView`は`style.load`を待って（`features/map/MapView/useMapLifecycle.ts`）、いまの宣言
（`latest.current.scene`）を`applyScene(map, scene, { reset: true })`で空から当て直す——画面の状態が
変わるたびに通る経路と同じ宣言・同じ適用で、前回との差分を取らないことだけが違う。

**暗黙の前提**: 宣言から辿れない描画は作り直されず、そのレイヤーは押した人の地図から
消えたまま戻らない（次にそのpropが変わるまで復旧しない）。**対象はsource/layerの追加に
限らず、filter・visibilityで持つ表示状態も同じ**——たとえば詳細を見ている
道の強調（`scene/groups/inspected.ts: inspectedGroup`）はレイヤーのfilterとvisibilityだけで表され、ポップアップは
開いたままなので、復元しないと「どの線の話か」だけが失われる。そのため
詳細を見ている道（コンポーネントのstate由来）も宣言の入力に含める。**再描画で失われる
副作用を持つもの**（source/layerの追加・filter・visibilityの設定）は、
宣言の一部として書く——宣言の外で当てたものは、スタイル切替後に再追加されず消える。
カメラはここでは動かさない——表示範囲は利用者の操作に属し、フィットは候補一覧が
変わったときだけ行う。

## ソース名とレイヤーidの決め方

**ソースはデータの識別子、レイヤーidはそこから機械的に伸ばす。**

- **ソース名**は宣言する側が付ける。`sceneSourceId`が唯一の作り口で、**型で縛ってある**
  ——手で文字列を組み立てると型検査が落ちる。組み立てが散ると、レイヤーidとの対応が
  「たまたま合っている」状態になり、規則を変えたときに片方だけが動く（動くので気づけない）
- **レイヤーid**は`sceneLayerId(ソース名, 役割)`。どのレイヤーがどのデータを描いているかが
  idから読める
- **グループの接頭辞はidに出ない。** グループは束ねるための内部の単位で、データの名前ではない

**ソースはグループをまたいで共有される。** レンズの線は道路の線と同じタイルを名乗り、
`composeScene`が1本へ畳む（ソースは地図に1本しか作れない）。だからソース名を「宣言した
グループの名前」から決めてはいけない——別のグループが同じデータを名乗れなくなる。

**1ソースに何枚重ねるかは自由。** 道路の線は1つのタイルに分類ぶんのレイヤーを重ね、ルートは
1つの線に縁取り・当たり判定・矢印を重ねる。**どこか1つのグループだけ「1ソース1レイヤー」に
縛らない**——縛ると、そこだけ2枚目が要る日に規則が崩れる。

**綴りを手で書かない。** 家族の外でidが要るとき（押されたレイヤーの判定・テスト）は、
その家族が出すソース名と役割を`sceneLayerId`へ渡して作る。

## 重なりの段（`scene/mapScene.ts: MAP_SCENE_TIERS`）

**レイヤーは前後を個別に指定せず、段を選ぶ。** 隣り合う2枚の前後を宣言で決める形にすると、
3枚目を足したときに既存の2枚の関係だけでは位置が決まらない。並びの正本は
`MAP_SCENE_TIERS`で、面 → 観測した事実の線 → レンズの線 → 気象の格子の印 → 点 → ルートの順。
点はルートの線の下に描くので、ルートの線に乗る点は線に隠れ、ルートの向きの矢印は点の印に省かれない。
記号は前面のレイヤーから場所を取り、ぶつかる後の記号は描かれないので、段の順は重なった記号のどれを残すかも決める。気象の格子の印
（風の矢印等）を点の下の段に置くのは、重なると点の印を残すため。

**面は基礎地図の道路網より下へ入る**（`under`）。面を道路の上に置くと、
どの道の話なのかが読めなくなる。
ほかの線・点・ルートは基礎地図より前面。段の順が効くのは、基礎地図の同じ位置へ入る段どうしの前後だけ。

**段を足すのは、上下関係が既存のどれとも違うときだけ。** 「この2枚だけ入れ替えたい」は
段ではなく、同じ段の中の並びで解く。

## 見た目の値は宣言が持つ

**見た目の値は、すべて宣言そのものが持つ**。線の太さ・不透明度も、絞り込みも、
グループが返す宣言の一部として出す。宣言の外から`setPaintProperty`や`setFilter`で
足す形を取らないため、**「当てた後に誰かが巻き戻す」という経路が無い**（当てるのは
`applyMapScene`だけで、前回の宣言との差分しか触らない）。この性質は
`scene/scene.allLayers.contract.test.ts`の「スタイルを差し替えても、同じ状態を伝え直せば元へ戻る」で固定してある。

## 初期表示の読み込み中の札（`initialTilesLoading`）

最初はタイルが揃わず地図がほぼ白紙のため、`MapView`が地図の中央に「地図を読み込み中…」の札
（`components/BaseMap/MapLoadingBadge.tsx: MapLoadingBadge`）を出す。札は透けて地図を覆わないので、
タイルが止まっても描けた分は札の周りに見える。時間では外さず、基礎地図が描けた時点か、致命的な失敗
（スタイルが取れない。失敗の案内に替わる）で外す。この決まりは全体図・小さな静的地図も同じで、`components/BaseMap/baseMap.ts: whenBaseMapSettled`が
1か所で持つ。致命的な失敗は`style.load`より前の`error`で、後の`error`はタイル1枚等の一過性の失敗なので札を外さない
（スタイルが取れていれば地図は描け、`load`も来る）。描けた時点はMapLibreの`load`で取る——`load`は載っている
すべてのタイルが揃った最初の描画で来るが、アプリのソースは`load`の後に足す（`runWhenStyleReady`）
ので、その時点で描けているのは基礎地図だけ。`idle`は表示中のすべての取得が落ち着くまで来ないので、
使うと遅い外部データが1つあるだけで描けた地図に札が残り続ける。

## MapLibreの式を組むときの前提

**スタイル式の誤りは例外にならない。** `applyMapScene`が足すときや`setPaintProperty`が式を受け付けなくても
JSの例外は飛ばず、`map.on("error")`にしか出ない。画面上は**そのレイヤーだけが黙って
描かれない**。足すときは検査を外すので、層を作るときに投げない誤りは`map.on("error")`にも出ない。記録用の代役地図は式を検証しないため、`scene/scene.allLayers.contract.test.ts`が
出せるものを全部出した状態の宣言（凡例の絞り込みを含む）をMapLibreと同じ版のstyle検証
（`@maplibre/maplibre-gl-style-spec: validateStyleMin`）へ通す。実際のアプリの配線（カタログ・
保存されたレイヤーのON/OFFから組まれたもの）が本物の地図の`addLayer`を通ることは、
E2Eの`e2e/map-runtime.spec.ts`「宣言された地図レイヤーを全部ONにしても、スタイル検証のエラーが
出ない」が見る（取得の失敗以外の地図のエラーが0件）。タイルの中身を読む評価時の誤り（下の
欠損値の比較等）は、E2Eのタイルが空なので、どちらでも捕まらない。

**式の中へ配列を渡すときは`["literal", [...]]`で包む。** 包まないとMapLibreが先頭要素を
演算子名として読み、`Expression name must be a string`でそのレイヤーの追加が失敗する。

**タイルのプロパティを比較・補間・`step`へ渡す前に、欠損を落とす。** `["has", prop]`で
分岐するか`coalesce`で既定値へ倒す。欠損値と数値の比較は評価時エラーになり、上と同じく
そのレイヤーだけが描かれなくなる。

**`addLayer`へ渡す`beforeId`は、今のスタイルに在るものだけ。** 無いidを渡すと例外を投げる。
記録しておいた差し込み位置が消えていたら`beforeId`を省いて最前面へ積む。

**`filter`は、値が無いならキーごと省く。** `filter: undefined`を持たせたまま渡すと
「filterには配列が必要」で弾かれる——MapLibreはキーの有無ではなく値の型で判定する。
