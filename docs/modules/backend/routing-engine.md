# ルート生成エンジン・経路探索（backend）

## 責務

出発地点（＋任意で経由地・目的地）から、周回・経由地を通るルート・目的地ルートの候補を複数生成し、
費用（所要時間と代償の秒）で並べて返す。実際の経路計算と費用の合成はroad_graphエンジン
（自前Road Graph + 辺基準グラフのlazy探索）が担う。切り出した探索範囲の区間から探索用のグラフ・空間索引・
コスト配列を組んで探し、候補を評価するところまでがこのモジュールの範囲。生成の骨組みと候補の並べ方は
[戦略層](route-strategy.md)、道路網全体の配列とその切り出しは[道路網の配列と切り出し](road-network.md)が持つ。

**対象ファイル**

| レイヤー | ファイル |
|---|---|
| domain | `route_finding.py`（ルートを見つけて選ぶ全体。初めのルートとふるいから拾い、途中の道を替えて軽くする）・`route_starts.py`（初めのルート。方角ごとの折り返す所まで行き、違う道で戻る）・`route_sieve.py`（ふるい。地図のマスの組を、重いものを落として軽そうな順に並べる）・`route_changes.py`（ルートの2か所の間を別の道に替える替え方）・`route_measure.py`（ルートの単位コスト・有効距離を量る）・`route_picking.py`（見つけたルートから選んで並べ、目的別の印を付ける）・`route_rules.py`（許容の幅と、そこから決まる値）・`route_dots.py`（道に等間隔に置いた点で、同じ道を走っているかを見る）・`road_costs.py`（1回の検索で使う道の値と、着く時刻の値で道をたどる計算）・`road_shapes.py`（区間の形を平面のmで並べたものと、置いた点からの遠さ）・`shortcut_shape.py`（近道の形。道路網を作るときに1回作る）・`shortcut_costs.py`（近道の形に今の重さを入れ、区間どうしの一番軽い道を引く）・`dead_ends.py`（来た道を戻るしかない所）・`route_kernels.py`（ルート生成のJITをイメージの組み立てで焼く）・`search_graph.py`（探索用グラフと、同じ番号を持つCSRの構造）・`turn_structure.py`（状態＝有向区間・辺＝ターンの遷移構造と、経路の曲がる所）・`graph.py`・`route.py`・`route_line.py`（ルートの線と、点ごとの道のり・勾配の組み立て。道の形の点に断面の点を差し込む）・`route_road_classes.py`（区間に載せる道の区分の値を道路網の行から読む`route_road_classes.py: SegmentClassReader`。値は地図がそのレイヤを塗るのと同じ値で、「公園・水辺」は割合が最も多いクラス。「公園・水辺」の鍵は、区間に土地被覆のクラスの並びを載せると宣言した地図の層（`domain/map_display.py: MapLayerSpec.segment_series`）のid）・`geo.py`・`errors.py`・`region.py`（矩形（`domain/region.py: BoundingBox`）と地点を覆う矩形の組み立て、XYZタイルとの相互変換（緯度経度・Web Mercatorのメートル・同じ式のSQL）。タイル座標の型（路面のズーム`domain/region.py: RoadTileZoom`・列と行`domain/region.py: TileIndex`。ほかのレイヤーのズームの型はそのレイヤーの宣言の隣）と、列・行がズームの範囲にあるかの検査`domain/region.py: check_tile_index`も持ち、タイルを受ける入口（path・本文）はどれもこれで書く。タイル配信・取込・派生バッチ・推計気象分布の画素（`infrastructure/jma_suikei_client.py`）もこの変換を共有する）・`cycling_speed.py`（自転車の走行モデル。平地・無風の巡航速度からホイール出力を逆算し、勾配・向かい風・空気密度（区間の標高と気温）・転がり抵抗から区間ごとの速度を走行方程式で解く。速度の逆算は`v`の3次方程式になるため二分法で、区間ごとのループをnumbaでJITする。候補の所要時間がここから出る）・`tuning.py`（ルーティング評価が読む固定値の宣言。走ってみて決める値と標準の人の好みの定義［較正値］のid・効き方はここが持ち（値はDBの表）、エンジンが読む値・管理画面が並べる項目・変更が効くために何をやり直す必要があるかをそこから導く。較正値ではない固定値は載せない。管理画面の保存は値を断らず、値で計算が成り立たないときは使う所が`tuning.py: require_tuning`で較正値を名指して止まる——条件は使う所が持つ）・`model_settings.py`（1回の計算が読む較正値・道の区分・費用の軸の定義の束と、全体からの写し方）・`tuning_labels.py`（較正値の管理画面での名前。値を使う側の宣言が持つ対象を添える。管理画面に並べる項目の形`tuning_labels.py: TuningParameterView`も今の値から組む）・`route_search.py`（経路を区間の順にたどった時刻と費用、応答に出す並びの値と、並べ方を言う文）・`loop_routing.py`（周回・目的地ルートの探索結果を運ぶ型と、置いた経由地を組んだ経路が通る所`loop_routing.py: waypoint_offsets_along`。探索の実装と候補を並べる戦略のどちらにも属さない）・`route_request.py`（ルート生成の要求が受け付ける値の範囲（返す候補数の既定と上限・巡航速度の既定と範囲の型`route_request.py: AssumedSpeedKmh`を含む。巡航速度は地図のレンズの入口も同じ型で受ける）と、その外れを知らせる文。探す範囲に入れる点（経由地・目的地・ルート編集の経由地と走りたい所・必ず通る道の押した点と線）が始まりの点から届く範囲にあるかの検査`route_request.py: check_points_within_reach`。要求の検証と、画面が操作を止める上限の生成物が同じ宣言を読む。検証を通った要求が何を生成するか（長さの指定あり・なし・今のルートの変更）の型も持ち、生成の入口を選ぶのはこの型だけ）・`wind.py`（風と気温の予報の系列と格子・出発時点の風・通過予定時刻の模型）・`wind_context.py`（区間ごとに風と気温を引く入力［区間の向き・最寄りの格子点・風の高さの倍率］を1か所で組み、時刻ごとの乗り手の高さの風を区間の向きへ分けた成分と、区間の気温を出す。走行モデルと区間の表示が同じ値を読む）・`wind_height.py`（予報の地上10mの風を、土地被覆の粗度長で乗り手の高さの風へ直す倍率と、通る日の季節の倍率。出し方は下の走行モデルの段落）・`leg_costs.py`（レグごとのコスト配列の合成。探索の材料の表・費用の軸の定義・0次フィルタ・風の予報から、探索のコストと区間の表示が読む配列を作る。外部とやり取りせず配列だけを受け取るので、エンジンの途中状態を組まずに確かめられる。下記「時刻ごとのコスト配列」）・`fixed_roads.py`（必ず通る道（経由地の道）を、押した点を順に通り線の上をできるだけ走る区間の並びにする`fixed_roads.py: fixed_road`）・`map_marks.py`（生成の要求の地図の印の形と数の上限、走りたい帯に沿う区間とそこへ掛ける費用の倍率`map_marks.py: RideBandRows`） |
| services | `road_graph_engine.py`（探索範囲の準備・置いた点の寄せ・送られた経路の確かめ）・`route_selection.py`（道の選びへのつなぎ目。探索の土台から道の値を組み、`domain/route_finding.py`へ渡す）・`road_graph_context.py`（1回の生成の間、エンジン・道の選び・候補の組み立てが共有する状態`road_graph_context.py: RoadGraphContext`と順に通る交差点`road_graph_context.py: PlacedStops`、生成とルート編集が共に使う終点`road_graph_context.py: ResolvedEnd`、そこから区間・ノードを引く部品）・`road_graph_candidates.py`（選んだ経路を応答の候補へ組み立てる`road_graph_candidates.py: evaluate_routes`）・`route_generation_job.py`（生成の受け付け`route_generation_job.py: admit_route_generation`——混み合いなら断りを記録し、空いていればジョブを登録して枠へ入れる。空きの判定から起動までを1つの同期の関数に閉じる——と、生成のジョブの本体: 枠を待ち、候補に実際に適用した条件のエコーを添えて結果か失敗の文を記録する。結果の型`route_generation_job.py: RouteGenerateResponse`は応答の型でもある）・`generation_slots.py`（同時実行の枠と、枠を待つ待ち行列。プロセスに1つ）・`route_generation_setup.py`（エンジンの組み立てと評価条件の既定の解決。組んだエンジンで要求の対象の候補を作る段取り`route_generation_setup.py: generate_route_candidates`。道路網はここで生成ごとに1度だけ読んで`GraphService`へ渡し、生成の間はそれだけを切り出し、候補にその世代`network_revision`を付ける） |
| infrastructure | `cache_identity.py`（キャッシュ鍵の組み立て方の正本。手で書くリビジョンと、焼き込みSQL・列構成から導く署名を合成する。道路網の置き場の形の署名とタイル配信側の世代も同じ関数を使う）・`derived_data_meta.py`（派生データの世代と、今の派生の表を作った全ソースの取込。世代はバッチが中身を書き直すたびに進む単調カウンタで、デプロイを伴わない変化を表せる唯一の経路。配信するタイルのために生データの世代も一緒に読む） |
| api | `routes.py` |

探索が読む`road_edges`と材料のテーブル（ORMの宣言）・それを作るバッチは
[静的道路属性・タイル配信](static-road-attributes.md)の対象ファイル表が持つ。

road_graphエンジンは自前Road Graph（DB由来のノード/Edge）で経路計算する。探索の状態は
**有向区間**で、交差点でのターンに費用を付けられる（下記「探索の状態」節）。道を探す計算は、
道路網と一緒に作ってある近道の形に今の重さを入れて引く（下記「道の選び」）。
**コストの単位は秒**で、中身は「区間の所要時間 ＋ 代償の秒」（費目の帳簿の式。
[費用・材料](evaluation-scoring.md)「費目の帳簿の式」）。所要時間は走行モデル
（`domain/cycling_speed.py`、勾配・風・空気密度・路面から速度を解く）＋停止の待ち、ターンは遷移ごとに足す
——所要時間にはターンの時間（割合 × 待ち）、コストには遷移ごとの費用（下の「探索の状態」）。
止まる出来事（停止要因・曲がる所）は**止まる割合 × 止まったときの待ち**で時間に数え、同じ割合ぶんの漕ぎ出しの体力を
慣性の費目に書く（`domain/traffic.py: StopEvent`・`domain/cycling_speed.py: kickoff_extra_j`）。速度は区間の断面の点の間ごとに解いて区間の走行時間へ足し合わせる（`domain/elevation_profile.py`）
——平均勾配1つで解くと、登って下る区間が平地と同じ時間になる。点の間を走る順に勢い（運動エネルギー）を
持ち越し、速さがその点の間の釣り合いの速さに落ちるまでは踏み増さない（`domain/cycling_speed.py: _carried_spans`。標高の無い間の
すぐあとの点の間は、釣り合いの速さで入り直す）——持ち越さないと、上りの間の踏み増しだけが体力に積まれて
下りで戻らず、標高の小さな揺れや区間の中の短い上り下りを重く数える。区間をまたぐ勢いは、1つ前の区間の終わりの速さだけを引き継ぐ。
区間ごとの値は釣り合いの速さで入ったときのもので、1つ前の区間の勢いで変わる分（軽くなる向きが負）を遷移ごとに持つ
（`domain/cycling_speed.py: SegmentSpeedModel.ride_joined`。下の「探索の状態」）。点の間はリクエストに1回だけ平らな並びに詰め、レグごとに
その並びを1本のループで解く（点の間は区間の約2.5倍。開発機で、66万区間・点の間171万の1回が約140ms。遷移ごとの分も
合わせると、本番のVMで、94万区間・遷移290万の1回が約0.8秒）。
坂・向かい風・路面のどれで抵抗が増えても、同じ決まりで踏み増す（`domain/cycling_speed.py: _pushed_power`）。1Nあたりの踏み増しは
巡航速度（m/s）で止め、その条件で巡航速度を保つ出力を越えない（巡航の遅い人が登りや向かい風で巡航より速くならない）。走行モデルの空気抵抗は相対風速の
大きさ×進行方向の相対風速に比例し、横風は相対風速の大きさにだけ効く——同じ強さの向かい風ほどは
遅くならない。
空気抵抗の密度は、区間の標高（断面の値のある点の平均。値のある点の無い区間は海面の0m）の気圧を NASA Glenn Research Center
"Earth Atmosphere Model" の対流圏の式で出し、予報の地上2mの気温（MSM。風と同じ格子点・同じ時刻）で割って出す
（ρ = p / (0.2869 × (T + 273.1))）。予報を使わない計算（地図の凡例の換算）は15℃で解く。平地の出力の逆算は
標高0m・15℃の空気で行い、乗り手の出力を空気の濃さで変えない——同じ出力で、薄い所・暑い日は速く、濃い所・寒い日は遅く走る。
格子の地形の高さから道の標高への気温の補正と、天気による気圧の揺れは数えない。
風は予報の地上10mの値（MSM）で、走行モデルは乗り手の高さ（較正値。踏み増しの向かい風の効きの元の実測
Pérez Castro ら 2026 の風が自転車に付けた風速計の値なので、その高さに揃える）の風で解く。WMO-No.8 の式5.3 の2段の対数則で、
格子の側の粗度長 z0g で10mから60mへ上げ、道の側の粗度長 z0r で60mから乗り手の高さ h へ下ろす
（倍率 = ln(60/z0g)/ln(10/z0g) × ln(h/z0r)/ln(60/z0r)。向かい風にも横風にも同じ倍率が効く）。粗度長は土地被覆のクラスごとに
WRF `run/LANDUSE.TBL` の MODIFIED_IGBP_MODIS_NOAH の SFZ0（cm を m にする）を当て（表は`domain/wind_height.py: ROUGHNESS_LENGTH_M`）、
季節も WRF と同じく通る日の通日で決める（105より前か288より後が冬）。z0r は区間の周りの帯の土地被覆の割合で ln(z0) を平均したもの、
z0g は中点に一番近い MSM の格子点が同じ区間どうしの z0r の ln の長さの平均（格子点の範囲全体ではなく道の帯を数えるので、
市街・道路に寄って粗めに出る。格子の側の倍率は幅が小さく、効きの大半は道の側が決める）。
土地被覆の割合の欠けは、ほかの数値の材料と同じく取込範囲全体の平均の割合で埋め（`domain/road_network.py: MaterialFills`）、
どの区間にも土地被覆が無い道路網は開けた平地（0.03m）とする。粗度長は較正値の頭打ち（WMO-No.8 が式5.3 で補正してよいとする粗度長の上限。標準の模型ではない仮の定義）で抑える。格子の側の粗度が
全区間から決まるので、倍率は道路網が格子ごとに1回だけ求めて持ち（`domain/road_network.py: RoadNetwork.wind_height_factors`。
同時に来た要求も1本に並べて求める）、探索と地図のレンズは切り出した区間の材料（`domain/attributes.py: EdgeMaterialColumns.wind_heights`）
から同じ区間の同じ値を引く。乗り手の高さへ直した風は格子点に無い値なので、画面に数で出さず（[外部データソース](../../architecture/data-sources.md)「今の扱い」）、所要時間・費用・道の色分けにだけ使う。地図に出す風（矢印）は予報の10mの格子点の値のまま。

Edgeコストは「探索の材料の表（[費用・材料](evaluation-scoring.md)「探索の材料の表」）＋リクエスト時ベクトル計算」方式で
算出する——探索が実際に訪れたEdgeに対してPythonのコスト計算コールバックを都度呼ぶのでは
なく、対象bbox全体ぶんの
コスト配列をレグごとにnumpyで合成し、探索へは合成済みの配列をそのまま渡す（探索中にPythonの
関数フレームを作らない）。
標高（勾配）は派生済みの`edge_elevation`の断面から道路網の配列を作るときに出し、組み込み済み
（探索中にGSI API呼び出しは発生しない）。風と気温は、時刻ごとの予報で効く
（下記「区間を通る時刻」）。

### 既製の経路探索（pgRouting等）へ載せない理由

探索とコストの合成を自前で持つのは、**コストの材料と式がリクエストごとに変わる**ため。

- **pgRouting**（`pgr_dijkstra`・`pgr_trsp`等）はコストをSQLの列として受け取る。走行の模型と、材料から代償の秒への
  換算（[費用・材料](evaluation-scoring.md)）をSQLへ書き直すことになり、費用の式がPython（`domain/`）とSQLの2か所に割れる
  ——費用の軸を足す・変えるたびに両方を揃えることになり、地図のレンズと合わせて食い違いの源が増える。通る時刻の風のように
  要求ごとに値が変わる入力は、要求のたびに列ごと作り直して渡すことになる。
- 実行時にコストを渡せる既製エンジンも同じ所で止まる。GraphHopperのcustom modelが読めるのは取込時に
  焼いた値だけで、風・巡航速度・利用者の値のようにリクエストで変わる入力を持てない。Valhallaはコスト関数を派生させれば
  書けるが、それは費用の式ごとC++とそのタイルへ移すことで、費用の軸を足すのが管理APIの操作だけでは済まなくなる。

### 区間を通る時刻

風・気温・時刻で変わる交通規制は、いつ通るかで値が変わる。通る時刻はルートが決まるまで分からないので、2段に分ける。

- **道を探す時**は、出発する時の値を使う（`domain/road_costs.py: RoadCosts.unchanging`。その時に通れない所は、通れる一番早い時刻の値）。時刻を持ち回って
  探す形にしないのは、終点からさかのぼる道が到達時刻を知りえず、行きと帰りをつないだ重さが実際の重さとずれるため。
- **見つけたルートの重さ・所要時間・負荷と、通れるか**は、先頭から走って実際に着く時刻の値で決める（`domain/road_costs.py: RoadCosts.ride`）。着く時刻に
  通れない所があれば、その前後を通れる道でつなぎ直し（`domain/road_costs.py: RoadCosts.opened`）、つなげなければ出さない。

比べる・落とす・並べるのも、画面に出す値も後者で行うので、探す時の値のずれは「見つけ損ねる」側にだけ出て、出したルートの値は狂わない。
目標距離が無いルートの一番軽い道は、着いた時刻の値を読みながら1か所からたどって探す（`domain/road_costs.py: lightest_through`）。

### 時刻ごとのコスト配列（`domain/leg_costs.py`: `LegCostComposer`・`LegCostArrays`）

`_build_search_graph`は探索の材料の表・費用の軸の定義・0次フィルタ・`lazy_graph`行順の対応表をリクエストにつき1回だけ用意した`LegCostComposer`を作る。
値は、引く予報の時刻が替わる所（`domain/leg_costs.py: LegCostComposer.step_ends`）で区切った時間ごとに合成し、出発からの順に`RoadGraphContext.legs`に
並べる（この1つをレグと呼ぶ）。要る時刻まで足し、もうある分は作り直さない（`road_graph_context.py: cover_hours`）。前の生成の値は持ち越さない——
同じ要求には、前に何を作ったかによらず同じ候補を返す。

**レグごとに行うのは、時刻の風と気温に依る計算だけ**。時刻に依らない計算——走行モデルの出力と速度に
依らない抵抗（`domain/cycling_speed.py: SegmentSpeedModel`）・停止の待ち・道のストレスの代償——はリクエストに1回だけ求めて
使い回す。合成結果`LegCostArrays`は、費用・所要時間・引いた予報の時刻・交通規制の判定だけを持ち、
時刻で変わらない列（区分の材料・道のストレスの重さ）は合成器が1つだけ持つ。レグは表示の値を持たず、区間の表示（`domain/leg_costs.py: LegValues`）は
経路上の行だけを同じ時刻で合成し直して読む（`domain/leg_costs.py: LegCostComposer.values_at_rows`）——全区間ぶんの表示の値をレグごとに
持つと、区間数×レグ数ぶん膨らむ。予報の引き当て（風と気温）と乗り手の高さへの換算と風の分解（方位との差の三角関数）は、
走行モデルと区間の表示（向かい風の成分）と地図のレンズが同じ値を読む（`domain/wind_context.py: WeatherContext`）。

交通規制は2通りに持つ。レグの時間の間ずっと通れない区間と曲がりは、レグの配列の費用を無限大にする。着く時刻しだいで通れない所は、通れない時間の表
（`domain/leg_costs.py: LegCostComposer.closings`・`domain/road_costs.py: ClosedAhead`）で持ち、ルートを走る時に照らす。見込みより後に着くルートが出たら、
そこまで調べ直す。着く時刻の揺れは、較正値の幅だけ前後に広げて見る。

`TracedLoop.leg_of_edge`が経路上の各Edgeのレグ添字を運び（`road_graph_context.py: legs_along`）、`_build_segment_details`は
そのレグの時刻で合成し直した値を読む（探索と表示の一致、[設計原則](../../architecture/design-principles.md)10）。
区間の代償の内訳（軸ごと・好む道で下げた秒・避ける道で上乗せした秒）も、同じ合成し直しで求める。

探索範囲を覆う格子点ごとの時別の風と気温の予報（`WeatherService.get_weather_forecast_lattice`。格子点はMSMの格子点そのもの
（`domain/msm.py: MsmBlock`）で、探索範囲に依らない。各Edgeは中点に最も近い格子点の値を変えずに引く——ルートを出す前の地図も同じ点を引く。
中点が並びの外にあるEdgeは、端の格子点の値で計算する）は、利用者の値に依らずいつも効く。予報が読めなければ生成は失敗する（無風で探さない）。
仮定巡航速度は`RouteGenerateRequest.assumed_speed_kmh`（画面の既定`ASSUMED_SPEED_KMH`）でリクエストごとに送られ、走行モデルの巡航速度に効く。

### 較正値（走ってみて決める値）

ターンの秒数・停止要因の待ち・走行モデルの体格と機材の値・信号とみなす半径・候補の選び方の値（安全マージン・同じ道とみなす幅・
軽くするのを終える重さの差）は、抵抗1Nあたりの出力の増加（下）を除いて、実感や少ない実測に合わせて置いた値で、較正されていない。
代償の交換比（α・β）と道の区分の避ける・好むの倍率は、物理の較正値ではなく標準の人の好みの定義（[設計原則](../../architecture/design-principles.md)
構造仕様13）で、測りでは決まらないので、宣言の説明に出典の無い定義だと書く。**`domain/tuning.py`が唯一の宣言**で、消費者はそこから読む
（定数としても持つと二重になり、片方だけが変わる）。**値の正本は表`tuning_overrides`だけ**で、宣言は値を持たない
（id・名前・単位・効き方だけ）。

抵抗1Nあたりの出力の増加（`speed.extra_power_per_force`）は、坂での速さの実測が 2.4〜2.8 W/N を支える。オスロの709人・
49,358回の走行の区間ごとの速さ（Flügel ら 2017、TØI rapport 1557、表5.1）の上り1〜10%に、上限倍率なしで一番合う値は
巡航15.5km/hで2.4・20km/hで2.8 W/N。通勤者57人の出力計の回帰の登り1%あたり+27.228 W（Belikhov ら 2025、両地点）は、
総質量100kgで2.78 W/N。出力を抵抗で回帰した傾きは坂での速さの言い換えに近く、2つは同じ事実を見ている（独立の根拠ではない）。

担いで運ぶ速度（`speed.carrying_kmh`）は、階段を歩く速さの実測と基準を支えにした値で、自転車を担ぐ分は推測で置く。荷物を持たない人が
階段をふつうに上る水平の速さは、勾配30.5°で0.56〜0.71 m/s、35°で0.50〜0.64 m/s（Fujiyama・Tyler, "Free walking speeds on stairs:
Effects of stair gradients and obesity of pedestrians"、Pedestrian and Evacuation Dynamics 2010、表4の群ごとの平均。勾配24.6〜38.8°の4つの階段）。
避難の時間の計算に置く階段の歩行速度は、上り27 m/分（0.45 m/s）・下り36 m/分（0.6 m/s）（建設省告示第1441号、劇場・百貨店・共同住宅等の
用途。距離を水平で測るか勾配に沿って測るかは告示に書かれていない）。自転車を担いで階段を上り下りする速さの実測は見つからず、担ぐ重さで
遅くなる分は推測で、値はこの0.45〜0.6 m/sの間に置く。区間の長さは水平の長さなので、水平の速さをそのまま使い、上りと下りに同じ値を使う。

押し歩きの降り乗り（`turn.dismount_seconds`）は、出典のある実測が無く推測で置く。巡航から止まるまでの減速と、乗り直して巡航へ戻る
加速で失う時間に、降りる・乗り直す（ペダルに足を掛け直す）手間を足した値で、回り道との比べを逆転させるための大きさにはしない。
割合（`turn.dismount_share`）は、降りずに通れる道を押して歩く区分に入れないので、いつも降りる値にする。

較正値の宣言は「変えたとき効くまでに何が要るか」（`TuningEffect`）を持つ。これは
**「変えたのに効かない」を宣言として持つ**ためのもので、ほとんどは次のリクエストから効くが、
交差点の値を埋める派生バッチをやり直さないと効かないものもある
（どの値がどの効き方かは`TuningEffect`の宣言が持つ）。

**較正値ではない固定値は宣言へ載せず、値と根拠を隣り合わせで持つ**（置き場は
[directory-layout.md](../../architecture/directory-layout.md)の「判断の線」に従い、候補の選び方で安全マージン等から導く値は
`domain/route_rules.py`、資源の上限は使う側の`services/`のモジュール）——根拠の文はその値の隣にあってこそ読めるもので、
宣言へ写すと二重管理になる。載せない理由は
そのまま「なぜ画面から変えさせないか」で、物理定数を出すと模型を壊せ、資源の上限を出すと
本番を止められる。どちらに置くかを機械的に検出する仕組みは無く、数値を1つ置くときに書き手が
この線引きで決める。

**暗黙の前提**: 計算（domain）は較正値・道の区分・費用の軸の定義をプロセス内の全体から読まず、入口（services・batch・道具）が
1回の生成・応答ごとに写した束（`domain/model_settings.py: ModelSettings`）を値で受ける——管理APIが計算の途中で全体を書き換えても、
1回の計算の中で値が食い違わない。プロセス内に束ねる（import時に評価する・
dataclassのフィールド既定値に置く）と、実行時に変えた値が効かない。**プロセスを入れ替えても
直らない**——起動のたびに同じ順序で束ね直すだけで、表を読むのは全importの後だからである。
較正値をAPIスキーマの既定値へ書くのも同じ束ね方になるので、較正値は要求の欄にせず、生成のたびに入口で
写す（`services/route_generation_setup.py: assemble_route_generation_setup`）。

この前提を守るのは「書いた値がプロセス内の`TUNING_VALUES`まで届く」テスト（`tests/test_tuning_overrides.py`）で、
ほかのテストは置き場を書き換えず、テストの較正値から入力を組む。
**フロント側が値を送ってしまうと、この解決そのものが迂回される**ため、
画面から変える手段が無い値はリクエストへ載せない（`features/route/generationRequest.ts`）。

表`tuning_overrides`は、道の区分・費用の軸の表と同じく**行そのものが値**で、宣言にあるidの行が無ければ読めず、
起動しない。fresh bootstrap（CI・新規環境）では値を入れてから起動し、disaster recoveryはDBのバックアップから戻す。
読むのは値が取れるかだけで、宣言に無いidの行は読まない。読み込みは起動時だけで、プロセス内の値を**中身ごと差し替える**
（辞書を作り直すと、import済みの参照が古い辞書を指したままになる）。差し替えるのは`services/tuning_service.py`だけで、
派生バッチは別のプロセスのため、作り直しを始めるときに同じ表を読んで段へ値で渡す（`batch/derive_cli.py: STAGES`）。
管理APIで1件を書くときは、打った値をそのまま書き、確定したらその1件だけをプロセスへ差し替える。

較正値には**フロントが使うもの**もある（説明文に出す体格と機材の値等）。ビルド時生成物だけで配ると
管理画面から変えても次のデプロイまで届かないため、`GET /api/client-config`が
いま効いている値を運ぶ（起動時に1回取るものへ相乗りさせ、取得を増やさない）。運ぶ対象は
宣言から導き［利用者の画面の説明文に値を出すもの（`shown_to_users`。走行モデルの体格と機材の値等）］、生成物`route-generate-config.json`にも同じ宣言から
書き出す。フロントは生成物をidが在ることの突き合わせにだけ使い、**画面の設定を取れるまでの既定には使わない**
——取れるまではその値を使う機能を出さない（管理画面で較正したのとは別の値で黙って動かさない）。

書き込み口は`api/routers/tuning_admin.py`で、ほかの管理APIと同じ認可境界の内側に置く
（走行モデルの振る舞いを直接変えられるため）。**画面が並べる項目はこのAPIが宣言から導く**
——較正値を1つ足しても、APIにも画面にも書き足す場所は無い。名前に添える対象（どの路面の区分・停止要因の種別の値か）は、
値を使う側の宣言（転がり抵抗の表が区分へ当てた較正値は管理DBの道の区分、停止要因は`domain/traffic.py: stop_parameter_subjects`）から
`domain/tuning_labels.py: tuning_subjects`が引く——`domain/tuning.py`はそれらを読めない（循環する）ため、宣言の側に名前を写すと、
区分や種別の名前を変えたときに古くなる。書かせるのは種別が較正値の
ものだけで、範囲の外と、書いた後の全件が順の約束を破る値は422、宣言に無いidは404で断る。応答は各項目の「変えたとき効くまでに
何が要るか」も返し、画面が「変えたのに効かない」を出せるようにする。

### 地点を道へ寄せる（`road_graph_context.py: snap_point`）

置いた点（出発地・経由地・目的地）は、どれも同じ決まりで、**一番近い行き来できる道**へ寄せ、その道の近いほうの端のNodeから探す。交差点までの遠さではなく、
道の形までの遠さで選ぶ（`domain/road_shapes.py: RoadShapes.away_m`）——交差点で選ぶと、目の前の長い道より、隣の通りの交差点が選ばれる。

行き来できる道は、通れて、両端が互いに行き来できる一番大きな集まり（`road_graph_context.py: mutually_reachable`）に入る区間。一番近い道が孤立した小さな塊
（歩道橋・私有地内通路等）や一方通行の袋にあると、そこからはルートが出ない。切り出した範囲の外へ出た道は、外でつながっているとみなす。
出発地は、出発する時に通れる道だけから選ぶ。

寄せる距離に上限は置かない。道路網のある範囲の外の点は寄せず、切り出した範囲の外にもっと近い道がありうる時は、範囲を広げて探し直す
（`domain/errors.py: SearchAreaTooSmallError`）。一番近い道が行き来できずほかの道へ寄せた時、目的地だけはその座標を`corrected_destination`で返す
（目的地には画面のピンがあり、動いたことを見せる）。

## RoadGraphEngine（`road_graph_engine.py`）

戦略層が呼ぶ口はどれも`RoadGraphEngine`のメソッドで、道の選び（`route_selection.py`）と候補の組み立て
（`road_graph_candidates.py`）は、1回の生成の状態`RoadGraphContext`を渡して呼び出す。

自前Road Graphを`GraphService`経由で取得し、有向区間を状態にして
探索する。Edgeコストは対象bbox全体ぶんをレグごとに**1回だけnumpyで合成**し、探索へは
合成済みのnumpy配列をそのまま渡す
——探索中にPythonのコールバックを作らない（本ファイル冒頭「road_graphエンジン」節参照。
グラフ構造自体は必要になった時点でEdgeを実体化するlazy構築のままで、「lazy」が指すのは
グラフ構築であってコスト計算ではない）。

### `prepare(origin, points, radius_km)`

対象bboxは`domain/region.py: bbox_covering_points([origin, *points], radius_km + マージン)`の1通り。`points`は置いた点
（経由地・目的地）、`radius_km`はルートが矩形の外へ届きうる長さ
（`route_generator.py: _Order.reach_km`）。足りなければ`SearchAreaTooSmallError`が上がり、戦略層が広げて作り直す
（[戦略層](route-strategy.md)）。置いた点の無い周回は、出発地を中心にその長さの
円を覆う矩形になり、切り出しはその円に掛かる区間に絞る（`domain/region.py: SearchDisc`。矩形の隅は、どの方位の周回も
半径までしか届かないので読まない）。置いた点や送られた区間があるときは矩形のまま切り出す（点や区間が円の中心から外れて並ぶ）。ルート編集は送られた区間の両端の地点（取込範囲全体の道路網から引く）も`points`と同じく矩形に含める——
出発地のまわりだけで作ると、遠くを走る周回の区間が範囲の外になり、実在しない扱いで断られる。範囲は送られた区間から決め、
画面が送る距離を使わない。

`GraphService.get_search_slice`で探索範囲の区間（`domain/road_network.py: RoadSlice`）を受け取り、
`_build_search_graph`がその材料から探索の材料の表（`domain/search_materials.py: SearchMaterials`、材料のidごとに、切り出した
区間の順の値が連続する）・探索用グラフ（`domain/search_graph.py: LazyRoadGraph`）・レグのコスト配列を合成する`LegCostComposer`を、`_build_search_structures`がCSR・ターン構造を
リクエストごとに組む。データ未整備（取込の宣言した範囲の外）ならNoneを返し、呼び出し元
（`RouteGenerator`）が候補0件として扱う。

`_build_search_graph`は、まず気象の段で生成の時点の予報をまとめて読む（出発時点の風・時別の風の予報。ログの
`weather_ms`がこの段）。探索の材料の表は、切り出した区間の材料（`domain/road_network.py: material_arrays_of`。所要時間・
費用の式・0次フィルタが読んだ材料だけを、読まれたときに切り出す。分類の材料は語彙への番号のまま）から
`build_search_materials`で組む（ログの`materials_ms`。内訳は表への詰め直しの`stack_ms`）。表はキャッシュしない
——費用の軸の定義の入れ替えがそのまま次の生成に効き、定義の世代を突き合わせる仕組みが要らない。
続けて0次フィルタの除外と道の行ごとの避け方（`compute_search_exclusion`）と、要求の地図の印の走りたい帯に沿う区間と倍率
（`domain/map_marks.py: RideBandRows`。区間の両端が帯の線から幅の半分以内で、向きが描いた向きに沿う区間。帯は探索の範囲を
広げないので、範囲の外の帯は効かない）を決めて`LegCostComposer`を組む。コスト配列は、道の選びが要る時刻の分を費目の帳簿の式で合成し（[費用・材料](evaluation-scoring.md)「費目の帳簿の式」）、
`RoadGraphContext.legs`が保持する（上記「時刻ごとのコスト配列」節）。並行Edge
（同一Node間の複数Edge）は、`build_lazy_road_graph`が1本に絞らず全部を別の区間として持つ——コストはリクエストごとに
変わるため、トポロジを組む時点ではどれが軽いか決められない。`_build_segment_details`（区間表示）は区間の番号→切り出した
区間の行（`road_graph_context.py: slice_row_of`）で、同じ合成器から経路上の行だけを読む。

**走行モデルが読む入力は費用の軸の構成に依存しない**。読む材料は`domain/cycling_speed.py: travel_model_material_ids`が
1つに宣言し、探索の材料の表はその列をいつも持つ（欠けた表は組み立てで断る）。停止の回数・転がり抵抗の元の路面の見込み
（分類の材料なので分類の列で運ぶ）をそこから読み、勾配は材料ではなく表の断面の点の間（`elevation_spans`）から読む——
費用の軸が読む材料だけを運ぶ既定に任せると、道のストレスの軸を入れ替えた瞬間に所要時間の中身が静かに変わる。
見込みは語彙への番号の列で届き、転がり抵抗へ写すのは語彙の値ごとに1回だけ引いた表を番号で配る形になる
（開発機で100万区間あたり約0.02秒、リクエストに1回）。

### 探索の状態（`domain/turn_structure.py: TurnExpandedStructure`）

道を探す計算はどれも、状態を交差点Nodeではなく**有向区間**に取る。交差点で直進したか右左折
したかは「入る区間×出る区間」の対で決まり、Nodeを状態にすると表せないため。ターンは
進入・退出の方位差と交差点の通り方から止まる出来事を決め（`TurnCostSpec`。種類は`domain/stop_events.py: STOP_EVENT_KINDS`）、
遷移ごとに**時間**（`turn_seconds`。割合 × 待ち）と**漕ぎ出しの回数**（`turn_kickoffs`。重なる出来事は大きい方の1回）を持つ。
どちらも利用者に依らない（曲がり方4通り × 事実の組8通り ＋ 同じ交差点の中の表から引く）。
走る道から自転車を降りて進む道（押して歩く・担いで運ぶ区分。`domain/cycling_speed.py: SegmentSpeedModel.on_foot`）へ入る遷移には、
曲がり方に依らず降りて乗る出来事（`TurnCostSpec.dismount`。信号・一時停止と同じ止まる出来事で、待ちは乗り直すまでの手間と前後の減速・加速）を足す。
数えるのは入る所だけなので、降りて進む道が何本に分かれていても、出る所でも重ねない。漕ぎ出しは乗り直す1回で、入る所の曲がりの
漕ぎ出しとは大きい方を数える（降りて歩き出すので、曲がりで止まった後の漕ぎ出しは起きない）。押して歩く区間の中と、そこから出る遷移は漕ぎ出しを数えず、曲がりの減速も足さない（歩いて曲がるので減速は無いが、信号・一時停止の待ちは歩いていても要るので待ちの表の升は足す）。
Uターンは、待ちを足さず、漕ぎ出し1回と数える。禁じると行き止まりから出られない。
**費用**は区間の費用と同じく利用者ごとに変わりうるので構造に持たず、遷移ごとの配列として文脈（`RoadGraphContext.transition_cost`）
が持ち、探索へ値で渡す（時間に漕ぎ出しの代償を足したもの。`domain/ledger_costs.py: LedgerCosts.transition_costs`）。これに、
1つ前の区間の勢いで遷移先の区間が変わる分（`domain/leg_costs.py: LegCostArrays`の`momentum_cost`・`momentum_seconds`。風で決まるので
レグごと）を足す。折り返しと、押して歩く区間と標高の無い所のある区間の前後では足さない。自転車も対象で効いている曲がる所の規制（指定方向外進行禁止）が禁じる遷移は、レグの間ずっと効くならそのレグの遷移の費用を無限大にし（`road_graph_context.py: leg_turns`）、着く時刻しだいなら区間と同じ表で照らす。禁止は入る区間×出る区間の対に付くので、上下線の分かれた交差点の中の区間を通って2度曲がる形は禁じられず、規制は最初の分かれ道の曲がりにだけ写す。同じ道をすぐ戻る遷移はどの区間にも置き（無い所は`route_selection.py: _road_costs`が足す）、漕ぎ出し1回の代償を費用にする。到達の時刻と経路の所要時間は時間だけを足す。曲がる所の漕ぎ出しの代償は、
その費目を持つ軸の秒として内訳に入れ、走りたい帯の割り引きの分を除けば、所要時間と内訳の和が費用に合う。方位差は、入る区間の交差点へ入る直前の向きと、出る区間の交差点を出てすぐの向きの差で測る
（道路網の列`edge_end_bearing_deg`・`edge_start_bearing_deg`。区間の端から端の向きで測ると、交差点から離れた所のカーブが
交差点の曲がりに混ざる）。**曲がりの減速と下の待ちの表の待ちは、分かれ道（3本以上の道が集まる点）
でだけ足す**——分かれ道でない点は道のデータの継ぎ目で、そこでは道を選ばない。
道の本数は派生の`road_nodes.branch_count`（道路網の列`node_branch_count`）で、探索のグラフで進める道からは数えない——
向こうから来る一方通行の道や部分グラフの外へ出る道も交差点の道で、進める道だけで数えると、そうした交差点の曲がりが
継ぎ目に見え、待ちも案内も消える。
**曲がる所の時間は、曲がりの減速の層と待ちの表の和**（宣言は`domain/stop_events.py`）。
- **曲がりの減速の層**: 曲がり方（左・右）だけで決まる、曲がるために速さを落とす分。信号の有無によらず、曲がった頂点で数える（押して歩く区間の中と、そこから出る遷移では数えない）。
- **待ちの表**: 交差点の事実2つ（信号・大きさ）× 通り方の事実2つ（立場・動き〔直進・左・右〕）の升ごとの待ち。升は鍵の組み合わせから
  導き（`WAIT_PASSAGES`）、基準の通り方（上位の道を渡らずに直進。信号ありは道の側の信号の基本の待ちだけ、信号なしは何も起きない）だけは
  升を持たない。升の値は、基準より増える分。
  - 信号: 交差点が信号の交差点に入るか（道路網の列`node_signal_place`）。
  - 大きさ: 交差点に集まる道の最大階級が、通過交通のある階級（`MAJOR_CROSSING_MIN_RANK`。県道クラス以上）以上か。
  - 立場: 入る区間の階級が、交差点に集まる道の最大階級より下か（階級は`domain/traffic.py: highway_rank`で比べる）。大きさと独立に
    決めるので、自転車道（階級0）から生活道路（階級1）へ出る所は「小さな交差点で上位の道へ入る」升になり、その升の値で待ちを決める。
  - 交差点の事実は地図だけで決まり、通り方の事実は入る区間で決まる。判定はこれらの比べだけで、値（何秒足すか）は升だけが持つ。
  - 表にしたのは、待ちがこれらの組で決まり、それぞれ独立の層に分けると実走に合わないため。信号のある交差点で上位の道を渡る待ちは
    直進のときだけ大きく、二段階右折の待ちは立場によらない（実走で測った値）。ほかと絡まないと分かった要因は層として重ね、
    絡む要因だけを表の鍵に足す。
- **待ちの表は、信号のある交差点では1つの交差点で1回だけ引く**: 入る区間の始点も同じ信号の交差点（下の「交差点の信号・最大階級」）
  の分かれ道なら、同じ交差点の中を進む区間とみなして表を引かない（曲がりの減速は数える）。上下線の分かれた道を渡ると、信号の
  頂点を2つ続けて通るため。始点が分かれ道でなければ（信号の交差点は半径で点を入れるので、すぐ手前の道の継ぎ目も入る）数える。限り:
  - 見るのは入る区間1本だけなので、信号の頂点の間に信号の無い頂点を挟む交差点は2つの交差点に数える（頂点は信号の点からの
    半径で交差点に入るので、交差点の中の頂点はほとんど入る）。
  - 頂点は半径で交差点に入るので、信号の交差点のすぐ手前の脇道の交差点も信号として引きうる（関東の本番で、県道クラス以上の信号の
    頂点のうち、信号の点がその交差点のもの〔頂点の上か、集まる区間の上〕でないものは2.3%）。
  - 上下線の分かれた上位の道へ下の階級の道から右折すると、表は1つ目の頂点の直進で引くので、右折の升より少なく出る。
  信号の無い交差点は頂点ごとに引く（上下線の分かれた道は片側ずつ）。

頂点が入る信号の交差点は道路網の配列の頂点の欄（`RoadNetwork.node_signal_place`）で、派生の`signal_place_nodes`から写す
（下記「交差点の信号・最大階級」節）。入らない頂点は信号なしで読まれ、安全側に倒れる——信号なしとして扱えば横断の費用が付く。

グラフは辺基準へ物理的に展開せず、遷移は`SearchGraphStatics`のCSRから導く。

遷移ごとに、待ちの秒と並べて案内する曲がりの種類（直進・左折・右折・Uターン。`TurnKind`）も持つ（`turn_kind`）。待ちの秒と
案内は同じ方位差と同じ分かれ道の判定から1か所で決め、経路の曲がる所の案内（`turns_along`、下記「候補の曲がる所」）はこの
種類を読む——案内のために方位差を数え直すと、探索が「曲がった」と数えた所と案内がずれる。案内が待ちの分け方と違うのは
浅い分岐だけで、直進とみなす幅の内側でも、同じ点からよりまっすぐに近い道へ進めるなら、道なりでない方へ進む遷移として
符号で左右を案内する（待ちは足さない。直進とみなす幅の内側は、車の流れを横切らずに入れる角度のため）。

#### 候補の曲がる所（`RouteCandidate.turns`）

候補は、経路が分かれ道で曲がる所（左折・右折・Uターン）を経路の順に持つ（`domain/turn_structure.py: turns_along`）。分かれ道は、
上の待ちと同じく3本以上の道が集まる点で、分かれ道の無い点の曲がり（道なりのカーブ・データの上で道が途中で切れて
いる点）は入れない——そこで「曲がる」と案内すると、道なりに進むだけの所で利用者を迷わせる。浅い分岐で道なりの方
（いちばんまっすぐに近い道）へ進む所も入れない。上位の道を渡る・入る待ちは、左右の曲がりで
ないので案内に入れない。距離は始点からの道のりで、正本は`domain/route.py: along_route_km`（線の点ごとの道のり
`point_distances_m`をEdgeの境界の点で読む）。区間の点ごとの道のりも同じ線から切り出すので、画面が線の点ごとの道のりで
数えるルートの上の位置（`frontend/src/lib/routeDistance.ts: routeStretches`）と同じ物差しになる。地点は曲がった先の区間の始点。曲がる所ごとに、その交差点に集まる道のうち経路が入る道・出る道でない道の、
交差点から離れる向きを持つ（`domain/turn_structure.py: other_roads_at_turns`。曲がり方の絵に入らない道として描くための値）。道は隣のノードで
1本に数え、交差点から進めない一方通行の道も入れる（見える道として交差点にある）。部分グラフの外の道は数えない。
曲がる所ごとに、曲がった先の区間が自転車を降りて進む（押して歩く・担いで運ぶ）区分かも持つ（`RouteTurn.on_foot`。判定は`domain/cycling_speed.py: SegmentSpeedModel.on_foot`）。

#### 候補の経由地の道のり（`RouteCandidate.waypoint_distances_km`）

候補は、置いた経由地を通る所の始点からの道のり（線の点ごとの道のりと同じ物差し）を、置いた順に持つ。画面はこれを道のりのグラフの
番号つきの目印にする。見つけたルートが置いた点を置いた順に通る所を探して決める（`domain/loop_routing.py: waypoint_offsets_along`）。ルート編集の
経路も同じ。1つでも通らなければ（ルート編集で経由地を通らない道に替えた等）空にする——並びの何番目が何番目の経由地かを崩さないため、
通らない経由地だけを抜かない。経由地の道は、道の始まりを通る所を数える。

#### 候補の経由地の道のつなぎ（`RouteCandidate.road_joins`）

候補は、経由地の道ごとに、画面に見せた線から外れて近くの道でつないだ所の数を、置いた順に持つ（[戦略層](route-strategy.md)「経由地の道」）。

### 番号と区間の鍵（探索範囲の中の持ち方）

探索範囲の中では、ノードは切り出しの中の番号（`RoadSlice.nodes`の添字）、区間は探索用グラフの番号
（`LazyRoadGraph.edge_rows`の添字、`TracedLoop.data`もこの番号列）で持つ。区間の文字列の鍵
（`edge_id`、`domain/graph.py: edge_id_of`）とノードの鍵は、**経路に載った区間の分だけ**番号から作る
（`lean_edge`・`node_key_of`）——範囲全体ぶんの鍵や区間オブジェクトを作ると、範囲の区間数に比例した
メモリを生成のたびに払うため。クライアントが送り返す鍵（ルート編集の区間）は`lazy_index_of`が番号へ戻す。
道路網に無い区間は番号を持たない（None）。

探索用グラフ・CSR・索引・ターン構造はキャッシュしない（リクエストごとに組む）。範囲ごとに
キャッシュすると範囲の数だけ常駐が積み上がり、コンテナのメモリ上限へ届くため。生成をまたいで持つ値も無い
（同じ要求には、前の生成によらず同じ候補を返す）。

同じ道を逆に走る区間は`SearchGraphStatics.reverse_edge`（`domain/search_graph.py: reverse_edge_indices`）から引く。

### 道の選び（`route_selection.py: select_routes`）

選び方の考え方は[戦略層](route-strategy.md)「見つけて、選ぶ」が持ち、ここには計算の仕組みだけを書く。

**近道の表**（`domain/shortcut_costs.py: ShortcutCosts`）: 区間どうしの一番軽い道を数万組も引くので、1組ずつ探すと検索の時間の大半がここにかかる。
道路網と一緒に作ってある近道の形（[道路網の配列](road-network.md)）から探す範囲の分を切り出し、検索ごとに今の重さを入れて引く。
引く重さは一番軽い道の重さそのもので、近似ではない（表の値は単精度なので、丸めの分のずれは`ShortcutCosts.rounding`で見込む）。

- 1か所から全部の区間まで（と、その逆）は`ShortcutCosts.reach`、何か所分かを範囲を絞って一度に引くのは`ShortcutCosts.spread`、2つの区間の間の道は
  `ShortcutCosts.way`。ルートを量る時に何度も引く組は、区間ごとの行を使い回す（`domain/shortcut_costs.py: ShortcutRows`）。
- 近道の形には、その場で折り返すつながりが無い。折り返す道は、使う側が2つの道をつないで比べる。

**同じ道かの見分け**（`domain/route_dots.py`）: 道に等間隔に点を置き、横の幅以内に相手の点があるかで見る。高さは見ない。1本のルートの中の戻りにも、
ルートどうしの似かたにも、同じ計算を使う。

**スレッド**: 表を作る・ルートを量る・替えるのは、使えるCPUの数だけのスレッドで並べる（JITはGILを放す）。結果は、終わった順ではなく渡した順に使うので、
スレッドの数に依らない。

### `evaluate_loops`（実ジオメトリ取得・評価）

選んだ全候補ぶんの区間を、番号から`lean_edge`で1回ずつ作る（形と断面の点は道路網の配列から付け、
DB は読まない）。
そのあと候補ごとに経路をたどって費用と時刻を求め（`road_graph_candidates.py: _ride`）、応答の候補へ組み立てる（`road_graph_candidates.py: _build_candidate`）。
`road_graph_candidates.py: _build_segment_details`は、レグの時刻で経路上の行だけを合成し直した値を読み（上記「時刻ごとのコスト配列」）、Edge単位の区間（`domain/route.py: EdgeSegment`）の列へ組み立てる（標高・路面等の表示専用
フィールドはEdge単位の軽量な計算のまま）。Edge単位の区間は経路の道の数だけ作るので pydantic のモデルにせず、応答のモデルはビンでだけ作って検証する
（区間ごとに作ると、長い経路で評価の段の別スレッドの計算の約3分の1を占めた）。

**戻り値は入力の`traced`と同じ件数・同じ順**（位置で対応づける契約）。戦略層は
`TracedLoop.data`の中身を知らないため、どの候補がどの`TracedLoop`由来かを位置以外で
突き合わせられない（印と並びの値の対応づけがこれに依存する）。件数がずれても候補が消えるわけでは
なく、印・ラベルだけが静かに入れ替わるため結果からは気づけない。

## domain層

### `domain/search_graph.py`

- `LazyRoadGraph`/`build_lazy_road_graph`: 探索用グラフ。区間の始点・終点（ノード番号）の配列から組み、
  区間の番号（`edge_rows`の添字＝探索の状態）は`(始点, 終点)`の昇順に並ぶ。`edge_rows`が番号→元の行
  （切り出した区間の順）を結ぶ。探索はコストをnumpy配列のまま受け取る（探索中に
  Pythonのコールバックを作らない設計の核心）。並行Edge（同じnode対の重複辺）も1本に絞らず、元の行の順に
  別の区間として並べる（コストはリクエストごとに変わるため、組む時点ではどれが軽いか決められない）。
  区間の両端は切り出し（`domain/road_network.py: slice_rows`）が必ずノードの行を持つ形で作るため、ここでは確かめない。
- **`CsrGraphStructure`/`_build_csr_structure`・`SearchGraphStatics`/
  `build_search_graph_statics`**: `LazyRoadGraph`と同じNode/区間の番号を持つ
  CSR（圧縮行格納）**構造のみ**（Edge重みは持たない）。区間の番号が既に`(始点, 終点)`の昇順のため、
  行ごとの範囲を数えるだけで組め、各行の中は終点の昇順になる。`SearchGraphStatics`は
  この構造とEdge実距離配列（m）と、区間ごとの同じ道を逆に走る区間の番号（`reverse_edge`。道の番号
  （`domain/road_network.py: edge_key`）で並べ替え、同じ番号の行きと帰りの2本を組にする。並行Edgeがあっても
  別の道は組にならない）を束ねる。Nodeへ着く区間の表（転置）は、要る所が読んだときだけ
  `domain/search_graph.py: CsrGraphStructure.arriving`が作る。辺基準グラフの遷移は`build_turn_expanded_structure`が
  CSRの3配列から導くため、Node対からCSRエントリ位置を引き直す整列キーは持たない。
- **列の型（`domain/search_graph.py: SEARCH_INDEX_DTYPE`・`domain/search_graph.py: EDGE_VALUE_DTYPE`）**: 生成1本が持つ配列は
  区間の数に比例し、1回の生成が切り出してよい区間の上限はその大きさから決まる（`services/graph_service.py: BYTES_PER_EDGE`）ため、区間・遷移ごとの列を狭い型で持つ。CSRとターン構造の番号の列は
  `SEARCH_INDEX_DTYPE`（実データ規模のNode・Edge・遷移の数はその値域に対して桁違いに小さい）、区間・遷移ごとの値（探索の材料の表の
  材料の値、レグの費用と所要時間、ターンの待ち）は`EDGE_VALUE_DTYPE`で持つ。**足し合わせはfloat64で行う**——探索の
  ラベル・経路に沿った積算・軸ごとの代償の和は、1本ずつの値を読んでfloat64へ足す。値の列を狭い型のまま掛け合わせると結果も狭い型に
  なるため、合成と走行モデルは読んだ値をfloat64へ広げてから計算する。

### `domain/turn_structure.py`

- **`TurnCostSpec`/`TurnExpandedStructure`/`build_turn_expanded_structure`**:
  状態＝有向区間・辺＝ターンの遷移構造（「探索の状態」節参照）。`CsrGraphStructure`と
  同じくEdge重みは持たず、遷移とターンの秒だけを持つ。グラフを物理的に展開せず遷移を
  `CsrGraphStructure`から導く。
  区間の端のそばの方位（道路網の配列の欄。形から決まらない区間は配列を作るときに両端の頂点から埋めてある）・
  区間と頂点の階級（道路網全体で数えた値）・方位差と分かれ道か（待ちの分け方を決め、分けた種類ごとに`TurnCostSpec`の秒を引く）と、交差点の通り方
  （信号・大きさ・立場の組。並びは宣言の鍵から導く）が入力になる。
  **ターンの費用に効く入力はすべて引数で必須**——既定を持たせると、渡し忘れが
  「待ちの表の升が引かれない」構造を黙って作る。

### ルート生成のJIT

- **焼く所（`domain/route_kernels.py: compile_route_kernels`・`domain/search_graph.py: kernel_array`）**: JITは`cache=True`で、
  コンパイル結果をJITを定義したファイルの隣の`__pycache__`に置き、別のプロセスはそこから読む。イメージの組み立て
  （`backend/Dockerfile`）が`compile_route_kernels`で焼き、入れ替えたコンテナの最初のルート生成はコンパイルを待たない。小さな道路網で本物の検索を動かして
  焼くので、検索が呼ぶJITを足しても、焼く側に書き足さずに済む。numbaは引数の型（dtype・並び・読み取り専用か）ごとに
  別々にコンパイルするため、道の値の配列は`kernel_array`で1つの型へ揃える——揃えないと、焼いたものと型の違う呼び出しが本番で初めてコンパイルを払う。
  焼き漏れは、焼いたあとの別のプロセスで生成を動かして見る（`backend/tests/first_generation_after_baking.py`）。
- **GILを放す**: Pythonから呼ぶJITは`nogil=True`でコンパイルする。エンジンは生成の重い段（コストの合成・
  探索用グラフの派生物・置いた点と目的地の寄せ・道の選び・送られたルートの確かめと突き合わせ・候補の組み立て）をどれも`services/generation_slots.py: run_step`（`asyncio.to_thread`）の先で流すので、その間もイベントループ（地図のタイル・
  ジョブのポーリング）と、同時に走るほかの生成が止まらない。スレッドは`asyncio.to_thread`の既定のプールを
  タイルのディスクI/Oと共有する——1回の生成は段を順に待つので、同時に使うスレッドは同時の生成の上限
  （`config.py: Settings.generate_max_concurrent`）の数まで。道の選びだけは、その段の中でさらに自分のスレッドを使う。
  キャッシュが効く条件（CPUの型・元のファイルの更新時刻）は[tech-stack.md](../../architecture/tech-stack.md)
  「デプロイの反映確認」節。

### `domain/graph.py`

- `LeanEdge`（dataclass）は**確定した経路の区間の分だけ**作る向きを持つ枝（A→BとB→Aは別の枝）。
  探索は区間の番号で動き、このオブジェクトを作らない。DBの区間を指す`(osm_way_id, segment_index, forward)`は
  必ず持つ。形（`geometry`）と断面の点（`profile`）は、作るときに道路網の配列の行から付ける
  （`domain/road_network.py: edge_shape`・`edge_profile`）。
- 区間とノードの文字列の鍵（`edge_id_of`・`node_key`）と、区間の鍵の読み戻し（`parse_edge_id`）は
  ここだけが持つ。APIが運ぶ鍵とDBの`(osm_way_id, segment_index, forward)`の対応がここで決まる。地図のフィーチャーの鍵（向きを
  持たない、同じ道の続いた区間の範囲）は、フィーチャーの単位を決める`domain/road_features.py: feature_key_of`・`parse_feature_key`が
  持つ（読む番号の上限は、区間の鍵の詰め方`domain/road_network.py: edge_key`の`MAX_KEYED_WAY`・`MAX_KEYED_SEGMENT`）。

### `domain/route.py`

- `Coordinates`・`RouteSegmentDetail`（`road_classes`は道の区分のレイヤごとに、区間の中で値が同じまま続く部分を並べる。`avoidance_stretches`は避け方の倍率を決めた行ごとに、
  区間の中の長さと足し引きした秒を、区間で最初に通る順に並べる。`stops`は区間にある止まる所〔停止要因の種類と右左折〕の数を多い順に並べる。停止要因の数は
  費用と同じ材料から取り〔`domain/leg_costs.py: LegCostComposer.stop_counts_along`〕、前後の区間が半分ずつ持つ境目の所は先に通る区間の1か所にし、出発点が内側にある場所〔頂点の欄`RoadNetwork.node_stop_kinds`〕は数えず
  〔`domain/traffic.py: places_passed`〕、
  数の無い道は費用と違って平均で埋めない）・`EvaluatedRoute`（エンジンが評価した経路。費用・代償の内訳と、走りたい帯ごとに帯に沿って通った長さ`ride_band_km`を持つ）・`RouteCandidate`（`EvaluatedRoute`に
  応答のid・種類・印を足したもの）・`PenaltyBreakdown`（代償の秒の内訳とその和。地図のレンズと同じ1kmあたりの量は区間と候補が内訳と距離から導く。区間とビンと候補が同じ形で持つ）。
- `aggregate_segments_into_bins`（Edge単位の区間`EdgeSegment`を500mのビンの`RouteSegmentDetail`へ畳む）・`_merge_segment_bin`・`merge_penalty_breakdowns`（代償の秒は足す）。
  **`RouteSegmentDetail`のフィールドは、ビンへの畳み方（`BIN_FIELD_MERGERS`）を必ず宣言する**。`_merge_segment_bin`は
  この表だけからビンを組み立てる。候補の代償の内訳は、丸める前のEdge単位の区間から足す（丸めたビンを足すと、丸めの分が積もる）。
  区間の線と点ごとの道のり
  （`point_distances_m`）は、境界の点を経度・緯度で比べて重ねずにつなぐ（境界の点は前後の道で標高が違いうる）。まとめた点は
  前の道の点を採り、前の道の点が標高を持たず次の道の点が持つときだけ次の道の点を採る（`domain/route.py: merge_shared_point`）。
  区間の続く坂の斜度（`domain/route.py: steepest_signed_percent`）は、道の一番急な登りと下り（区間の標高の表。点の拾い方と間引き方は
  [標高](elevation.md)「断面の点の拾い方と間引き方」）のうち急なほうを走る向きの符号つきで持ち、ビンへも一番急なもので畳む
  （`domain/route.py: _merge_sustained_gradients`）。区間の平均勾配は登って下る区間で打ち消し合うので、区間の小窓の「最大」は
  この値を読む。区間の平均勾配（`average_gradient_percent`）は道の平均勾配（区間の標高の表）で、ビンへは値のある道の距離で
  重みづけて畳む（`domain/route.py: _merge_average_gradients`）。
  道の区分（`road_classes`）は平均せず、中の区間の部分をつないで隣どうしの同じ値を1つにまとめる（`_merge_road_classes`）。
  宣言の無いフィールドは
  `domain/route.py`の読み込み時に落ちる——放っておくと、型でも例外でも現れないまま
  APIからは「そのフィールドだけ既定値（空・null・0）」に見える。母集団は型を問わずモデルの
  全フィールドから引き、表のキーを引く（型で絞ると、`dict[...] | None`や既定値つきの
  数値・文字のフィールドが静かに外れる）。
- **ルートの線（`geometry.coordinates`）は、道の形の点（OSM の点）に断面の点（標高の折れ目。[標高](elevation.md)「断面の点の
  拾い方と間引き方」）を差し込んだ点の並び**で、点は RFC 7946 の位置（標高のある点は[経度, 緯度, 標高]、無い点は[経度, 緯度]。
  https://www.rfc-editor.org/rfc/rfc7946 の 3.1.1）。点ごとのルートの始まりからの道のり（m）は、点と同じ並びの別の配列
  `point_distances_m`で持つ（RFC 7946 は位置を3つより伸ばさないよう求める）。差し込みと道の形の点の標高は
  `domain/route_line.py: _edge_points`が決め、道の断面は道の形と一緒に道路網の配列から読む。
  区間の線と道のりは、ルート全体の線からEdgeの境界で切り出す——別に組むと、区間と全体の点がずれる。
  区間は、点ごとの手前の勾配（`point_grades_percent`）も点と同じ並びで持つ。勾配は丸める前の断面から出し、標高の読み違いとして
  勾配に数えない間は値を持たせない（`domain/route.py: _counted_grade`）——点の標高から画面が計算し直すと、近い点の間が標高の端数だけで
  急に見え、数えない間も坂に見える。
- **`RouteCandidate.node_ids`は経路が通るNodeを`edge_ids`より1件多く持つ**
  （`node_ids[i]`が`edge_ids[i]`の始点、末尾が終点）。
- **`RouteCandidate.edge_ids`は畳む前の経路そのもの**（`_build_candidate`が
  `edges_in_path`から起点順に載せる）。`segments`は約500m単位へ畳まれてEdgeと1対1に
  ならないため、経路の同一性を判定できるのはこちらだけ。**ルート編集で送り返す経路もこのidの列で
  受け取って評価し直す**——ステートレスのため、経路の指定はこの形でしか受けられない。


### `domain/geo.py`・`domain/errors.py`

`geo.py`は球面三角法の地理計算——2地点の球面距離と初期方位角、それを多数の地点へまとめて求める配列版、
角度から方位の呼び名への変換（例: `haversine_distance_km`・`compass_label`）、距離を度の幅へ直す目安（`KM_PER_DEGREE_LATITUDE`・`km_per_degree_longitude`と、SQLの前置フィルタの箱を距離の判定より必ず広くする`degrees_covering_m`）——と、1地点に最も近い点を球面の距離で選ぶ`nearest_point_index`（観測所・情報提供地点の最寄りはここを通る。点が1つも無ければNone）を持つ。緯度・経度の値の範囲（`Latitude`・`Longitude`）もここが持ち、`Coordinates`・`BoundingBox`・HTTPの要求の緯度経度がこの型で書く。方位の呼び名は
16方位の並び（`SIXTEEN_POINT_LABELS`）1つだけを持ち、8方位（`COMPASS_LABELS`）はその1つおきとして導く——アメダスの
16方位の風向（`infrastructure/jma_amedas_client.py`）もこの並びを引くので、同じ向きが画面の場所によって違う名前にならない。`LatLon`（`Protocol`）・
`LatLonPoint`（`NamedTuple`）は`Coordinates`（Pydantic、API境界の入力検証用）を経由
せずに緯度経度を扱うための軽量な構造的型で、最近傍ノード探索のような
ホットパスがバリデーションコストを避けるために使う。方位の呼び名と2地点の距離は画面も同じ計算を
持つので、境界を含む入力とこのモジュールの答えを`scripts/cross_language_expectations.py: geo_expectations`が
表にして生成物へ出し、画面のテストが全行を通す（置き場と作り方は[testing-frontend.md](../../../.claude/rules/testing-frontend.md)
「パターン11」）。

`errors.py`は`RoutingError`と`SearchAreaTooLargeError`を持つ。`RoutingError`は
`RoadGraphEngine`・`RouteGenerator`が経路探索の失敗を表すのに共通で使う。
`SearchAreaTooLargeError`は経路が無いのではなく読み込む範囲が広すぎることを表し、
`RoutingError`とは別の型にしてある——利用者へは「範囲を狭めれば作れる」と伝えるため、
経路の失敗と同じ扱い（候補ごとの失敗として数える・502）に混ぜない。

## API（`api/routers/routes.py`）

| エンドポイント | 内容 |
|---|---|
| `POST /api/routes/generate` | 202を即座に返す非同期ジョブ投稿。受け付け（`services/route_generation_job.py: admit_route_generation`）が`asyncio.create_task`でジョブ本体（`services/route_generation_job.py: run_route_generation_job`）を起動し、タスク参照を`services/generation_slots.py: GenerationSlots`が保持する（`BackgroundTasks`だとレスポンス送出の失敗でジョブが起動せず、記録したジョブが待ちのまま残る） |
| `GET /api/routes/generate/{job_id}` | ジョブの状態・結果を取得（`job_registry`、サーバー再起動で失われる）。`wait_seconds`を渡すと、終わるか、切り上げれば見せられる本数（`showable_routes`）が渡した値から変わるまで（上限まで）待って返す |
| `POST /api/routes/generate/{job_id}/finish` | 探すのを切り上げ、見つけたルートで終えるよう頼む（`services/generation_slots.py: GenerationSlots.finish`）。軽くする計算の途中でも効く。見せられるルートがまだそろっていない・終わった・知らないジョブでは何もせず204 |
| `POST /api/routes/generate/{job_id}/more` | 終わった生成の続きを探すジョブを起こし、202で`job_id`を返す（`api/routers/routes.py: search_more_routes`）。続きの材料（`infrastructure/job_registry.py: JobDone.sequel`）は頼むたびに打ち切りまでの時間を数え直す（`infrastructure/job_registry.py: renewed_sequel`）。同じ生成に重ねて頼むと、前に頼んだ続きを取り消す。続きが終えると材料は続きのジョブへ移り、渡し終えた生成へ頼むと、材料を持つ先（`infrastructure/job_registry.py: sequel_holder`）から続ける。持っていない・続けて探せないときは`domain/errors.py: SequelExpiredError`の410。材料を作ってから道路網・道の重さが変わっていたら、続きのジョブが`sequel_lost`を立てた失敗で終わる |
| `DELETE /api/routes/generate/{job_id}` | 生成をやめる（`services/generation_slots.py: GenerationSlots.cancel`）。待ちに並んでいればその場で抜け、作っている途中なら計算の段の切れ目で止めて枠を返す。やめたジョブは`domain/errors.py: GENERATION_CANCELLED_MESSAGE`の失敗として残る。終わった・知らないジョブにも204 |

- **バックグラウンドジョブはリクエストスコープのDBセッションを使えない**。
  ハンドラへは開き方（`api/dependencies.py: get_route_generation_setup_opener`）を注入し、ジョブは要求の条件を
  束ねた開き方を`services/route_generation_setup.py: generate_route_candidates`へ渡す。そこが独立したセッションを開き、
  対象（長さの指定あり・なし・今のルートの変更）で分岐して候補を作る。ジョブの受付（`services/route_generation_job.py: admit_route_generation`）と
  応答の組み立て（`services/route_generation_job.py: generate_route_response`）は、ルーターでなくジョブの側が持つ。
- **エンジンを組むのは`services/route_generation_setup.py: assemble_route_generation_setup`だけ**。ルート生成の
  ジョブとテストのどれもここを通り、省略された評価条件（利用者の値・巡航速度・避け方）の既定もここで1度だけ決める。
  エンジンは既定を持たず、解決済みの値だけを受け取る——既定を2か所で持つと、経路ごとに
  違う条件で探すことになり、しかもどちらも正常に見える。
- **画面の操作で届く上限の外れは、日本語の文で断る**（`domain/route_request.py: _request_error`）。
  例: 経由地の数・経由地と目的地の遠さ・地図に描いた線の長さ。画面は422の文を結果欄へ
  そのまま出すため、組み込みの制約の英語の文（`ValueError`なら「Value error, 」の前置き）が利用者に見える。
  件数の制約は契約（OpenAPI）に載せるため残し、制約より先に動く検証（`mode="before"`）で日本語にする。
  画面から届かない値は組み込みの文のままにする。
- ジョブ失敗時、想定した失敗は`api/failure_replies.py: failure_reply`の文を返し、決め方に無い例外だけは汎用の文を返す
  （例外の文は接続先・SQLを含みうる）。その例外はERRORで、例外の種類と呼び出しの段だけをログに残し、例外の文は
  座標・OSMのidが混じりうるので載せない（`services/route_generation_job.py: run_route_generation_job`）。

### 同時実行の枠と待ち行列

- 同時に走る生成は`config.py: Settings.generate_max_concurrent`の数まで。それを超えた投稿も202で受け付け、ジョブは
  待ち（`queued`）のまま受け付けた順に枠の空きを待つ。待てる数（`config.py: Settings.generate_max_queued`）を超える
  投稿はその場で429、待てる時間（`config.py: Settings.generate_queue_wait_seconds`）のうちに枠が空かないジョブは
  混み合い（`domain/errors.py: GENERATION_BUSY_MESSAGE`）の失敗にする。どちらの断りも`/api/debug/stats`の429拒否数に
  数える（投稿時の断りと待ちの時間切れは、カテゴリを分けて数える）。
- **生成の途中でスレッドへ移す段（重い計算・天気の格子のようなファイルの読み込み）は`services/generation_slots.py: run_step`で走らせる**（`asyncio.to_thread`と同じだが、ジョブが取り消されても段を最後まで走らせてから止まる）。`asyncio.to_thread`のまま取り消すと、スレッドは計算を続けたままジョブが枠とメモリの取り置きを返し、同時に走る計算が上限を超える。
- 受け付けの数は、受け付けて終わっていないジョブの数で数える（`services/generation_slots.py: GenerationSlots`）。枠はジョブの中で取り、
  取れたときだけ`finally`で返す。結果を持つ時間（`infrastructure/job_registry.py: JOB_TTL_SECONDS`）で打ち切る（道を探している間なら、探すのを切り上げて見つけたルートを返す。`services/generation_slots.py: SearchCut`）。待ちと
  生成を合わせて数える（その時間を生成物`route-generate-config.json`で問い合わせの打ち切りとして配るため）。
- 1件の検索には、サーバーの都合の上限（`config.py: Settings.generate_search_seconds`）を置く。枠を取ってから数え、過ぎたら探すのを切り上げて
  見つけたルートを返す。目標距離のルートが1本も見つからないうちに過ぎたら、時間内に作れなかったと返す（`domain/no_route_reasons.py: OUT_OF_TIME_REASON`。距離の指定が無いものとしてのルートにも替えない）。長い検索が枠をふさぎ、待っている人が作れなくなるのを防ぐ。
- 値の根拠: 走る分と待てる分の和は、同時に頼む10人まで断らない数。1件の上限は、測った条件（周回30kmの、経由地が0・1・3つ）が全部、最後まで
  探し終えられる長さ。待てる時間は、前に並ぶ人の全部が検索を上限まで使う時の長さ（待てる数÷同時に走る数×1件の上限）。検索の前後の段の分は含まないので、
  全員が上限まで使うと、最後の人は混み合いで断られうる。この和が、結果を
  持つ時間に収まる。どれかを変える時は、ほかも決め直す。

## 交差点の信号・最大階級（`batch/derive_nodes.py`が埋める）

ターンの費用が読む信号の交差点（`signal_place_nodes`。頂点が入る交差点の番号）は
派生バッチ`derive_nodes.py`が埋める（バッチ自体は[静的道路属性・タイル配信](static-road-attributes.md)
の管轄。ここには探索側から見た前提だけを書く）。頂点の階級は、道路網の配列を作るときに、そこへ入る区間と出る区間の
一番高い階級を道路網全体で数える（`domain/road_network_build.py: node_max_ranks`。部分グラフの外へはみ出した上位の道も数える）。

**信号の有無はノード単位でしか表せない**。信号での基本の待ちは停止密度の材料が走行モデルへ運ぶ
（`domain/traffic.py: stop_count_material_ids`）ため、ターン側が足すのは、曲がりの減速と、待ちの表の升（基準の通り方より増える分。上の「探索の状態」）だけ。升は入る区間と
交差点と出る区間の組で決まり、Edgeへ畳み込むとどちらの端の信号か・どの道から入りどこへ出たかが失われて区別できない。

信号の点は交差点そのもののノードではなく流入路ごと・横断歩道位置ごとの別ノードとして描かれる
ため、信号の点を`stop.cluster_distance_m`でまとめて交差点にし、点（頂点も種別の付いた点も）は`osm_node_id`の一致ではなく
信号の点からの半径（較正値`signal.match_radius_m`）で交差点に入れる。2つの交差点に入る点は一番近い信号の点の交差点に入る。
曲がる所の信号・道の側の信号の数（数の段）・地図の信号の点は、どれもこの交差点を読む。**半径は結果を大きく動かす**——広げるほど「信号あり」とみなすノードが増え、そのぶん
ターンの費用が下がる（幹線が集まる交差点で信号ありとみなす割合は、10mで37.4%・60mで67.9%まで
変わり頭打ちが無い）。較正されていない値である。管理画面で変えた値は、派生を`nodes`の段から作り直すまで効かない。

**暗黙の前提**: この半径は、信号の点どうしを1つの交差点にまとめる距離（較正値の`stop.cluster_distance_m`）とは別の値
として持つ。問うていることが違う（あちらは「この2つの信号は同じ交差点か」、こちらは「この点はこの交差点のものか」）。

## 暗黙の前提のまとめ

- **風の場所と時刻の粒度**: 風は上記「時刻ごとのコスト配列」のとおり、見つけたルートが実際に着く時刻で引くが、
  風の場所の違いは予報の格子（MSMと同じ細かさ）までで、それより細かい差（谷筋・ビル風）は入らない。道を探す時は
  出発の時の値を使う（上記「区間を通る時刻」）ので、途中で風が変わる日は、もっと軽いルートを見つけ損ねることがある。
