# 地図: 地図に表示する情報の一覧と凡例（frontend）

## 責務

地図の左上の「地図に表示する情報」のボタンから開く一覧（`MapOverlayControls`）で、層の表示と凡例の絞り込みを操作させ、層ごとの取得状態と案内を出す。

「地図に表示する情報」の一覧の末尾（下記「まとめて戻す操作」）は「まとめて元に戻す」操作を
並べる。**レイヤーのON/OFFと凡例の絞り込みは別の状態のため、戻す操作も別々に要る**
——同じバツ印で並べると区別できないので、対象を形で示すアイコン（重なり＋×／漏斗＋×、
`components/ui/icons/icons.tsx`）を使い分ける。「負荷の色分け」の一覧の選択を外す操作も、入口の筆＋×で対象を示す。対象を表さない汎用のバツ印アイコンは置かない。

**対象ファイル**

| ファイル | 責務 |
|---|---|
| `features/map/MapOverlayControls/MapOverlayControls.tsx` | 地図の左上の「地図に表示する情報」のボタンと、押すと開く地図に出す情報の一覧（下記「最上位グルーピング」）。群への束ね方と並びはレイヤーカタログ（`features/map/MapOverlayControls/MapOverlayControls.tsx: mapOverlayGroupFor`・`mapLayers.ts: MAP_OVERLAY_GROUP_ORDER`）から導く。一覧は「項目」「見た目」のタブに分ける。「項目」は群の見出しで中身をたため、群ごとに一覧に並べる項目を選べ、道路の群には道路の色の切り替え（下記「道路の色」）を置き、末尾にまとめて戻す操作（下記「まとめて戻す操作」）を並べる。「見た目」は`features/map/MapOverlayControls/MapLookSettings.tsx`が描く。一覧の開け閉めと開くタブは`useMapView.ts`が持つ |
| `features/map/ZoomToShowButton/ZoomToShowButton.tsx` | 今の拡大率では地図に描かないもののチェックの代わりに置く拡大の印。押すと確かめてから描ける拡大率まで地図を拡大する（下記「「拡大すると表示します」の案内」） |
| `features/map/MapOverlayControls/MapLookSettings.tsx` | 「地図に表示する情報」の「見た目」のタブ。表示する範囲（ルート沿い・地図全体。[地図: 静的レイヤー・道路表示](static-map-layers.md)「ルートの近くの点」）と地図の色（明るい・暗い。[地図: 配色と濃さ](map-colors.md)「暗い地図」）を2択で選び、説明は見出しのⓘで行のすぐ下に開く |
| `features/map/MapOverlayControls/OverlayLayerRow.tsx` | 一覧の1行（`features/map/MapOverlayControls/OverlayLayerRow.tsx: OverlayLayerChip`）。行のチェックでON/OFFし、行の右端の▾1つで、説明と凡例の内訳か案内・取得状態を一緒に行のすぐ下に開く（説明が上。印を2つ並べない）。絞り込みの合図（漏斗の印と`features/map/MapOverlayControls/OverlayLayerRow.tsx: isLegendFiltered`）も持つ |
| `features/map/useShownDataStatus.ts` | 一覧の行とレンズのピルが描く取得の状態。待ちは少し続いてから出す（下記「レイヤーのデータ取得状態（地図上チップの状態ドット）」） |
| `features/map/MapOverlayControls/LegendDetails.tsx` | ▾の中の凡例の内訳（`features/map/MapOverlayControls/LegendDetails.tsx: LegendFilterSummaryAxis`）と、地図と同じ形の色見本。`features/map/MapOverlayControls/LegendDetails.tsx: axisId`を持つ軸はその場で絞り込める |
| `features/map/MapOverlayControls/AvoidanceLevelChecks.tsx` | 道路の色を避け方ごとにしている間の、避け方の段ごとのチェックと全部の段のチェックの並び。押した段の名前を短く出す（下記「道路の色」） |
| `features/map/view/avoidanceLevelChecks.ts` | 段ごとのチェックの状態を、凡例で隠す鍵の保存先に覚えた塗らない段から読み（`features/map/view/avoidanceLevelChecks.ts: levelChecksOf`）、押したあとの塗らない段を返す（`features/map/view/avoidanceLevelChecks.ts: hiddenAfterLevelCheck`） |
| `features/map/view/useRoadAvoidanceColoring.ts` | 道路の色を避け方ごとにするか（一覧の切り替えと、詳細設定の道路の「避け方の色で表示」・スマホの道路のタブ）と、している間に地図の道へ塗る避け方・層の表示・段ごとのチェック（下記「道路の色」） |
| `features/map/MapOverlayControls/ItemChooser.tsx`・`useOverlayGroupChoices.ts` | 群ごとに一覧へ並べる項目を選ぶ一覧と、群のたたみ・外した項目の保存（下記「最上位グルーピング」の保存の鍵） |
| `features/map/scene/legends.ts` | 上の宣言から凡例の行を作る（色と分類の正本はグループにしかない）。災害チップの要素ごとの表示切替の行も、源泉の要素の宣言（backend `domain/weather_elements.py: WEATHER_ELEMENTS`の`features/map/scene/legends.ts: label`、色見本は塗る段`level_scale`）から作る |
| `lib/mapDisplay/legendFilter.ts` | 凡例の行の型（`lib/mapDisplay/legendFilter.ts: LegendEntry`）と、凡例で隠した行を落とす絞り込み式の組み立て（ルート線のモードが使う） |
| `features/map/layers/readOnlyLegends.ts` | 絞り込めない表示専用の凡例（`features/map/layers/readOnlyLegends.ts: READ_ONLY_LEGENDS`。土地被覆・降水ナウキャスト・風の矢印・災害）。災害の凡例は、同じ段で塗る要素の名前を見出しにして段を並べる。降水ナウキャストの凡例は、降水の強さの段に、凡例の色を宣言した要素（源泉の`legendColor`）の行を名前ごとに1ブロックで足す |
| `lib/mapDisplay/overlayGroups.ts` | 地図に出す情報の最上位のまとまりの名前（`lib/mapDisplay/overlayGroups.ts: MAP_OVERLAY_GROUP_LABELS`）。backend の宣言（生成物`mapDisplay.ts: mapDisplay.overlayGroups`）を読むだけで、画面の文の辞書へ写さない。「地図に表示する情報」の見出しのほか、「ルート設定」の道路のタブのように、まとまりを名指す画面の文もこれを使う |
| `features/map/MapView/layerDataSources.ts` | レイヤーのデータ取得状態の算出元（`features/map/MapView/layerDataSources.ts: buildLayerDataSources`）。レイヤーカタログの情報源の名前を、取得を見るMapLibreのソースへ引く |
| `components/ui/InfoPopover/InfoPopover.tsx` | 見出し脇の(i)アイコン→ポップオーバーという外枠の共通部品（開閉state・開閉に追随するアクセシブル名「◯◯を表示/隠す」・任意の見出し文言を含む）。中身はchildrenで呼び出し側が渡す。(i)→Popoverを出す箇所（例: `RouteSettingsPanel`・管理画面の集計のカード`features/admin/AdminPanels/ReportCard.tsx`）はこれを使い、組み立てを自前で持たない |
| `features/map/LegendCheckboxList/LegendCheckboxList.tsx` | 凡例のチェックボックスの縦の一覧（チェックボックス+色見本+ラベル）と、渡されたときは先頭の全段階をまとめて切り替える見出しのチェックの共通部品（`LensControl`・`MapOverlayControls`の▾の内訳で共用）。行の小見出し（`legendFilter.ts: LegendEntry.group`）があれば、続く同じ小見出しの行をその下にまとめる。見本は呼び出し側が描き替えられる |
| `features/map/LegendCheckboxList/LegendRow.tsx` | 凡例の1行と、行の右端の（i）から行のすぐ下に開く説明（`legendFilter.ts: LegendEntry.description`）。絞り込める凡例（`LegendCheckboxList`）と表示専用の凡例（▾の内訳）が同じ部品を通る。浮きパネルにしないのは、凡例が浮きパネル（「地図に表示する情報」の一覧・「負荷の色分け」の一覧）の中にあるため。行の（i）と説明の開閉（`features/map/LegendCheckboxList/LegendRow.tsx: useRowDescription`。凡例の行と「負荷の色分け」の行が使う）と、▾で説明と凡例を開く開閉（`features/map/LegendCheckboxList/LegendRow.tsx: useRowDetails`。「地図に表示する情報」の一覧の行が使う）も持つ。凡例の行と「負荷の色分け」の行の説明は（i）で開き、「地図に表示する情報」の一覧の行は説明も▾に入れる（行の右に印を2つ並べない） |

## 表示専用の凡例（`MapLayerDescriptor.readOnlyLegend`）

配信元が色を焼き込み済みでカテゴリ単位に選べないレイヤー（土地被覆・降水ナウキャスト等）は、▾パネルに出す凡例を`readOnlyLegends.ts: READ_ONLY_LEGENDS`が宣言する。絞り込める凡例は`hiddenKeys`と保存先の
`axisId`を持ち、`scene/legends.ts`が出す——**型の上で分けてあるので、ここへ絞り込める
つもりの凡例を書いても黙って読み取り専用にはならない**。

画面の状態からしか作れない凡例（選択中の候補とレンズで変わるルート線の段）だけは
`features/map/view/useMapView.ts`が組み立てる。災害の要素ごとの表示切替は絞り込める凡例と
同じく`scene/legends.ts`が宣言から作る。

## 凡例の行の説明（（i））

凡例の行が「何がこの行に入るか」の説明を持つと、行の右端に（i）が出て、押すと行のすぐ下に説明が開く。
**説明は行を宣言している所が持ち、画面は説明の文を持たない**——道・点の行は一次属性の表示の行
（backend `domain/registry.py: DisplayCategorySpec.description`。路面は区分のタグの呼び名から組む）、
土地被覆はクラスの宣言（`domain/landcover.py: LandcoverClass.description`）、災害の要素は要素の宣言
（`domain/weather_elements.py: WeatherElement.description`）、受け皿の行（その他・該当なし・データなし）は
名前ごと`domain/map_display.py: LEGEND_SHARED_ROWS`が持ち、生成物で画面へ届く。受け皿の行はレンズ・ルートの凡例の
「データなし」も同じ行なので、レンズの凡例にも（i）が出る。数の範囲の段（降水・風・レンズの段）と、名前が説明そのものの
行（災害の段と、要素の説明を行の名前に出す線状降水帯）は（i）を出さない。説明が空でないことは、道と点の分類の行では源泉の型
（`DisplayCategorySpec.description`の`min_length=1`）が、受け皿の行では`LEGEND_SHARED_ROWS`の宣言が保証する。
源泉で説明を省ける災害の要素の行（`WeatherElement.description`は`str | None`）は`domain/weather_elements.py: check_weather_elements`が、
土地被覆の凡例の全行は`domain/landcover.py: check_landcover_classes`が、読み込みの時点で断る。

## レイヤーのデータ取得状態（地図上チップの状態ドット）

`MapOverlayControls`の一覧の行は、`mapLayers.ts: LayerDataStatus`を受け取り、
「表示ON かつ dataStatus が設定されている」間だけ行の名前の右へ小さな状態ドット（`ui/Dot`。`tone`が
`LayerDataStatus`の値そのもの）を描画する（`on`/`active`がfalseの間は出さない）。

ドットの意味（`mapLayers.ts: LAYER_DATA_STATUS_LABELS`）は、待ち以外の間▾パネルの
凡例の上へ文として出す。凡例を持たないチップも、待ち以外の間は▾を出す——`title`だけでは
スマホで読めない（規約は[ページ全体構成](page-composition.md)「失敗・空・待ちの伝え方」）。
待ち（loading）は文にしない（`layerDataStatusNotice`）——凡例の絞り込みやON/OFFのたびに
タイルが取り直され、開いたパネルの先頭に文が一瞬出ては消えて凡例が上下に揺れるため。
待ちのドットも、`features/map/useShownDataStatus.ts: LOADING_STATUS_DELAY_MS`続いてから出し、それまでは待つ前の状態を出し続ける
（`features/map/useShownDataStatus.ts: useShownDataStatus`。レンズのピルも同じものを通す）——サーバーの持ちに当たったタイルの取得は
待ちが人に見えないほど短く、そのたびにドットが出ては消え、ドットの幅でピルの中身が横へ揺れて地図の上がちらついて見えるため。
案内文（ズーム不足・配信情報なし）があるときは案内文だけを出し、状態の文は重ねない。
タイル取得の失敗は原因（429・通信エラー・5xx）を区別せず同じ文言で出す（同節の規約4）。

凡例の絞り込みで一部を隠しているONの行（今の拡大率で描いている行）には、漏斗形の小さな印を添える
（`title`にも「絞り込み中」を添える）。絞り込みは保存されるため、次に開いたとき欠けた地図を
「データが無い」と読ませないための合図で、隠していない間は見た目を変えない。群を
たたんでいる間は行が見えないため、群の見出しが同じ印で行の絞り込みを示す。「地図に表示する情報」のボタンも、どれかの行が絞り込んでいれば同じ印を持つ。

チップの取得状態（`features/map/view/overlayChips.ts`へ渡す値）は、
出所の異なる2つの`Partial<Record<MapLayerId, LayerDataStatus>>`をマージしたもので、
内訳は次の2系統:

- **`useMapView.ts: mapLayerStatus`**（`features/map/MapView/layerDataSources.ts: buildLayerDataSources`）:
  road/POI/事故/標高等、MapLibreが自身のタイル取得として実行するレイヤー。ソースイベント
  （`sourcedata`/`sourcedataloading`/`error`）から算出する。
- **`dynamicWeatherDataStatus`**（[動的気象レイヤー](dynamic-weather-layers.md)
  「データ取得状態」節参照）: 降水ナウキャスト・風・災害（雷・竜巻・落雷・キキクル4種を
  1チップへまとめたグループ）。
  実際の外部フェッチがアプリ自身の取得（TanStack Queryの定期取得等）で行われ、結果を
  `map.getSource(id).setData(...)`等で流し込むだけのため、MapLibreのソースイベントは
  フェッチの待ち時間・失敗を観測できない。`buildLayerDataSources`の対象外とし、代わりに
  各要素のフェッチ自身のloading/errorから直接算出する。

両者はキーが重ならない（`buildLayerDataSources`は動的気象レイヤーを含まない）ため、
マージの優先順位を気にする必要はない。

## 「拡大すると表示します」の案内

ベクタタイルは配信元が決めた最小ズーム未満では要求されないため、そのズームでは
ONにしても何も塗られない。「データが無い地域」と区別できるよう案内を出す。

対象は**最小ズームを持つ情報源を読むレイヤー**で、閾値は情報源の側で源泉が宣言する
（backendの`domain/map_display.py: MAP_LAYER_DATA_SOURCES`）
——レイヤーごとに書くと、同じタイルを読むレイヤーの1つだけ書き忘れても型が通り、そのチップ
だけ案内が出ない。配信より寄ってから描く層（停止要因・事故。[地図: 静的レイヤー・道路表示](static-map-layers.md)「点で示すもの」の「点の形も源泉が決める」）は、描き始める縮尺も同じ案内に数える
（`domain/map_display.py: MapLayerSpec.draw_min_zoom`。記述子の`minZoom`は配信の縮尺と描き始める縮尺の寄った方）。`features/map/view/useMapView.ts`が、地図から届く表示範囲（パン・ズームが確定する
たびに届く）の`zoom`で`mapLayers.ts: tileZoomTooWideLayerIds(zoom)`を引き、そのチップへ
`TILE_ZOOM_TOO_WIDE_NOTICE`を出す——ズームは表示範囲の通知に含まれているため、地図から別の
通知として上げない。案内文は画面に出さない（[画面の決まり](frontend-design-system.md)「5-3. 状態の伝え方」）。案内のある行は、
チェックの代わりに拡大の印を出し（ON/OFFは持ったままで、描くズームに入れば戻る）、アイコンと名前を薄くし、取得状態の丸と
絞り込みの印を出さない。▾の中の凡例も拡大率によらず出し、絞り込みのチェックを同じ拡大の印にする（`MapOverlayControls/OverlayLayerRow.tsx`）。
拡大の印を押すと、その層を表示できる拡大率まで拡大するかを確認の窓で問い、「拡大」を選んだときだけ、中心を動かさずにその層の`minZoom`まで地図を拡大する（`useMapView.ts`が`onZoomTo`で知らせ、ページが寄せの頼み`features/map/MapView/mapCamera.ts: CameraRequest`の`zoom`を置く）。

表示ON/OFFでは出し分けない。ONにする前に「いまの縮尺では出ない」と分かる方が、ONにして
から何も起きない理由を探すより早い。

**暗黙の前提**: レンズの層（レンズの線）は`features/map/regionApi.ts: ROAD_TILE_MIN_ZOOM`から
描く（`scene/groups/axisLines.ts`の層の`minzoom`）が、地図上チップを持たないため案内の出し先が無い。

## 引いた地図で省く細い道

引いた地図で描かない区分（管理データ）の道は、背景の地図も細い道を描かない縮尺でだけ道の線から省く（`domain/region.py: ROAD_SURFACE_ALL_WAYS_MIN_ZOOM`）。
背景に写らない道なので、省いていることの案内（層のチップ・レンズの但し書き・詳細設定の道路の行の印）は出さない。背景が細い道を描く縮尺で省くと、背景に写る色の無い細い道が「規制が無い」「路面が良い」と読まれる。

## 道路の色

詳細設定の道路（[ルート設定・結果パネル](route-settings-and-results.md)「RouteSettingsPanel.tsx」）は避け方を選ぶだけで、選んだ避け方を地図で見るのは項目のタブの
道路の層が持つ（詳細設定の道路の「避け方の色で表示」〔スマホは道路のタブ〕は、詳細設定を出している間だけ同じ塗り方を借りる。下記「行き来」。詳細設定の道路の行は項目のタブの道路の層の
凡例の行と同じなので、別のタブに同じ並びを持たない）。避け方はここでは変えない——避け方はルートを変え、凡例のチェックは地図の見え方だけを変える。

- **切り替え**: 詳細設定の道路に避け方の行のある層（画面の設定の`road_classes.avoidance.rows`の`section`が層のid）を持つ群の見出しの下に、
  「道路の色」（種類ごと／避け方ごと）を置く（`MapOverlayControls.tsx`の`roadColoring`）。選んだ分け方は端末に覚える（`features/map/view/useRoadAvoidanceColoring.ts`）。
- **避け方ごと**: 出している層の道（凡例で隠した行を除く）を、詳細設定の道路の今の避け方の色で塗り、層の区分の色の線は描かない
  （[地図: 静的レイヤー](static-map-layers.md)の「詳細設定の道路の避け方」）。凡例は地図が塗るものだけを並べ（避け方の行の無い区分と区分の外の
  行は出さない）、見本を避け方の色にし、行の右に避け方の名前を同じ行に添え、層の説明は避け方の色で描くことを言う文にする
  （`view/overlayChips.ts`・`scene/legends.ts: roadLegendAxes`）。塗る道は凡例のチェックで絞る。自転車の通行規制の層は印を変えない。
  いつも通れない道（詳細設定の道路の選べない行。道の線の層に無い）は、区分を塗る層が1つでもある間、通らないの色で塗り、道の凡例には並べない
  （同じ道を自転車の通行規制の凡例が持ち、縞で通れないことが分かる）。凡例でまとめて切り替えても、凡例に出ていない行の鍵（区分の色のときに隠した区分の外の行等）は残す。
  歩行者用の道は、宣言の段（`mapDisplay.footpath.avoidanceLevel`。ルートは通らない）の色で塗り、凡例にその段の名前を添える。段のチェックで
  その段を外すと、段の色と名前をやめて種類ごとのときの色で描く（道を出し入れするのは層のチェック）。
- **段ごとのチェック**: 避け方ごとの間は、切り替えの下に、避け方の段ごとのチェックを詳細設定の道路の目盛りと同じ並び（画面の設定の段の並び）で
  1本の線の上に並べ、仕切りの右に全部の段のチェックを置く（`MapOverlayControls/AvoidanceLevelChecks.tsx`。「なるべく避ける
  だけ」を、凡例の行を1つずつ外さずに選ぶ）。段のチェックは、道に当たる行の段を組んだ段がその段になる道を塗るかで、凡例の行のチェックは
  変えない（行の段で選ぶと、2つ以上の行に当たる道が組んだ段の色で塗られ、選んだ段と違う色の道が残る）。塗らない段は凡例で隠す鍵の保存先に
  覚え（既定は全部の段を塗る。`view/avoidanceLevelChecks.ts`）、詳細設定の道路で避け方を変えても付け直さない。チェックは段の色で、名前は長押しの説明と読み上げに持ち、押したときだけ
  押したチェックの上に短く出す（6つの段の名前を並べると、スマホの一覧の幅に1行で収まらない）。
  警察の規制情報は分け方によらない。
- **行き来**: 避け方ごとの間は、群の末尾の「避け方を変える」が一覧を閉じて詳細設定を開き、道路のまとまりを見える所へ送る。詳細設定の道路の見出しの行の「避け方の色で表示」を
  押している間（スマホは道路のタブを開いている間）は、端末に覚えた分け方と層の表示を変えずに避け方ごとに塗り（一覧は開かない）、避け方の層を
  1つも出していなければ、塗る行のある層も地図にだけ出す（出さないと何も塗られない）。もう一度押す・詳細設定を閉じる（スマホは負荷のタブへ移っても）・一覧で分け方を選ぶ・層を出し入れすると外れる（スマホは詳細設定も閉じる）。

## 最上位グルーピング（道路/環境/スポット）

`mapLayers.ts: mapOverlayGroupFor(layer)`がチップを`category`からグループへ分類する。
**どのレイヤーがどの`category`かは源泉が宣言する**（`domain/map_display.py`。`category`→
グループの対応と同じ場所）——画面が持つのは描画の都合だけで、束ね方の所属はそこに入らない。
レンズの層（`features/map/layers/mapLayers.ts: isLensLayer`。記述子の`lensLayer`が立つ）は
一覧の行の組み立て（`features/map/view/overlayChips.ts: overlayChips`）が
**束ねる前に1か所で**除く（一覧のどこにも出さない。表示はレンズが持つ）。

**暗黙の前提**: `mapOverlayGroupFor`は`category`しか見ないので、レンズの層は中分類を
持たない（源泉の`axisLayers`の宣言が中分類を空にする）ことでどのグループにも入らない。チップの一覧を通さずに
レイヤーを束ねる場所を作るなら、同じ除外を先に通す。

グループは表示上のまとまりだけを表し、**どのレイヤーも複数同時にONにできる**。重なって
読みにくくなった場合は、各行の▾パネルで要素・カテゴリ単位に絞り込む（下記「凡例
カテゴリの絞り込み」節）。道路グループの線同士は`line-offset`による並行トラック
（`scene/groups/roadLines.ts`の横位置の割り付け）で重ならずに並ぶ。

**ある行をONにしたことにつられて、別の行をONにしない**。裏からONにされると、一覧を開くまで出した覚えの無いものが地図に出続ける。

**レイヤーは地図の上に並べず、どの幅でも1つの「地図に表示する情報」のボタンから開く一覧に畳む**（ボタンは地図の左上、
「負荷の色分け」（`LensControl`）は地図の上端の段の中央で、右の縦の列とも「地図に表示する情報」のボタンとも重ねない——「地図に表示する情報」のボタンは列の1段と同じ大きさにし（アイコンの下に短い名前「情報」を添える）、「地図に表示する情報」の横に収まらないほど地図が狭い間は、ピルを「地図に表示する情報」の下の段へ下げる。置き場は`app/HomeMapPane.tsx`が決める）。地図の上に群ごとの
チップを縦に並べると、スマホでは開いた群のチップが地図の左を縦に半分以上覆い、ルートを収めるときの左の余白にもなった。
畳むと出し入れは「地図に表示する情報」→行の2回押しになるが、地図の上に残るのはボタン1つになる。ボタンには地図に出している件数と、
どれかの行が凡例を絞り込んでいる合図（漏斗）を付ける——閉じている間も、何かが出ている・欠けていることが分かる。
一覧は群の見出し（群の色）の下に行を並べる。行の名前は略さない
（一覧には幅があり、略名を持つ理由が無い）。群の中は、詳細設定の道路の見出しになっている層を詳細設定の道路の並び（画面の設定の
`road_classes.avoidance.sections`）で先に置き、ほかの層は宣言の並びのまま後に続ける（`mapLayers.ts: buildMapLayers`）——詳細設定の道路と
一覧が同じ見出しを同じ順に並べる。最初に並べる項目の数（群の`initialItems`）はこの並びの先頭から数える。並べ方をレイヤーカタログ側（`mapLayers.ts`）が決めるのは、一覧の中身が
そこから導かれるため。ルートの線は「地図に表示する情報」で出し入れせず、いつも出す（作った結果の線で、場所の情報の層ではない）。
線の色と、その凡例の絞り込みは「負荷の色分け」（`LensControl`）が持つ。

行の▾の説明と凡例の内訳は、行のすぐ下に開いて一覧の中で送る。一覧の上へ別の浮きパネルを重ねると、スマホの幅では
一覧の右に出す余地が無く、重ねた窓が行そのものを覆い、下端で切れる。一覧は地図の下の板より上に重ねる（`ui/Popover`の既定の層）
——画面の下端まで伸びた一覧がその下へ潜ると、潜った行を押せない。

群の見出しを押すと中身をたため、見出しの右の「項目」で、その群の一覧に並べる項目を選べる（外した項目は
たたみを開いても並べず、地図に出していればOFFにする。並べ直してもONにはしない）。項目を選んだことの無い群は、並びの先頭から
群の宣言の数（`backend/app/domain/map_display.py: OverlayGroup.initial_items`）だけを並べ、並べていない数を「項目」に添える。並べるかは
チェックではなく目の絵で切り替える——地図に出すチェックと同じ形にすると、選んだ項目を地図に出したように見える。地図に出している
項目は、外していても並べる（並べないと消す手段が無くなる）。たたんだ群と外した項目は次の訪問でも保つ
（`useOverlayGroupChoices.ts`の保存の鍵。外した項目は群ごとのレイヤーidの並び）。▾の開閉は一時の確かめなので保たない。

レンズの層（`isLensLayer`、レンズの線）は一覧に
現れず、`layerVisibility`の対象外——表示ON/OFFはレンズ（`LensControl`）が
単独で持ち、多くても1つだけが選ばれる。これらは同じ道路の同じ位置をそれぞれの負荷で塗り分ける
ため、重ねると後から描画した色が前の色を完全に覆い、並行トラックのように並べて見ることも
できない。

## 凡例カテゴリの絞り込み（サイドバーと地図上チップで同じ状態を共有）

`LegendFilterSummaryAxis.axisId`（`features/map/MapOverlayControls/LegendDetails.tsx`）を持つ軸だけがユーザー操作で
絞り込める。`axisId`は隠した行の保存先（`features/map/view/useMapView.ts`が持つ1つの表）の
鍵を指す。書き換える場所は▾パネル（`MapOverlayControls`）だけではない——レンズの凡例
（`LensControl`）も同じキーの状態を書き換える（保存先が1つなので、片方で隠した段は
もう片方でも隠れたままになる。[地図: レンズ・ルート色分け](map-axis-coloring.md)参照）。
描画にはどちらも`LegendCheckboxList`を使い、全段階をまとめて切り替える見出しのチェックもそこが持つ。軸の名前を持たない凡例（ルートの線）の、全段階をまとめて切り替える行の名前は、
レンズの凡例と同じ「凡例」にする（同じ状態を操作する行が、置き場ごとに違う名前にならないように）。

`axisId`を持たない軸は読み取り専用の凡例として描画される。配信元が色を焼き込み済みの
ラスタタイル（降水ナウキャスト・風・災害の危険度凡例）がこれにあたり、カテゴリ単位で
地物を選り分けること自体ができない。

**保存された非表示キーの長さを、そのまま「絞り込み中か」の判定に使わない。** この保存先は
ルート確定の前後・`LensControl`・地図上チップのどこから操作しても同じ1つで、段の綴りが
変わった版で保存された値や、段数が変わった軸の値は相手側の凡例に存在しない。数えるなら
いま描いている凡例に実在するキーだけを見ること——見ないと、隠れている段は1つも無いのに
「一部非表示」だけが出る。

選んだレンズの凡例も、**最後の1段どころか全段まで隠せる**。「負荷の大きい道だけを見る」のように
段で絞って見る使い方があり、全段を隠した状態は、チェックが全部外れていること自体が理由を示す。

例外として、災害チップの「表示する情報」だけは`axisId`を持ちながら地物の絞り込みではなく
**レイヤーソースの表示切替**に使う（`useDynamicWeatherLayers`が非表示キーを見て各ソースの
`visible`を決める、[動的気象レイヤー](dynamic-weather-layers.md)参照）。UIとしては
他の絞り込みと同じチェックボックス行で、反映先だけが異なる。

## まとめて戻す操作

毎回使う操作ではないので地図の上に常に浮かせず、次の3つを名前の文字つきで置く。レイヤーと凡例の2つは「地図に表示する情報」の一覧の末尾
（`MapOverlayControls`。状態と操作は`features/map/view/useMapView.ts: overlayControls`）、再描画は画面の右上のメニュー
（`components/HeaderMenu/HeaderMenu.tsx`。操作は`useMapView.ts: redrawMap`）に置く。

- **表示中の情報をすべて非表示**: 群の行を全部OFFにする。
  ONの行が1つも無い間は押せない。
- **絞り込みをすべて解除**: この一覧の凡例で隠した行を全部戻す（「負荷の色分け」の凡例は、そちらの同じ名前のボタンが戻す）。
  出しているレイヤーの凡例で隠している行が無い間は押せない（数えるのは、いま描いている凡例に実在する行だけ。上記「凡例カテゴリの絞り込み」。
  出していないレイヤーの最初に隠す行を数えると、地図に何も欠けていないのに最初から押せる）。
- **地図を描き直す**: 押した人の地図インスタンスだけを、スタイルから取り直して組み直す。
  ページの再読み込みと違い、生成済みのルート候補は消えない。サーバー側のタイルキャッシュには
  触れない（そちらは全利用者へ影響するため管理画面にある）。
