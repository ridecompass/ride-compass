# ルート設定・結果パネル（frontend）

## 責務

一般ユーザー向けのルート生成条件入力（距離・負荷の総合と軸ごとの割合・道路の種類ごとの好む・避ける段と、保存した地点・名前を付けて保存したコースの呼び出し）と、生成結果の表示・比較
（負荷の内訳・候補一覧）を担う。画面が起動のときに取る画面の設定（`GET /api/client-config`）の取得もここで扱う。

**対象ファイル**

| ファイル | 責務 |
|---|---|
| `features/route/RouteForm/RouteForm.tsx` | 条件の中身: 縦の旅程（地点の一覧`RouteForm/PointList.tsx`に、旅程の縦の線と、出発地の行の出発時刻・巡航速度・距離の札と、スマホの小の段で経由地を畳んだ1行を差し込む）と、その下の「詳しい条件 ›」。スマホは閉じた段に、ページが組んで渡す横の旅程の帯（`features/route/RouteForm/Itinerary.tsx: ClosedItinerary`。候補の板の帯と同じ所で組む）を出す。周回か目的地かは「ルート生成」の左の ▼（`features/route/RouteForm/RouteForm.tsx: GenerateSplitButton`）で選び、PC はこの分割ボタンを条件の下の行に置く（並びは下記「RouteForm.tsx・RouteDetailsForm.tsx」と「スマホの条件の顔」）。 |
| `features/route/RouteForm/Itinerary.tsx` | 旅程の部品: 距離の札、縦の旅程の線と経由地を畳んだ1行、周回の間の終点の行「出発地へ戻る」、閉じた段の横の帯（スマホの候補の板も同じ帯を出し、候補を作ったときから変えた欄の札を注意の色にする）。距離の札の中身は`features/route/RouteForm/DistanceSetting.tsx: DistanceSetting`を使い回す。出発時刻・巡航速度の札は走行条件の機能が持つので、ページが組んで渡す（`features/route/RouteForm/Itinerary.tsx: ItineraryRide`）。帯は長い名前・経由地の数で幅と高さを変えない（経由地は件数の丸1つにまとめる） |
| `features/route/RouteSettingsPanel/LevelRow.tsx` | 道路タブと負荷タブの1行（名前の段と、その下の段）。下の段の左に選んでいる段の名前を言葉で出し、右の1本の目盛りの上の点から段を選ぶ。選んだ段は段の色の丸（色の無い段は目立たない色）と、同じ色合いで読める濃さの段の名前、選んでいない段は目盛りの線（色の無い段は長い線）か、数えない段は「–」の印。段の名前に数（倍率・割合）を出さない |
| `lib/costPreference.ts` | 利用者の費用の好み（つまみと倍率と無効の軸）そのものの決まり: 標準・軸を数えるか・軸の倍率の引き方・地図のレンズの要求へ載せる書き方（ルートと地図の両方が読む） |
| `features/route/RouteForm/DistanceSetting.tsx` | 距離の目標の操作: 目盛り（「指定なし」の入り切り・ルーラー〔値は針の上の札〕・(i)の奥の目標の意味と許容差）。周回はいつも長さを決めるので「指定なし」を持たない |
| `features/route/RouteForm/RouteDetailsForm.tsx` | 詳しい条件のタブ（負荷・道路・保存済み）の中身を、生成の条件と保存したコースから組んで`Tabs.Content`として並べる（タブ列と選んだタブは囲む側）。「保存済み」タブでは先頭の「現在のコースを保存」の行の下に保存したコースの一覧を置く。中身は閉じても外さない（書きかけの保存の名前を保つ） |
| `features/route/GenerateRouteActions/CreateRouteButton.tsx` | 「ルート生成」のボタン（PC の条件の下の行とスマホの板の見出しと、スマホの候補の板で条件を変えたときの帯の下）。出している候補を作ったときから条件を変えたら（`features/route/useRouteGeneration.ts: conditionsDirty`）角の印と読み上げの名前・使い方の文で知らせ（印そのものは押せない。同じことを言う文をすぐ隣に置く候補の板の帯の下では、印と名前で知らせず使い方の文だけにする）、作っている間は文字を進み方に替えて隣に「キャンセル」を出す。今の条件で作れない間（`features/route/useRouteGeneration.ts: blocked`）は押せなくする（理由は書かない。見れば分かる）。左に呼ぶ側が渡す操作（`shape`。周回か目的地かの ▼）をつなげて1つのボタンの形にし、押せない間はつないだ操作ごと塗りの無い形にそろえる（片方だけ薄い青だと1つのボタンに見えない） |
| `features/route/GenerateRouteActions/RouteCountPicker.tsx` | 候補数の選び手（「8件▾」。押すと件数を並べた小窓を開き、選ぶと閉じる）。詳しい条件の板の見出しに、隣から何の数か読めないので名前を付けて「候補 8件▾」と置く |
| `features/route/RouteForm/PointList.tsx` | 出発地 → 経由地 → 終点［周回の間は押せない「出発地へ戻る」、目的地なら目的地］を通る順に並べる縦の一覧と、最後の経由地（無ければ出発地）と終点の間の「経由地を追加」（`features/route/RouteForm/WaypointAddRow.tsx: WaypointAddRow`）。行を押すとその地点を選び、その地点を探す小窓（`PlaceSearch/PointSearch.tsx`。スマホは画面いっぱいの検索）を開く。行の「地図で指定」は小窓を開かずにその地点を選び、「保存済みの地点」は保存した地点といまの地点の保存だけの小窓を開く。行の✕で消し、つまみで並べ替える（行ごとの右の操作は`features/route/RouteForm/PointRowActions.tsx`）。行の並びと名前は`features/route/RouteForm/usePointRows.ts: usePointRows`から引く（下記「地点の指定」「住所・施設名で検索」）。旅程の見せ方は持たず、呼ぶ側が一覧の後ろ・出発地の行・その下に差し込む |
| `features/route/RouteForm/usePointRows.ts` | 地点の一覧の行（出発地・経由地・目的地を通る順に）と、行ごとの名前、選んでいる行と、そこに置いた地点を保存する形。名前は生成の条件と、置いた位置から引いた辺りから引く |
| `features/route/RouteForm/WaypointAddRow.tsx` | 足そうとしている経由地の行（✕で足すのをやめる）か「経由地を追加」。上限まで置いたら、その場所で足せないことを言う |
| `features/route/RouteForm/PointRowActions.tsx` | 地点の行の右の、行ごとに違う操作: 出発地を現在地に戻す・経由地と目的地の✕・並べ替えのつまみ |
| `features/route/RouteForm/PointRow.tsx` | 地点の一覧の1行の形: 印・呼び名・名前のボタン（押すと探す小窓を開く）と、右の「地図で指定」・「保存済みの地点」（保存した地点といまの地点の保存だけの小窓）。名前のボタンは名前が読める幅を下限に持ち、右の操作（この2つと、一覧が渡す行ごとの操作）が入らなければ、組ごと次の段の右へ下げる（スマホの幅では名前の下の段に並ぶ）。行ごとに違う右の残りの操作（消す・現在地に戻す・つまみ・足すのをやめる）は一覧が渡す |
| `features/route/RouteForm/PointPopoverPlacement.tsx` | 地点の小窓の目印（選んでいる行）と、閉じたあとのフォーカスの戻し（開いた「保存済みの地点」、無ければ選んでいる行の名前のボタン） |
| `features/route/RouteForm/useReorderDrag.ts` | 縦に並ぶ高さの揃わない行を、掴む所を押さえたまま上下へ動かす並べ替え（指に付ける・入る所を空ける・離した所を決める）。入る所は押さえた時の各行の中ほどで決める |
| `features/route/usePlaceAreas.ts` | 地点の一覧が、置いた位置から引いた辺り（`GET /api/place-area`）を位置ごとの問い合わせで引く。同じ位置に置いた地点は1回だけ引く |
| `features/route/PlaceSearch/PointSearch.tsx` | 地点の行に付く、その地点を探す小窓の中身（見出し・打つ欄・打つ前のチップ［現在地・地図で置く・置いた地点の保存］・保存した地点と検索の履歴・打つと住所と施設の候補）の組み立てと、選んだ地点の置き方。選んだ候補をその地点に置き、履歴に残して閉じる。開いている間はブラウザの「戻る」・Escape・外の押下で閉じる。スマホは小窓でなく画面いっぱいの検索（`PlaceSearch/SearchScreen.tsx`）に、打つ前は「現在地」「地図で指定」の行・保存した地点・検索の履歴、打った後は候補だけを入れる。行の「保存済みの地点」から開くと、欄・履歴と保存のほかのチップを出さず、いまの地点の保存のチップと保存した地点だけを出し、キーボードは出さない（下記「住所・施設名で検索」「保存済みの地点」） |
| `features/route/PlaceSearch/SearchForm.tsx` | 住所・施設の名前を打つ欄（Enter で引いて欄から外れ、打った後は右の✕で消して欄へ戻る） |
| `features/route/PlaceSearch/Candidates.tsx` | 打った文字で引いた住所・施設の候補の一覧（探している・候補が無い・失敗の文、現在地からの距離と方角、右の「保存」で保存、「地図を表示」で候補の地図を出す） |
| `features/route/PlaceSearch/SearchScreen.tsx` | スマホの画面いっぱいの検索の枠（頭の行に戻る印と欄、その下を送れる中身にし、開くと欄へ移ってキーボードを出す）と、画面いっぱいにするかの判定（`features/route/PlaceSearch/SearchScreen.tsx: searchFillsScreen`） |
| `features/route/PlaceSearch/CandidatesMap.tsx` | 地点の検索結果を番号のピンで並べ、現在地の印を添えた小さな地図（候補と現在地が全部入る範囲へ寄せ、ピンを押すとその候補を選ぶ。下記「住所・施設名で検索」） |
| `features/route/PlaceSearch/KnownPlaces.tsx` | 地点を探す小窓に出す、保存した地点・検索の履歴の一覧（行の「保存をやめる」「削除」で1件ずつ消せる。下記「保存済みの地点」）と、小窓の一覧の1行（`features/route/PlaceSearch/KnownPlaces.tsx: PlaceRow`。保存した地点・履歴・住所と施設の候補が同じ行を使い、右に置く操作だけを渡す）と、候補の名前に辺りと現在地からの距離と方角を控えめに添える書き方（`features/route/PlaceSearch/KnownPlaces.tsx: PlaceName`）と、地図のピンと行が共有する番号の印の形（`features/route/PlaceSearch/KnownPlaces.tsx: CANDIDATE_NUMBER_CLASS`）と、一覧の代わりに出す状態の文（`features/route/PlaceSearch/KnownPlaces.tsx: StatusText`） |
| `hooks/useCloseOnBack.ts` | 開いている間、履歴に印を付けた項目を URL を変えずに1つ積み、ブラウザの「戻る」で閉じる。「戻る」以外で閉じたら積んだ項目を戻す（下記「住所・施設名で検索」） |
| `components/PinMark/PointMark.tsx` | 地点の一覧・探す小窓・道のりのグラフの経由地の印に出す、地図のピンと同じ図形の丸（`components/PinMark/PinMark.tsx`の中身に背景色を付けたもの。ルートの機能と地図の機能の両方が描くので共有の層に置く） |
| `features/route/RouteProfilePicker/RouteProfilePicker.tsx` | 「負荷」「道路」タブの頭の、運営が配るひな形（画面の設定の`route_profiles`）と「標準」の札。選ぶと負担と道の段をまとめて入れ替える。押した状態は、いまの設定と一致する札から導く（選んだひな形を別に覚えないので、タブで1つ変えるとどの札も押していない状態になる）。配るひな形が無ければ出さない |
| `features/route/routeProfiles.ts` | ひな形が入れ替える設定の形と標準、2つの設定が今の軸と行の上で同じ選び方か（`features/route/routeProfiles.ts: sameProfileSettings`。書いていない軸・行は標準として比べる） |
| `features/route/RouteSettingsPanel/RouteSettingsPanel.tsx` | 「負荷」タブの中身: 一番上の総合の行（名前は費用の軸の一覧の`total_lens.label`）で総合のつまみの段を、その下で費用の軸ごとに倍率の段か無効を選ぶ（下記参照）。無効の軸も行として残す（無効から戻す所） |
| `features/route/costPreference.ts` | つまみと倍率の値の扱い: 段（値と名前）・説明の文・今の軸の一覧に無い軸を捨てる |
| `hooks/useCostAxisCatalog.ts` | `GET /api/cost-axes`の取得。費用の軸（名前・説明・アイコン・地図のレンズ）を`hooks/useCostAxisCatalog.ts: useCostAxisCatalog`が返す（届くまで・失敗の間は軸0件。レンズの読み方は[地図: レンズ・ルート色分け](map-axis-coloring.md)）。軸ごとの色（`hooks/useCostAxisCatalog.ts: CostAxisCatalog.axisColors`）と、取れていないことの項目（`hooks/useCostAxisCatalog.ts: costAxisCatalogFetchFailure`。常設ヘッダーの印と負荷タブの告知）もここが持つ |
| `hooks/useSharedCatalog.ts` | 画面の総合が読む一覧（画面の設定・費用の軸の一覧）の取得の共通の形: 読み手の間で1つの取得を共有し、マウントのたびに取り直し、届いた応答を後の失敗で巻き戻さない（`hooks/useSharedCatalog.ts: useSharedCatalog`）。まだ届いていないときだけ取り直す再試行（`hooks/useSharedCatalog.ts: retrySharedCatalogFetch`） |
| `services/costAxisCatalogApi.ts` | 上記フックが叩くbackend APIの薄いラッパー |
| `features/route/RouteSettingsPanel/HardFilterPanel.tsx` | 「道路」タブの中身。地図の道のレイヤの凡例の行ごとの避け方を1つの並びに出し、自転車が通れない道の行は「通らない」に固定して鍵を付ける（下記「除外」）。選べる行の鍵・名前・既定の段と行をまとめる節は画面の設定の`road_classes.avoidance`が、選べない行（自転車が通れない道）も同じ一覧に`selectable`が偽の行として載り、名前をフロントに持たない——キーと名前を別々に持つと、足した行に名前が無く内部名が出る。画面の設定が届くまでは選べる行を出さない。並びの上に「地図に表示」（このタブを出している間、段を地図の道に塗るか。値は`features/map/view/useMapView.ts`が端末に覚える）を置く |
| `lib/roadAvoidance.ts` | 画面に出す行の段を決める（`lib/roadAvoidance.ts: avoidanceLevelOf`。道路タブを地図で見ている間に道へ塗る段も同じ決め方で読む。選んでいなければ既定の段）。要求には選んだ段をそのまま送り、行の増減はbackendが揃える |
| `features/route/useSavedPlaces.ts` | 保存した地点の一覧（この端末の`localStorage`）と、保存・削除と、☆の押下で保存するか保存をやめるかの切り替え（`features/route/useSavedPlaces.ts: toggleSaved`） |
| `features/route/savedPlaces.ts` | 保存した地点の形（探した候補と同じ形）と、同じ名前と同じ位置の置き換え・打った文字での絞り込み。検索で選んだ地点の履歴の入れ方（同じ位置の置き換えと件数の上限）・消し方・出す件（保存した地点と同じ位置を除く） |
| `features/route/usePlaceHistory.ts` | 検索で選んだ地点の履歴（この端末の`localStorage`。保存した地点と同じ読み方）と、入れる・1件を消す。地点を探す小窓（`PlaceSearch/PointSearch.tsx`）が使う |
| `features/route/SavedConditionsPanel/SavedConditionsPanel.tsx` | 「保存済み」タブの中身: 先頭の全幅の行「現在のコースを保存」（`features/route/SavedConditionsPanel/SavedConditionsPanel.tsx: SaveConditionsButton`。行の文で何を保存するか〔負荷と道路は含まない〕を示し、押すと窓に保存するコース・出発地の扱いの切り替えと、名前の欄・保存のボタン）と、保存したコースの一覧（行は名前のボタンと「削除」。名前を押すと窓で中身を見せて「適用」で呼び出し、消すは確認の窓で「削除」を押すと消す。無ければ無いと出し、保存の仕方は(i)の奥。下記「保存したコース」） |
| `features/route/useSavedConditions.ts` | 保存したコースの一覧（この端末の`localStorage`）と、いまのコース（いまの条件からコースの項目だけを取る）の保存（出発地を固定するかを受け取る）・呼び出し・削除。呼び出すと`features/route/useGenerationConditions.ts: restoreCourse`でコースだけを入れ替え、出発地は位置の持ち主（`hooks/useLocation.ts`）へ渡す。負荷と道路も持っていた前の鍵の値は読まずに消す |
| `features/route/savedConditions.ts` | 生成の条件の形（`features/route/savedConditions.ts: GenerationConditionsSnapshot`。いまの条件が使う）と、そのうち保存するコースの形（`features/route/savedConditions.ts: CourseConditions`。保存の1件はそれに名前と出発地を足す）と、仮の名前・コースの説明（`features/route/savedConditions.ts: describeCourse`）・同じ名前の上書き。距離の刻み（`DISTANCE_STEP_KM`。5km刻みで、下限も1刻み分）は画面だけの値で、`RouteForm`のルーラーのコマも読む。候補数の下限・上限は生成物`route-generate-config.json`から読む |
| `lib/cardinalLabel.ts` | 角度を方位の呼び名へ（天気欄等が使う）と、気象の風向（吹いてくる向き）を矢印が指す吹いていく向きへ（`lib/cardinalLabel.ts: downwindDeg`。地図の風の矢印が使う）と、それを回った地図の上の向きへ（`lib/cardinalLabel.ts: downwindOnMapDeg`。走りの帯と天気欄の矢印が使う）。呼び名の並びはbackend（`domain/geo.py: COMPASS_LABELS`）が配り、丸めは画面が持つ。区分の境界を含む角度でbackendと同じ呼び名になることは、backendが出す表（生成物`geo-expectations.json`）をテストが通して確かめる |
| `features/route/RouteOutcome/CandidateCardFigures.tsx` | 候補のカードで見比べる値の列（所要時間・距離・「負荷 +○分」［内訳の和。`lib/routePenalty.ts: formatPenalty`］）と、列ごとにいちばん小さい値を出す候補の判定（`RouteOutcome/CandidateCardFigures.tsx: bestCardValues`。緑の下地で強める。値を出した候補が1件の列は比べる相手が無く強めない）。値は`features/route/routeFigures.ts: ROUTE_FIGURES`から取り出し、書式だけをここで選ぶ。置き場は`RouteOutcome.tsx`が決める |
| `features/route/RouteOutcome/CandidateFigureNotes.tsx` | カードの所要時間と負荷の説明の(i)と、選んだ候補のデータが欠けた道のりの注意（下記「CandidateFigureNotes.tsx」）。置き場は`RouteOutcome.tsx`が決める |
| `components/MapPopup/PenaltyBreakdown.tsx` | 区間の小窓と道の小窓の負荷の内訳（合計と、軸ごとの絵と値の1行。下記「PenaltyBreakdown.tsx」） |
| `lib/routePenalty.ts` | 応答の代償の内訳を画面が読む形にする純関数（内訳の和・行の並べ方・「+N分」の書き方・1kmあたりの代償の秒）。候補・区間・編集の差・ルートの線の塗りが同じ関数を読む |
| `features/route/routeTabLabel.ts` | 一覧の並び・群・名前（`features/route/routeTabLabel.ts: routeListEntries`。最速ルート・生成した候補・組み合わせたルートの分け方は[ページ全体構成・状態管理](page-composition.md)「ルート結果の中身」）。種類と最速の印はbackendが付ける値（`route_generator.py: _label`）を読むだけで、idの文字列や要求の形から決め直さない。タブ列自体は`RouteOutcome.tsx`が組み立てる |
| `features/route/routeFigures.ts` | 候補を見比べる値（距離・所要時間・負荷。どれも小さいほど良い）を候補から取り出す表（`features/route/routeFigures.ts: ROUTE_FIGURES`）と、距離の表記の桁・単位。候補のカードと編集の前後の見比べ（`routeEditDiff.ts`）が同じ表を読む——別々に持つと、片方だけ取り出し方が変わる。書式は使う側が選ぶ |
| `features/route/routeEditDiff.ts` | 編集で作ったルートの元との差（距離・所要・負荷［代償の内訳の和の分］と、変えた区間の元の位置・長さの差）と、差の表記（`features/route/routeEditDiff.ts: formatDelta`）。指標は1つの表から作り（`features/route/routeEditDiff.ts: metricDifferences`。値は`routeFigures.ts`の表から取り、名前・桁・単位と元・編集後・差）、編集面（`RouteSplicePanel`）と「元のルートとの違い」（`features/route/routeEditDiff.ts: EditDifference`）が同じ表を読む——別々に持つと、片方だけ指標や桁が変わる。変えた区間は適用した乗り換えの手順からではなく、できた2本のEdge id列の差（`routeSplice.ts: pairedStretches`）から求める——乗り換えの範囲は適用した時点の経路に対する位置で、元の位置へ戻すには手順の全部が要る。区間の位置と長さは、道のりのグラフと同じ物差し（`lib/routeDistance.ts: routeEdgeKms`）で読む |
| `features/route/EditDifference/EditDifference.tsx` | 編集で作ったルートの中身の先頭に出す「元のルートとの違い」。元の名前と距離・変えた区間の数（元と編集後で区間を対応づけられなければ、数と区間の並びを出さずに「変えた区間を対応づけられない」と言う——「0区間」と出すと変えていないように読める）、指標の差、変えた区間ごとの長さの差を並べ、アイコンの「元のルートを表示」で元のルートへ切り替える |
| `features/route/gpxExport.ts` | 候補1本をGPXとして書き出す（`features/route/gpxExport.ts: downloadGpx`。押す口は`RouteCandidateActions`の「GPX出力」）。点数を上限（`features/route/gpxExport.ts: MAX_GPX_TRACK_POINTS`）へ収めるとき、残す点を折れ線の形から選ぶ（下記「GPX書き出しの間引き」） |
| `components/PinMark/PinMark.tsx` | 地点（出発地・経由地・目的地）の印の中身と背景色。行頭の印と地図のピンが共用する（下記「地点の指定」） |
| `features/map/MapView/useMapMarkers.tsx` | 地図の地点の印（出発地・経由地・目的地）と選んでいる区間の印の作成・位置の更新・ドラッグ・後始末を1か所に持つフック。`MapView`は地図を作ったあとに呼ぶだけ（下記「地点の指定」「区間クリック詳細」） |
| `features/route/PlaceSearch/usePlaceLookup.ts` | 住所・施設の名前を打つ欄の中身と引き方（打ちかけで間を置いて引く・変換中は引かない・Enter ですぐ引く・引いたときの地図の真ん中を添える）。地点を探す小窓（`PlaceSearch/PointSearch.tsx`）が使う（下記「住所・施設名で検索」） |
| `features/route/placeSearchApi.ts` | 地点の検索の口（`GET /api/place-search`）と置いた位置の辺りの口（`GET /api/place-area`）を叩く薄いラッパー（[地点の検索（backend）](../backend/place-search.md)） |
| `lib/placeCandidate.ts` | 位置と名前だけで決まる地点（地図で置いた地点・地図の上の名前のある点・現在地）を、探して選んだ施設と同じ形の候補にする（`lib/placeCandidate.ts: pointCandidate`）。地図の側と条件の地点の一覧の両方が使う |
| `hooks/useClientConfig.ts` | 画面の設定（`GET /api/client-config`。較正値・道の区分等）の取得。機能をまたいで読む形を`hooks/useClientConfig.ts: useClientConfig`が返す。1つの機能だけが読む形は、その機能が同じ取得の応答から`hooks/useClientConfig.ts: useClientConfigSelect`で導く（地図の道の線の層は[地図: レンズ・ルート色分け](map-axis-coloring.md)の`features/map/useMapCatalog.ts`）——共有の設定へ相乗りさせると、読み手が1機能だけの知識を共有の層が運ぶ。取れていないことの項目（`hooks/useClientConfig.ts: clientConfigFetchFailure`。常設ヘッダーの印）もここが持つ |
| `lib/clientConfig.ts` | 上記フックが返す画面の設定の形（`lib/clientConfig.ts: ClientConfig`）を応答から導く純関数（`lib/clientConfig.ts: clientConfigFromResponse`）と、画面が読む較正値（`lib/clientConfig.ts: CLIENT_TUNING_IDS`・`lib/clientConfig.ts: clientTuningValue`。並べるidは生成物`route-generate-config.json`に在るものだけを型が通し、引けなければ既定を作らず`undefined`を返す）。取れるまでは較正値も道の区分も空で、ビルド時の写しで埋めない。フックが持つのは「いつ取りに行き、誰と共有するか」だけ |
| `services/clientConfigApi.ts` | 上記フックが叩くbackend APIの薄いラッパーと、取れなかったときの知らせが名指す呼び名（`services/clientConfigApi.ts: CLIENT_CONFIG_LABEL`。「画面の設定」） |
| `features/route/RouteProfile/RouteProfile.tsx` | 候補の中身の先頭と走行中の地図の下に出す道のりのグラフ。「負荷の色分け」（既定）と「重ねる情報」のタブを持つ（絵は「地図に表示する情報」のボタンと「負荷の色分け」のピルと同じ`lucideIcons.tsx: LayersStackIcon`・`BurdenPaintIcon`を付ける。出す情報のボタンは`ChooseItemsIcon`）。タブの切り替えは、結果も走行中も絵に名前を添え（狭いタブには短い形を見せ、読み上げは全体の名前。「重ねる情報」〔辞書の`route.profile.layerTab`〕の読み上げは一覧と同じ「グラフに表示する情報」、「負荷で色分け」〔地図のピルと同じ`common.burdenPaintShort`〕の読み上げは「負荷の色分け」）、結果の図は、図の下の段の左に何の図か（「区間ごとの負荷」等）を書き、切り替えはその右に1つずつ浮いたボタンで置く。選んでいる方のボタンは一覧を開く印と今出している数を持ち、もう一度押すと出すものを選ぶ一覧を開く（選んでいない方を押すと切り替えるだけ）。名前と切り替えは図の外にあり、中身を隠さない。走行中の図は段を持たず、切り替えと出す情報のボタンを図の右上に重ね、距離の目盛り（0・ルートの距離）は図の中の下の角に重ねる（スマホの低い高さで図を大きく見せる。図の左上は値の目盛りに空けておく）。走りながら遠目に読むので、走行中は距離の目盛り・図の下の文字を結果の図より大きくし（`features/route/ProfileChart/profileScale.ts: profileTextClass`）、「重ねる情報」の図には最初の折れ線の最高と最低の高さに単位つきの目盛り（「標高 32m」「12m」）を出す。結果も走行中もなぞって地点を選び（地図に印が出て、区間の小窓に中身が出る。図の下には出さない）、地点を選んでいる間は図の右上に「区間を地図に表示」（`features/route/SegmentDetail/SegmentDetail.tsx: SectionOnMapButton`）を置く。「負荷の色分け」は負荷のグラフ（`DifficultyProfile`）で、「グラフに表示する負荷」の一覧（下記「積む負荷の一覧」）でチェックした軸だけを積む——全部の軸を積むと色が混ざって、どの軸の負荷かが読めない。選びは端末に覚え、選んでいなければこのルートで塗る区間のある軸のうち負荷の大きい2つを積む。一覧は図に重なって開くので図の高さを変えず、走行中の図にも出して、結果の図と同じ選びで積む。グラフの見方（何を積み、高さと面積が何か）は、この一覧の見出しの下に出す。「重ねる情報」は、一覧で選んだ情報（「地図に表示する情報」とは別の選択）を同じ横軸に重ねた図（`features/route/RouteProfile/LayerProfile.tsx`）で、地点の選び方は「負荷の色分け」と同じ。どちらのタブも、置いた経由地を通る距離（応答の`waypoint_distances_km`）に縦の線と地図のピンと同じ番号の印を出す。印の下にその経由地へ着く見込みの時刻（「09:20着」）を添える——結果の図は候補の計画の時刻を`lib/routeClock.ts: routeClock`で距離から読み、走行中の図は走りの帯の到着予想と同じく最後に位置を受けた時刻から見込み直し、走り終えた経由地には添えない。利用者はそれを見て出発時刻・速度・経由地を変えて作り直す（時刻を指定してルートを合わせる形は持たない） |
| `features/route/RouteProfile/LayerProfile.tsx` | 道のりのグラフの「重ねる情報」の図。選んだ情報を同じ横軸に重ね、各情報の最高・最低を1行で図の下に出す（地点を選んでいるかに関わらず出し、選んでも図の高さを変えない）。道の区分の情報（道路の種類・路面の種類・トンネル・公園・水辺等）は折れ線の下に1本ずつ帯で並べる。現在地の印は最初の折れ線のその地点の値の高さに置く |
| `features/route/RouteProfile/ProfileLayerPicker.tsx` | 道のりのグラフの、図に出すものを選ぶ一覧の枠。開くボタンは置き場が渡す（走行中の図は`features/route/RouteProfile/ProfileLayerPicker.tsx: ProfilePickerButton`で今出している数を出し、結果の図は選んでいる方の切り替えのタブ）。「重ねる情報」は重ねる情報の一覧（帯の情報の行には、帯に現れた行の凡例を添える）、「負荷の色分け」は積む負荷の一覧で、行は`RouteProfile.tsx`が並べる |
| `features/route/RouteProfile/profileLayers.ts` | 道のりのグラフに重ねられるレイヤの宣言（`features/route/RouteProfile/profileLayers.ts: profileLayers`）。レイヤごとに名前・描き方・区間の応答から値を引く所を1か所に持ち、レイヤを足すときはここへ1行足す。描き方は2つで、折れ線は区間の形の点ごとの値（標高は点の3つ目。RFC 7946）を点ごとの道のりに沿ってつなぎ、値の無い点・形の無い区間で線を切る。区間の小窓の勾配は、区間の平均勾配（応答の`average_gradient_percent`）と区間の続く坂の斜度（応答の`sustained_gradient_percent`）で、どちらも区間の中の道の標高から計算し直さない——作り直すと、公道としてありえない間を外す backend の平均と食い違い、数十mの道の跳ね上がりを最大に拾う（`features/route/RouteProfile/profileLayers.ts: segmentGrades`）。帯は区間の中の区分の値（応答の`features/route/RouteProfile/profileLayers.ts: road_classes`）を距離の比で並べ、隣どうしで同じ行になる部分をつなぐ。区間の小窓の区分は、区間の区分の付く道（その他・該当なし・データなしを除く）に占める行の割合の多い順（`profileLayers.ts: segmentBandShares`）。帯にできるのは画面の設定が配る道の線の層（`features/route/RouteProfile/profileLayers.ts: profileLayers`が受け取る）と、区間に区分の並びを載せると源泉が宣言した層（生成物`mapDisplay.ts: mapDisplay.layers`の`segmentSeries`。値の語彙ごとの行は`profileLayers.ts: SERIES_BANDS`が持ち、語彙が増えれば型検査が落ちる）で、行の色・呼び名・「該当なし」「データなし」の分け方は地図の凡例と同じ行（`lib/mapDisplay/roadTracks.ts: roadTrackRows`）から引き、アイコンは「地図に表示する情報」の一覧と同じ引き方（`components/ui/icons/mapLayerIcons.ts: roadLayerIcon`・`mapLayerIcons.ts: MAP_LAYER_ICONS`）で引く。 |
| `features/route/RouteProfile/useProfileLayers.ts` | グラフに出す情報（コードの名前はレイヤ）の選択。端末に覚え（既定は標高）、宣言から消えたレイヤは読むときに捨てる。ページが1つ持ち、結果と走行中の図が同じ選択を読む |
| `features/route/ProfileChart/ProfileChart.tsx` | 道のりのグラフの枠（横軸の尺・横になぞる・押して地点を選ぶ・走行中の現在地・経由地の線と番号の印）。負荷のグラフとレイヤのグラフが中身だけを差し込む。押せる図は縦のなぞりを板・パネルのスクロールへ渡し（`touch-action: pan-y`）、縦に動き出した操作では地点を選ばない。走行中は、現在地の距離に縦の線（折れ線の青と見分ける文字の色）と地図の現在地と同じ青の丸い印（高さは中身が渡す）を出し、走り終えた所は中身の色を抜いて地図の走り終えた線と同じ濃さへ薄め、残りは元の色のまま描く。走り終えた経由地の線と番号の印も同じ濃さまで薄める。中身が渡す値の目盛り（`features/route/ProfileChart/ProfileChart.tsx: valueTicks`）を図の左の端に重ねる。結果の図だけ、図の下に段を持ち、上に距離の目盛り、下の左に図の名前を置く（名前の右は置き場が重ねる部品に空け、その位置は`features/route/ProfileChart/ProfileChart.tsx: PROFILE_FOOT_CONTROLS_CLASS`が持つ）。中身の高さ（段を除く）は置き場が CSS の変数`--profile-chart-height`で決め、無ければ走行中の地図の下に出す図の高さになる |
| `features/route/ProfileChart/profileScale.ts` | 道のりのグラフの横軸の尺（`features/route/ProfileChart/profileScale.ts: useProfileScale`。右端は渡された距離とルートの長さの長い方）と描画の座標の大きさ、図の文字の大きさ（`features/route/ProfileChart/profileScale.ts: profileTextClass`）。枠と中身の両方が読む |
| `features/route/ProfileChart/useProfileGesture.ts` | 道のりのグラフの上で地点を選ぶ指（マウス）の操作。1本の指で横になぞるか押して離したときだけ選び、押しただけ・2本目の指が加わった操作（図の外に触れた指も、画面全体の指を窓の捕捉の段で数えて含める）・縦に動き出した操作では選ばない |
| `features/route/ProfileChart/ProfileMarks.tsx` | 道のりのグラフの上に重ねる印と文字（経由地の番号と着く見込みの時刻・現在地の丸・値の目盛り・距離の目盛り）。図の絵は横へ伸ばして描くので、形の崩れる印と文字は図の上に重ねた要素で出す。経由地と現在地の印は、端の地点でも図の縁を越えないよう中心を図の内側へ半径まで寄せる。着く時刻の札は描いたあとに大きさを測り、置き方（`features/route/ProfileChart/arrivalLabels.ts: placeArrivalLabels`）で置き直す |
| `features/route/ProfileChart/arrivalLabels.ts` | 着く時刻の札の置き方。左の札から順に、横は図の内側へ寄せ、先に置いた札・図の文字（目盛り）と重なれば札1つ分下の段へずらし、図の下の端までにどの段にも重ならずに置けなければその札は見せない（印の名前の読み上げには時刻が残る） |
| `features/route/DifficultyProfile/DifficultyProfile.tsx`・`profileGeometry.ts` | 道のりのグラフの「負荷の色分け」に出す、区間ごとの負荷のグラフ。横が始点からの距離、縦が区間ごとの1kmあたりの負荷（区間の軸ごとの代償の秒を区間の長さで割ったもの。地図のレンズと同じ量で、好む道・避ける道の秒は入れない）で、区間ごとの階段を、図の下の札で選んだ費用の軸の色で下から積む。図の上端はそのルートで最も大きい区間の値で、塗った面積は軸ごとの負荷の和になる。区間はbackendがEdgeを約500mのビンへ畳んだもの（`aggregate_segments_into_bins`）で、Edge 1本ずつではない。横軸の右端は**一覧の中で最も長い候補の距離**で、候補どうしで道のりを見比べられる。押したまま動かす（キーボードは矢印・Home・End）と、その距離の区間と、区間の道なりの形の上で距離の割合ぶん進んだ地点を選ぶ——選択は地図で区間を押したときと同じ`selectedRouteSegment`で、地図に地点の印と区間の縁取りと区間の小窓が出る。グラフ自体は区間を選んでいる間も残る。選ぶ受け口を渡さなければ、押せない見るだけの図になる。走行モードでは現在地の距離を受け取り、枠へ渡す（距離の決め方はpage-composition.md「走行モード」）。現在地の印はその距離の柱の上端に置く |
| `features/route/ErrorText/ErrorText.tsx` | 操作した箇所の直下に出すエラー文言（`role=alert`）。ルート結果と区間の乗り換えの面が使う |
| `features/route/WarningText/WarningText.tsx` | 表示中の結果について注意を促す1行（条件のずれ・目的地の補正・前に出た風の予報で作ったこと・所要時間の前提の崩れ）。ルート結果と候補の中身が使う |
| `features/route/GenerationNotice/GenerationNotice.tsx` | 押した「生成」が候補を出せなかった理由（失敗・候補0件の理由）を知らせる窓。`app/page.tsx`がデスクトップとモバイルの両方に1つ置き、閉じると案内を消す |
| `features/route/SegmentDetail/SegmentDetail.tsx` | 選んだ区間の地図の小窓の中身（道のりのグラフの表示の断面。下記「区間クリック詳細」）。上の帯に到達予想、その下に地図のルートの両脇の線（好む・避けるにした道を通る区間）の理由（`features/route/SegmentDetail/RailReason.tsx`。応答の`avoidance_stretches`の行ごとに、線と同じ印・道の名前・足し引きした秒（分に丸めて1分以上の道だけ）と、小さい字のまとまり・長さ・段の2行。名前は道路タブと同じ画面の設定から引き、スマホの幅に収める）、その下にグラフで選んでいる層の区間の値（線の層は平均と最大の勾配、帯の層は区間に占める区分の割合の行。負荷の内訳と同じ1行ずつの形で、札にして横へ並べない——小窓の幅が札の行で決まって広がる）と、分に丸めて1分以上になる軸の負荷（`components/MapPopup/PenaltyBreakdown.tsx: PenaltyBreakdown`。合計は出さない）を出す（閉じる・寄せる操作は小窓が持つ）。到達予想の書き方（`features/route/SegmentDetail/SegmentDetail.tsx: formatSegmentArrivalTime`）と、グラフの右上の「区間を地図に表示」（`features/route/SegmentDetail/SegmentDetail.tsx: SectionOnMapButton`）もここが持つ |
| `features/route/pointNames.ts` | 地点の呼び名・名前（探して置いた候補の名前・辺り・「地図で指定した地点」・「現在地」・「未設定」）と、候補を選ぶとその地点に何が起きるかの文。探して・名前のある点を押して置いた地点の名前は、その地点が候補の位置にある間だけ出す（下記「地点の指定」） |
| `features/route/RouteSplicePanel/RouteSplicePanel.tsx` | 区間の入れ替えの面。PC は「ルートの候補」が編集モードのときの中身（default の`RouteSplicePanel`が上の帯・決める段・詳しい比べを積む）で、スマホは専用の画面が同じ3つ（`RouteSplicePanel/RouteSplicePanel.tsx: SpliceScreenBar`・`RouteSplicePanel/RouteSplicePanel.tsx: SpliceDecision`・`RouteSplicePanel/RouteSplicePanel.tsx: SpliceComparison`）を上の帯と下の板の小の段・中の段へ分けて置く（`RouteSplicePanel/RouteSplicePanel.tsx: MobileSpliceBar`・`RouteSplicePanel/RouteSplicePanel.tsx: MobileSpliceSheet`）。上の帯は左に「キャンセル」・真ん中に題と(i)・右に「1つ前に戻す」「すべて元に戻す」（アイコンの下に名前。入れ替える前も押せないまま置き、並びを動かさない）と、その下に押し方の一言（区間を出せない・入れ替え先が無いときはそのことに替える）と回数を持つ。決める段は同じ幅の2列の「評価する」「この形で決める」を持ち、スマホではその頭に結果の1行（評価の前は元の候補の名前と時間と距離、評価のあとは入れ替えたあとの時間と距離と元との時間の差）を足す（小の段は詳しい比べの表を隠すため。PC は表が同じ値を並べるので、1行を出さず値を2度出さない）。**選ぶのは地図、面は結果だけ**——地図の破線が「いまの道から乗り換えられる先」・太い実線が「いま作っているルート」で（画面の文は線の形を書かず、「いま作っているルートから分かれて出る線」と役割で指す）、タップすると乗り換わり、その先の分かれ道が次の破線になる（次に選べる区間は`features/route/routeSplice.ts: buildSplicedShape`が組む「いまの組み合わせ」との差として求めるため、乗り換え先の道の上の分岐もそのまま現れる。候補どうしが同じ地点を通るかはbackendが返すNode id［`node_ids`］で判定し、**当てると一度通った地点へ戻る代替は選択肢に出さない**——backendは連結性しか見ず、折り返しも走れはするため落とさない）。詳しい比べは元と編集後の指標の表（`SpliceMetricGrid.tsx`）と、軸別の負荷の差の棒（`SpliceDeltaBar.tsx`）と、棒の下に差の大きい軸の名前と値を出す（棒は色だけで軸を分けるため）。棒に出すのは差が下限に届いた軸だけで、差の大きい順に並べる。戻すのは上の帯の「1つ前に戻す」「すべて元に戻す」で、巻き戻せるのは直前の1手ずつ（適用済みの範囲はその時点の経路に対する位置のため、途中だけは外せない）。評価した組み合わせが既にある候補と同じ道なら、その候補の一覧での名前で同じ道だと出し、決める段の「この形で決める」を「「◯」に切り替える」に替える（押しても新しく足さずにその候補を選ぶので、押す前にそれと分かるようにする。押すと決めるときと同じく編集を閉じてその候補を選ぶ）。評価したのにどの軸の差も棒に出す下限に届かなければ、棒の代わりにどの軸もほぼ変わらないと出す。評価を待っている間に編集が終わる・入れ替わると、評価の生成も backend ごとやめる（評価は生成の回数に数えられる）。`edge_ids`が空の候補では「差が無い」と「そもそも出せない」を区別して伝える。使い方は押し方の一言のほかは画面へ書かず題の脇の(i)の奥に置き、操作はアイコンを添えた文字のボタン。「この形で決める」はスマホでだけ目立つ青にする（PC は「ルート生成」が既に目立つ青） |
| `features/route/RouteSplicePanel/SpliceMetricGrid.tsx` | 編集面の指標の表。ルート結果と同じ指標（`features/route/routeEditDiff.ts: metricDifferences`。距離・所要・負荷）で元と編集後を並べる（1セルに「元→編集後 差」を収め、列見出しを持たない） |
| `features/route/RouteSplicePanel/SpliceDeltaBar.tsx` | 編集面の軸別の負荷の差（`features/route/RouteSplicePanel/SpliceDeltaBar.tsx: AxisDelta`。分）。軸別は2本並べず**差だけの1本**（中央が0・左が楽になった側・長さが変化量・色は軸チップと同じ） |
| `features/route/useRouteResults.ts` | 「ルートの候補」の状態: 生成した候補・編集で作ったルート（作った順の番号と元にしたルートのid）・一覧の並びと名前（`routeTabLabel.ts: routeListEntries`。名前はカード・地図の札・「元のルートとの違い」が読む）・選んだ候補・地図で押した区間。生成の結果で入れ替えると先頭を選び、編集で作ったルート・押した区間を外す。編集で作ったルートは元を上書きせず別の1本として足して選ぶ（編集で作ったルートをさらに編集したものも、元はその編集）。そのidは作った順の番号で画面が振る（backendは合成のルートへ毎回同じidを返すため、同じ生成へ何本も足すと重なる）。タブを選び替えると押した区間を外す。乗り換えで作った経路が既にある候補と同じ道だったときは、その候補を「同じ道だったので選んだ」と分かる形で選ぶ（`features/route/useRouteResults.ts: reusedRouteId`）——選択と1つの状態に持ち、どの操作で選び直しても外れる |
| `features/route/RouteOutcome/RouteOutcome.tsx` | 「ルートの候補」の中身: 生成前・生成中・候補0件・失敗の案内、候補の一覧（横に並ぶカード`components/ui/ChoiceCards/ChoiceCards.tsx`。群の印と区切りの線・名前と、見比べる値の列［`RouteOutcome/CandidateCardFigures.tsx: CandidateCardFigures`］）と、その下の行（スマホは詳細の入口「区間ごとの負荷 ›」だけ）、スマホで呼ぶ側が渡す旅程の帯（カードの上に出し、条件を変えたらその下に「ルート生成」を添える。閉じた段では隠す）、選んだ候補の詳細（`RouteOutcomeDetail`: データが欠けた道のりの注意・道のりのグラフ・編集で作ったルートなら`EditDifference`。デスクトップはカードの下に続け、スマホは詳細の画面に出す）、編集中は`RouteSplicePanel.tsx: RouteSplicePanel`（[ページ全体構成・状態管理](page-composition.md)「ルート結果の中身」）。費用の軸の一覧（`hooks/useCostAxisCatalog.ts: useCostAxisCatalog`）を読み、内訳の行の名前と色を引いて、子と編集面へ渡す。乗り換えで作った経路が既にある候補と同じ道で、その候補を選んだときは、一覧の上にそのことを候補の名前で出す。選んだカードは、一覧の横だけを送って見える範囲へ出す |
| `features/route/RouteCandidateActions/RouteCandidateActions.tsx` | 選んでいる候補1本への操作の持ち主。「走行開始」（`RideRouteButton`。その候補で走行モードを始める。`app/RoutePanels.tsx`が「ルートの候補」の見出しの行に置き、走っている間は出さない）と、合成［始められるときだけ。押すと区間の選択を外す］・GPX出力の「その他（⋮）」の項目を返す`RouteCandidateActions`。後者は`RouteOutcomeHeaderActions.tsx`が自分の「その他」の奥に置き、全消去を続けて並べる。編集の間は出さない（「その他」の奥は全消去だけになる） |
| `features/route/RouteOutcome/RouteOutcomeHeaderActions.tsx` | 「ルートの候補」の見出しの行の右: カードの数字の説明の(i)、選んでいる候補1本へのほかの操作と、全消去（確認の窓で「削除」を押したときだけ消す） |
| `features/route/useGenerationConditions.ts` | 生成の条件（「ルート設定」の入力）: 端末に保存する条件（`features/route/useStoredConditions.ts`）と地点（`features/route/usePointPlacement.ts`）を合わせ、いまの条件を1つの形（`features/route/useGenerationConditions.ts: snapshot`）で返し、保存・生成の入力はそれを読む。形の切り替え（`features/route/useGenerationConditions.ts: switchShape`。選んでいる地点を既定へ戻す）と、保存したコースでの入れ替え（`features/route/useGenerationConditions.ts: restoreCourse`。負荷と道路は変えない）を持つ。入れ替えは項目ごとの入れ方の表で書き、形に項目を足すと、いまの条件・入れ方のどれが欠けても型の誤りになる。出発地は位置の取得と同じ持ち主（`hooks/useLocation.ts`）が持ち、地図で置いた出発地は呼び出し側へ渡す |
| `features/route/useStoredConditions.ts` | 端末に保存する生成の条件: 周回か・距離の目標を決めるか・距離・候補数・つまみと倍率・除外・道の行ごとの避け方。保存する値は読むときに今の画面が受け付ける範囲・今の項目へ揃え、倍率は今の費用の軸のものだけを送る（下記「RouteSettingsPanel.tsx」） |
| `features/route/usePointPlacement.ts` | 地点（出発地以外。保存しない）: 経由地と目的地（周回の間は置いた目的地を覚えておくだけで、返す`features/route/usePointPlacement.ts: destination`はnull）・通る順の入れ替え（出発地・経由地・目的地を1つの並びとして動かし、置いた位置の役割にする。先頭が変わると新しい先頭を出発地として呼び出し側へ渡す。選んでいる地点は同じ地点に付けたまま。`features/route/usePointPlacement.ts: reorderPoints`）・地図のタップで置ける役割・住所の検索と地図の点の小窓で選んだ地点の置き方（`features/route/usePointPlacement.ts: placeFound`） |
| `features/route/useRouteGeneration.ts` | ルート生成: 今の条件で作れない理由（`features/route/useRouteGeneration.ts: blocked`。ある間は、作っている最中に押せるボタンからでも送らない）と送信・実行中の進み方とやめる口（`cancel`。やめた生成は結果も案内も出さずに作る前へ戻し、作っている間に押し直すと前の生成をやめる）・直近の案内（候補0件の理由・失敗の文言）・表示中の候補を作った条件と、そこからいまのフォームで条件を変えたか（`features/route/useRouteGeneration.ts: conditionsDirty`。作り直している間は変えていないとする。比べるのは`features/route/generationRequest.ts: changedConditions`で、変えた欄を`features/route/useRouteGeneration.ts: changedConditions`で返す）。生成の入力は生成と「条件が変わったか」の判定が同じ関数で組み立て、目的地が補正されたら補正後の地点で組み直す。補正後の地点で目的地のピンを書き換えるのは、生成を待つ間に目的地を置き直していないときだけ。候補の一覧と選択は持たず、結果を`features/route/useRouteGeneration.ts: onGenerated`で呼び出し側へ渡す（前の候補がある間の候補0件は渡さず、前の候補と作った条件と目的地のピンを残す）。押した「生成」1回ごとに結果の種類（新しい結果か候補0件か失敗か）を`features/route/useRouteGeneration.ts: onOutcome`で1度だけ知らせる——候補が出たときも、候補0件・失敗と同じく知らせる |
| `features/route/useRoutePlanner.ts` | ルートを作る機能の入口。結果・生成・区間の乗り換えをつなぐ: 生成と乗り換えが作った候補を結果へ入れ、全消去は結果と生成を一緒に消し（乗り換えの編集は生成に結びつくので一緒に終わる）、乗り換えで作り始めると直前の生成の失敗の文言を消す。生成と乗り換えの結果は1本の`features/route/useRoutePlanner.ts: onOutcome`で呼び出し側へ知らせる。地図に描くルート（`features/route/useRoutePlanner.ts: mapRoutes`。編集で作ったルートを選んでいる間は元と2本だけ）もここが決める。作り直すと、それまで出していた候補は新しい候補に入れ替わり、取っておかない |
| `features/route/useSpliceSession.ts` | 区間の乗り換えの編集1回ぶんの状態（編集の元の候補・適用した乗り換え・評価結果の控え・処理状態）と操作。**抜けると中身ごと消え、次の編集へ持ち込まない**。編集は始めたときの生成に結びつき、作り直す・消すと効かなくなる（候補のidは作り直しでも同じ値が振られうる）。組み合わせた経路は**表示中の候補を作った生成の入力**で評価する——いまのフォームで評価すると、生成後に負荷の設定を変えた1本だけが別の条件で並ぶ。評価は組み合わせ（適用した順を含む）ごとに覚え、「評価する」と「この形で決める」で投げ直さない（生成APIには回数の上限がある）。backendが0本で返したら、どちらの操作でもその理由（`noCandidatesReason`）を編集面に出し、理由が無いときだけ汎用の文言にする。評価を待つ間に押し直しても重ねて評価しない。「評価する」の評価を待つ間に「この形で決める」を押すと、作成中へ移って同じ組み合わせならその評価を待ち（選び直していればその組み合わせを評価し）、届いたら作る（押した操作を黙って捨てない。部品の見た目は待つ間も変えない）。作成中に押した「評価する」は何もしない（作ると編集を閉じる）。評価を待つ間に作り直す・消す・やめる・始め直す・編集中の候補が無くなると、評価の生成をやめ、届いた評価は何も書かない（評価の控え・処理の状態・作った経路の受け渡しのどれも。編集は始めた1回ごとの印で見分ける）。「この形で決める」は、作った経路が既にある候補と同じ道ならその候補を選ぶだけにする。評価した時点でも、同じ道の候補があればそのidを編集面へ渡す。入口は、表示中の候補が2本以上あれば周回でも目的地ルートでも出す（終点［目的地、無ければ出発地］へ着くかはbackendが確かめる）。区間を割る下限（画面の設定の較正値）を引けない間は乗り換え先を作らず入口も出さない。返すのは地図へ渡す値（乗り換え先の帯・いま作っているルート・帯のタップ）と`features/route/useSpliceSession.ts: RouteSplicePanel`へ渡す値で、作った経路と元を結果へ足すのは呼び出し側（`features/route/useSpliceSession.ts: onApplied`） |
| `features/route/useSpliceOptions.ts` | 区間の乗り換えの編集で、いまの組み合わせ（元の候補へ適用した乗り換えを当てた形。`features/route/routeSplice.ts: buildSplicedShape`）と、そこから次に選べる乗り換え先（`features/route/stretchAlternatives.ts: stretchAlternativeGroups`）と地図の帯を導く。区間を割る下限が無い間は乗り換え先を作らない |
| `features/map/scene/groups/routes.ts`（乗り換え帯の箇所） | 他の候補が別の道を通る区間を地図へ帯で描き、**タップでその道を選べる**（`onSpliceStretchSelect`。選ぶ操作の中心を地図へ置く——パネルの行だけで選ばせると、どの行がどの帯かを目で対応づける必要がある。帯と当たり判定は役割`features/map/scene/groups/routes.ts: spliceBandLine`・`features/map/scene/groups/routes.ts: spliceBandHit`として宣言する）。帯はどれも破線で描く。タップして乗り換えた先は帯ではなく、いま作っているルート（太い実線）の一部として描かれる。破線の刻みは配列で持つ（feature式に依存しない） |
| `features/map/scene/groups/routes.ts` | ルート候補・選択中ルート・区間色分け・乗り換え帯・選んだ区間の範囲の縁取りの宣言。状態から載るべきレイヤーの並びを返すだけで、地図を直接は触らない |
| `features/map/scene/groups/routeSources.ts` | ルートの線のソース（候補の参考線・選択中・区間・乗り換え帯・組み合わせたルート・選んだ区間）の名前と中身（`features/map/scene/groups/routeSources.ts: routeSourceEntries`）。どのレイヤーがどのソースを描くかは`routes.ts`が決める |

## RouteSettingsPanel.tsx（一般向けメイン設定面）

費用の式（[評価モデル](../../architecture/evaluation-model.md)）の利用者の値は2つで、画面では代償の秒を「負荷」と呼ぶ。
**総合のつまみ**（代償の総合に掛ける強さ。画面の名前は費用の軸の一覧の`total_lens.label`）と**軸ごとの倍率と無効**は、どちらも「負荷」タブ（このパネル）に置き、
総合の行を軸の行より上に置く（総合の割合に、軸ごとの割合がさらに掛かる）。どちらも段で選ばせ、段の値と名前は生成物（`route-generate-config.json`の`cost_strength_levels`・
`cost_multiplier_levels`、backendの`domain/cost_preference.py`が正本）から読む。段の名前は向きの言葉（「弱め」「標準」「重く見る」等。数を出さない）で、
総合の0は「数えない」と呼び、所要時間だけで道を選ぶ。軸を数えないことは倍率の値でなく「数えない」という
別の状態で、軸ごとの段の前に並べて選ぶ。無効の軸は、負荷タブの行のほかには出ない（ルート結果の内訳・事実・地図のレンズ・
道の窓は、応答がその軸を持たない）。保存した好みは、段に無い倍率を標準に戻し、無効の一覧は文字列のものだけを読む（前の形の
値を読み替えない）。行は道路タブの行と同じ部品（`features/route/RouteSettingsPanel/LevelRow.tsx: LevelRow`）で、選んだ段の丸を、生成物の段ごとの色（どの段をどの色の役割で塗るかは`domain/cost_preference.py: _levels`が決める）で塗る。総合のつまみが無効（0）の間は、どの軸も数えない（全部の軸を無効にしたのと同じ）。軸の行は淡くし、効かないことを添える
（選べるままにして、つまみを戻したときの倍率を先に決めておける。段は軸ごとに選んだ設定を出す。`lib/costPreference.ts: axisSettingOf`）。利用者の値そのものの決まり（標準・軸の倍率の引き方・地図のレンズの要求へ
載せる書き方）は`lib/costPreference.ts`が持ち、地図のレンズと道の窓もルート生成と同じ値を読む。

- 軸の一覧・名前・アイコン・説明は`GET /api/cost-axes`（`hooks/useCostAxisCatalog.ts: useCostAxisCatalog`）から読み、ビルド時の
  写しへは倒さない。管理APIで書いた定義が再デプロイなしに反映される。届くまでは読み込んでいることを1行で出す。
- 軸ごとの行は「アイコン＋名前＋(i)説明・段の選び」の1行。軸の説明は画面へ書かず(i)の奥に置く（設計原則「冗長なものは削る」）。
  地図の色分け（レンズ）はこのパネルには無く、地図上の`LensControl`だけが持つ。
- 「標準に戻す」で軸ごとの倍率を全部標準へ戻す（軸の行が標準の間は押せない。総合のつまみは変えない）。ひな形の札の「標準」は
  これと別で、総合のつまみと道路の段も含めて全部を標準へ戻す。
- 取得に失敗したときの告知と再試行導線は、常設ヘッダーの「未取得」の印（[ページ全体構成](page-composition.md)「失敗・空・待ちの伝え方」）と、
  負荷を触っている人へ向けたこのパネルの両方にある。
- 向きを選ぶ操作はこのパネルには存在しない。風・勾配で周りの道を塗るときは、ルートの前は両向きのきつい向き、走行中は進む向きで塗る
  （[ページ全体構成・状態管理](page-composition.md)「走る条件で変わる道の値（風・勾配）の状態別表現契約」の「地図の向き」）。
- 道の避け方は独立したタブ（`HardFilterPanel`。名前は「道路」）に置き、道ごとの避け方を1つの並びにする。負荷のタブと同じく見出しの行を持たず、タブを開くと
  「地図に表示」の下からすぐ並びが始まる。行は負荷タブと同じ部品（`LevelRow.tsx: LevelRow`）で、段を倍率の順に並べた
  1本の目盛り（真ん中の長い目盛りが「通る」、左ほど好む・右ほど避ける）と、選んでいる段の名前。段の名前に倍率の数は出さない。段の並びと色は配られたまま使い、
  1つの道が複数の行に当たるときにどの段が効くかを画面は書き写さない。将来の除外条件もこのタブへ足す。
  - **見出し**: 行は配られた見出し（行の`heading`）ごとに畳んでまとめる。見出しには選べる行だけを置き、選べる行の無い見出しは出さない。
  - **いつも通らない道**: 選べない行（自転車が通れない道）は、並びの先頭の畳んだ「いつも通らない道」に、名前を1行に1つずつ並べる（名前ごとの説明は名前の横の(i)の奥）。
    backendはこの道をいつも除き、要求でも変えられない。
  - **地図で見る**: このタブを出している間だけ、選んだ段のとおりに地図の道を塗り、下の地図を灰色に薄める（決まりは
    [地図: 静的レイヤー](static-map-layers.md)の「道路タブの段」の段落）。いつ塗るか（タブが画面に見えている間の決め方）も、その段落だけが書く。タブの上の「地図に表示」の入り切りは端末に覚え、既定はON。
  - **選べる行**: 地図の道のレイヤの凡例の行を、配られた行のままレイヤごとに畳んで並べ（見出しの名前と並びは凡例のレイヤと同じものが配られる）、行ごとに倍率の段（好む・少し好む・通る・少し避ける・なるべく避ける・通らない）を
    選ぶ。行は20近くあり全部を開くとスマホで長くなるので、レイヤは畳んで始め、畳んだ見出しには既定から変えた行の数だけを
    添えて1行に収める（段ごとの内訳は出さない。何を選んだかは開いた行の段の名前と地図の塗りで分かる）。名前は既定から変えた行も太くしない。行の説明は行の名前の(i)の奥に置く。
  - 見出しの行は置かず、末尾に負荷のタブと同じ形の「標準に戻す」を置く（選べる行が全部既定の段の間は押せない）。既定から変えた行は
    畳んだ見出しの印で分かる。

**送る値**: つまみと倍率は`useStoredConditions.ts`が端末に覚え、生成の要求へいつも載せる（標準のままでも標準として送る）。
倍率は選んだまま送る。ただし今の費用の軸の一覧に無い軸の倍率と無効は、端末に残っていても捨てる（`features/route/costPreference.ts: costPreferenceForAxes`。一覧が届くまでは今の軸が分からないので捨てない）。ほかの値が正しいか（段の中か）は要求を受けるbackendが判定し、
断ればその文言を生成の失敗として出す。

**暗黙の前提**: 費用の軸の一覧・画面の設定は、どちらも`hooks/useSharedCatalog.ts: useSharedCatalog`で取り、画面のデータ取得が共有する
キャッシュ（`lib/queryClient.ts`、TanStack Query）のそれぞれ1つのキーに置き、全呼び出し元が同じ値を読む（同時に飛んでいる取得は同じキーの1本にまとまる）。届いた値は古いものとして扱い
（管理APIで書いた定義を再デプロイなしに反映するため、後続の別マウント［モバイルのBottomSheetを開き直す等］では改めて最新を取得する）、
取得に失敗しても取得済みの正常な値を巻き戻さない。読み手が一時いなくなっても捨てない——捨てると次にマウントした部品が軸0件・較正値なしから始まる。
`loaded`は「取得が成功し、中身が実際の定義であること」、`failed`は「取得を試みて失敗し、まだ一度も成功していない」を表す
（未取得=両方false／成功=`loaded`のみ／失敗=`failed`のみ）。取り直している間は`failed`を下ろして取得中に戻す。

## cardinalLabel.ts（角度→方位の呼び名）

`cardinalLabel(bearingDeg)`（角度→方位の日本語ラベル）は、呼び名の並びを生成物
（`mapDisplay.compassLabels`、源泉は`backend/app/domain/geo.py: COMPASS_LABELS`）から読み、区分の幅は
その数から決める。丸め方だけを画面側に持ち、区分の境界ではbackendと同じく次の区分へ倒す（違うと境界の角度で
食い違う）。同じ呼び名になることは、backendが入力と答えを出す表（生成物`geo-expectations.json`）をテストが全行通して確かめる。

## CandidateFigureNotes.tsx（カードの数字の説明と、推定の注意）

`RouteOutcome.tsx`（[ページ全体構成・状態管理](page-composition.md)「ルート結果の中身」参照）が置く、カードの数（所要時間・負荷）の
説明の(i)と、選んだ候補の所要時間の前提が崩れたことの注意。数そのものはカードが出し、ここは数を出さない。負荷の種類ごとの
内訳と事実は、道のりのグラフの右上の一覧（下記「積む負荷の一覧」）が出す。

- **負荷**: 避けたいもの（登り・止まる回数・路面の振動等の費用の軸）を通る代償を、所要時間に上乗せした秒として数えたもの
  （`RouteCandidate.penalty`）。数は内訳の和（軸ごとの秒と、好む道で下げた秒・避ける道で上乗せした秒。応答の`total_seconds`）を、候補のカードも開いた内訳も「+N分」（所要時間に足した分と読ませる）で書き、
  好む道で下げて負になった秒は「−」で書く（`lib/routePenalty.ts: formatPenalty`）。
  所要時間と負荷の和が候補を並べた費用になる。
- **所要時間と負荷の説明**: 見出しの行の1つの(i)が、カードの数字と印の読み方・所要時間・負荷・候補の並びを、見出しを付けて1つずつ1文で説明する
  （読み方だけを短く言い、負荷の種類ごとの内訳は道のりのグラフの右上の一覧が出す）。(i)の文のうち backend の宣言から決まる部分（所要時間の見積もり方・候補の並べ方は生成物
  `route-generate-config.json`、費用の軸の名前は`/api/cost-axes`）は、配られた文と名前を差し込み、画面で書き直さない。
- **所要時間の前提が崩れたことの注意**: 選んだ候補の`missing_travel_data_share`（所要時間の計算で値が欠けて埋めた道のりの割合）が
  丸めて1%以上なら、その百分率に生成物`route-generate-config.json`の`missing_travel_data_heading`を続けた1行をカードのすぐ下に出し、どう埋めたかは
  隣の(i)の中に同じ生成物の`missing_travel_data_wording`で出す——埋めた値で出した所要時間を黙って見せない。文は画面で書き直さない。
  0%は判断の材料にならないため出さない。
- 候補タブの並び順は、最速の印の1本が比べる基準として先頭、残りはbackendの費用の順（`routeTabLabel.ts: routeListEntries`。
  [ページ全体構成・状態管理](page-composition.md)参照）。

## 積む負荷の一覧（`RouteProfile.tsx`の「グラフに表示する負荷」）

道のりのグラフの「負荷の色分け」の一覧を開くボタン（「重ねる情報」の一覧と同じ`ProfileLayerPicker.tsx`。今積んでいる数の印つき）から開く。行は
1段目に「チェック・色・軸の名前・ルート全体の負荷の分」、2段目に軸の名前の下へそろえて「その軸の事実」を置き、チェックで積む軸を足し・外す（選びは端末に覚える）。

- 行は費用の軸の一覧（`GET /api/cost-axes`）の順で（`lib/routePenalty.ts: penaltyRows`）、届いた一覧に無い軸は投げる。秒が0の軸も行に
  残す——効くはずの軸が効かなかったことも判断の材料になる。数えない（無効の）軸は応答に無いので行も無い。避け方の倍率が好む道で下げた秒・
  避ける道で上乗せした秒は行に出さない（区間の内訳も同じ）。どこで効いたかは、地図のルートの線の両脇の線が見せる（下の「好む・避けるの区間の
  両脇の線」）。候補のカードの負荷の数には入ったまま。
- 事実（`RouteCandidate.facts.axes`）は軸ごとに backend が名前・値・単位を付けて返すので、画面は軸idで出し分けずにそのまま出す。区分の
  事実（値が無い）は名前だけを出す（`lib/routePenalty.ts: factText`。道の窓も同じ書き方）。求められない事実は届かず、その行は事実を出さない。
- 行の色は費用の軸の一覧が軸ごとに配る`color`で塗る（`hooks/useCostAxisCatalog.ts: CostAxisCatalog.axisColors`。道のりのグラフ・区間の内訳・
  編集面の差の棒も同じ色）。軸の数に合わせて見分けられる色を作るのは backend（`domain/display_palette.py: cost_series_colors`）で、画面は
  色の並びを持たない。一覧が届くまでは軸の行の名前を「読み込み中」、取れない間は「取得できません」と出す。

## PenaltyBreakdown.tsx（区間と道の負荷の内訳）

区間の小窓と道の小窓が出す、負荷の内訳。負荷の合計（太字）と、軸ごとの絵と値を1行に並べ（軸の名前は読み上げにだけ出す）、
合計の文・出す軸・値の文は呼ぶ側が決める（区間は合計を出さず、分に丸めて1分に満たない軸を外す——1分に満たない負荷は、区間を避けるかの判断を変えない。道は秒で0の軸を外すか、「元の値」なら事実のある軸の事実）。並びと色は上の「積む負荷の一覧」と同じ`penaltyRows`から作る。絵の色は軸ごとの色
（`hooks/useCostAxisCatalog.ts: CostAxisCatalog.axisColors`）で、道のりのグラフの負荷の面と編集面の差の棒も同じ色で塗る。
割合の帯は持たない（長さがいつも全幅で、区間の重さが読めない）。行は小窓の幅を決めず、上の行が決めた幅の中で軸のまとまりごとに折り返す。

**軸の並び順に連続的な意味は無い。** 軸を横に並べて見せるUIでは、隣り合う軸の間に傾き・
推移があるように見せない——値どうしを線やグラデーションでつなぐと、「隣の軸へ向かって
増えている」という読み方が生まれる。高低は各軸の中だけで示す（色と長さ）。

## 区間クリック詳細（selectedRouteSegment）

地図上でルート線の区間を押すか、道のりのグラフをなぞって地点を選ぶと、`useRouteResults.ts: selectedRouteSegment` state
（`{ segment: RouteSegmentDetail, latitude, longitude }`。押した所に最も近い区間の上の点）が入る。地図で区間を押して選べるのは、押した物の
小窓を開く間（「ルート設定」の間と乗り換えを選んでいる間のほか。[地図: 押したときと地図の小窓](map-popups.md)「地図を押したときと地図の小窓」）。
地図側はその区間の範囲を縁取りで示し（下記）、区間に重ならない地図の小窓に区間の中身（`features/route/SegmentDetail/SegmentDetail.tsx`）
を出す（置き方は[地図: 押したときと地図の小窓](map-popups.md)「地図を押したときと地図の小窓」）。区間の中身は地図の小窓だけが出し、道のりのグラフの下には出さない（グラフを低く保つ）。区間の中の1点を指す印は立てない——
小窓の中身はどれも区間の値で、押した点の値を出さないので、指す点に意味が無い。

縁取りは、地図で押してもグラフで選んでも、結果でも走行中でも同じに出し、選択を外すと消す。

- **選んだ区間の範囲の縁取り**（`scene/groups/routes.ts`の役割`selectedSection`）: グラフの区間の帯と同じ区間の形を、どのルートの線より
  後ろに太い半透明の線で敷き、線の外側へはみ出た所で範囲を示す（線の上に重ねると区間の色分けを隠す）。選んでいる区間が選んでいる候補の
  区間のときだけ敷く。
- **好む・避けるの区間の両脇の線**（役割`preferredRail*`・`avoidedRail*`）: 道路タブで好む・避けるにした道を通った区間（区間の内訳の
  好む道で下げた秒・避ける道で上乗せした秒が0でない区間）に、縁取りの外へ細い線を左右に添える。好むは実線、避けるは破線で、色・太さ・
  間隔・刻みは源泉の宣言（`palette.semantic.avoidance_preferred`・`avoidance_avoided`、`mapDisplay.avoidanceRail`）。選んだ区間の縁取り
  （線の後ろの太い帯）とは形で見分け、好む区間を選ぶと帯の上に両脇の線が残る。地図の道そのものの段は、道路タブを出している間に
  塗る（[地図: 静的レイヤー](static-map-layers.md)の「道路タブの段」の段落）。

中身は道のりのグラフの表示の断面で、到達予想時刻と、グラフで選んでいる層の区間の値（線の層は区間の平均と最大の勾配
〔`features/route/RouteProfile/profileLayers.ts: segmentGrades`〕、帯の層は区間の区分の付く道に占める割合の多い順の行
〔`profileLayers.ts: segmentBandShares`〕。どの分類にも入らない行〔`lib/mapDisplay/roadTracks.ts: isUnclassifiedRow`〕は割合にも数えず、
整数の%に丸めて0%になる区分も出さない）、
分に丸めて1分以上になる軸の負荷（区間の`penalty`の軸ごとの秒を`PenaltyBreakdown`で。そういう軸が無ければ行ごと出さない）。
風の値は出さない（風の効きは負荷の内訳に入っている）。
区間を選んでも（地図で押してもグラフで選んでも）地図は動かさない——グラフをなぞるたびに地図が跳ぶと、見ていた所を見失う。例外は、地図で押した区間の小窓が区間の上にも下にも入らないときで、入る所を作るよう地図を区間へ寄せる。
道のりのグラフの右上の「区間を地図に表示」（虫めがね）と、区間の小窓の「この地点を中心に表示」を押したときだけ、地図をその区間へ寄せる
（`features/map/MapView/useSectionFocus.ts: useSectionFocus`）。
区間が地図の見えている所（地図の上に重ねた部品の陰を除く）の外にある間は、グラフの虫めがねを強調の色にして、読み上げにも外にあることを添える。
走行中は区間を選んでも現在地を追い続け、虫めがねを押したときだけ追うのを休んで寄せる。休ませた後に選びを外すと（区間の小窓が閉じると）追い直す。
地図の小窓の×か、何も無い所を押すと`selectedRouteSegment`をnullへ戻す。
事実・生値・材料の値は区間の詳細には出さない（事実はルート全体だけが持つ）。

**近くの点**は、生成の応答に載せず、ルートを選んでいる間、地図が「地図に表示する情報」で出している点の層のうちルートの線に近い点だけを描く
（近さと描き方は[静的地図レイヤー](static-map-layers.md)「ルートの近くの点」）。点を押すと点の小窓を開き、
区間の小窓から開いたときは上の帯の「区間」で区間の中身へ戻れる。点の小窓の行には、走行中だけ現在地からの残り（「あと1.2km」）を
出す（`lib/mapDisplay/sidePoints.ts: routeSide`）。走っていない間は、ルートの上の前後の距離を出さない（起点にする点が無い）。

## 保存したコース（SavedConditionsPanel.tsx・useSavedConditions.ts）

条件で組んだコースに名前を付けてこの端末に保存し、選ぶだけで同じコースに戻せる。ログインは要らない
（保存先はこの端末のブラウザの`localStorage`だけで、別の端末とは共有しない）。保存も呼び出しも4つ目のタブ
「保存済み」で行い、タブの中は保存したコースだけを並べる（保存した地点は地点の行の小窓で選ぶ。下記「保存済みの地点」）。
先頭の行「現在のコースを保存」は、何を保存するか（負荷と道路は含まない）を行の文で示し、押すと保存の窓を開く——保存したものが
並ぶ所の先頭に置き、一覧の行とは形（全幅・アイコンと太字の題・要約）で見分ける。

- **保存するもの**: 周回か・距離の目標を決めるか・距離・候補数・出発地（固定したときだけ。下記）・経由地・目的地（周回の間に覚えている目的地も）。
  **保存しないもの**: 負荷（つまみと倍率）と道路（除外と道の行ごとの避け方）——その日の好みで変えるもので、呼び出しても今の値のまま
  にする。出発時刻・巡航速度・走行方位（その日の走行条件）と、生成した候補そのものも保存しない。呼び出して
  生成し直すと、道路データや気象が変わっていれば前と同じ候補になるとは限らない。負荷と道路も入れて保存していた前の鍵の値は、
  読まずに消す（今の形に直して読むと、保存した負荷と道路を捨てたことが画面に出ないまま中身が変わる）。
- **何が保存されるかを押す前に読める**: 「現在のコースを保存」で開く窓（`Dialog/Dialog.tsx`）に、残るもの——コース（目的地へ向かうか
  出発地へ戻る周回か・距離の目標・経由地・候補数）と出発地の扱いの切り替え——を並べ、負荷と道路は保存しないと添える。一覧は見出しを持たず、
  行は名前のボタンと「削除」だけを出す——コースと出発地は呼び出しの窓で読む（ブックマークのように見渡せる簡素な一覧にし、
  名前と同じことを言い換える行を置かない）。
- **出発地**: 保存のときに「適用した時の現在地」か「現在の出発地に固定」かを選ぶ。選ぶまでは、地図で出発地を置いていれば
  固定・現在地のままなら適用した時の現在地（保存すると選び直す前のこの既定へ戻る）。固定はいまの出発地（現在地でも地図で
  置いた地点でも）をその地点として保存し、呼び出すとその地点を出発地にする。固定しないものは呼び出したときの現在地から
  生成する（地図で置いた出発地があれば現在地へ戻す）。出発地が分からない間は固定を選べない。家で現在地のまま保存して
  職場で呼び出すと職場から作られる、という食い違いを、保存の時の一度の選択で防ぐ。
- **保存**: 名前の欄に、いまのコースから作った仮の名前（「周回 30km」等、`savedConditions.ts: suggestedConditionName`）が
  入った状態で出て、そのまま保存もできる（空にして保存しても仮の名前）。同じ名前で保存すると上書きし、そのときはボタンが
  「上書き保存」になる。保存すると窓を閉じ、保存した件は一覧の先頭に入る。
- **呼び出し**: 一覧の行の名前を押すと窓（`Dialog/Dialog.tsx`）が開き、保存の窓と同じ並び（コース・出発地）で
  その中身と、負荷と道路は変わらないことを出す。「適用」を押したときだけ条件の値と地図のピンが入れ替わり、一覧の上に適用したことを出す
  （何に入れ替わるかを押す前に読め、入れ替わったことが分かるように。出発地は窓と条件で
  読めるので、知らせには書かない）。知らせの行は読み上げのためにいつも置き、知らせが無い間は場所を取らない（一覧の上に空白を作らない）。生成はいつもの「ルート生成」で行う——
  入れ替えたあとに値を確かめたり少し変えたりできる。地点を入れ替えるので、地図のタップで置ける役割は解く。
- **消す**: 行の「削除」は確認の窓（`Dialog/Dialog.tsx: ConfirmDialog`）を出し、「削除」を押したときだけ消す。消したコースを戻す手段は無く、
  地点を置き直すことになるため（[デザイン基盤](frontend-design-system.md)「意図的に作らない・統合しないもの」の確認の窓の決まり）。

## 保存した地点（useSavedPlaces.ts・usePlaceHistory.ts・PointSearch.tsx・KnownPlaces.tsx）

よく行く場所をこの端末に保存し、探し直さずに出発地・経由地・目的地に置ける（保存先は保存したコースと同じく
この端末の`localStorage`だけ）。保存・呼び出し・保存をやめるのは、どれも地点を探す小窓で行う。

- **保存**: 小窓の住所・施設の候補の右の「保存」でその候補を、地点を置いてある行の小窓の打つ前の保存のチップ（☆と名前だけで、文字で「保存済み」と言わない——☆の塗りで保存したかを見せ、言葉に頼らず読める）でいま置いている地点を、
  その名前のまま保存する（名前を付ける窓は出さない——探すついでに1回押すだけで残す）。チップは、探して置いた地点ならその候補（辺り・種類・段も）を、
  地図で置いた地点なら引いた辺りを名前と辺りにして保存する（同じチェーンの店を、保存した一覧でも辺りで見分けられる）。チップは地点を置いていない行（未設定の目的地・
  足そうとしている経由地）には出さない。同じ名前か同じ位置の地点は置き換える。
- **保存した印**: 候補の右のボタンは、その位置が保存した地点と同じなら塗った☆と「保存をやめる」に、チップの☆はその位置が保存した地点と同じなら塗りに替わり、押すと保存をやめる（置いた地点はそのまま。
  もう一度押せば保存し直せるので確認の窓を出さない）。
- **呼び出し**: 小窓の打つ前に保存した地点を出し、打つと打った文字を名前に含むものだけに絞る。地点の行の「保存済みの地点」は、欄を出さずに保存した地点と保存のチップだけの小窓を開く（探さずに選ぶ人の1手を減らし、そこで保存もできる。保存が無く地点も置いていない行では押せない）。選ぶと、探した候補を選んだのと同じく置く
  （`usePointPlacement.ts: placeFound`）。小窓の行の右の「保存をやめる」で、その場で保存をやめる（チップ・候補の右のボタンと同じく、探せば保存し直せるので確認の窓を出さない）。
- **検索の履歴**: 住所・施設の候補か履歴を選ぶと、その地点（名前・辺り・位置・種類と段）をこの端末の履歴に新しい順で残す（同じ位置は
  置き換え、件数の上限を超えた古いものから捨てる。保存した地点を選んでも残さない——保存した一覧から出す）。小窓では保存した地点の下に、
  時計の印で保存した地点の星と見分けて出し、保存した地点と同じ位置のものは出さない（同じ所を2つ並べない）。打った文字で名前を絞るのは保存した
  地点と同じで、行の右の「削除」で1件ずつ消せる。
## 生成を待つ時間・投げる回数の根拠

**画面は生成が終わるかやめるまで問い合わせ続け、待ちの上限を持たない。** やめたら（`AbortSignal`）待つのをやめ、backend にもやめたことを伝える（`DELETE /api/routes/generate/{job_id}`。届かなくても知らせない）。 問い合わせが失敗しても（backendが応えない・
backendの入れ替えでジョブが消えて見つからない等）、打ち切らずに問い合わせ直す。

**1回の問い合わせでbackendに終わるまで待たせる秒（`infrastructure/job_registry.py: JOB_WAIT_MAX_SECONDS`、生成物の
`job_wait_seconds`）は、本番のbackendの手前のnginxが応答を待つ上限（`proxy_read_timeout`、300秒）に収める。** 待ってから
返った後はすぐ次を問い合わせ、待たずに返った（問い合わせの失敗・待つ上限を知らないbackend）ときだけ
`features/route/routeApi.ts: POLL_INTERVAL_MS`の間をおく。

**実行中の経過秒は画面の時計で1秒ごとに数える**（`features/route/useRouteGeneration.ts`）。問い合わせは終わるまで返らないので、
応答のたびに経過を更新すると、表示が待つ上限ごとに飛ぶ。

**差分プレビューを自動で走らせず、押したときだけ投げる。** 評価はbackendでしか出せず
（[design-principles.md](../../architecture/design-principles.md)構造仕様10）、かつ
**生成APIにはレート上限（1分あたり10回）がある**ため、選んでいる途中の組み合わせごとに
投げると上限へ当たる。選び終えてから押す形にし、同じ組み合わせの結果は覚えて投げ直さない。

## GPX書き出しの間引き（`gpxExport.ts`）

点数が上限を超える候補は、残す点を折れ線の形と断面（道のりと標高）の形から選んで間引く（Ramer–Douglas–Peucker。一定の間隔で拾わない
理由・緯度経度のままずれを測らない理由・許容するずれの決め方は`gpxExport.ts`のコメントが持つ）。標高のある点は`<ele>`を持つ。

**間引きは自前で持ち、simplify-js等の既成の実装を足さない**。simplify-jsは点を平面の`{x, y}`で受け取り、
許容するずれも点の座標と同じ単位で解釈する（[simplify-jsの文書](https://mourner.github.io/simplify-js/)）ため、
緯度経度をm単位の平面へ落とす変換と、上限に収まるまで許容を広げる繰り返しは使う側に残る。残るRDPそのものは
数十行なので、依存を1つ増やす理由にならない。

### スマホの条件の顔

板の一番上の行は、どの段でも板の一番上に置く: 右寄せに「▼周回｜ルート生成」（`CreateRouteButton.tsx`の左に周回か目的地かを選ぶ ▼ を
つないだ分割ボタン。主役の段 40px）、候補がある間は左に「‹ 候補へ戻る N件」。その下は旅程で、並びは出発の印と出発時刻 → 巡航速度と距離 →
終わりの印（周回は周回の印、目的地へは目的地の行）。出発時刻・巡航速度は走る条件で、走る前に決めるものなので、地図の右の列には出さず旅程に置く
（PC も同じ）。距離は作り方の選び手で、巡航速度の札と並べる。

- **閉じた段**: 旅程を横の1本の帯にする。札（36px）には ▽ を付けない。経由地は件数の丸1つ（2件以上は重ねた形）にまとめ、押すと中の段へ開く。
  目的地が無い間は終わりの印を薄くし、そこへの線を破線にする。長い名前・経由地の数で帯の幅と高さを変えない。
- **小の段**: 旅程を縦の1本の線にし、出発地の行の右に出発時刻、その下に巡航速度と距離の札を置く。経由地は「経由地 N件」の1行にまとめる。
- **中の段**: 小の続きで、経由地を1件1行で出し、最後の経由地と終わりの間に「経由地を追加」を置く（上限では上限の文に替える）。行の右の操作
  （地図で置く・☆・現在地へ戻す・消す・並べ替え）と「詳しい条件 ›」も中で足す（小と中で中身を入れ替えず、段を変えても押す所が動かない）。

札を押すと、押した部品だけを札の上の吹き出しで開き、開いている札は選んだ見た目にする。距離の吹き出しでは、目的地へ向かうとき
目盛りの左に「指定なし」の切り替えを置き、入れると目盛りを薄くし、目盛りに触れると距離を決め直す。「指定なし」を目盛りのコマにしない
（0km の側に読める。周回はいつも長さを決めるので持たない）。目的地へ向かうときの距離は、はじめは決めない。

目的地へ向かうのに目的地が無い間は、何も選んでいなくても目的地を選んでいる（地図をタップすると目的地が置かれる。形を目的地へ切り替えたときも、選びを既定へ戻して目的地を選ぶ）。ただし出発地が分からない（位置が取れず、手でも置いていない）間は出発地を選んでいる（位置が取れないときの案内`common.location.howToPlaceOrigin`が、地図をタップして出発地を置くと言う）。「ルート生成」は押せないだけで、
理由の文を添えない。板の中には目的地の入れ口が無いので、スマホではその間（目的地を選んでいる間）だけ、板のすぐ上の地図に地図で置けることを知らせる札（辞書の`route.points.placeOnMapUsage`）を
浮かべ（`app/HomeMapPane.tsx`）、目的地を置くと消す。地点は行を押して開く小窓で探し、「地図で指定」・「保存済みの地点」は選んでいる地点の行の名前の下にだけ出す。

負荷・道路・保存のタブは「詳しい条件」から開き、そのときは見出しの1行目に「‹ 条件へ戻る」と「▼周回｜ルート生成」、2行目にタブ列と名前を付けた候補数（「候補 8件」）を出す
（戻る口を2つ並べないよう、この顔では「候補へ戻る」を出さない）。候補を作ったときから条件を変えたことは、「ルート生成」の角の印で知らせる。

## RouteForm.tsx・RouteDetailsForm.tsx

条件の入力欄一式（`RouteForm.tsx`）と、詳しい条件のタブの中身（`RouteDetailsForm.tsx`）を分ける。
**周回か目的地へ向かうかは、条件の一番上の「周回」「目的地」の2択だけで決まる**（`ToggleGroup`の radio）: 周回の間は終点が
出発地で、変えられるのは経由地だけ。目的地にすると終点は目的地で、経由地と目的地を変えられる。出発地・経由地（置いた順）・距離の目標は、
どちらでも置いたとおりに要求へ入る（距離の目標は、周回なら周回の長さ、目的地へ向かうなら寄り道して合わせる長さ）。**周回にしても置いた目的地は
消さずに覚えておき、周回の間は要求にも地点の一覧にも地図のピンにも出さない**。目的地に戻すとその目的地が戻る（目的地を置き直さずに周回と
行き先を試し比べられる。効かない入力は画面に出さないので、置いた点がなぜ効かないかを読ませる場面を作らない）。周回の間は目的地を置く入口も
出さない——一覧の終点は押せない「出発地へ戻る」で、選んでいる地点は目的地にならない（地図を押すと出発地を置く）。目的地へ切り替えて目的地がまだ無ければ、目的地を選ぶ（次に地図を押すと目的地が置かれる。`useGenerationConditions.ts: switchShape`）。選んだ側は端末に保存し、初めて開いたときは周回（出発地と距離だけで周回を作る形を、開いてすぐ使える）。
`RouteForm`は生成の条件を`useGenerationConditions.ts`の返り値（`conditions`）のまままとめて受け取る——呼び出し側が
欄を1つずつ中継すると、入力を足すたびに中継の行も増える。

**PC の左の列の「ルート設定」は、上から旅程（地点の一覧と出発時刻・巡航速度・距離の札）・「詳しい条件 ›」、その下の行の右に「▼周回｜ルート生成」**——
条件を決めてから作る、の順に読み下ろし、その下の候補の見出しの行に「走行開始」が来る。「詳しい条件 ›」は負荷・道路・保存済みのタブを、
左の列の右の地図の上に、列と同じ幅の2枚目の板として開く（列の中に開くと、候補と選んだ候補のグラフが下へ押し出される）。板の見出しの「条件へ戻る」で閉じる。
タブの中身（`Tabs.Content`）は`RouteDetailsForm.tsx`、タブ列は`SettingsTabsList.tsx`が描き、
両方を囲む`Tabs.Root`（`@radix-ui/react-tabs`）は`app/RoutePanels.tsx`、選んだタブは`app/page.tsx`が持つ。タブは薄い地の
帯の上に並べ、選んだタブだけを札として浮かせる（`components/ui/Tabs/Tabs.tsx`の`segmented`。詰めた間隔でも1続きの語に読めない）。どのタブも`forceMount`で常時マウントし表示だけ`data-state`で切り替える
（「保存済み」タブの名前の下書きがローカルstateを持つため、タブ切替のたびにアンマウントすると失われる。
`features/route/RouteForm/RouteDetailsForm.tsx: KeptTabContent`）。
「ルート生成」はどのタブを開いていても押せる。候補を出せなかった理由は本文でもボタンの隣でもなく窓で出す（[page-composition.md](page-composition.md)の「生成に関する
フィードバックの置き場」参照）。生成条件が表示中の候補とずれている間は「ルート生成」の角に印（`conditionsDirty`）を重ねる——条件を変えている本人は
設定側を見ているため（スマホの候補の板の帯の下の「ルート生成」は、隣の注意の文が同じことを言うので重ねない）。生成（`useRouteGeneration.ts: submit`）が送り、地図のレンズは要求に載らない（生成のフックは地図の見え方を読まない）。
**候補数は「ルート生成」の左で選ぶ**（「8件▾」。押すと下限から上限までの数を並べた小窓を開き、選ぶと閉じる）——距離の目標の有無・置いた地点に
依らず同じに効く、何本作るかの指定なので、作るボタンの隣に置く。

距離の目標は目盛りを横に滑らせるルーラー（`components/ui/Ruler/Ruler.tsx`。出発時刻と同じ部品で、真ん中の針に合わせたコマを選ぶ）、
候補数は並べた数から選ぶ形にし、数値の直接入力欄は持たない（原則としてユーザーに数字を直接入力させない方針）。
distance・maxRoutesはいずれもstring stateのまま`useStoredConditions.ts`が持ち、数値への変換は送るときに行う。
**距離・候補数は検証しない**——ルーラーはコマの並び、候補数の選び手は並べた数で値域を強制するため空文字・範囲外を作れない
（値の範囲を判定するのは要求を受けるbackend）。押す前に止めるのは、出発地が分からないこと（下記）と、目的地で目的地を置いていないこと
（「ルート生成」を押せなくするだけで、理由の文を添えない）だけ。
**周回はいつも長さを決めて作る**（`features/route/savedConditions.ts: targetsDistance`。周回の間は入り切りを出さず、外していた値は目的地へ
戻したときのために覚えておく）。長さを決めないのは目的地へ向かうときだけ。

**距離の目標は、いまの距離の札の下に、目的地へ向かうときだけ出す「指定なし」の切り替えと、ルーラー・(i)の1行**。ルーラーは行の残りを占め、
値は針の上の札に出す。「指定なし」を入れている間もルーラーは出したまま薄くし、触れると距離を決め直す（入れ直すと前の値に戻ることが見え、
行の高さも変わらない。「5-2」）。目標から許す幅と、決めないときに何を作るかは(i)の奥に置き、画面へ書かない（設計原則「冗長なものは削る」）。
入り切りは利用者が決めた値として保存する。
地点の一覧の名前は本文の大きさで出し、地点の呼び名と一覧の見出しは補足の大きさにする（`components/ui/Text/Text.tsx: textVariants`）。

**出発地が仮の地点のままなら生成しない**。位置情報を許可しない・取得に失敗した・
端末が対応しない・許可の確認に答える前のどれでも、出発地は`useLocation`の決まった仮の地点で、そこから
作ったルートは利用者のいる場所と関係が無い。押しても誤りの窓は出さず（直すのは窓ではなく出発地の行でする）、「ルート設定」の条件の
タブを開いて出発地を選び、出発地の行を注意の色の枠で強調し、押すたびにその行へフォーカスを移す（`app/page.tsx`が押した回数を数え、増えたときだけ移す。ほかの地点から出発地を選び直しただけでは移さない）。仮の地点の間の行の名前の所は
置き方の文（「押して探すか、地図をタップ」）にする。出発地が実際の位置になったら強調を外す。出発地を選んでいるので、地図を押せば出発地になる（下記「地点の指定」）。仮の地点そのものは地図の最初の
中心として残す（天候・警報は仮の地点では取らない。page-composition.md「失敗・空・待ちの伝え方」）。巡航速度は旅程の札で
変える（上記「スマホの条件の顔」。PC も同じ札）。

### 地点の指定（出発地・経由地・目的地）

**2択と距離の下に、出発地・経由地・終点を通る順に縦の一覧で並べる**（`RouteForm/PointList.tsx`）。行は印・呼び名・名前と右の操作の1行で、
印を旅程の縦の線でつなぐ。最後の経由地（無ければ出発地）と終点の間に「経由地を追加」を置く。経由地を足して一覧が伸びても、スマホの板は中の段までしか
伸ばさず、その先は板の中で送る（地図を広く残す）。

- **周回の間の終点は、周回の印と「出発地へ戻る」の行**で、押せない（枠を付けず、押せる行と見分ける。スマホは行の代わりに出発の行の補足で言う。上記「スマホの条件の顔」）。ルートは出発地へ戻るので、終点の行が
  無いと終わる所が分からない。目的地にすると終点は目的地の行になり、目的地が無ければ名前の空いた行（読み上げは「未設定」。生成は断られ、
  目的地か周回を促す）。
- **行を押すとその地点を選び、その行に付く小窓で探す**（下記「住所・施設名で検索」）。小窓を閉じている間は、地図のタップも選んでいる地点を置く
  （下記「地図で指定」）。行の右の「地図で指定」は、小窓を開かずにその地点を選ぶ（小窓のチップと同じく、地図で置ける間だけ出す）。選んでいる行は強調色の枠と面で出す。**何も押していなければ出発地**を選んでいる（経由地も目的地も置かない人が、
  開いてすぐ出発地を直せる。周回を作る人が地図を触っても目的地が置かれない）。「経由地を追加」を押すと目的地の手前に新しい経由地の行
  （「探すか、地図をタップ」。地図で置けない間——区間の入れ替えの編集中等——は地図を案内しない）を出す。小窓は開かず、ほかの行と同じく、名前を押して探すか、地図を押すか（地図で置ける間）、「保存済みの地点」で保存した地点から選ぶ。地図を押して置くと、その経由地を選ぶ（探して置いたときと同じ。次の空の行は足さず、板を低く保つ。続けて足すときは、また「経由地を追加」を押す）。
  新しい経由地の行の✕で、足すのをやめて出発地に戻る。選んだ経由地が消えた・目的地を選んだまま周回にしたときも出発地に戻る。
- **並べ替えは行の右のつまみ**: 押さえたまま上下へ動かすと、行が指に付き、入る所をほかの行が空け、離した所の役割になる
  （`RouteForm/useReorderDrag.ts`。一番上が出発地、一番下が目的地）。選んでいた地点は、番号・役割が変わっても同じ地点を選んだままにする。
  出発地を入れ替えると、周回の間は周回の始まりと終わりがその地点になる。現在地を追っている出発地を動かすと、動かした時点の現在地を地点として
  置き、以後は現在地を追わない（「出発地を現在地に戻す」で戻せる）。置いていない目的地は空の行で、動かせないが、経由地をそこへ動かすと目的地に
  なる。現在地を取れていない間の仮の出発地は動かさず、ほかの行も先頭へ入れない。動かせないつまみは押せない形で残す（デザイン基盤「5-2」）。
- **行の✕で、経由地・目的地を消す**。出発地は消さず、同じ所に「出発地を現在地に戻す」を置く。置いていない目的地の✕は押せない形で残す。
  すぐ置き直せるので確認の窓は通さない。
- **名前**は、探して置いた地点ならその候補の名前、地図で置いた地点は辺り（引けるまでと、引けなければ「地図で指定した地点」）、出発地は
  「現在地[辺り]」（`pointNames.ts: pointNames`）。探して置いた名前は、その地点が候補の位置にある間だけ出す（ピンを動かす・地図で置き直すと
  辺りに戻る。`usePointPlacement.ts: foundAt`）。現在地を取れていない間の出発地は名前を出さず置き方の文にし（読み上げは「未設定」）、
  印も地図のピンと同じ灰色にする——「現在地」と出ている出発地は、本当に今いる場所である。名前は1行で、入りきらなければ末尾を切る
  （行の読み上げ名は全部を持つ）。
- 辺りは、置いた位置から引く（市区町村から字・丁目まで。口は`GET /api/place-area`）。現在地を取れていない出発地は仮の位置なので
  引かない。引いている間・引けない・名前のある境界の外では辺りを出さない。

- 地図のピンは3つとも同じ白い丸（地図はダークの表示でも明るいので、テーマによらない。`features/map/MapView/useMapMarkers.tsx: createPinElement`）で、
  役割は中の記号とその色で見分ける（出発地はスタートの旗・経由地は番号・目的地はゴールの旗。出発地の記号は「現在地に移動」の現在地の記号と
  分ける——走行モードでは本物の現在地の印も出るため）。ピンは役割の名前（「出発地」「経由地 1」「目的地」）を読み上げ名に持ち、
  地図で地点を置ける間は**どれもつかんで動かせ**、押すとその地点を選ぶ。ほかの間はつかめず、押すと呼び名と名前を地図の小窓に出す
  （押しただけでは消さない。消すのは行の✕）。**行頭の印と地図のピンは同じ図形を使う**（`components/PinMark/PinMark.tsx`が中身・面・色を持ち、地図側は
  Markerへ渡す要素へ中身をportalで描く）——同じものを2箇所で描くと、片方だけ直したときに
  行とピンが違う見た目になる。動かした終わりの押しは、MapLibre の`Marker`が動かす間ピンに押しを当てないので、
  選び直しや小窓にならない。
- **地図で置く**: 地図を押したときの意味は効いているパネルが決め（[ページ全体構成・状態管理](page-composition.md)「地図を押したときの意味」）、
  「ルート設定」の条件が効いていて（詳しい条件の板を開いていない）地点の小窓を閉じている間だけ、押した所へ選んでいる地点を置く
  （`usePointPlacement.ts: placeAtSelected`）。小窓を開いている間の地図の押下は、小窓を閉じるだけで置かない（小窓は外の操作を止める
  `modal`の`Popover`）——探している最中に地図へ触れて、意図しない地点が置かれない。地図で置くのは、小窓の「地図で指定」か✕で閉じたあと。
  道の上を目的地にしたいこともあるので、道・ルートの線は開かずに置く。置いた後も選んだままにするので、続けて押すとその地点を置き直す
  （生成後に目的地を変えたいとき、消してから置き直す2段階を踏ませない）。役割を選ぶ操作を別に持たない——行を選んでいることが、
  地図で置く地点を選んでいることになる。
- 出発地の行にも「出発地を現在地に戻す」が出るため、**動かせること自体が画面に現れる**（地図のマーカーを
  ドラッグしても動かせるが、それだけだと画面に手掛かりが無い）。「現在地に戻す」は現在地を取り直して出発地もそこへ置く
  （`hooks/useLocation.ts: useLocation`の`resetOriginToCurrent`。地図の「現在地に移動」は出発地を変えない）。
- **経由地は生成が受け付ける数まで**（生成物`route-generate-config.json`の`max_waypoints`。backendの
  `domain/route_request.py: MAX_WAYPOINTS`。達したかの判断は`usePointPlacement.ts: waypointsFull`）。達したら地図を押しても足さず、
  「経由地を追加」を上限まで置いてあるという文に替え、保存した地点の「経由地に追加」を押せなくして説明で伝える（置いた経由地を選んで消すことはできる）。超える点を置かせると、生成を押して初めて断られる。

#### 名前のある点を押して置く

地図で地点を置ける間に名前のある点（立ち寄り先・補給のコンビニ等。点の宣言が名前のプロパティを持つもの）を押すと、選んでいる地点を
その点の位置（押した所ではなく点そのもの。押した所は絵の端のことがある）へ置き、その点の名前を付ける——地図で見つけた所を、探し直さずに
そのまま置ける。置いた点は住所・施設で探して選んだ施設と同じ形（`usePointPlacement.ts: placeAtSelected`が候補として覚える）なので、
一覧の名前・地図のピンは、ほかの入口で置いたものと同じに出る。点の中身（事実の小窓）はパネルを閉じて見る。

#### 住所・施設で探す（`PlaceSearch/PointSearch.tsx`・`PlaceSearch/SearchForm.tsx`・`PlaceSearch/Candidates.tsx`・`PlaceSearch/SearchScreen.tsx`・`PlaceSearch/usePlaceLookup.ts`）

地点は地図のタップのほかに、住所か施設（地点の表のお店・駅・施設）の名前で探して置ける（[地点の検索（backend）](../backend/place-search.md)）。
**PC で探すのは地点の行に付く小窓**（`PlaceSearch/PointSearch.tsx`。Radix の`Popover`で、目印は押した行）で、置く地点はその行の地点。小窓の見出しと
欄の読み上げ名にその呼び名を出す（「目的地を住所・施設名で検索」）。小窓は行の右に開き、行を指す三角を付ける。開いた時点で欄へ移さず小窓そのものへ
focus を移す（キーボードの人は Tab で中へ進め、外へ出て閉じない）。閉じると選んでいる行へ戻す（目印は押した部品ではないので、Radix は戻す先を知らない）。

**スマホで探すのは画面いっぱいの検索**（`PlaceSearch/SearchScreen.tsx`。`Dialog/Dialog.tsx: ScreenDialogContent`）で、条件の板に重ねない（Material の検索はスマホで画面いっぱいの
検索の画面を開き、NN/g は下から出る板を重ねないよう勧める）。頭の行に戻る印（閉じて板へ戻る）と欄を置き、何の地点を探すかは欄の文（「目的地を検索」）で示す。
開いた時点で**欄へ focus を移してキーボードを出す**（行を押すのは探すため）。画面はいま見えている範囲に合わせ、キーボードが出るとその上までに縮む
（キーボードは見える範囲だけを縮めるので、`hooks/useVisualViewport.ts`で測る）——欄の下の中身はキーボードの上までの中で送り、末尾の行も隠れない。
画面の中の欄でない所を押しても focus を欄に残し、キーボードを出したまま一覧を押せる。

- **打つ前は、地点の置き方と保存した地点・検索の履歴を出す**: 「現在地」（現在地をその地点にする。取れていなければ押せない）・
  「地図で指定」（検索を閉じて地図を見せる。地図で置ける間だけ出す）と、PC の小窓では地点を置いてある行だけの保存のチップ（上記「保存済みの地点」）。
  PC の小窓はこれらをチップにして並べ、打っても保存した地点・履歴を打った文字で絞って候補の上に出す。スマホの検索は「現在地」「地図で指定」を一覧の行にし、
  その下に見出しを付けた保存した地点・検索の履歴を並べ、打った後は住所・施設の候補だけを並べる（保存した地点・履歴を混ぜない。候補が保存した地点なら行の☆が塗りになる）。
  スマホで置いている地点を保存するのは、行の「保存済みの地点」から開く小窓のチップ。
- **選んで置くと小窓を閉じ**、置いた地点を選ぶ（`app/page.tsx`。経由地は足した・置き直した経由地）。地図は、その地点が地図の上に重なるもの
  （モバイルの地図の下の板・地図の上の部品）を避けた見えている所の外にあるときだけ、倍率を変えずに見えている所の中ほどへ動かす（`app/page.tsx`が置いた地点を`MapView`の`focusPoint`へ渡し、
  `features/map/MapView/mapCamera.ts: revealPoint`がルートを収めるときと同じ覆いの測り方で測る）——板の陰に寄せると、直すピンが見えない。
- **閉じるのは✕（スマホは戻る印）・選ぶ・小窓の外の押下・Escape・ブラウザの「戻る」**。閉じると打った文字を消す。「戻る」は、開いている間に URL を変えない
  印の付いた履歴の項目を1つ積んで受ける（`hooks/useCloseOnBack.ts`）——スマホでは「戻る」で画面を閉じるのが普通の操作で、積まないとアプリから
  離れる。「戻る」以外で閉じたら積んだ項目を戻す（残すと、閉じたあとの「戻る」が何も起こさない）。Next.js の App Router は`pushState`を
  自分の履歴として扱うので、ルーターを通さずに積める。

- **打ちかけでも、打つのが止まってから引く**: 空白を除いて生成物`route-generate-config.json: place_prediction_min_length`文字から、
  最後に打ってから`place_prediction_delay_seconds`の間を置いて引き、口が足す入力の続きの候補も同じ一覧に出す。打つたびには引かない
  ——口の回数制限はこの間から決まる（[地点の検索（backend）](../backend/place-search.md)）。かな漢字の変換中は引かず、確定してから
  間を置く。Enter はすぐ引き、キーボードを閉じる。引き直す間は前の候補を出したままにする（一覧が「検索中…」と入れ替わってちらつかない）。
  欄の文字が引き始める長さに足りなくなったら（消したとき）、候補をすぐ下げる——打った文字に合わない候補を残さない。
- **引くときに地図でいま見ている所の真ん中を渡す**（`useMapView.ts: center`。地図は出発地を真ん中にして開くので、地図が範囲を
  知らせる前は出発地）。口は住所を同じ段・同じ当たり方の中で、施設を同じ当たり方の中で、そこから近い順に並べる（並びの全体は
  [地点の検索（backend）](../backend/place-search.md)の「住所の並び」「並び」）——同じ名前の住所やチェーンの店でも、見ている辺りのものが上に出る（出発地ではなく
  地図の真ん中にするのは、地図を動かせば行きたい辺りを選べるため）。真ん中は引いた時点のものを使い、引いたあとに
  地図を動かしても引き直さない（選んでいる最中に並びが変わらない。動かすたびに引くと回数制限に近づく）。
- 候補の行は、表示名と、その下に名前より小さく控えめな色で、施設なら辺り（「川口市元郷四丁目」）と、現在地からの直線の距離と方角
  （「川口市元郷四丁目・北東 3.2km」。方角は地図の方位の呼び名、距離は道のりと同じ丸め）を添え（同じ名前のチェーンの店を見分け、どれが
  近いかが分かる）、右に「保存」を置く。現在地が取れていなければ距離と方角は出さない。距離は直線で、走る道のりではない（候補ごとに道を
  引くと引くたびに経路の計算が要る）。種類と当たった段は出さない（名前と辺りで読め、行を詰める）。
- **「地図を表示」で候補を地図に並べる**（`PlaceSearch/CandidatesMap.tsx`）: 候補の一覧の上の「地図を表示」を押すと、一覧の上に候補を番号の
  ピンで並べた小さな地図を出し、一覧の行の絵を同じ番号に替える（どの行がどのピンかを番号で結ぶ）。現在地の印も出し、候補と現在地が全部入る
  範囲へ寄せる（現在地からどちらへどれだけ離れているかを地図で読める）。ピンを押すとその候補を選んで置く（行を押したのと同じ）。同じボタン
  （「リストを表示」）で地図を閉じて一覧だけに戻す。スマホの画面いっぱいの検索と PC の小窓のどちらも、地図は一覧の上の決まった高さに置く
  （検索の画面は条件の板と重ねずに開くので、本体の地図はそのとき見えない）。
- **住所の位置は当たった区画（街区・地番まで当たればその街区・地番）の代表点で、行きたい所そのものではない**（施設はその施設の位置）。
  ピンを直すのは地図のタップで置いたピンと同じドラッグ（上記）。
- 対象範囲を読めない等で口が使えないときは口の文（「対象範囲を読めませんでした」）を、当たらないときは「該当する住所・施設がありません。」を
  候補の所に出す。
