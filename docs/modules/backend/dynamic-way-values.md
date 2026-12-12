# レンズ・道ごとの値の配信（backend）

## 責務

ルートを出す前の地図が道を塗る値（費用の軸のレンズ）を道の形に載せたタイルと、押した道の窓の値を配り、路面タイルが焼く地図の線の
層の値を求める。配信の単位は路面タイルと同じ選び方のフィーチャー（同じ道の続いた区間のうち、載せる値が
全部同じものをつないだもの。[static-road-attributes.md](static-road-attributes.md)「路面タイルが1フィーチャーとして焼く単位」）で、道の窓は
押した所に近い道の口が返す鍵（`feature_key`。区間の範囲）で引く。ルートの線は区間の値で塗るので、ここは読まない。

**対象ファイル**

| レイヤー | ファイル |
|---|---|
| domain | `way_value_formula.py`（中立の式の木の型と、numpyでの評価）・`gradient.py`（道を辿る向きを走行方位で選ぶ木と、勾配の桁）・`lens_values.py`（タイルのフィーチャーと辿る向きで網の行を束ね、1kmあたりの代償の秒にする・地図の式の木・押した道の区間の秒と事実）・`lens_equivalents.py`（色の物差しの緑の端〜赤の端を、事実の値で刻んだ段にする）・`lens_total.py`（総合のレンズのidと、軸ごとの値から総合を出す決まりと、レンズの値の丸めと段の境目の切り下げ。ルートの線も読む）・`feature_materials.py`（地図のフィーチャーごとの材料の型と、押した道の小窓へタイルの名前で出す材料）・`time_frames.py`（時刻で変わる値のコマの型と、範囲と、印からコマを引くこと）・`road_features.py`（地図のフィーチャーの区間を道路網の配列から選び、載せる値の同じ隣り合う区間をつなぐこと（範囲・押した所の近く・押した鍵）と形と、配列の行と道の向きに走った材料と、地図の線の層の値） |
| services | `lens_service.py`（タイル1枚のレンズの値と、押した道のレンズの値と事実）・`region_service.py: RegionService.encode_lens_tile`（レンズのタイルを路面タイルと同じ焼き方で組む）・`region_service.py: RoadInspectorService`（道の窓）・`time_frame_service.py`（時刻で変わる値（路面タイル・レンズ）のコマの一覧と、要求の印を判定の時刻へ戻すこと） |
| api | `region.py`（`GET /api/region/lens-tiles/{lens_id}/...`・`POST /api/region/road-inspector`）・`dependencies.py`（`dependencies.py: get_lens_service`・`dependencies.py: get_road_inspector_service`） |


## 地図へ配る式の木（`domain/way_value_formula.py`）

地図の値のうち走行方位で変わる部分を、地図のライブラリに依らない演算の木（`WayValueFormula`。値の木1つで、値がNaNの道は値が無い）
で配る。地図は道ごとの材料を向きに依らずに1回取り、地図を回すたびに木で値を求め直せる。木の型はAPIの応答
（`GET /api/cost-axes`の`map_lens.formula`）に載り、OpenAPIから画面の生成型へ流れる。値の約束（欠けた値・真偽・剰余・丸め）は
`domain/way_value_formula.py`のモジュールのdocstringが持つ。

- **辿る向き**: 道ごとの材料は道の向き・逆向きに辿った値と道の向き（始点から終点の方位）で、走行方位でどちらを読むかを
  `domain/gradient.py: travel_direction_formula`が選ぶ。道路は道路に沿ってしか走れず、方位が決められるのは「どちら向きに
  辿るか」だけ——角度差を係数に掛ける（cos投影）と、同じ道の値が方位次第で薄まる。
- **走行方位が無い（ルートの前の地図）か、指定方位に対して直角に近い道路は、両向きのうちきつい向きの値にする**（辿れる向きが
  1つならその向き）。ルートの前はどの道もどちら向きに走るか決まらず、直角付近はその道をどちら向きに辿るかが決まらない。決めない色（紫）で塗ると、北を上にした地図で街区の道の1〜3割がそれになり、何を表すか
  読めない。平均にすると急な坂が緩く見える。きつい向きなら「どちらへ曲がってもこれ以下」と読める。幅は較正値
  （`gradient.perpendicular_band_deg`）で、木を組むときに読む。地図は一覧の木で塗るので、変えた幅は画面を読み込み直すと効く。
  道の窓（`domain/lens_values.py: painted_direction`）は、地図と同じ木に同じ値を入れて、塗っている向きを選ぶ。

## 費用の軸のレンズ（`domain/lens_values.py`・`services/lens_service.py`）

地図のレンズは総合と費用の軸ごとで、どれも**1kmあたりの代償の秒**で塗る（軸ごとはその軸の分だけ、総合はその和。ルート生成と
同じ利用者の値——つまみ`strength`と倍率`multipliers`のクエリ——で求めるので倍率がそのまま映り、足すと総合になる）。タイルの
SQLと式の木の材料では作れない体力（走行の模型）を、backendが道ごとに求めて配る。

- **探索と同じ所から読む**: 値は、取込範囲全体の道の網（`infrastructure/road_network_store.py: current`）の有向の区間について、
  探索と同じ部品——走行の模型の入力（`domain/leg_costs.py: travel_inputs`）・道のストレスの1kmあたりの重さ（`domain/leg_costs.py: burden_weights`）・
  軸ごとの代償の秒（`domain/ledger_costs.py: LedgerCosts.penalty_by_axis`）・欠けを埋める取込範囲全体の平均——で求め、
  フィーチャーと辿る向き（道の向き・逆向き）ごとに足して長さで割る。値を求めるのにDBは読まない（タイルに組むのは路面タイルと同じSQL。下記「API」）。避け方の倍率は道の値ではなく、曲がる所の漕ぎ出しは
  来た道と曲がる向き（通る道筋）で決まるので入れない。
- **フィーチャー**: 路面タイルと同じ選び方でタイルに掛かる区間を選び（`domain/road_features.py: map_edges`。タイルの鍵をタイルどうしで
  突き合わせる読み手は無いので、道の全区間は読まない）、生成が通りうる区間ごとに値を求め（`domain/lens_values.py: lens_features`）、
  色の元の値（両方の向きの値と区間の道の向き）が全部同じ隣り合う区間を1本につなぐ（`domain/road_features.py: map_features`）。
  向きも同じ区間だけをつなぐので、つづら折りや環状の道でも、地図が走行方位で選ぶ辿る向きが区間ごとの向きと食い違わない。区間の値を
  ほかの区間と均さないので、一部の区間の値はどのズームでもその区間だけに出る。
- **向き**: 地図の向きでどちらを塗るかは式の木（`domain/lens_values.py: lens_way_formula`）が選ぶ。地図を回しても取り直さない。
  生成が辿らない向き（一方通行の逆と、路面タイルのコマの時刻に自転車も塞ぐ向きの規制が効く向き。`domain/road_features.py: travel_rows`）は
  値を載せず、道の窓もその向きを出さない。
- **条件**: レンズごとに、値が変わる走る条件だけを配る（`domain/lens_values.py: lens_conditions`。体力の軸は費目の式が読む入力で決め、
  道のストレスの軸は区分の材料なら条件を持たず数値の材料なら向きだけ、総合は無効の軸も含めてどれかの軸が変わる条件）。風の時刻
  （レンズのコマの印`frame`。設計原則の構造仕様18）と巡航速度（平地の出力が決まる）はそのレンズが依るときだけ要求へ載せ、走行方位で変わらないレンズは塗る向きを選ばない
  （`domain/lens_values.py: map_lens`。一方通行の道も辿れる向きの値で塗る）。載せない条件では値が変わらないので、口は時刻を今、速度を画面の既定で求める。
  風は区間の中点に最も近い予報の格子点の、指定時刻の値を引く（探索と同じ選び方。格子は区間の中点を覆う範囲で引く）。
  レンズのコマ（`services/time_frame_service.py`）は風の予報の正時の前後30分ずつで、印は予報の版と正時から作る（同じコマの
  要求は同じ風を引き、持ちを分け合う）。予報が入れ替わる前の印と終わったコマの印は断る（口は409）。風を読めない・予報の範囲の外の
  時刻は、地図のレンズでは無風で求めずに失敗する（`MsmUnavailableError`。口は503）。道の窓は下の「道の窓」の値の箇条のとおり失敗しない。
  そのコマの風が前に出た予報のもの（最新のrunの終わりから先）かは、コマの一覧がコマごとに配る（`domain/wind.py: wind_frames`。
  どのタイルも同じ予報から引くので、タイルごとに配らない）。
- **段**（`domain/lens_equivalents.py: lens_bands`）: 軸の定義は、色の物差し（緑の端と一番濃い赤の端を軸の事実の値で。
  `domain/cost_axes.py: LensScale`）を持つ。端の値は較正で、本番の定義が持つ。`GET /api/cost-axes`は、緑から赤までを事実の値で較正値の数に刻んだ所に
  境目を置いた段（境目は標準の人・標準の利用者の値・無風の1kmの道の秒を、地図の道の値の桁の刻みへ切り下げたもの（`domain/lens_total.py: lens_band_edges`）で、緑の端の道の値以下の境目は置かない——緑の端の道はいつも最初の段に入る。段に名前を付けない——地図は色で大小を見せ、色の理由を文で言わない）を配る。事実の値の道を同じ費用の式へ
  通して秒を求める——別の換算の式を持たない。物差しはどの軸の定義にも要る（路面の抵抗の軸と区分の軸は、端を区分の鍵で書く）。レンズの量の名前と単位
  （`domain/cost_axes.py: LENS_QUANTITY_LABEL`・`domain/cost_axes.py: LENS_UNIT`）は、生成物`route-generate-config.json`で画面へ配る。
- **応答はプロセスの中で持つ**（`services/lens_service.py: new_response_cache`）: 応答のタイルのバイト列を、バイト数の上限つき
  （`services/lens_service.py: RESPONSE_CACHE_BYTES`。生成以外のために取り置くメモリ（`services/graph_service.py: RESERVED_BYTES`）の内側）で持ち、使われていないものから
  押し出す。鍵は`infrastructure/cache_identity.py: dynamic_tile_key`が組み、応答が読んだ道路網の置き場の名前（`road_network_store.py: directory_name`）・
  較正値と費用の軸・道の区分の定義の署名（`cache_identity.py: model_settings_signature`。管理APIで差し替えると変わる）・レンズ・タイル・
  値を変える入力（利用者の値と、載せる道を決める規制の効き方と、レンズが依るときだけ巡航速度と風）を入れる。規制の効き方は、路面タイルと
  同じくタイルが描く区間に当たる規制の効き方の印（`domain/road_features.py: drawn_regulation_variant`）で表す。風は予報の版（注入した天気の`services/weather_service.py: WeatherService.forecast_version`）と、
  時刻に最も近い予報の1時間のコマと、今の正時（予報を読む範囲の始まり。範囲の外へ出た時刻に前の持ちを返さない）で表す。
  形（コードの版）は鍵に入れない——持ちはデプロイで空になる。欠けを埋める道のストレスの重さの平均は全区間を数えるので、道の網・
  区分の列・道のストレスの軸の費目の組ごとにプロセスに1つ持つ（`services/graph_service.py: network_burden_fills`）。段の目安は
  利用者の値（つまみと倍率）で変わるので、要求ごとに求める。
- **タイルは路面タイルの道のうち、生成が通りうる区間をどれも持つ**: 生成が通りうるかは、要求の路面タイルのコマの印`road_surface_frame`
  （画面の出発の時刻を含む路面タイルのコマ。省くと時刻で変わらない規制だけ）の時刻に、路面タイルが0次ハードフィルタの名前を焼かないか
  （両向きとも規制で塞がる区間も焼く）で決め（`domain/road_features.py: routable`）、焼く区間は載せない——載せると、地図が通れない道と
  描く道を負荷の色で塗る。今の一覧に無い印は断る（口は409）。どちらの向きにも値の無いフィーチャーは鍵だけを持つ道として載り、地図はそれを値の無い
  道として描く。値は`domain/lens_total.py: round_lens_values`で丸める。ルートの区間と候補の1kmあたりの値も、丸める前の秒と長さから求めて同じ丸めに通すので、
  本当の値が本当の境目以上の道は、丸めたあとも切り下げた境目以上になる（地図・ルートの線・候補の帯で、その段以上の色になる）。

## 道の窓（`services/region_service.py: RoadInspectorService`）

道を押したときの窓（`POST /api/region/road-inspector`）は、押した所に近い生成が通りうる道（`POST /api/region/roads-at`が返す
フィーチャー）の、押した道の一次属性（`highway`・タグ）と、**押したフィーチャー**（送られた鍵の範囲の区間。押した線と同じ範囲。
`domain/road_features.py: routable_feature_of`）の代償の秒を返す。秒は地図のレンズと同じ行ごとの秒を押したフィーチャーの区間の
長さぶん足したもので（`services/lens_service.py: LensService.inspect`）、窓のために別の評価を持たない——窓の秒を長さで割ると、
押した線の区間の地図の色の値を長さで均したものになる。

- **値**: 押したフィーチャーの両方の向きの総合と軸ごとの秒、塗っている向き（押した範囲の両向きの値を長さで均したものと範囲の向き
  ——1区間ならその区間の向き、つないだ範囲なら両端から見た向き、両端が同じ点の環状の範囲は始まりの区間の向き——を、要求の
  `lens_id`のレンズの地図と同じ式の木へ入れて選ぶ。`lens_id`が無ければ総合の木。押した範囲の中で地図の塗る向きが分かれていれば、
  範囲で選んだ向きになる）、軸ごとの元の
  事実を、要求の`cost_preference`で返す。事実は`domain/leg_costs.py: axis_facts`が作り、その軸の換算
  ルールが読む値を1つ——登坂は押した区間の辿る向きの登り、停止は止まる回数
  （止まる出来事を漕ぎ出す回数に換え、欠けを埋めた、探索と同じ量）、路面の抵抗と区分の材料の道のストレスの軸はその軸の秒に一番効いた
  区分の名前、数の材料の道のストレスの軸はその軸の秒に一番効いた区間の材料の値（名前と単位は材料の宣言）。向かい風は事実を載せない（乗り手の高さへ直して平均した風は格子点に無い値で、
  [外部データソース](../../architecture/data-sources.md)「今の扱い」が画面に出さないとする）。求められない事実は載せない。数えない（無効の）軸は秒も事実も載せない。
  風を読めないとき（予報を読めない・要求の`wind`が偽）は、風で変わる軸（出発時刻を走る条件に持つレンズの軸）の秒と事実と総合を載せず
  （総合は`null`）、風に依らない軸の秒と事実だけを返す——今の風や無風で求めた値を出発時刻の値として出さない。
- **要求**: 押したフィーチャーの鍵・走行方位・時刻・路面タイルのコマの印・巡航速度・地図が塗っているレンズ・風を読むか（出発時刻の風の
  コマが無ければ偽）を本文で受ける（押した位置をURLに残さない）。道は鍵の道の番号で引く。鍵の形が違うか、道が見つからないか、鍵の区間が
  配列に無い・路面タイルのコマの時刻に生成が通らない区間（上の「タイルは路面タイルの道のうち」と同じ判定）を含めば`null`。

## API（`api/routers/region.py`）

| エンドポイント | 返すもの |
|---|---|
| `GET /api/region/lens-tiles/{lens_id}/{z}/{x}/{y}.pbf?speed_kmh=&frame=&road_surface_frame=&strength=&multipliers=&disabled_axes=` | 路面タイルと同じz/x/yの、焼く値が同じ続いた区間をつないだ形に、フィーチャーごとの道の向き・逆向きの1kmあたりの代償の秒と道の向きをプロパティで載せたMVT（レイヤー名は生成物`region-tile-config.json`の`lens.layer_name`）。知らないレンズは404 |
| `POST /api/region/road-inspector` | 上の「道の窓」 |

- 道の形は、路面タイルと同じSQL（`infrastructure/road_tile_sql.py:
  ROAD_SURFACE_TILE_MVT_SQL`）で焼く——路面タイルの線にぴったり重なる。鍵と値の無い材料は載せない。フロントは路面タイルとは別の
  ソースとして読み、地図の式で道の値を求める（[map-axis-coloring.md](../frontend/map-axis-coloring.md)「レンズの線」）。
- 路面・点のタイルと同じレート制限・座標検証を共有し、レンズの値は同時実行の上限のsemaphore
  （`api/routers/_tile_http.py: region_tile_semaphore`、`config.py: road_tile_max_concurrent`）も共有する（レンズのタイルも組むのにDBを使い、
  タイルごとの計算はルート生成と共有のスレッドの置き場を使うので、同じ上限で待たせる）。道の窓は押すたびの
  単発の要求なので専用の上限を持つ。

## タイルの材料（`domain/road_features.py`）

タイル1枚ぶんの区間は道路網の配列から選び（`domain/road_features.py: map_edges`）、区間ごとの材料を同じ配列から引き
（`domain/road_features.py: feature_materials`）、読み手が載せる値の同じ隣り合う区間をつないで形を組む
（`domain/road_features.py: map_features`・`feature_lines`）——どのフィーチャーがタイルに入るかと、その値と形を、ルートが読むのと
同じ配列だけで決める。路面タイルが焼く地図の線の層の値（`domain/road_features.py: road_layer_columns`・`road_surface_features`。
`services/region_service.py: RegionService.get_road_surface_tile`が読む）は、区間の材料に
区分の列（`domain/road_classes.py: class_columns`）を読むたびに当てて求める——配列に区分を含めないので、区分を書き換えても配列を
作り直さずに済む（路面タイルは区分の書き換えのあとに捨てて焼き直す。`infrastructure/region_tile_cache.py: discard_region_tiles`）。

- 値は区間の一番若い行の値で、どれも道の向き（形の始点から終点）に走った値。逆向きにしか走れない一方通行の区間も、逆向きの行の
  勾配の符号を返し、登りの量を下りの量に読み替える（`domain/road_network_build.py: along_way`）。道1本にまとめた値は持たない。
- 配列に行の無い道（端点のノードが無く配列が落とした区間と、そういう区間しか持たない道）は、ルートが通れないので地図にも描かない。
- 配列に無い材料（テストの道路網）は、値の無い列として読む（`domain/search_materials.py: ColumnsOrEmpty`）。
