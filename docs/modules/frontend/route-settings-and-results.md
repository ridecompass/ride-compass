# ルート設定・結果パネル（frontend）

## 責務

一般ユーザー向けのルート生成条件入力（距離・負荷の総合と軸ごとの割合・道路の種類ごとの好む・避ける段）と、生成結果の表示・比較
（負荷の内訳・候補一覧）を担う。地点の置き方と探し方は[route-points.md](route-points.md)が持つ。画面が起動のときに取る画面の設定（`GET /api/client-config`）の取得もここで扱う。

**対象ファイル**

| ファイル | 責務 |
|---|---|
| `features/route/RouteForm/RouteForm.tsx` | 条件の中身: 縦の旅程（地点の一覧`RouteForm/PointList.tsx`に旅程の縦の線を差し込む）と、その下の1本の帯（出発時刻・巡航速度・距離・候補数・「プリセット」の区画）。スマホは閉じた段に、ページが組んで渡す横の旅程の帯（`features/route/RouteForm/Itinerary.tsx: ClosedItinerary`）を出す。周回か目的地かは「ルート生成」の左の ▼（`features/route/RouteForm/RouteForm.tsx: GenerateSplitButton`）で選び、PC はこの分割ボタンを条件の下の行に置く（並びは下記「RouteForm.tsx・RouteDetailsForm.tsx」と「スマホの条件の顔」）。 |
| `features/route/RouteForm/Itinerary.tsx` | 旅程の部品: 距離の札（目的地へ向かう間は値をうすくする）、縦の旅程の線、周回の間の終点の行「出発地へ戻る」、閉じた段の横の帯。距離の札の中身は`features/route/RouteForm/DistanceSetting.tsx: DistanceSetting`を使い回す。出発時刻・巡航速度の札は走行条件の機能が持つので、ページが組んで渡す（`features/route/RouteForm/Itinerary.tsx: ItineraryRide`）。帯は長い名前・経由地の数で幅と高さを変えない（経由地は件数の丸1つにまとめる） |
| `features/route/RouteSettingsPanel/LevelRow.tsx` | 詳細設定の道路と負荷の1行（名前の段と、その下の段）。下の段の左に選んでいる段の名前を言葉で出し、右の1本の目盛りの上の点から段を選ぶ。選んだ段は段の色の丸（色の無い段は目立たない色）と、同じ色合いで読める濃さの段の名前、選んでいない段は目盛りの線（色の無い段は長い線）か、数えない段は「–」の印。段の名前に数（倍率・割合）を出さない |
| `lib/costPreference.ts` | 利用者の費用の好み（つまみと倍率と無効の軸）そのものの決まり: 標準・軸を数えるか・軸の倍率の引き方・地図のレンズの要求へ載せる書き方（ルートと地図の両方が読む） |
| `features/route/RouteForm/DistanceSetting.tsx` | 距離の目標の操作: 目盛り（「指定なし」の入り切り・ルーラー〔値は針の上の札〕・(i)の奥の目標の意味）。周回はいつも長さを決めるので「指定なし」を持たない |
| `features/route/RouteForm/RouteDetailsForm.tsx` | 詳細設定の中身。負荷と道路のまとまりを1枚に縦に並べ（`features/route/RouteForm/RouteDetailsForm.tsx: DetailsGroups`。管理画面のプリセットの設定も同じ並びで使う）、生成の条件につなぐ。スマホは同じ条件を1項目ずつ選ぶ面につなぐ（`features/route/RouteForm/RouteDetailsForm.tsx: MobileDetailsForm`） |
| `features/route/RouteSettingsPanel/DetailsGroupHeader.tsx` | 詳細設定のまとまりの見出しの行（左に名前、右に「標準に戻す」等の脇の操作） |
| `features/route/RouteSettingsPanel/CatalogNotice.tsx` | 詳細設定の負荷・道路の項目を配る一覧を待っている間・取れていないときの知らせ（取れていなければ、何が起きるかと再試行） |
| `features/route/GenerateRouteActions/CreateRouteButton.tsx` | 「ルート生成」のボタン（PC の条件の下の行とスマホの板の見出し）。出している候補を作ったときから条件を変えたら（`features/route/useRouteGeneration.ts: conditionsDirty`）角の印と読み上げの名前（`features/route/GenerateRouteActions/conditionsDirtyMark.tsx: conditionsDirtyMark`。スマホの候補の板の「条件変更」も同じ印を付ける）・使い方の文で知らせ（印そのものは押せない）、作っている間は、枠の幅と区切りの位置を変えずに、左を経過の秒（読み上げの名前は進み方の文）、右を「結果を表示」に替える（切り上げれば見せられるルートがそろうまで押せない。押すと検索を切り上げる）。今の条件で作れない間（`features/route/useRouteGeneration.ts: blocked`）は押せなくする（理由は書かない。見れば分かる）。左に呼ぶ側が渡す操作（`shape`。周回か目的地かの ▼）をつなげて1つのボタンの形にし、押せない間はつないだ操作ごと塗りの無い形にそろえる（片方だけ薄い青だと1つのボタンに見えない） |
| `features/route/GenerateRouteActions/GenerationStatus.tsx` | 作っている間、「ルート生成」の行の左に出す、「キャンセル」の ✕ と、「ルートを検索中」と、候補がどこまでできたか（見せられるルートがそろえばその本数） |
| `features/route/GenerateRouteActions/RouteCountPicker.tsx` | 候補数の選び手（「候補」の下に「8件」。押すと件数を並べた小窓を開き、選ぶと閉じる）。条件の帯の距離の札の隣に、札と同じ区画の形で置く（スマホは開いた段） |
| `features/route/RouteProfilePicker/RouteProfilePicker.tsx` | 負荷と道路のプリセットの選び手。条件の帯の「プリセット」の区画で、一覧（「標準」・運営が配るひな形［画面の設定の`route_profiles`］の名前と場面の説明）を開く。選ぶと負荷と道の段をまとめて入れ替えて閉じる。選んだあとに自分で変えた間は、区画に点を、一覧の名前に変えた数を添え、その下に元に戻す口を出す。一覧の末に詳細設定への口を置く（下記「スマホの条件の顔」） |
| `features/route/useProfileChoice.ts` | 選んだプリセット（標準かひな形）と、そこから自分で変えた項目の数と、選んで入れ替える操作。選んだときの中身ごと端末に覚えて差を数える（運営が中身を直しても・配るのをやめても・一覧が取れなくても、変えていない項目を変えたことにしない）。まだ選んでいない端末では、今の設定と同じもの（無ければ標準）を選んだことにし、最初に自分で変えるときに覚える（開いただけでは保存しない。保存した値の復元より先に書くと、覚えたものを消す）。詳細設定の「変えた項目」もここの設定との差で出す |
| `features/route/routeProfiles.ts` | ひな形が入れ替える設定の形と標準、2つの設定が今の軸と行の上で違う項目の数（`features/route/routeProfiles.ts: profileDifferenceCount`。総合のつまみ・軸ごとの倍率と無効・道の段の行のそれぞれを1件と数え、書いていない軸・行は標準として比べる。0なら同じ選び方） |
| `features/route/RouteSettingsPanel/RouteSettingsPanel.tsx` | 詳細設定の負荷のまとまり: 一番上の総合の行（名前は費用の軸の一覧の`total_lens.label`）で総合のつまみの段を、その下で費用の軸ごとに倍率の段か無効を選ぶ（下記参照）。無効の軸も行として残す（無効から戻す所） |
| `features/route/costPreference.ts` | つまみと倍率の値の扱い: 段（値と名前）・説明の文・今の軸の一覧に無い軸を捨てる |
| `hooks/useCostAxisCatalog.ts` | `GET /api/cost-axes`の取得。費用の軸（名前・説明・アイコン・地図のレンズ）を`hooks/useCostAxisCatalog.ts: useCostAxisCatalog`が返す（届くまで・失敗の間は軸0件。レンズの読み方は[地図: レンズ・ルート色分け](map-axis-coloring.md)）。軸ごとの色（`hooks/useCostAxisCatalog.ts: CostAxisCatalog.axisColors`）と、取れていないことの項目（`hooks/useCostAxisCatalog.ts: costAxisCatalogFetchFailure`。常設ヘッダーの印と詳細設定の負荷の告知）もここが持つ |
| `hooks/useSharedCatalog.ts` | 画面の総合が読む一覧（画面の設定・費用の軸の一覧）の取得の共通の形: 読み手の間で1つの取得を共有し、マウントのたびに取り直し、届いた応答を後の失敗で巻き戻さない（`hooks/useSharedCatalog.ts: useSharedCatalog`）。まだ届いていないときだけ取り直す再試行（`hooks/useSharedCatalog.ts: retrySharedCatalogFetch`） |
| `services/costAxisCatalogApi.ts` | 上記フックが叩くbackend APIの薄いラッパー |
| `features/route/RouteSettingsPanel/HardFilterPanel.tsx` | 詳細設定の道路のまとまり。地図の道のレイヤの凡例の行ごとの避け方を1つの並びに出し、自転車が通れない道の行は「通らない」に固定して鍵を付ける。選べる行の鍵・名前・既定の段と行をまとめる節・節の中の小見出し（行の`group`。続く同じ小見出しの行を1つの小見出しの下に並べる。`lib/groupRuns.ts`）は画面の設定の`road_classes.avoidance`が、選べない行（自転車が通れない道）も同じ一覧に`selectable`が偽の行として載り、名前をフロントに持たない——キーと名前を別々に持つと、足した行に名前が無く内部名が出る。画面の設定が届くまでは選べる行を出さない。並びの上に「避け方の色で表示」（押している間、避け方を地図の道の色で表示する切り替え）を置く |
| `features/route/RouteSettingsPanel/DetailsPicker.tsx` | スマホの詳細設定のタブの列と中身の枠。負荷と道路のタブを同じ升目に重ね、選んだプリセットから変えた項目のあるタブに点を付ける（下記「スマホの条件の顔」） |
| `features/route/RouteSettingsPanel/BurdenStacks.tsx` | スマホの詳細設定の負荷のタブ: 負荷ごとに分銅を積んだ列 |
| `features/route/RouteSettingsPanel/RoadTable.tsx` | スマホの詳細設定の道路のタブ: 避け方の色を付けた道の名前を見出しごとに並べ、押すと避け方の一覧を開く |
| `features/route/RouteSettingsPanel/useBurdens.ts` | 詳細設定の負荷の項目（総合と費用の軸ごと）: 名前・説明・段の表と、好みから段を読む・段を好みへ入れる。PC の負荷の行とスマホの分銅の列が同じものを読む |
| `lib/roadAvoidance.ts` | 画面に出す行の段を決める（`lib/roadAvoidance.ts: avoidanceLevelOf`。地図の道路の層の凡例と、地図の道へ塗る避け方も同じ決め方で読む。選んでいなければ既定の段）。要求には選んだ段をそのまま送り、行の増減はbackendが揃える |
| `features/route/generationConditions.ts` | ルートの形の名前。距離の刻み（`DISTANCE_STEP_KM`。5km刻みで、下限も1刻み分）は画面だけの値で、`RouteForm`のルーラーのコマも読む。候補数の下限・上限は生成物`route-generate-config.json`から読む |
| `lib/cardinalLabel.ts` | 角度を方位の呼び名へ（天気欄等が使う）と、気象の風向（吹いてくる向き）を矢印が指す吹いていく向きへ（`lib/cardinalLabel.ts: downwindDeg`。地図の風の矢印が使う）と、それを回った地図の上の向きへ（`lib/cardinalLabel.ts: downwindOnMapDeg`。走りの帯と天気欄の矢印が使う）。呼び名の並びはbackend（`domain/geo.py: COMPASS_LABELS`）が配り、丸めは画面が持つ。区分の境界を含む角度でbackendと同じ呼び名になることは、backendが出す表（生成物`geo-expectations.json`）をテストが通して確かめる |
| `features/route/RouteOutcome/CandidateCardFigures.tsx` | 候補のカードの2行の値（1行目の所要時間と距離、2行目の並べ方に合わせた値: おすすめ順ならおすすめの順を決めた費用［距離の目標がある生成は1kmあたりの「N.N分/km」、無い生成は合計の「計 N分」］、ほかは「負荷 +○分」［内訳の和。`lib/routePenalty.ts: formatPenalty`］。今の並べ方の値を強める。避けるにした道を通す候補だけ、2行目の右に警告の印と、避ける側の段で通した道の長さの合計を出す［区間の`avoidance_stretches`のうち秒を足した行の和。表示の桁で0kmに丸まる長さは出さない。読み上げと吹き出しは「避けたい道 ○km」］）と、カードの上の縁の印（おすすめの1番・最速・負荷最小・距離。どの候補に付くかは候補の印の欄（`is_lightest`等）が決める）と、その凡例 |
| `features/route/RouteOutcome/CandidateSortControl.tsx` | 候補の並べ方を選ぶ「並び: ○○ ▾」のボタンと小窓。距離の並べ方の語は、距離の目標があれば近い順、無ければ短い順。「おすすめ順」の行の下に、何で並べているかの文（生成物`route-generate-config.json`の`candidate_order_wording`。源泉は`backend/app/domain/route_search.py: CANDIDATE_ORDER_WORDING`で、並べた値を作る`order_of_length`・`order_of_total`の隣にある）を距離の目標があるかで選んで出す。1kmあたりで並べている間は、ボタンの名前にカードの値の単位を添える（「並び: おすすめ順（分/km）」） |
| `features/route/RouteOutcome/CandidateFigureNotes.tsx` | 選んだ候補のデータが欠けた道のりの注意（下記「CandidateFigureNotes.tsx」）。置き場は`RouteOutcome.tsx`が決める |
| `lib/routePenalty.ts` | 応答の代償の内訳を画面が読む形にする純関数（軸の名前と色・「+N分」の書き方）。候補・区間・編集の差・ルートの線の塗りが同じ関数を読む |
| `features/route/routeTabLabel.ts` | 一覧の並び・名前（`features/route/routeTabLabel.ts: routeListEntries`。生成した候補・編集で作ったルートの分け方は[ページ全体構成・状態管理](page-composition.md)「ルート結果の中身」）。並びはbackendが返した順を読むだけで、idの文字列や要求の形から決め直さない。タブ列自体は`RouteOutcome.tsx`が組み立てる |
| `features/route/routeEditDiff.ts` | 見比べる値（距離・所要時間・負荷［代償の内訳の和］。どれも小さいほど良い）の、桁・単位と、元のルートとの差（表示する桁で丸めた値どうしの差。`features/route/routeEditDiff.ts: metricDifferences`）。編集面（`RouteEditPanel`）・候補のカード・編集で作ったルートの元との差（`EditDifference`）が同じ関数を読む——別々に持つと、片方だけ指標や桁が変わる。差を符号と色を付けて書く形は`features/route/MetricDelta/MetricDelta.tsx`が1つで持つ |
| `features/route/EditDifference/EditDifference.tsx` | 編集で作ったルートの、元のルートとの差（所要時間・距離・負荷）を1行で出し、横のボタンで元のルートへ切り替える。元のルートは一覧での名前で呼ぶ。どこを変えたかは、地図が元のルートを重ねて見せる |
| `features/route/gpxExport.ts` | 候補1本をGPXとして書き出す（`features/route/gpxExport.ts: downloadGpx`。押す口は`RouteCandidateActions`の「GPX出力」）。点数を上限（`features/route/gpxExport.ts: MAX_GPX_TRACK_POINTS`）へ収めるとき、残す点を折れ線の形から選ぶ（下記「GPX書き出しの間引き」） |
| `hooks/useClientConfig.ts` | 画面の設定（`GET /api/client-config`。較正値・道の区分等）の取得。機能をまたいで読む形を`hooks/useClientConfig.ts: useClientConfig`が返す。1つの機能だけが読む形は、その機能が同じ取得の応答から`hooks/useClientConfig.ts: useClientConfigSelect`で導く（地図の道の線の層は[地図: レンズ・ルート色分け](map-axis-coloring.md)の`features/map/useMapCatalog.ts`）——共有の設定へ相乗りさせると、読み手が1機能だけの知識を共有の層が運ぶ。取れていないことの項目（`hooks/useClientConfig.ts: clientConfigFetchFailure`。常設ヘッダーの印）もここが持つ |
| `lib/clientConfig.ts` | 上記フックが返す画面の設定の形（`lib/clientConfig.ts: ClientConfig`）を応答から導く純関数（`lib/clientConfig.ts: clientConfigFromResponse`）と、画面が読む較正値（`lib/clientConfig.ts: CLIENT_TUNING_IDS`・`lib/clientConfig.ts: clientTuningValue`。並べるidは生成物`route-generate-config.json`に在るものだけを型が通し、引けなければ既定を作らず`undefined`を返す）。取れるまでは較正値も道の区分も空で、ビルド時の写しで埋めない。フックが持つのは「いつ取りに行き、誰と共有するか」だけ |
| `services/clientConfigApi.ts` | 上記フックが叩くbackend APIの薄いラッパーと、取れなかったときの知らせが名指す呼び名（`services/clientConfigApi.ts: CLIENT_CONFIG_LABEL`。「画面の設定」） |
| `features/route/RouteProfile/RouteProfile.tsx` | 候補の中身の先頭と走行中の地図の下に出す標高と負荷のグラフ。上から、負荷の札の行（`features/route/RouteProfile/BurdenChipRow.tsx`）、標高の図（線と薄い面）、出している登坂以外の負荷の帯（1軸につき1段。見出しは軸の名前）、距離の目盛り（左端・刻み・右端。置き方は`features/route/RouteProfile/distanceTicks.ts: distanceTicks`）を同じ横軸で並べる。出す軸は候補ごとに持ち、候補が変わると最初の選び方（`features/route/RouteProfile/burdenProfile.ts: burdenChips`）へ戻す。登坂を出している間は、標高の面のうち坂（`features/route/RouteProfile/burdenProfile.ts: climbSlopes`）を登坂の軸の色で塗り、図に吹き出しは付けず、選んだ地点が坂の中なら坂の負荷・距離・上る高さの札を出す（上る高さは坂に入る区間の登り〔応答の`elevation_gain_m`〕の和で、点の標高から数え直さない。坂とみなす区切りは生成物の`slope`）。帯は区間の1kmあたりの負荷（応答の`lens_seconds_per_km`）を、軸のレンズの段（`lens.thresholds`）でその軸の色1色の濃淡に塗り、いちばん下の段は塗らない——地図の線と同じ値と段で塗るので、短い区間で値が大きく出てもそのまま塗る（図の上では幅が細い）。結果の図では見出しを候補の詳細の畳む行（`features/route/RouteOutcome/RouteOutcome.tsx`）が持ち、走行中の図は自分で見出しの行（題・獲得標高・負荷の合計）と、地点を選んでいる間は「区間へ移動」（`features/route/SectionOnMapButton/SectionOnMapButton.tsx: SectionOnMapButton`）を出す。区間はbackendがEdgeを約500mのビンへ畳んだもの（`aggregate_segments_into_bins`）。名前と読み上げを持つ図は標高の図で、下の段はなぞる操作だけを受ける。結果も走行中もなぞって地点を選ぶ（地図に印が出て、区間の小窓に中身が出る）。走行中は遠目に読むので、見出しと目盛りの文字（`features/route/ProfileChart/profileScale.ts: profileTextClass`）を結果の図より大きくする。標高の図は、結果でも走行中でも、地図と候補を広く残すよう低く描く。標高の図には最高と最低の高さに単位つきの目盛りを出し、現在地の印はその地点の標高の高さに置く。置いた経由地を通る距離（応答の`waypoint_distances_km`）に縦の線と地図のピンと同じ番号の印を出し、印の下にその経由地へ着く見込みの時刻（「09:20着」）を添える——結果の図は候補の計画の時刻を`lib/routeClock.ts: routeClock`で距離から読み、走行中の図は走りの帯の到着予想と同じく最後に位置を受けた時刻から見込み直し、走り終えた経由地には添えない。利用者はそれを見て出発時刻・速度・経由地を変えて作り直す（時刻を指定してルートを合わせる形は持たない）。横軸の右端は**一覧の中で最も長い候補の長さ**（選んだルートの長さと同じく区間の点ごとの道のりから取る）で、候補どうしで道のりを見比べられる。走行中の図の横軸はそのルートの長さ。選んだ候補がそれより短いときは、終わりに目的地（周回なら出発地）の地図のピンと縦の線を置き、その先は地を敷かず目盛りだけを残す——右の空きをデータの欠けに見せない（その先に別の候補の標高を描くと、選んだ候補の続きと読める）。長いルートは横軸を広げて読める（`features/route/ProfileChart/useProfileZoom.ts: useProfileZoom`）——広げている間は目盛りの下に全体の細い帯と見ている範囲の枠（`features/route/ProfileChart/ProfileOverview.tsx`）と、1回で全体の表示へ戻す「全体を表示」を出す。全段が同じ範囲を見る |
| `features/route/RouteProfile/distanceTicks.ts` | 道のりのグラフの距離の目盛りの置き方。見ている範囲・段の幅・文字の大きさから、札の幅（字数から見積もる）と間を空けて並ぶ最も細かい刻み（1・2・5の並び、5本まで）を選び、左端・右端の札に重なる刻みを落とす |
| `features/route/RouteProfile/burdenProfile.ts` | 標高と負荷のグラフの負荷の表し方の判断: 札の並びと最初に出す軸、1行と「ほか」への振り分け（`features/route/RouteProfile/burdenProfile.ts: splitChipRow`）、標高の図に塗る坂の見つけ方（区間ごとの下限・挟める途切れ・合計の下限は生成物の`slope`が持つ）、帯の段と濃さ（いちばん薄い段も地の色と見分けられる濃さから始める） |
| `features/route/RouteProfile/BurdenChipRow.tsx` | 標高と負荷のグラフの札の行。札は負荷の名前と候補全体のその軸の合計で、出している札は軸の色で縁取り、押すと出す・消すが切り替わる。1行に入らない札から後ろと1分未満の札は「ほか」に入れ（折り返さない）、「ほか」を押すと入れた札を行の下に詰めて並べる（入らなければ折り返す）。札の幅は見えない写しの行で測る |
| `features/route/RouteProfile/profileLayers.ts` | 区間の場所の事実を区間の応答から引く所。標高の折れ線（`features/route/RouteProfile/profileLayers.ts: elevationLine`。標高の図が使う）は区間の形の点ごとの標高（点の3つ目。RFC 7946）を点ごとの道のりに沿ってつなぎ、値の無い点・形の無い区間で線を切る。帯のレイヤ（`features/route/RouteProfile/profileLayers.ts: profileLayers`）は名前と区間の中の区分の値（応答の`road_classes`）の入る行を持ち、区間の小窓の区分は、区間の層の値の付いた長さに占める行の割合の多い順（`profileLayers.ts: segmentBandShares`。その他・該当なし・データなしは行に出さず、分母には数える——一部しか占めない区分を区間の大半に見せない）。帯にできるのは画面の設定が配る道の線の層（`features/route/RouteProfile/profileLayers.ts: profileLayers`が受け取る）と、区間に区分の並びを載せると源泉が宣言した層（生成物`mapDisplay.ts: mapDisplay.layers`の`segmentSeries`。値の語彙ごとの行は`profileLayers.ts: SERIES_BANDS`が持ち、語彙が増えれば型検査が落ちる）で、行の色・呼び名・「該当なし」「データなし」の分け方は地図の凡例と同じ行（`lib/mapDisplay/roadTracks.ts: roadTrackRowOf`）から引く。 |
| `features/route/ProfileChart/ProfileChart.tsx` | 道のりのグラフの段1つの図の枠（横軸の尺・横になぞる・押して地点を選ぶ・走行中の現在地・経由地の線と番号の印）。段が中身だけを差し込み、高さを渡す。図の縦いっぱいに塗る範囲は`features/route/ProfileChart/ProfileChart.tsx: ProfileBand`で描く。押せる図は縦のなぞりを板・パネルのスクロールへ渡し（`touch-action: pan-y`）、縦に動き出した操作では地点を選ばない。選ぶ受け口を渡さなければ、押せない見るだけの図になる。走行中は、現在地の距離に縦の線（折れ線の青と見分ける文字の色）と地図の現在地と同じ青の丸い印（高さは中身が渡す）を出し、走り終えた所は中身の色を抜いて地図の走り終えた線と同じ濃さへ薄め、残りは元の色のまま描く。走り終えた経由地の線と番号の印も同じ濃さまで薄める。ルートが横軸より短いときは、地をルートのある所にだけ敷き、終わりに縦の線と、段が渡した役の地図のピンを置く。中身が渡す値の目盛りを図の左の端に重ねる |
| `features/route/ProfileChart/profileScale.ts` | 道のりのグラフの横軸の尺（`features/route/ProfileChart/profileScale.ts: useProfileScale`。右端は渡された距離とルートの長さの長い方で、広げている間は見せる範囲を図の幅へ伸ばす）、見せる範囲の決め方（`features/route/ProfileChart/profileScale.ts: viewAround`。ある距離を図のある位置に置き、範囲を全体の中へ収め、短くは1kmまで）、選んだ地点の距離（`features/route/ProfileChart/profileScale.ts: selectedPoint`）と描画の座標の大きさ、図の文字の大きさ（`features/route/ProfileChart/profileScale.ts: profileTextClass`）、標高の図の高さと、値を縦の位置へ置く関数（`features/route/ProfileChart/profileScale.ts: heightScale`）、線の下の面（`features/route/ProfileChart/profileScale.ts: areaUnder`）。枠と中身（候補の中身のグラフ・ルート編集の重ねたグラフ・区間の小窓の標高の絵）が読む |
| `features/route/ProfileChart/useProfileZoom.ts` | 道のりのグラフの横軸を広げる操作と見せる範囲。図の上の2本の指は、指の下の距離を保って範囲を広げ・縮め・送る（1本の指は地点を選ぶまま）。Ctrl（⌘）を押したホイールとタッチパッドのつまむ操作はポインタの位置を中心に広げ、広げている間は横のホイールで送る（縦のホイールは板・パネルのスクロールに残す）。地図で選んだ地点が範囲の外なら、範囲の長さを変えずにその地点を真ん中へ送る。ルートが変わると全体へ戻す |
| `features/route/ProfileChart/ProfileOverview.tsx` | 横軸を広げている間に出す、全体の細い帯と見ている範囲の枠。枠をなぞると長さを変えずに範囲を送り、枠の外を押すとそこを真ん中へ送る。右に「全体を表示」を置く |
| `features/route/ProfileChart/useProfileGesture.ts` | 道のりのグラフの上で地点を選ぶ指（マウス）の操作。1本の指で横になぞるか押して離したときだけ選び、押しただけ・2本目の指が加わった操作（図の外に触れた指も、画面全体の指を窓の捕捉の段で数えて含める）・縦に動き出した操作では選ばない |
| `features/route/ProfileChart/ProfileMarks.tsx` | 道のりのグラフの上に重ねる印と文字（経由地の番号と着く見込みの時刻・現在地の丸・値の目盛り）。図の絵は横へ伸ばして描くので、形の崩れる印と文字は図の上に重ねた要素で出す。経由地と現在地の印は、端の地点でも図の縁を越えないよう中心を図の内側へ半径まで寄せ、広げた範囲の外のものは出さない。着く時刻の札は描いたあとに大きさを測り、置き方（`features/route/ProfileChart/arrivalLabels.ts: placeArrivalLabels`）で置き直す |
| `features/route/ProfileChart/arrivalLabels.ts` | 着く時刻の札の置き方。左の札から順に、横は図の内側へ寄せ、先に置いた札・図の文字（目盛り）と重なれば札1つ分下の段へずらし、図の下の端までにどの段にも重ならずに置けなければその札は見せない（印の名前の読み上げには時刻が残る） |
| `features/route/ErrorText/ErrorText.tsx` | 操作した箇所の直下に出すエラー文言（`role=alert`）。ルート結果とルート編集の面が使う |
| `features/route/WarningText/WarningText.tsx` | 表示中の結果について注意を促す1行（目的地の補正・前に出た風の予報で作ったこと・所要時間の前提の崩れ）。ルート結果と候補の中身が使う |
| `features/route/GenerationNotice/GenerationNotice.tsx` | 押した「生成」が候補を出せなかった理由（失敗・候補0件の理由）を知らせる窓。`app/page.tsx`がデスクトップとモバイルの両方に1つ置き、閉じると案内を消す |
| `features/route/SegmentDetail/SegmentDetail.tsx` | 選んだ区間の地図の小窓の中身（下記「区間クリック詳細」）。上の帯に到達予想と、区間の周りの様子（公園・水辺の層の一番多い区分が区間の3割以上を占めるときだけ「水面沿い」の短い語。言わなくても前提の区分〔土地被覆の生成物の`assumed`〕は語にしない）、その下に「標高・負荷・道路・規制」のタブ。1つのタブは1つのことを1つの形で見せ（標高＝区間の標高の形と、平均勾配と続く坂の最大（応答の`sustained_gradient_percent`）の値。平均は登って下る区間で打ち消し合い、短い急な坂は形だけでは平らに見えるので、形の中の坂を登坂の軸の色で急なほど濃く塗る〔段は生成物の`slope.gradeStepsPercent`、坂は応答の点ごとの勾配`point_grades_percent`〕、負荷＝地図のルートの線と同じ1kmあたりの値〔応答の`lens_seconds_per_km`〕を、同じ段の色の丸〔`lib/mapDisplay/costLensPaint.ts: costLensColorOf`〕を付けて大きい順に〔一番下の段の軸は省く〕並べ、停止の軸〔生成物の`stoppingAxisId`〕の行の下に区間の止まる所の数〔応答の`stops`〕を全部、小窓の幅で折り返して添える、道路＝`features/route/SegmentDetail/segmentSummary.ts: segmentRoadRows`の行、規制＝区間で自転車に効く規制〔応答の`regulations`。ルートが従う規制と、警察の台帳の写しにだけある参考の規制を1つの並びで配る〕を1件1行の種類と効く時で並べ、地図で指す所の無いもの〔向きを問わず道の全体に効くもの〕を印なしで先に、指す所のあるもの〔一方通行と、交差点で効くもの（区間の終わり・曲がる所。応答の`place`）〕を番号付きで後に置き（向きは文に書かない。並びと番号は`lib/regulationRows.ts: regulationRows`）、タブを見せている間は地図が同じ番号の印をその所〔応答の`latitude`・`longitude`〕に出す（向きは印の三角と×が示す。参考の行を並べている間は、地図の出典に警察の規制の出典を出す）。ルートが従わない参考の行〔応答の`followed`が偽〕だけに「参考」の札を付け、札の意味は参考の行があるときだけ出す右上の(i)が言う）。タブの中身の大きさは中身に合わせ、幅はタブの列が入る幅から小窓の幅の上限まで（超える文は折り返す）、高さは小窓の高さの上限まで（あふれたら小窓の中で送る）。行の数には上限（`lib/regulationRows.ts: POPUP_ROWS_MAX`）があり、規制と道路のタブは溢れた分を「ほか N 件」の1行にまとめる。負荷のタブは軸の数を超えないので上限を持たない。タブの選びは地図の小窓の状態が持って渡し（`components/MapPopup/MapPopupParts.tsx: PopupTab`）、端末に覚えて次に押した区間でも同じタブで開く。坂は区間の平均勾配（応答の`average_gradient_percent`）で、区間の中の道の標高から計算し直さない（作り直すと、公道としてありえない間を外す backend の平均と食い違う）。地図で押した道の事実（`domain/route.py: SectionFacts`）も同じ部品で描き、ルートで決まるもの（到達予想・負荷のタブ・規制の見込み）を出さず、坂は向きを付けずに言う（走る向きが決まっていない）。道の小窓が渡す道の事実（路面等）は、「道路」のタブの区分の下に並べる。閉じる・寄せる操作は小窓が持つ。到達予想の書き方もここが持つ。タブの中身はタブごとのファイル（`features/route/SegmentDetail/ElevationTab.tsx`・`BurdenTab.tsx`・`RoadTab.tsx`・`RegulationTab.tsx`）が持つ |
| `features/route/SectionOnMapButton/SectionOnMapButton.tsx` | 区間を選んでいる間に道のりのグラフの見出しの行の右（結果では畳んだグラフの開け閉めの行の右）に出す「区間へ移動」（下記「区間クリック詳細」）。区間が地図の見えている所の外にあるときだけ塗って目立たせる |
| `features/route/SegmentDetail/segmentSummary.ts` | 区間の小窓の「道路」のタブの行（`features/route/SegmentDetail/segmentSummary.ts: segmentRoadRows`）。道の線の層（画面の設定の並び）ごとに、区間の1割以上を占める区分を割合の多い順に（言わなくても前提の区分〔画面の設定の区分の項の`assumed`〕は出さない）、割合では出ない好む・避けるにした道（応答の`avoidance_stretches`。地図のルートの両脇の線の理由）を同じ層の後ろに足し、1つの層は2行まで、道の行の全体は小窓の行の上限（`lib/regulationRows.ts: POPUP_ROWS_MAX`）までで、どちらも上限を掛けるときは好む・避けるにした道の行を先に残す。どちらかの上限で切れば、残りの数の1行を小窓の行の上限に数える。タブでは層のまとまりの頭に層の絵（`components/ui/icons/mapLayerIcons.ts: roadLayerIcon`）を置き、道路の種類と路面のような違う話を同じ並びに見せない |
| `features/route/useRouteEdit.ts` | ルート編集1回ぶんの状態と操作（下記「ルート編集」）。返すのは地図へ渡す値と編集の面へ渡す値で、作った経路と元を結果へ足すのは呼び出し側（`features/route/useRouteEdit.ts: onApplied`） |
| `features/route/useRouteEditLook.ts` | ルート編集の間の地図の見え方（薄める道・押せる候補・囲む所・札）を、編集の面へ渡す値から導く |
| `features/route/RouteEditPanel/RouteEditPanel.tsx` | ルート編集の面。上の帯（候補へ戻る・逆回り・戻すの行と、道指定の流れの段の行）、たたんでも残す所（ルート全体の値・進めるボタン・候補のカード）、開いた中身（候補が並ぶ間はグラフ、ほかは変更した所と、その中の難所）の3つを、PC は「ルートの候補」の中に積み、スマホは上の帯と下の板へ分けて置く |
| `features/route/RouteEditPanel/OverlayProfile.tsx`・`features/route/routeOverlay.ts` | 候補が並ぶ間の、今の道と候補を重ねたグラフと、その横軸（下記「ルート編集」） |
| `features/route/RouteOutcome/CandidateCards.tsx` | 候補のカードの1段と、その上の並べ方・印の凡例。「ルートの候補」とルート編集の候補が同じものを使う。「ルートの候補」の一覧の編集で作ったルートのカードは、並べ方に関わらず、直接の元のルートとの差（`RouteOutcome/CandidateCardFigures.tsx: CandidateChangeFigures`）と、避けるにした道を通す長さの警告（`RouteOutcome/CandidateCardFigures.tsx: AvoidedRoadMark`）を出す。呼ぶ側が渡す物（`trailing`）をカードの段の右端に置く |
| `features/route/RouteOutcome/MoreRoutesButton.tsx` | 候補のカードの段の右端の「＋ 追加」（下記「候補を足す」）。候補のカードと同じ高さの箱で、探している間は、同じ箱を回る印・経過の秒・✕ の縦の並びに替える（箱の幅は変えない） |
| `features/route/useRouteResults.ts` | 「ルートの候補」の状態: 生成した候補・編集で作ったルート（元にしたルートのidと組で、作った順）・一覧の並びと名前（`routeTabLabel.ts: routeListEntries`。名前はカード・地図の札・編集で作ったルートの元との差が読む）・選んだ候補・地図で押した区間。生成の結果で入れ替えると先頭を選び、編集で作ったルート・押した区間を外す。編集で作ったルートは元を上書きせず別の1本として足して選ぶ（編集で作ったルートをさらに編集したものも、元はその編集）。そのidは作った順の番号で画面が振る（backendは編集したルートへ毎回同じidを返すため、同じ生成へ何本も足すと重なる）。タブを選び替えると押した区間を外す。編集で作った経路が既にある候補と同じ道だったときは、その候補を「同じ道だったので選んだ」と分かる形で選ぶ（`features/route/useRouteResults.ts: reusedRouteId`）——選択と1つの状態に持ち、どの操作で選び直しても外れる |
| `features/route/RouteOutcome/RouteOutcome.tsx` | 「ルートの候補」の中身: 生成前・生成中・候補0件・失敗の案内、候補の一覧（横に並ぶカード`components/ui/ChoiceCards/ChoiceCards.tsx`。並べ方のボタンと印の凡例の行・上の縁の名前と印・候補全体の1kmあたりの負荷の段の色で塗る下の帯・区切りの線と、見比べる値［`RouteOutcome/CandidateCardFigures.tsx: CandidateCardFigures`］）と、選んだ候補の詳細（`RouteOutcomeDetail`: データが欠けた道のりの注意・道のりのグラフ・編集で作ったルートなら`EditDifference`。カードの下に続ける。道のりのグラフは既定で畳み、「標高と負荷」・獲得標高・候補の負荷の合計の1行のボタンだけを出す——候補を見比べる間は詳細を低く保ち、地図を広く残す。開くと候補を選び直しても開いたままにする。スマホの板では、グラフの開け閉めを板の段と1つにし、`EditDifference`も開いた段でだけ出す。区間を選んでいる間は、その行の右に「区間へ移動」を出し、畳んでいても地図をその区間へ寄せられる）、編集中は`RouteEditPanel.tsx: RouteEditPanel`（[ページ全体構成・状態管理](page-composition.md)「ルート結果の中身」）。費用の軸の一覧（`hooks/useCostAxisCatalog.ts: useCostAxisCatalog`）を読み、内訳の行の名前と色を引いて、子と編集面へ渡す。編集で作った経路が既にある候補と同じ道で、その候補を選んだときは、一覧の上にそのことを候補の名前で出す。選んだカードは、一覧の横だけを送って見える範囲へ出す |
| `features/route/RouteCandidateActions/RouteCandidateActions.tsx` | 選んでいる候補1本への操作の持ち主。「走行開始」（`RideRouteButton`。その候補で走行モードを始める。`app/RoutePanels.tsx: outcomeParts`が「ルートの候補」の見出しの行に置き、走っている間は出さない）と「編集」（`EditRouteButton`。ルート編集を始め、区間の選択を外す）と、「その他（⋮）」の奥に並べる「GPX出力」。編集の間は出さない（「その他」ごと出さない） |
| `features/route/RouteOutcome/RouteOutcomeHeaderActions.tsx` | 「ルートの候補」の見出しの行の右: 右端の「その他」の奥の、選んでいる候補のGPX出力と、最初からやり直す「クリア」（確認の窓で「クリア」を押したときだけ、置き場の`app/RoutePanels.tsx: outcomeParts`から受けた消す操作を呼ぶ） |
| `features/route/useGenerationConditions.ts` | 生成の条件（「ルート設定」の入力）: 端末に保存する条件（`features/route/useStoredConditions.ts`）と地点（`features/route/usePointPlacement.ts`）を合わせて返し、生成の入力はそれを読む。形の切り替え（`features/route/useGenerationConditions.ts: switchShape`。選んでいる地点を既定へ戻す）を持つ。出発地は位置の取得と同じ持ち主（`hooks/useLocation.ts`）が持ち、地図で置いた出発地は呼び出し側へ渡す |
| `features/route/useStoredConditions.ts` | 端末に保存する生成の条件: 周回か・距離の目標を決めるか（返すのは送るか。周回の間はいつも送り、目的地へ向かうときに選んだ値は周回の間も覚えておく）・距離・候補数・つまみと倍率・除外・道の行ごとの避け方・選んだプリセット（中身ごと。生成には送らない）。保存する値は読むときに今の画面が受け付ける範囲・今の項目へ揃え、倍率は今の費用の軸のものだけを送る（下記「RouteSettingsPanel.tsx」） |
| `features/route/useRideAgain.ts` | 走行ログのルートを地図の画面で開く行き先（`features/route/useRideAgain.ts: rideAgainHref`）と、その行き先で開いたときに、ルートの両端を条件に置いて評価し直しを頼む口（[管理画面・デバッグ](developer-tools.md)「走りの記録」） |
| `features/route/useRouteGeneration.ts` | ルート生成: 今の条件で作れない理由（`features/route/useRouteGeneration.ts: blocked`。ある間は、作っている最中に押せるボタンからでも送らない）と送信・実行中の進み方とやめる口（`cancel`。やめた生成は結果も案内も出さずに作る前へ戻し、作っている間に押し直すと前の生成をやめる）・直近の案内（候補0件の理由・失敗の文言）・表示中の候補を作った条件と、そこからいまのフォームで条件を変えたか（`features/route/useRouteGeneration.ts: conditionsDirty`。作り直している間は変えていないとする。比べるのは`features/route/generationRequest.ts: changedConditions`）。生成の入力は生成と「条件が変わったか」の判定が同じ関数で組み立て、目的地が補正されたら補正後の地点で組み直す。補正後の地点で目的地のピンを書き換えるのは、生成を待つ間に目的地を置き直していないときだけ。候補の一覧と選択は持たず、結果を`features/route/useRouteGeneration.ts: onGenerated`で呼び出し側へ渡す（前の候補がある間の候補0件は渡さず、前の候補と作った条件と目的地のピンを残す）。押した「生成」1回ごとに結果の種類（新しい結果か候補0件か失敗か）を`features/route/useRouteGeneration.ts: onOutcome`で1度だけ知らせる——候補が出たときも、候補0件・失敗と同じく知らせる。続きの検索は持たず、続けられるジョブを`features/route/useMoreRoutes.ts: useMoreRoutes`へ渡す |
| `features/route/useMoreRoutes.ts` | 「＋ 追加」（下記「候補を足す」）: 生成が渡した続けられるジョブで続きを探す・やめる・経過秒。結果の案内は、生成が実行中でなければ生成の直近の案内として出す |
| `features/route/useCancellableRun.ts` | 生成と「＋ 追加」が使う、やめられる実行1本の口と経過秒（走り始めると前の実行をやめ、終わったときにまだ今の実行かを答える） |
| `features/route/useRoutePlanner.ts` | ルートを作る機能の入口。結果・生成・ルート編集をつなぐ: 生成と編集が作った候補を結果へ入れ、全消去は結果と生成を一緒に消し、待っている生成・続きの検索・道をつなぐ要求をやめる（編集は生成に結びつくので一緒に終わる）。生成と編集の結果は1本の`features/route/useRoutePlanner.ts: onOutcome`で呼び出し側へ知らせる。地図に描くルート（`features/route/useRoutePlanner.ts: mapRoutes`。編集で作ったルートを選んでいる間は元と2本だけ）もここが決める。作り直すと、それまで出していた候補は新しい候補に入れ替わり、取っておかない |
| `features/map/scene/groups/routes.ts` | ルート候補・選択中ルート・区間色分け・選んだ区間の範囲とルート編集で囲む区間の縁取り・ルート編集の候補の当たり判定の宣言。状態から載るべきレイヤーの並びを返すだけで、地図を直接は触らない |
| `features/map/scene/groups/bands.ts` | 走りたい所の帯の宣言（描いた幅の地上の長さの半透明の線・番号・描いた向きの矢印と、押す当たり。選んだ帯は濃く塗って縁取る）。ピンと同じく「ルート設定」を出している間だけ描く。ルートの線を覆わないよう、ルートの層より下に描く（`features/map/scene/buildScene.ts`の群の順） |
| `features/map/scene/groups/drawnRoads.ts` | 必ず通る道の宣言（青い実線・向きの矢印・押す当たり・始まりだけ置いた点。通れない所をつないだ道は破線）。ピンと同じく「ルート設定」を出している間だけ描く。帯の上、ルートの層より下に描く |
| `features/map/MapView/useBandDrawing.ts`・`MapView/BandControls.tsx` | 走りたい所を描くモード（Terra Draw の自由描画を地図へ付け外しし、描き終えた線を幅と間引いた点にして返す）と、描く間の帯の中身と、描く・置く・選ぶ状態〔入れている操作・選んだ帯か経由地か道〕を持つフック`features/map/MapView/BandControls.tsx: useBandEditing`。`MapView`は帯の口を1つの値で受けてこのフックへ渡す（下記「走りたい所を描く」） |
| `features/map/MapView/useRoadEditing.tsx` | 描く間に必ず通る道を引く・直す操作（引きかけの始まり・つなぐ口へ送る・直しの線を道の向きに揃える・つなげなかった知らせ）。直しの線の太さも持つ。道具の並びと選びは`useBandEditing`が持つ |
| `components/StageBar/StageBar.tsx`・`features/map/MapView/PlacingPalette.tsx` | 道指定とルート編集が共有する、地図の上の帯（終える口・操作・進む段・今することの1行）と、今、地図に置けるもの・引けるものだけを並べる右のパレット |
| `features/map/MapView/BandMarkTag.tsx` | 地図の帯と必ず通る道に付ける、押せる札（帯は磁石と番号、道は始まりに鍵と番号）。押すとその帯か道を選ぶ |
| `features/route/useRoadWaypoints.ts` | 経由地の必ず通る道を引く・直す・逆向きにする・消す操作。押した点と直しの線を`POST /api/routes/road-line`へ送り、返った道を経由地に置く。待つ間にやめた（全消去）・直している道が変わった（消した・戻した・直した）なら、返った道を置かない。選んでいる候補がその道でつないだ数（`RouteCandidate.road_joins`）を道ごとに当てる |
| `features/map/scene/groups/routeSources.ts` | ルートの線のソース（候補の参考線・選択中・区間・ルート編集で押せる候補と囲む区間・選んだ区間）の名前と中身（`features/map/scene/groups/routeSources.ts: routeSourceEntries`）。どのレイヤーがどのソースを描くかは`routes.ts`が決める |

## RouteSettingsPanel.tsx（一般向けメイン設定面）

費用の式（[評価モデル](../../architecture/evaluation-model.md)）の利用者の値は2つで、画面では代償の秒を「負荷」と呼ぶ。
**総合のつまみ**（代償の総合に掛ける強さ。画面の名前は費用の軸の一覧の`total_lens.label`）と**軸ごとの倍率と無効**は、どちらも詳細設定の「負荷」（このパネル）に置き、
総合の行を軸の行より上に置く（総合の割合に、軸ごとの割合がさらに掛かる）。どちらも段で選ばせ、段の値と名前は生成物（`route-generate-config.json`の`cost_strength_levels`・
`cost_multiplier_levels`、backendの`domain/cost_preference.py`が正本）から読む。段の名前は向きの言葉（「弱め」「標準」「重く見る」等。数を出さない）で、
総合の0は「含めない」と呼び、所要時間だけで道を選ぶ。軸を含めないことは倍率の値でなく「含めない」という
別の状態で、軸ごとの段の前に並べて選ぶ。無効の軸は、詳細設定の負荷の行のほかには出ない（ルート結果の内訳と地図のレンズは、
応答がその軸を持たない）。保存した好みは、段に無い倍率を標準に戻し、無効の一覧は文字列のものだけを読む（前の形の
値を読み替えない）。行は詳細設定の道路の行と同じ部品（`features/route/RouteSettingsPanel/LevelRow.tsx: LevelRow`）で、選んだ段の丸を、生成物の段ごとの色（どの段をどの色の役割で塗るかは`domain/cost_preference.py: _levels`が決める）で塗る。総合のつまみが無効（0）の間は、どの軸も数えない（全部の軸を無効にしたのと同じ）。軸の行は淡くし、効かないことを添える
（選べるままにして、つまみを戻したときの倍率を先に決めておける。段は軸ごとに選んだ設定を出す。`lib/costPreference.ts: axisSettingOf`）。利用者の値そのものの決まり（標準・軸の倍率の引き方・地図のレンズの要求へ
載せる書き方）は`lib/costPreference.ts`が持ち、地図のレンズもルート生成と同じ値を読む。

- 軸の一覧・名前・アイコン・説明は`GET /api/cost-axes`（`hooks/useCostAxisCatalog.ts: useCostAxisCatalog`）から読み、ビルド時の
  写しへは倒さない。管理APIで書いた定義が再デプロイなしに反映される。届くまでは読み込んでいることを1行で出す。
- 軸ごとの行は「アイコン＋名前＋(i)説明・段の選び」の1行。軸の説明は画面へ書かず(i)の奥に置く（設計原則「冗長なものは削る」）。
  地図の色分け（レンズ）はこのパネルには無く、地図上の`LensControl`だけが持つ。
- 見出しの行（名前「負荷」）の右の「標準に戻す」で軸ごとの倍率を全部標準へ戻す（軸の行が標準の間は押せない。総合のつまみは変えない）。プリセットの「標準」は
  これと別で、総合のつまみと道路の段も含めて全部を標準へ戻す。
- 取得に失敗したときの告知と再試行導線は、常設ヘッダーの「未取得」の印（[ページ全体構成](page-composition.md)「失敗・空・待ちの伝え方」）と、
  負荷を触っている人へ向けたこのパネルの両方にある。
- 向きを選ぶ操作はこのパネルには存在しない。風・勾配で周りの道を塗るときは、ルートの前は両向きのきつい向き、走行中は進む向きで塗る
  （[ページ全体構成・状態管理](page-composition.md)「走る条件で変わる道の値（風・勾配）の状態別表現契約」の「地図の向き」）。
- 道の避け方は負荷の下の道路のまとまり（`HardFilterPanel`。名前は「道路」）に置き、道ごとの避け方を1つの並びにする。負荷のまとまりと同じく
  見出しの行（名前と脇の操作）の下からすぐ並びが始まる。行は負荷と同じ部品（`LevelRow.tsx: LevelRow`）で、段を倍率の順に並べた
  1本の目盛り（真ん中の長い目盛りが「通る」、左ほど好む・右ほど避ける）と、選んでいる段の名前。段の名前に倍率の数は出さない。段の並びと色は配られたまま使い、
  1つの道が複数の行に当たるときにどの段が効くかを画面は書き写さない。将来の除外条件もこのまとまりへ足す。
  道路のまとまりは行が多く狭いので、余白はデザイン標準（[デザイン基盤](frontend-design-system.md)「5-0」「5-1」）の下限で詰める: 畳んだ見出しは一覧の行（36px）で
  上下に余白を足さず、線は一覧（`components/ui/List/List.tsx`）が見出しと見出しの間にだけ引き、開いた中は小見出しの上と最後の行の下を4pxにする。
  - **見出し**: 行は配られた見出し（行の`heading`）ごとに畳んでまとめ、見出しの名前と並びは配られたまま使う。行の無い見出しは出さず、見出しが配られない行は出さない。
  - **選べない行**: 選べない行（自転車が通れない道）は、配られた見出し（本番は「自転車の通行規制」）の下に、目盛りを置かず名前を1行に1つずつ並べる（名前ごとの説明は名前の横の(i)の奥）。
    backendはこの道をいつも除き、要求でも変えられない。
  - **避け方の色で表示**: 道路のまとまりは避け方を選ぶだけで、地図の道を塗らない。避け方を地図で見るのは見出しの行の「避け方の色で表示」（押して切り替える。「標準に戻す」と同じ脇の操作の段。[地図: 情報の一覧](map-overlay-controls.md)「避け方の色」）だけで、
    押している間は、端末に覚えた地図の設定（層の表示）を変えずに、詳細設定を出している間だけ
    避け方の色で塗る（`features/map/view/useRoadAvoidanceColoring.ts`）。押している間は印と文字を「避け方の色で表示中」に替え（色だけで伝えない）、読み上げの名前も見えている文字のまま。
    スマホはこの切り替えを持たず、詳細設定で道路のタブを開いている間いつも塗る。
  - **選べる行**: 地図の道のレイヤの凡例の行を、配られた行のままレイヤごとに畳んで並べ（見出しの名前と並びは凡例のレイヤと同じものが配られる）、行ごとに倍率の段を
    選ぶ。全部の行を開くとスマホで長くなるので、レイヤは畳んで始め、畳んだ見出しには既定から変えた行の数だけを
    添えて1行に収める（段ごとの内訳は出さない。何を選んだかは開いた行の段の名前と地図の塗りで分かる）。名前は既定から変えた行も太くしない。行の説明は行の名前の(i)の奥に置く。
  - 見出しの行の右に、負荷と同じ形の「標準に戻す」を置く（選べる行が全部既定の段の間は押せない）。既定から変えた行は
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

## CandidateFigureNotes.tsx（推定の注意）

`RouteOutcome.tsx`（[ページ全体構成・状態管理](page-composition.md)「ルート結果の中身」参照）が置く、選んだ候補の所要時間の前提が崩れたことの注意。数そのものはカードが出し、ここは数を出さない。

- **負荷**: 避けたいもの（登り・停止の多さ・路面の振動等の費用の軸）を通る代償を、所要時間に上乗せした秒として数えたもの
  （`RouteCandidate.penalty`）。数は内訳の和（軸ごとの秒と、好む道で下げた秒・避ける道で上乗せした秒。応答の`total_seconds`）を、候補のカードも開いた内訳も「+N分」（所要時間に足した分と読ませる）で書き、
  好む道で下げて負になった秒は「−」で書く（`lib/routePenalty.ts: formatPenalty`）。
  走りたい帯に沿う区間が無ければ、所要時間と負荷の和が候補を並べた費用になる（帯に沿う区間は、並べる費用でだけ所要時間を割り引く）。
- **所要時間の前提が崩れたことの注意**: 選んだ候補の`missing_travel_data_share`（所要時間の計算で値が欠けて埋めた道のりの割合）が
  丸めて1%以上なら、その百分率に生成物`route-generate-config.json`の`missing_travel_data_heading`を続けた1行をカードのすぐ下に出し、どう埋めたかは
  隣の(i)の中に同じ生成物の`missing_travel_data_wording`で出す——埋めた値で出した所要時間を黙って見せない。文は画面で書き直さない。
  0%は判断の材料にならないため出さない。
- **走りたい所を通った長さ**（`RideBandNote`）: 走りたい所を描いて作った候補は、描いた所ごとに、近くを描いた向きに沿って通った長さ
  （`RouteCandidate.ride_band_km`）を番号の順に並べ、0の所は「通らない」と書く。走りたい所は通る目安で、描いた線どおりに通ると
  思わせないため（(i)の中にその決まりを書く）。描いていなければ出さない。
- 候補のカードの並び順は、生成した直後はbackendのおすすめの順で、利用者が並べ替えられる（`routeTabLabel.ts: routeListEntries`。
  [ページ全体構成・状態管理](page-composition.md)「ルート結果の中身」）。

**軸の並び順に連続的な意味は無い。** 軸を横に並べて見せるUIでは、隣り合う軸の間に傾き・
推移があるように見せない——値どうしを線やグラデーションでつなぐと、「隣の軸へ向かって
増えている」という読み方が生まれる。高低は各軸の中だけで示す（色と長さ）。

## 区間クリック詳細（selectedRouteSegment）

地図上でルート線の区間を押すか、道のりのグラフをなぞって地点を選ぶと、`useRouteResults.ts: selectedRouteSegment` state
（`{ segment: RouteSegmentDetail, latitude, longitude }`。押した所に最も近い区間の上の点）が入る。地図で区間を押して選べるのは、押した物の
小窓を開く間（ルート編集の間のほか。[地図: 押したときと地図の小窓](map-popups.md)「地図を押したときと地図の小窓」）。
地図側はその区間の範囲を縁取りで示し（下記）、区間に重ならない地図の小窓に区間の中身（`features/route/SegmentDetail/SegmentDetail.tsx`）
を出す（置き方は[地図: 押したときと地図の小窓](map-popups.md)「地図を押したときと地図の小窓」）。区間の中身は地図の小窓だけが出し、道のりのグラフの下には出さない（グラフを低く保つ）。区間の中の1点を指す印は立てない——
小窓の中身はどれも区間の値で、押した点の値を出さないので、指す点に意味が無い。

縁取りは、地図で押してもグラフで選んでも、結果でも走行中でも同じに出し、選択を外すと消す。

- **選んだ区間の範囲の縁取り**（`scene/groups/routes.ts`の役割`selectedSection`）: 区間の形を、ほかのルートの線より
  手前に太い不透明の紫の線で敷き、外を白い縁（役割`selectedSectionEdge`）で囲んで、その上に選んだ区間の線を描き直す。線の外側へはみ出た所で範囲を示し、
  区間の色分けは帯の上に見える（帯を線の後ろに敷くと、同じ道を折り返す所で帰りの線が帯を覆う）。選んでいる区間が選んでいる候補の
  区間のときだけ敷く。
- **好む・避けるの区間の両脇の線**（役割`preferredRail*`・`avoidedRail*`）: 詳細設定の道路で好む・避けるにした道を通った区間（区間の内訳の
  好む道で下げた秒・避ける道で上乗せした秒が0でない区間）に、縁取りの外へ細い線を左右に添える。好むは実線、避けるは破線で、色・太さ・
  間隔・刻みは源泉の宣言（`palette.semantic.avoidance_preferred`・`avoidance_avoided`、`mapDisplay.avoidanceRail`）。選んだ区間の縁取り
  （区間の線の下の太い帯）とは形で見分け、好む区間を選ぶと帯の上に両脇の線が残る。地図の道そのものの避け方は、詳細設定の道路の「避け方の色で表示」を押している間に
  出している層の道に塗る（[地図: 静的レイヤー](static-map-layers.md)の「詳細設定の道路の避け方」の段落）。

中身は到達予想時刻と「標高・負荷・道路・規制」のタブ（作りは`features/route/SegmentDetail/SegmentDetail.tsx`の行）。負荷のタブは、地図のルートの線と同じ1kmあたりの値と段の色（区間の合計の分で出すと、短い区間に集まった負荷が、地図では赤いのに小窓では小さく見える）。好む・避ける道の分は1kmあたりの値も段も持たないので出さず、地図の線の両脇の線が示す。道路のタブの区分の割合は、区間の層の値の付いた長さに占める割合（`profileLayers.ts: segmentBandShares`。どの分類にも入らない行〔`lib/mapDisplay/roadTracks.ts: isUnclassifiedRow`〕は行に出さず、分母には数える）。
風の値は出さない（風の効きは負荷の内訳に入っている）。
区間を選んでも（地図で押してもグラフで選んでも）地図は動かさない——グラフをなぞるたびに地図が跳ぶと、見ていた所を見失う。例外は、地図で押した区間の小窓が区間の上にも下にも入らないときで、入る所を作るよう地図を区間へ寄せる。
道のりのグラフの見出しの行の右（結果では畳んだグラフの開け閉めの行の右）の「区間へ移動」（印は`components/ui/icons/lucideIcons.tsx: ShowSectionOnMapIcon`で、拡大の印と取り違えない絵にする。隣の「情報」と同じ高さ・段のボタン）と、区間の小窓の「地図をこの場所へ移動」を押したときだけ、地図をその区間へ寄せる
（`features/map/MapView/useSectionFocus.ts: useSectionFocus`）。
区間が地図の見えている所（地図の上に重ねた部品の陰を除く）の外にある間は、グラフの「区間へ移動」を強調の色にして、読み上げにも外にあることを添える。
走行中は区間を選んでも現在地を追い続け、「区間へ移動」を押したときだけ追うのを休んで寄せる。休ませた後に選びを外すと（区間の小窓が閉じると）追い直す。
地図の小窓の×か、何も無い所を押すと`selectedRouteSegment`をnullへ戻す。
事実・生値・材料の値は区間の詳細には出さない（事実はルート全体だけが持つ）。

**近くの点**は、生成の応答に載せず、ルートを選んでいる間、地図が「地図に表示する情報」で出している点の層のうちルートの線に近い点だけを描く
（近さと描き方は[静的地図レイヤー](static-map-layers.md)「ルートの近くの点」）。点を押すと点の小窓を開き、
区間の小窓から開いたときは上の帯の「区間」で区間の中身へ戻れる。点の小窓の行には、走行中だけ現在地からの残り（「あと1.2km」）を
出す（`lib/mapDisplay/sidePoints.ts: routeSide`）。走っていない間は、ルートの上の前後の距離を出さない（起点にする点が無い）。

## 生成を待つ時間・投げる回数の根拠

**画面は生成が終わるかやめるまで問い合わせ続け、待ちの上限を持たない。** やめたら（`AbortSignal`）待つのをやめ、backend にもやめたことを伝える（`DELETE /api/routes/generate/{job_id}`。届かなくても知らせない）。 問い合わせが失敗しても（backendが応えない・
backendの入れ替えでジョブが消えて見つからない等）、打ち切らずに問い合わせ直す。

**「結果を表示」は、一度押したら結果が届くまで押せなくする**（`features/route/useRouteGeneration.ts: showResult`）。結果が届くと同じ所が「ルート生成」に戻るので、続けて押すと作り直しを頼んでしまう。頼めなかった時は押せる形へ戻す。

**候補を足す**: 生成の結果が続けて探せると言う（応答の`has_more`）間、候補の段の右端に「＋ 追加」を出す（`features/route/useMoreRoutes.ts: useMoreRoutes`の`more`）。押すと同じ条件の続きを頼み（`features/route/routeApi.ts: searchMoreRoutes`）、軽くなった候補は名前を変えずに差し替え、新しい候補は足して先頭を選ぶ（`features/route/useRouteResults.ts: mergeMore`。差し替えだけなら選びは変えない。走行中と編集中は、足すだけで選びも地図も動かさず、案内・編集しているルートは差し替えない。足した候補の名前は前の候補の続きで、おすすめ順では、どちらも並べた値で比べた位置に並ぶ）。差し替えた候補には「更新」、足した候補には「新」の札を名前の横に出し、次に押すまで残す（`features/route/useRouteResults.ts: CandidateNews`）。印は、応答が返す行き先で全部の候補に付け直す。探し尽くした（軽くなった候補も新しい候補も無く、続けて探せない）か、続きの材料が消えた・もう使えない（受け付けの410か、失敗の応答の`sequel_lost`。`features/route/routeApi.ts: SequelLostError`）なら押せなくし、案内の窓で知らせる。どちらも無くても続けて探せる（時間切れ等。応答の理由を出す）か、探す途中でほかの理由で失敗したなら、案内の窓で知らせて押せる形に戻す。作り直す・消すと、探している続きをやめる。生成を待つ間は押せない（作り直す結果で候補が入れ替わる）。作っている生成は、走り出す・編集を始める・「クリア」するとやめる（後から届いた結果が、案内・編集しているルートや消した候補を替える）。続きの切り上げ（`/finish`）は画面に出さない。

**1回の問い合わせでbackendに、終わるか見せられる本数が変わるまで待たせる秒（`infrastructure/job_registry.py: JOB_WAIT_MAX_SECONDS`、生成物の
`job_wait_seconds`）は、本番のbackendの手前のnginxが応答を待つ上限（`proxy_read_timeout`、300秒）に収める。** 待ってから
返った後はすぐ次を問い合わせ、待たずに返った（問い合わせの失敗・待つ上限を知らないbackend）ときだけ
`features/route/routeApi.ts: POLL_INTERVAL_MS`の間をおく。

**実行中の経過秒は画面の時計で1秒ごとに数える**（`features/route/useCancellableRun.ts: useCancellableRun`）。問い合わせは、終わるか見せられる本数が変わるまで返らないので、
応答のたびに経過を更新すると、表示が待つ上限ごとに飛ぶ。

**ルート編集も、操作1つにつき1回だけ頼む。** 生成APIには1つのIPごとに1分あたりのレート上限があるため、逆回りの直後にもう一度逆に
したときは、頼まずに前の形を使う。

## ルート編集

選んだ1本を直す画面。**変え方を選ぶ → 候補が並ぶ → 1つ選んで変更する**の流れを、どの変え方でも同じにする——変え方ごとに
選び方・戻し方が違うと、操作を覚え直すことになる。変更は重ねられ、「変更を確定」を押すと、できた1本を候補に足す。

- **画面は、頼んで、返ったものを出すだけ**: 送るのは今のルート・元のルートと変更1つ（要求の`edit`）で、候補・並び・変えた所・今の道との
  対応・見比べる範囲の値・難所は、どれも返った候補に載る。道の選びと値の決め方は[ルート生成の戦略](../backend/route-strategy.md)「`edit`」。
  編集の要求には生成の目標距離を送らない（編集は目標距離を使わない）。
- **道指定**: 上の帯に始点・終点・道指定・候補の4段を進む順につなぎ、今する段だけを塗り、済んだ段に印を付ける——先に範囲を置くことを、文でなく帯で
  見せる（帯は閉じられないので、途中でも次が分かる）。まだ何も変えていない間は、端を置く番に、置く所の例として、その端の旗を縁を破線にして今のルートの上に置く（1回でも変えたあとは、続けて変えるか確定するかが決まっていないので誘わない。例なので
  つかめず、ルートのどこを押しても、押した所に置く）。今のルートを押すと選んでいる端の旗が立って次の段へ移り、両方置くと描く間に
  入る。範囲の中には何も置かなくてもよく、板の「候補を探す」で進む。候補の段は進んだ所を見せるだけで、ほかの段は、候補が並んだあとも押せば置いた所へ戻る。
  置いた端は、帯で選んで押し直すか、旗を引いて動かす（線の太さを入れている間は、旗の上からも描けるようつかめない）。旗はいつもルートの
  上に載せ、範囲の外の道は薄める。同じ道を行きと帰りに通る所では、始点から終点へ走る側が範囲になり、走る順と逆に置いたときは入れ替える。範囲の中には、近くを走る目安の線と、番号の順に必ず通る経由地を置ける。
  候補が並ぶ間は、旗だけを見比べる範囲の端に残し、線と経由地は隠す。置いたものは候補を選んで変えるまで残し、変えたあとの経由地には残さない（ルートを作った条件の経由地は変えない）。「1つ戻す」は、並んだ候補・置いたもの（足す・動かす・消すのどれも）・ルートの変更を、新しい順に1つずつ戻す。
- **逆回り**: 目的地までのルートは始点と終点が入れ替わってしまうので、押せない。
- **編集の条件**は、表示中の候補を作った生成の入力を使う——いまのフォームで頼むと、生成後に負荷の設定を変えた1本だけが別の
  条件で並ぶ。その入力が無い候補（読み込み直して走行に戻した）と、必ず通る道を持つ入力（編集の要求では受けない）では、「編集」を押せなくし、
  理由を候補の一覧の上に出す——押したあとに断られると、編集の途中で行き止まる。
- **差を出す所は1つの場面に1か所**: 候補が並ぶ間はカード、変更したあとは所要時間の横。どちらもルート全体どうしの差で、1回目の変更なら
  前後で同じ数字になる。「現在」のカードだけは、変わる区間の値を持つ（差の元が無いため）。
- **グラフは候補が並ぶ間だけ出す**: 横軸は、同じ道を通る所を同じ位置に置き、道の違う所は長い方の幅を取る。それぞれの道のりで
  並べると、片方が長くなった所から先が全部ずれ、同じ道まで違って見える。
- **難所**は、選んだ候補でもルート編集でも、グラフ（`features/route/ProfileChart/SpotMarks.tsx`）と地図（`features/route/useRouteMarks.ts`）に同じ印
  （`components/HardSpotMark/HardSpotMark.tsx`）で出し、どれを押しても同じ難所が選ばれ、地図でその区間を囲む。
  印は、降りる所なら何で降りるか（階段・柵や踏み越し段・エレベーター・押して歩く道）まで絵で分け、押さなくても、板の札と地図の場所が絵で結び付くようにする。名前と長さは押したときに出す（柵やエレベーターの1か所だけなら名前だけ。ところどころにあるものは「○mの間」と言い、難所の長さに読ませない）。スマホの板をたたんでいても読めるよう、地図の印は押すと自分で名前を出す。走行中と、
  道を描いている間は地図に出さない。
  編集の板は、変更ごとに、その中の難所を同じ名前で1つの札にまとめて数を添え、押すとその名前の所を全部囲んで地図に入れる——変更を残すか取り消すかを、
  その変更で通る難所を見て決められるようにする。変えていない道の難所は地図の印だけにし、板を低く保つ。まだ何も変えていなければ、ルート全体の難所を並べる。
  難所が無いことは言わない——地図の元の記入が欠けた道があり、無いとは言い切れない。何を難所とし、何と呼ぶかは
  [区分の役割](../backend/static-road-attributes.md)と`backend/app/domain/hard_spots.py`が決める。
- **地図はルートだけにする**（`features/map/view/mapLook.ts: routeOnlyLook`）: 道・点・天気を重ねた線は、見比べる候補の線と紛れる。重ねる情報の選び自体は変えず、
  抜けると元の見え方に戻る。「地図に表示する情報」と「負荷の色分け」の入口も編集の間は出さない（ルートは選んである色分けで塗ったまま）。
- 待つ間に編集を終えると、生成も backend ごとやめ、届いた結果を捨てる。

## GPX書き出しの間引き（`gpxExport.ts`）

点数が上限を超える候補は、残す点を折れ線の形と断面（道のりと標高）の形から選んで間引く（Ramer–Douglas–Peucker。一定の間隔で拾わない
理由・緯度経度のままずれを測らない理由・許容するずれの決め方は`gpxExport.ts`のコメントが持つ）。標高のある点は`<ele>`を持つ。

**間引きは自前で持ち、simplify-js等の既成の実装を足さない**。simplify-jsは点を平面の`{x, y}`で受け取り、
許容するずれも点の座標と同じ単位で解釈する（[simplify-jsの文書](https://mourner.github.io/simplify-js/)）ため、
緯度経度をm単位の平面へ落とす変換と、上限に収まるまで許容を広げる繰り返しは使う側に残る。残るRDPそのものは
数十行なので、依存を1つ増やす理由にならない。

### スマホの条件の顔

板の一番上の行は、どの段でも板の一番上に置く: 右寄せに「▼周回｜ルート生成」（`CreateRouteButton.tsx`の左に周回か目的地かを選ぶ ▼ を
つないだ分割ボタン。主役の段 40px）、候補がある間は左に「‹ 候補へ戻る N件」。作っている間は、左を進み方（`GenerationStatus.tsx`）に替え、板の上の縁に流れる線を出す。その下は、どこを走るか（地点の一覧）と、どう走るか（値の札の帯）の
2つのまとまりで、見出しを置かずに上から読み下ろす。出発時刻・巡航速度は走る条件で、走る前に決めるものなので、地図の右の列には出さず帯に置く
（PC も同じ）。

値の札の帯（`components/ValueChip/ValueChip.tsx: ValueTileStrip`）は、区画を1行に並べ、両端を板の端にそろえて間を等しく空ける。区画は箱と
区切りの線を持たず、上に何の値かの名前、下に今の値を押せる文字の色で出す（高さは行の段の 36px。▽ は付けない）。距離は、目的地へ向かう間は
距離を決めずに作るのがふつうなので値をうすくする。帯の終わりの「プリセット」の区画は、値を選んだプリセットの
略名で出す（略名が無ければ名前で、帯の幅に収まらなければ途中で省く。一覧と読み上げは元の名前）。

- **閉じた段**: 旅程を横の1本の帯にする: 出発の印 → 経由地 → 終わりの印を線でつなぎ、右に出発時刻・巡航速度・距離の札を開いた段と同じ区画で
  並べる。経由地は件数の丸1つ（2件以上は重ねた形）にまとめ、押すと開いた段へ開く。
  目的地が無い間は終わりの印を薄くし、そこへの線を破線にする。長い名前・経由地の数で帯の幅と高さを変えない。
- **開いた段**: 旅程を縦の1本の線にし、経由地を1件1行で出し、最後の経由地と終わりの間に「経由地を追加」を置く（上限では上限の文に替える）。
  行の右には操作（☆・現在地へ戻す・消す・並べ替え）を置く。一覧の下に、出発時刻・巡航速度・距離・候補数・「プリセット」の帯を置く（候補数は
  作るたびに変えうるので、詳細設定の奥に置かない。PC も同じ並び）。

札を押すと、押した部品だけを札の上の吹き出しで開き、開いている札は選んだ見た目にする。距離の吹き出しでは、目的地へ向かうとき
目盛りの左に「指定なし」の切り替えを置き、入れると目盛りを薄くし、目盛りに触れると距離を決め直す。「指定なし」を目盛りのコマにしない
（0km の側に読める。周回はいつも長さを決めるので持たない）。目的地へ向かうときの距離は、はじめは決めない。

目的地へ向かうのに目的地が無い間は、「ルート生成」は押せないだけで、理由の文を添えない。地点は行を押して開く小窓で探すか、地図で押した所の小窓の「目的」で置き、
保存した地点は行の右の☆から選ぶ。

負荷・道路はプリセットを選ぶだけで決まる: 「プリセット」の区画を押すと、名前と場面の説明を並べた一覧が開き、選ぶと閉じて、そのまま
「ルート生成」を押せる。1項目ずつ決める詳細設定は要る人だけの奥の画面なので、口は一覧の末に控えめに1行で置き、帯には並べない
（帯に並べると、ほかの値と同じく決めるものに見える）。
詳細設定は地図の下の板の顔で開く（`features/route/RouteSettingsPanel/DetailsPicker.tsx`）。地図の色を見ながら決める画面なので、板を低くする: 見出しの行を持たず、
「‹ 条件へ戻る」はつまみの行の左に重ね、作る口（「ルート生成」）は条件の顔にだけ置く。閉じた段はつまみの行だけを残して地図を広く見せ、開かずに条件へ戻れる
（開けば見えるものを縮めて並べても、読めるものは増えない）。
タブは「負荷」「道路」の2つで、開いた段の間、つまみの行の右に重ねる。1つのタブで全部の項目と今の段を見渡して、その場で変える。項目を選ばないと今の段が見えない形や、
同じ形の札を並べるだけの形にはしない。2つのタブの中身は同じ升目に重ね、板の高さを高いほうにそろえる（切り替えてもタブが指の下から動かない）。
負荷の分銅の段は、余った高さに広がる。
負荷は、項目ごとに分銅を積んだ同じ幅の列で、押した高さまで積む（0から増えるだけの量なので、満ちる形や向きのある形にしない。いちばん下は数えない段の禁止の印）。
総合が無効の間は、PC と同じくほかの列を淡くし（選べるまま）、効かないことを分銅の上の空きに添える。名前を押すと、元の名前と説明が出る。
道路は、選べる道の名前を全部並べ、名前の地を今の避け方の色にする（地図の地の明るさに合わせた、地図に塗る色。色の無い段は地の色）。見出しと並びは地図の「地図に表示する情報」の道路の層と
同じ（どちらも画面の設定の`road_classes`の見出しから出す）で、見出しと同じ名前の道1つだけの見出し（トンネル）は、見出しを書かずに前の行の続きに置く。道を押すと、元の名前・説明と避け方の一覧が開き、
1つ押すと決めて閉じる。一覧は画面の下の縁に付けて開き、色の変わる地図を隠さない。
負荷・道・道の見出しの名前は、費用の軸・道の区分・分け方の略名（読み上げは元の名前。略名が無ければ元の名前）。
選んだプリセットから自分で変えた項目は、タブと項目の右上の点で見せ（避け方の色と紛れないよう文字の色。読み上げは「変更」と件数）、まとめて戻すのはプリセットの一覧の「変更したN件を元に戻す」。
プリセットが標準から変えている分には点を付けない（どこを自分で変えたかが埋もれる）。
道路のタブを開いている間は、板を閉じていても、地図の道を避け方の色で塗る。板は出すたびに開いた段から始め、タブは前に開いていたものから始める。
候補を作ったときから条件を変えたことは、「ルート生成」の角の印で知らせる。

## RouteForm.tsx・RouteDetailsForm.tsx

条件の入力欄一式（`RouteForm.tsx`）と、詳細設定の中身（`RouteDetailsForm.tsx`）を分ける。
**周回か目的地へ向かうかは、「ルート生成」の左の ▼で選ぶ形だけで決まる**（`features/route/RouteForm/RouteForm.tsx: GenerateSplitButton`）: 周回の間は終点が
出発地で、変えられるのは経由地だけ。目的地にすると終点は目的地で、経由地と目的地を変えられる。出発地・経由地（置いた順）・距離の目標は、
どちらでも置いたとおりに要求へ入る（距離の目標は、周回なら周回の長さ、目的地へ向かうなら寄り道して合わせる長さ）。**周回にしても置いた目的地は
消さずに覚えておき、周回の間は要求にも地点の一覧にも地図のピンにも出さない**。目的地に戻すとその目的地が戻る（目的地を置き直さずに周回と
行き先を試し比べられる。効かない入力は画面に出さないので、置いた点がなぜ効かないかを読ませる場面を作らない）。周回の間は目的地を置く入口も
出さない——一覧の終点は押せない「出発地へ戻る」で、選んでいる地点は目的地にならない（地図を押すと出発地を置く）。目的地へ切り替えて目的地がまだ無ければ、目的地を選ぶ（次に地図を押すと目的地が置かれる。`useGenerationConditions.ts: switchShape`）。選んだ側は端末に保存し、初めて開いたときは周回（出発地と距離だけで周回を作る形を、開いてすぐ使える）。
`RouteForm`は生成の条件を`useGenerationConditions.ts`の返り値（`conditions`）のまままとめて受け取る——呼び出し側が
欄を1つずつ中継すると、入力を足すたびに中継の行も増える。

**PC の左の列の「ルート設定」は、条件を決めてから作る順に読み下ろし、「ルート生成」を条件の下に置く**。詳細設定は、
左の列の右の地図の上に、列と同じ幅の2枚目の板として開く（列の中に開くと、候補と選んだ候補のグラフが下へ押し出される）。
中身は`RouteDetailsForm.tsx`が描き、詳細設定の開け閉めは`app/usePagePanels.ts: DetailsShown`が持つ。
負荷と道路は、負荷・道路の順に1枚に縦に並べる（1つのプリセットで両方がまとめて変わるので、変わり方を1枚で見せる）。
まとまりの見出しの行（`features/route/RouteSettingsPanel/DetailsGroupHeader.tsx`）は、左に名前、右に「標準に戻す」（道路は「避け方の色で表示」も）を置き、送っても上に留めない。
「ルート生成」は詳細設定を開いていても PC の左の列で押せる。候補を出せなかった理由は本文でもボタンの隣でもなく窓で出す（[page-composition.md](page-composition.md)の「生成に関する
フィードバックの置き場」参照）。生成条件が表示中の候補とずれている間は「ルート生成」の角に印（`conditionsDirty`）を重ねる——条件を変えている本人は
設定側を見ているため。生成（`useRouteGeneration.ts: submit`）が送り、地図のレンズは要求に載らない（生成のフックは地図の見え方を読まない）。
**候補数は詳細設定ではなく条件の札の帯で選ぶ**（「候補」の区画。押すと下限から上限までの数を並べた小窓を開き、選ぶと閉じる）——
PC もスマホも距離の札の隣に置き（上記「スマホの条件の顔」）、詳細設定の頭の行には出さない（同じ選び手を2か所に置かない）。

距離の目標は目盛りを横に滑らせるルーラー（`components/ui/Ruler/Ruler.tsx`。出発時刻と同じ部品で、真ん中の針に合わせたコマを選ぶ）、
候補数は並べた数から選ぶ形にし、数値の直接入力欄は持たない（原則としてユーザーに数字を直接入力させない方針）。
distance・maxRoutesはいずれもstring stateのまま`useStoredConditions.ts`が持ち、数値への変換は送るときに行う。
**距離・候補数は検証しない**——ルーラーはコマの並び、候補数の選び手は並べた数で値域を強制するため空文字・範囲外を作れない
（値の範囲を判定するのは要求を受けるbackend）。押す前に止めるのは、出発地が分からないこと（下記）と、目的地で目的地を置いていないこと
（「ルート生成」を押せなくするだけで、理由の文を添えない）だけ。
**周回はいつも長さを決めて作る**（`features/route/useStoredConditions.ts: distanceTargeted`。周回の間は入り切りを出さず、外していた値は目的地へ
戻したときのために覚えておく）。長さを決めないのは目的地へ向かうときだけ。

**距離の目標は、いまの距離の札の下に、目的地へ向かうときだけ出す「指定なし」の切り替えと、ルーラー・(i)の1行**。ルーラーは行の残りを占め、
値は針の上の札に出す。「指定なし」を入れている間もルーラーは出したまま薄くし、触れると距離を決め直す（入れ直すと前の値に戻ることが見え、
行の高さも変わらない。「5-2」）。目標から許す幅と、決めないときに何を作るかは(i)の奥に置き、画面へ書かない（設計原則「冗長なものは削る」）。
入り切りは利用者が決めた値として保存する。
地点の一覧の名前は本文の大きさで出し、地点の呼び名と一覧の見出しは補足の大きさにする（`components/ui/Text/Text.tsx: textVariants`）。

**出発地が仮の地点のままなら生成しない**。位置情報を許可しない・取得に失敗した・
端末が対応しない・許可の確認に答える前のどれでも、出発地は`useLocation`の決まった仮の地点で、そこから
作ったルートは利用者のいる場所と関係が無い。押しても誤りの窓は出さず（直すのは窓ではなく出発地の行でする）、「ルート設定」の条件を
開いて（詳細設定は閉じる）出発地を選び、出発地の行を注意の色の枠で強調し、押すたびにその行へフォーカスを移す（直す所へ目と読み上げを移す）。出発地が実際の位置になったら強調を外す。仮の地点そのものは地図の最初の
中心として残す（天候・警報は仮の地点では取らない。page-composition.md「失敗・空・待ちの伝え方」）。

### 走りたい所を描く（`MapView/BandControls.tsx`・`MapView/useRoadEditing.tsx`・`MapView/useBandDrawing.ts`）

地図の右の列の「道指定」から、地図に走りたい所を太い線で描くモードに入る。描く先は地図なので、入口も地図に置き、条件の板には置かない。
走りたい所は経由地と違い、通る点でも順でもなく、近くを描いた向きに走る道を短く見積もる目安（[評価モデル](../../architecture/evaluation-model.md)の「走りたい帯」）で、
描いた道は次のルート生成にだけ効くので、「道指定」は地図のピンと同じく「ルート設定」を出している間（走行中に出した板でも）だけ出し、
ルート編集の間は出さない（編集には編集の「道指定」の段があり、2つの描く間に同時に入らない。編集を始めると「ルート設定」の描く間を終える）。
描く間は、候補が届くなどして効く区分が替わっても、描いた帯と道を地図に出し続ける（描きかけを失わない）。描く間・出すか・入れるかは
1か所で決める（`app/usePagePanels.ts: bandDrawingOf`）。

- **上の帯と右のパレット**: 地図の上の部品（スマホはページの上の帯と下の板も）を隠し、地図を広く使う。することは上の帯（`components/StageBar/StageBar.tsx: StageBar`）に
  まとめる——終える口と全体への操作、種類の切り替え、進む段、今することの1行。スマホは画面の上の端に、PC は地図の上の中ほどに同じ帯を出す。ルート編集の上の帯も
  同じ部品で、段の見せ方・操作の並び・今することの行を揃える。地図の右には、今、地図に置けるもの・引けるものだけを並べるパレット
  （`features/map/MapView/PlacingPalette.tsx`）を出し、どちらもできない段では出さない——押しても効かないものを並べると、何ができるかが分からない。
- **種類と段**: 「必ず通る」（鍵・青）は始点→終点→修正、「なるべく通る」（磁石・紫）は線→修正と進む。入った直後は「なるべく通る」の線の段で、すぐ描ける。
  種類はどちらか1つがいつも選ばれていて、選んでいるほうを押しても切れない。修正の段の「追加」か始めの段を押すと、次の1つを始める。直すものが無くなると始めの段へ戻る。
  足せる数まで足している間は始めの段と「追加」を押せない（1つ戻すか削除すると押せる）。
- **描く**: 線の段の間だけ1本の指（マウス）でなぞって描け（地図をなぞる部品は Terra Draw の自由描画。MapLibre に線を描く部品が
  無いので使い、自前で作らない）、離すと1本描き終えて修正の段へ進み、描いた帯を選んでいる。修正の段では地図を動かし、描いた帯を押して直せる——描くと動かすを同じ指の
  操作で分けると、地図を動かすつもりで線を描いてしまう。描ける間も、2本の指なら地図を動かす・拡大できる
  （2本目の指が触れたら描きかけの線を捨てる）。線の太さは細・中・太から選び（端末に覚える）、川の上をなぞって両岸の道まで入れたいときのように、細かい道を選ばずに広く効かせたいときに太くする。
  1つ戻すと全削除は、選んでいる種類によらず、描いたもの全体に効く（両方の種類がいつも地図に見えているため）。1つ戻すは、描く・直す・逆向き・削除の直前の1つだけを
  取り消す（`features/route/usePointPlacement.ts: undoDrawn`）。全削除は、消すと描き直すしかないので確かめの窓を通す（[デザイン基盤](frontend-design-system.md)「5. 意図的に作らない・統合しないもの」）。
- **帯**: 描いた線は、描いたときの線の太さを描いた倍率で地面の m に直した幅（backend が受ける幅の間に収める。生成物
  `route-generate-config.json`）の半透明の帯で、番号（2本から）と描いた向きの矢印を付けて地図に残す。線は backend が受ける点の数まで
  等間隔に間引いて送る。
- **直す**: 修正の段で地図の帯の芯（指の幅）か札を押すと、その帯を選んで濃く塗り縁取り、今することの行の右の「逆向き」「削除」を押せるようにする
  （何も無い所を押すと選びを外し、描く前に開いた地図の小窓も閉じる）。条件を出している間に帯を押すと、その帯を選んだ修正の段で描く間に入る。
  帯の幅いっぱいを押せる所にすると、帯の中の道に地点を置けない。描く順と番号は、帯を見分けるためだけのもの。
- **必ず通る道**: 地図で始点と終点を押すと、間を道でつないで経由地の道に置く（`features/route/useRoadWaypoints.ts`）。道は青い実線で、
  始まりに鍵と経由地の番号の札を付ける。修正の段で道を選んでいる間に線を引くと、引いた向きに道を直してつなぎ直す（何度でも。線の太さは初めは細で、端末に覚えない）。
  押した始点も「1つ戻す」で取り消せる。つなぐ間は修正の段で待ちを知らせ、つないだ道は選ぶが、待つ間に描く間を出たか種類を替えたなら選ばない。つなげなかったときは帯の下に理由を出す。道は経由地の数に数え、
  地点の一覧に番号つきの行で並ぶ（[地点の指定](route-points.md)）。選んでいる候補が道の通れない所を近くの道でつないだら、地図の道を破線にする。
- **ルート編集の「道指定」**: 同じパレットで同じように描く。違うのは2つ——「経由地」も置け（入れている間は地図を押すたびに置き、置いた経由地を
  押すと選べる。ルート設定は地点の一覧と地図の小窓で経由地を置くので出さない）、修正の段が無い。そのため、パレットで入れているものをもう一度押すと外せ（外している間は地図を動かし、旗と経由地をつかめる）、
  置いたものを選んでいる間だけ「逆向き」「削除」を出す。スマホでも、板は「候補を探す」があるので描く間も隠さない。
  始点・終点の段でも、置く端だけをパレットに出し、同じ所の拡大・縮小・向きと現在地のボタンを隠す（走行のボタンは残す）。PC で左の列を畳んでいる間は、端を置けないのでパレットを出さずにこれらのボタンを残し、
  描く間の今することの行は地図の上に出す。
  待ちと道が無い理由も板に出し、道が無い線は帯の色でも見せる。
