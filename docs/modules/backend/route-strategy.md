# ルート生成の戦略層・候補の並び（backend）

## 責務

1回の生成の骨組み（探索の土台→前段→仕上げ→評価）を組み、距離の有無で仕上げの戦略を選び、返す候補を並べて
id・種類・最速の印を付ける。探索の中身（中継点の選び方・帰りの探索・評価）は`RoadGraphEngine`のメソッドを呼ぶだけで、
その実装は[ルート生成エンジン・経路探索](routing-engine.md)が持つ。

**対象ファイル**

| レイヤー | ファイル |
|---|---|
| domain | `no_route_reasons.py`（候補を1本も返せないときの、利用者へ見せる理由の文。戦略層は理由をここから選んで返すだけで、文を持たない。道を選ぶ設定で結果が変わりうる理由は、変えてみる設定として道路のまとまり`domain/map_display.py: ROAD_OVERLAY_GROUP`の名前を名指す） |
| services | `route_generator.py`（戦略層。生成の骨組みと、距離の有無で分かれる仕上げの戦略） |

## 戦略層（`route_generator.py: RouteGenerator`）

`RouteGenerator`は`RoadGraphEngine`を直接受け取り、そのメソッド（`prepare`・
`select_loop_turnarounds`・`trace_fixed_points`・`evaluate_loops`等）を呼ぶだけで、探索の内部には
立ち入らない。候補の中身（`TracedLoop.data`・前段の結果`FixedLegs`）もエンジン固有の形として読まない。

**探索して候補を作る生成は、どれも1本の骨組み（`RouteGenerator._generate`）を通る**: 探索の土台（`prepare`）→
前段（`engine.trace_fixed_points`。出発地から置いた経由地を置いた順に区間ごとのA*で結び、区間ごとの道・最後の固定点・
実距離と、仕上げが向かう終点を持つ。経由地が無ければ出発地で止まる）→ 仕上げの戦略（最後の固定点から先の経路を選ぶ）→ 評価と集約
（`_evaluate`）→ 戦略の並べ方とラベル（`_label`）。仕上げの戦略は距離の有無で分かれる:

| 戦略 | 入口 | 何を解くか |
|---|---|---|
| 距離あり（`_DistanceFinish`） | `generate_loops` | 決めた長さを走り切る周回・寄り道。下の中継点（折返し点）の選び方・走った道を避けた帰り・距離の厳格フィルタ |
| 距離なし（`_NoDistanceFinish`） | `generate_via_waypoints` | 置いた所へ良い道で向かう。最後の固定点から終点までの代わりの道と、終点が出発地と違えば最速の1本（下の`generate_via_waypoints`） |

**周回は、終点が出発地と同じ目的地ルートとして扱う**。周回か目的地ルートかは目的地の有無ではなく、前段が決めた終点の
Nodeが出発地のNodeか（`road_graph_context.py: FixedLegs.closes`）の1つの判定で決め、目的地を置かない要求と、目的地が出発地と
同じNodeへ寄る所に置いた要求を同じに扱う（終点の基準点も置いた出発地に揃え、同じ候補を作る）。この判定で分かれるのは、
経由地の無い周回の近道（[ルート生成エンジン](routing-engine.md)「`select_loop_turnarounds`」の「経由地の無い周回」のリング）・方位の名前と逆回り・種類と名前・最速の基準線を含めるか、だけである。
距離も経由地も無く終点が出発地と同じ要求は、出発地のすぐ隣で折り返すだけの経路しか作れないので断る——目的地を置かなければ
要求の検証が、目的地が出発地へ寄るなら（道路網に寄せるまで分からない）距離なしの仕上げが、同じ文
（`domain/route_request.py: NOTHING_TO_GENERATE`）で断る。目的地を寄せ直したときの`corrected_destination`は、周回になっても
同じく寄せた地点を返す（寄せ方は終点が出発地かに依らない）。

どちらの戦略を使うかは要求の検証（`api/routers/routes.py: RouteGenerateRequest._resolve_target`）が型
（`domain/route_request.py: RouteTarget`）で1回だけ選び、生成の組み立て（`services/route_generation_setup.py: generate_route_candidates`）は
型ごとの入口へ渡すだけで、距離の有無を見直さない。どちらの戦略も、自由に選ぶ部分（最後の固定点から中継点・中継点から
終点）だけが、それまでに走った道すべて（前段の区間を含む。同じNode対の逆向きも）を避ける——帰りと同じ罰
（`domain/route_search.py: retrace_penalized`、禁止ではない）を置いた写しで木・帰りを探す。前段の区間どうしは避けずに素直な道で結ぶ
（遠回りすると置いた点の間が利用者の思う道でなくなる）。距離ありでも置いた点は型が運び、生成の入口`generate_loops`の`points`で渡る。
1回の生成は、段ごとの所要時間（`prepare_ms`・`fixed_ms`・`finish_ms`・`evaluate_ms`・`total_ms`。評価の中は
向きの選び・区間の組み立て・ビン・まとめ・区間の形の後付けに分けて`evaluate_ms`の後ろの括弧に並ぶ。`road_graph_context.py: RoadGraphContext.evaluate_steps_ms`。距離ありの周回の候補をたどる段`trace_ms`の中は、中継点1つの帰り・中継点どうしの下界と探索・中継点2つの帰りの探索に分けて後ろの括弧に並ぶ。`road_graph_context.py: RoadGraphContext.trace_steps_ms`）と戦略の中間結果の
減り方、候補ごとの周回の形の測り（同じ道を2度目に走る距離の割合`repeated`・出発地から一番遠い所の直線距離÷全長`reach`・囲む面積÷全長²`enclosed`。`domain/loop_routing.py: loop_shape`）を持つ1行で残り、候補が0件ならWARNINGになる。

候補の形は費用（所要時間と代償の秒。利用者のつまみと倍率で変わる）で決まる（フロンティア方式）:
起点からの一対全最短経路木（費用）で目標距離の半分付近に到達する折返し点を
選び、往路と別の復路を探索して周回にする。距離は目標±許容（目標の距離に対する割合の較正値から
`domain/route_search.py: distance_tolerance_km`が決める長さ。長い目標ほど広い）の厳格フィルタで、費用とは混ぜない（1つの数字へ合成すると、比較不能な2つの釣り合いを係数が勝手に
決めてしまう）。

**中継点は、周回の見込みの1kmあたりの費用の安い順に試す**（`domain/route_search.py: order_by_cost_per_km`）。経由地の無い周回でも
終点（出発地）への逆向きの木を作り、点ごとの見込みを「往路と帰りの費用の和÷長さの和」にする。帰りの木を作らずに往路だけで
並べると、往路は易しいが帰りの重い点が上位に来る。帰りの木が届かない点（一方通行・時間で変わる規制で戻れない点）は帯に入れない
（`domain/route_search.py: turnaround_band`）——見込みが求まらず、組み立ても帰りの道が無いで落ちる。並べた点を、採った点と往路が重なりすぎるもの・近すぎるものを飛ばしてプールに
採る（[ルート生成エンジン](routing-engine.md)「`select_loop_turnarounds`（中継点・折返し点選定）」）。距離は帯（リング）に入るかで
切るだけで、並びには混ぜない。

**経由地の無い周回は、中継点2つの周回（出発→1つ目→2つ目→出発）も組み立てる。** 1つの折返し点で戻る周回は往路が出発地からの
費用最小の木の経路に限られ、木の経路がまっすぐ外へ向かう網では全長の約半分まで出て戻る細長い形にしかならず、出発地の近くを回る
道を通らない。1つ目は往路の長さが目標の較正値の範囲（`domain/route_search.py: two_relay_first_range_m`）に入る点を見込みの順に
並べ、先に採った点から近すぎる点を飛ばす（`domain/route_search.py: two_relay_firsts`）。2つ目は1つ目ごとに、1つ目からの木を
「打ち切りの1kmあたりの費用×長さの上限」から1つ目までの費用を引いた値で、点ごとに出発地へ戻る費用の下界も足して打ち切って探し
（打ち切りの内側の2つ目は、打ち切らない木と同じ見込みで同じ順に並ぶ）、3つの区間の和が帯に入る点を見込みの順に並べる（`domain/route_search.py: two_relay_seconds`）。打ち切りの1kmあたりの費用は、1つの形の合格が
`max_routes`件に届いたときだけ、その中で一番高いもので、届かなければ打ち切らない——届いていればそれより高い2つの形は候補に入らず、
届かなければどの2つの形も候補の空きを埋めうる。1つの形を先に組み立てて、打ち切りを決める。

組の数は段ごとに2倍にする（`services/route_generator.py: next_pair_counts`）: 1つ目・1つ目ごとの2つ目の数を
`services/route_generator.py: PAIR_START_COUNTS`から始め、段ごとに1つ目と2つ目を交互に（1つ目から）倍にする。両方を倍にすると組の数が
段ごとに4倍になる。1つ目を出し切ったあとは2つ目だけを倍にする。前の段で組み立てた組は作り直さない。増やした段で2つの形の最安の
1kmあたりの費用が下がらなければ（または組を出し切ったら）止める。

**中継点の前後の探し直し（`RoadGraphEngine.shortcut_relays`）は周回を多くは縮めるので、中継点は目標を較正値`search.relay_selection_stretch`の
倍だけ伸ばして選ぶ**（リングも2つの形の帯も伸ばした目標から作る）。組み立ての段では目標の下限を割ったものだけを落とし、上限は
探し直したあとで見る。探し直しは時間がかかるので、残りうる周回にだけ当てる。

**候補は、1つの形と2つの形を、組み立てた周回（探し直す前）の1kmあたりの費用の安い順に1つの列にする**（`RoadGraphEngine.loop_cost_per_km`）。
列の上から、中継点ごとに組み立てを探し直し、利用者の目標±許容に入る最安のものを、採った候補と似すぎていなければ（`is_loop_too_similar`）採り、
`max_routes`件にする。止める条件・打ち切りの値・並びは探し直す前の費用で決めるので、1つの形が`max_routes`件そろい2つの形がどれもその
最高値より高いと、探し直しで帯から外れた分を埋める周回が無く、本数が`max_routes`に届かないことがある。全方位が等距離・同じ易しさの網では、1つの形と2つの形の値がそろい、どちらが先に来るかは決まりを持たない。

```
RouteGenerator.generate_loops(origin, distance_km, distance_tolerance_km, max_routes, points)
        │  骨組み（_generate）へ、距離ありの仕上げ（_DistanceFinish）を渡す
        ▼
  engine.prepare(origin, points, radius_km)
        │  1リクエスト分の共有準備（Road Graph構築等）。失敗時はNone→候補0件
        ▼
  engine.resolve_end(context, destination)
        │  終点（目的地を寄せたNode、無ければ出発地）と、目的地を寄せ直したときの座標を決める
        ▼
  engine.trace_fixed_points(context, waypoints, end)
        │  前段。置いた経由地を順に結び、終点を仕上げへ渡す。
        │  経由地が無ければ区間を結ばず出発地で止まる。経由地・目的地を寄せられなければ候補0件
        ▼
  仕上げ: engine.select_loop_turnarounds(context, fixed, distance_km, distance_tolerance_km, pool_size)
        │  中継点候補を、周回の見込みの1kmあたりの費用の順に最大pool_size件（互いに似た往路は
        │  間引き済み）返す。経由地の無い周回は、中継点2つの組を段ごとに引き出す計画も返す。どちらも空なら候補0件
        ▼
  見込みの順に逐次: engine.trace_loops_from_turnaround(context, fixed, turnaround)
        │  前段＋往路（木の経路そのもの）＋走った道を避けた帰り（A*。中継点2つなら2回）の組み立てと、
        │  前段＋帰りを避けた行き（A*。中継点2つなら2つを逆の順に通って2回）＋帰り（逆向きの木の経路そのもの）の組み立てを返す。
        │  目標の下限を割らない組み立てを残す（中継点は伸ばした目標で選んである）。
        │  RoutingError（どれも組めない）はその候補だけスキップ、どれも下限を割ったものも同様にスキップ。
        │  中継点1つは、engine.is_loop_too_similar(context, fixed, candidate, accepted)が採用済み候補と
        │  前段のあとの道（往路＋帰り、進行方向無視）で重複しすぎると判定した候補を飛ばし（「同じ周回の逆回り」等を弾く）、
        │  合格がmax_routes件に達した時点で打ち切る
        ▼
  段ごとに: engine.select_pair_turnarounds(context, fixed, pairs, counts, previous, per_km_cap)
        │  中継点2つの組を返し、上と同じく組み立てる。増やした段で最安が下がらなければ止める
        ▼
  engine.loop_cost_per_km(context, loop)（探し直す前）の順に1つの列にし、上から
        │  engine.shortcut_relays(context, fixed, turnaround, loop)で中継点の前後を探し直して、
        │  距離フィルタに合格した組み立てのうち最も安いものを、似すぎていなければ採ってmax_routes件
        ▼
  engine.evaluate_loops(context, traced, start_time)  # start_time=リクエストのstart_time（JSTへ直す）、prepare(now=start_time)にも渡す
        │  フィルタ通過候補だけに実ジオメトリ取得・標高・風・路面等の評価を行う
        ▼
  RouteGenerator._evaluate()
        │  候補を返す経路はすべてこの1メソッドを通る（評価の件数と順が入力と合うかを検査する）
        ▼
  仕上げの並べ方: 周回は1kmあたりの費用・目的地は費用の昇順、同点は目標距離に近い順
        │  _labelがid（loop-00..）と種類（終点が出発地ならloop）を付けてEvaluatedRouteからRouteCandidateにする（本数は上の逐次処理がmax_routes件で止めている）
        ▼
  RouteCandidate一覧
```

- 半径ヒューリスティック: 較正値`search.turnaround_radius_ratio`（自由に選ぶ部分の長さに対する比率。自由に選ぶ部分の長さは、
  目標距離から出発地→経由地を順に結ぶ直線の長さを引いた残りで、経由地が無ければ目標距離そのもの。直線で引くので残りは
  実際より長く、範囲は広い側に倒れる。折返し点は往路の実距離が自由に選ぶ部分の半分付近にあり、直線距離はそれより短い
  [実道路の迂回率は概ね1.3]。半径不足時は一対全探索がbboxで自然に切れ
  リング[折返し候補の集合]が欠けるだけで壊れない）。
- 候補数: `RouteGenerateRequest.max_routes`（`ge=MIN_ROUTES`[1]・`le=MAX_ROUTES`[15]・
  `default=DEFAULT_MAX_ROUTES`[8]）。経由地・目的地の有無によらず同じに効く。折返し点候補プールのサイズは
  `turnaround_pool_size(max_routes)`（`min(40, max(12, max_routes*3))`）。
- `LoopTurnaround`: `bearing`（起点から見た折返し点の方位、表示ラベル用のみ）・`data`
  （エンジン固有、組み立てに使う）。
- `TracedLoop.bearing`は出発地から見た中継点の方位で、名前（`direction_label`）にだけ使う。出発地と違う所で終わる候補・
  距離なしの代わりの道はNone。逆回りを作るかは`TracedLoop.reversible`（[ルート生成エンジン](routing-engine.md)「`_build_best_candidate`」）。
- 候補0件になった理由と目的地を寄せ直した座標は、生成の入口の戻り値が候補と一緒に運び（可変の欄に残さない）、
  `RouteGenerateResponse.no_candidates_reason`と条件の`corrected_destination`としてクライアントへ返る。理由の文は利用者の語で書き、
  ログ用の座標のラベル（`origin_label`）を差し込まない（座標はログにだけ出す）。

### `generate_spliced_route`（区間の乗り換え）

クライアントが候補の`edge_ids`から区間を差し替えて組み立てた経路を、**探索をやり直さず**
1件だけ評価して返す。`POST /api/routes/generate`へ
`spliced_edge_ids`を添えると、折返し点選定・via-node選定を通らずこの経路へ入る
（終点は`destination`、無ければ出発地。`waypoints`は探索に使わず、経由地の道のりを求めるためだけに使う）。周回の候補も目的地ルートの候補も乗り換えの元にできる——終点を固定して
着くかを確かめるので、周回どうしを乗り換えた経路も出発地へ戻らなければ落とす。周回の候補どうしは共に通る道が少なく、
乗り換えられる所は少なめになりうる。

**別エンドポイントにしていない**のは、合成も生成と同じコスト曲線だから——経路は確定済み
でも`prepare`は通る（評価は`RoadGraphContext`のコスト配列から読む。design-principles.md
構造仕様10）。`prepare`は範囲の切り出しと探索素材の組み立てを毎回行い、区間数に比例して時間がかかるため、
202＋ポーリングのジョブ機構がそのまま要る。

送られたEdge id列が**実在し・順につながり・起点から始まり・終点へ着く**ことは
`engine.build_traced_from_edge_ids`が確かめ（鍵は`lazy_index_of`で区間の番号へ戻す。道路網に無い・
探索用グラフに載らない区間は実在しない扱い）、成立しなければ`RoutingError`で落とす
（グラフを知るのはエンジンのため戦略層には置けない）。道路網にあるのに探索範囲の外の区間は、範囲を送られた区間を覆って作る
約束が破れた backend の誤りなので、`RoutingError`にせず生成のジョブを失敗させる。終点は生成と同じ`resolve_end`で決める
（[ルート生成エンジン](routing-engine.md)「地点をNodeへ寄せる範囲」）ため、比べる相手は元の候補が実際に終わったNodeになり、目的地を寄せ直したら生成と同じく
寄せ直した後の地点を条件として返す。
**同じ地点を2度通る列はここでは落とさない**。走れはするので「経路として成立しない」形では
なく、選択肢として出さない側（フロント）で止める。レグは生成と同じ形に振る——置いた経由地を通る所までは置いた点どうしの
区間ごとのレグ、最後の経由地から先は合成経路自身の距離の半分で往路と帰りに切る（`domain/route_search.py: leg_of_edge_by_half`。
via-nodeが無く前向き木・後ろ向き木の境目が存在しないため）。時刻で変わる区間の除外と曲がる所の禁止は、区間を通るレグの時間帯で
照らすので、経路の後ろを出発の頃の時間帯で照らして断ることも、通る時間帯の禁止を見逃すこともない。

### `generate_via_waypoints`（距離なし。経由地・目的地指定）

距離なしの仕上げ（`_NoDistanceFinish`）を使う入口で、`generate_loops`の中継点の選定・距離フィルタは通らない。
`destination`省略時と、目的地が出発地のNodeへ寄ったときは起点に戻る（経由地が要る。無ければ断る。上の「周回は、終点が出発地と同じ目的地ルートとして扱う」）。
探索の範囲は置いた点を覆う矩形と固定の余裕だけで、自由に選ぶ部分の半径を足さない（[ルート生成エンジン](routing-engine.md)「`prepare(origin, points, radius_km)`」）。

仕上げは`engine.select_via_nodes`（via-node方式、[ルート生成エンジン](routing-engine.md)「`select_via_nodes`」）で、最後の固定点（経由地が無ければ起点）から終点までの区間に
`max_routes`件まで互いに異なる代わりの道を選び、前段の道とつなぐ。代わりの道は**最後の区間でだけ**探す——置いた点までは
全候補で同じで、最後だけが違う（区間ごとに代わりを探す形は組み合わせが増えるので採らない）。下の「応答の候補の並び順」の
順に並べ、並びの後ろから`max_routes`件へ切る。

終点が出発地と違うときは、併せて`engine.select_fastest_route`（所要時間だけで選ぶ、[ルート生成エンジン](routing-engine.md)「`select_fastest_route`」）を1本必ず含める。
軸設定に沿った候補が基準線からどれだけ余計にかかるかを読むための基準である。種類`destination`と
`direction_label="目的地ルート"`を全件に付ける（下の「応答の候補のid・種類・最速の印」）。
他の候補と同じ経路になった場合は候補を増やさない。最速の印（`is_fastest`）は、ほかの形と同じく返す候補のうち見積もりの
所要時間がいちばん短い1本に付ける（下の「応答の候補のid・種類・最速の印」）——見積もりの所要時間は探索と別の時刻の風で
数えるため、基準線よりほかの候補の方が速く見積もられることがあり、そのときは速い方に付く。
**基準線も他の候補と同じ費用の順の位置に並ぶ**——並びの
先頭は最も費用の小さい候補で、画面は所要時間の同着をこの並びのまま保つ。件数は`max_routes`を超えず、切るのは
並びの後ろから、ただし**基準線は費用が最大でも残す**（切ると一覧の中に
比べる基準が無くなる）。**`max_routes`が1のときは基準線を残さない**（切り方は`domain/route_search.py: keep_routes_with_baseline`）——基準線は比べる
相手があって初めて基準であり、1本だけ返すときに残すと返る唯一の候補が常に時間最短に
なって軸の倍率が結果に現れない。距離ありの生成は基準線を含めない（最短の1本は目標の距離と噛み合わない）。

起点へ戻るときは種類`loop`と`direction_label="経由地ルート"`を付け、基準線は含めない。最後の区間は前段で走った道を避ける
（罰なので、道が1本しか無ければ戻る）。

## 応答の候補の並び順

`generate_loops`・`generate_via_waypoints`とも、返す`RouteCandidate`一覧を、目的地で終わる候補は費用（`cost_seconds`。
探索が最小にした区間の費用と曲がる所の費用の和、`domain/route_search.py: route_cost`）の小さい順、出発地へ戻る候補は
1kmあたりの費用（費用を道のりで割ったもの）の小さい順に並べる（`domain/route_search.py: candidate_order`）。どの形も探索が
最小にした費用（所要時間と代償の和）で比べ、先頭が探索の考え方でいちばん良い候補になる。周回は道のりが目標の幅の中で
ばらつくので、総量で並べると短い周回が常に先頭になる。そのぶんだけ1kmあたりにならす。目的地の候補は同じ所へ着くので費用の
総量で比べる。所要時間の無い周回は、費用に時間が入らず比べられないので末尾へ回す。この並びを、おすすめの順として返す。
`generate_loops`は同点（1kmあたりの費用が`PER_KM_QUANTUM`の刻みで一致）の候補を、評価前に付けた「目標距離に近い順」を
安定ソートで引き継いで並べる。

`generate_loops`の本数は折返し点を試す段階で`max_routes`件に達したところで止めており、並べた後に切る段は無い。
距離なしの候補も同じ規約で並べるが、
距離の目標という概念自体が無いため同点タイブレークは持たない（`select_via_nodes`の
`select_diverse_by_overlap`が既に決定的な順序で候補を返す）。

## 応答の候補のid・種類・最速の印

候補のid・種類（`kind`: 周回`loop`・目的地`destination`・合成`spliced`）・方位を持たない候補の名前・
最速の印（`is_fastest`）は、どの入口でも並べ終えた最後に`route_generator.py: _label`が1か所で付ける。どの形でも、返す候補の
うち見積もりの所要時間がいちばん短い1本（同着は並びの先の方。`domain/route_search.py: quickest_route`）に付ける——最速の印が、どの形でも同じ決め方の1本を指し、並びの途中にあってもいちばん速い候補が見分けられる。返す候補が1本だけ・所要時間の
ある候補が無いときは付けない。どの候補も区間の乗り換えの
元にできるので、乗り換えの可否は持たない（上の`generate_spliced_route`）。idは
`<種類>-<並びの位置>`（例: `loop-00`・`destination-01`）で、応答の中で一意になる（同じ方位に複数候補が並びうるため、
方位からは作らない）。種類は終点で決まる——終点のNodeが出発地のNodeなら`loop`（目的地を出発地に置いた要求も）、ほかの所で
終われば`destination`（経由地の有無・距離の有無を問わない。`road_graph_context.py: FixedLegs.closes`）。
距離ありの周回の名前は方位、距離なしで出発地へ戻る候補は「経由地ルート」、目的地で終わる候補は「目的地ルート」。
エンジン（`_build_candidate`）は並びも種類も知らないので、方位を持つ候補の`direction_label`
（`domain/geo.py: compass_label`）だけを付けた`EvaluatedRoute`を返す。id・種類・最速の印は`RouteCandidate`だけが
必須の欄として持ち、`_label`を通らずに応答の候補は作れない。画面は一覧の群・名前・最速を種類と印だけで決め、
idの文字列や要求の形から決め直さない。

