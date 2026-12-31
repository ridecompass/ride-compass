# 費用・材料（backend）

## 責務

探索の費用（所要時間と代償の秒）を区間の材料から組む決まりと、その材料・管理DBの定義（道の区分・費用の軸）を持つ。
費用の式の構造は[評価モデル](../../architecture/evaluation-model.md)、探索への差し込みは[ルート生成エンジン](routing-engine.md)。

**対象ファイル**

| レイヤー | ファイル |
|---|---|
| domain | `hard_filters.py`（0次フィルタ）・`road_avoidance.py`（道の行ごとの避け方）・`cost_preference.py`（費用の式の利用者の値: 全体のつまみと費用の軸ごとの倍率と、その範囲）・`cost_axes.py`（費用の軸の定義の型・検証と、プロセス内の定義。体力の費目ごとの決まり［走りの内訳の欄・事実・地図のレンズの物差し・値が変わる走る条件・漕ぎ出し］の1つの表`cost_axes.py: EFFORT_ITEM_RULES`も持ち、費目を足すと`cost_axes.py: _effort_item_rule`へ場合を足す（書き漏らすと mypy が落とす）。道のストレスの軸が材料の列から引く区間ごとの重さ［`cost_axes.py: CategoricalBurden.weights`・`cost_axes.py: LinearBurden.weights`］、画面へ配る軸の一覧［見せ方と識別色を軸の順で］`cost_axes.py: cost_axis_catalog`も持つ）・`axis_catalog.py`（`GET /api/cost-axes`が配る軸の一覧・総合のレンズ・レンズの段を、渡された写しの定義から1つに組む`axis_catalog.py: cost_axis_catalog_response`）・`ledger_costs.py`（費目の帳簿の式。代償の秒と、その較正値の束）・`axis_templates.py`（道のストレスの重さを材料から引く折れ線と表引き）・`search_materials.py`（探索の材料の表）・`material_catalog.py`・`material_coverage_spec.py`（材料の欠損率の測り方の型と、欠損率の見出し）・`material_value_labels.py`（材料のタグの値ごとの日本語の対訳表。橋・トンネルの値は、呼び名と計算が橋・トンネルとみなすかを同じ行に持つ［`material_value_labels.py: BRIDGE_VALUES`］）・`material_sql.py`（材料の値をSQLで導出する式。道・ノードの生データを読む副問い合わせは`infrastructure/source_models.py`。SQLの値の綴り［`material_sql.py: sql_literals`］と、`LIKE`の型の中で文字として当てる式［`material_sql.py: like_escaped_sql`］も持つ）・`road_classes.py`（道の区分の全体の型と、区分に道を振り分ける式）・`road_class_catalog.py`（道の区分を画面の設定で配る形）・`route_profiles.py`（ひな形の全体の型と、今の軸・道の段の行に無い名指しを見つける・外す式と、プロセス内の全体） |
| services | `material_coverage_service.py`・`cost_axis_service.py`（費用の軸の定義の読み込みと管理APIの入れ替え）・`road_class_service.py`（道の区分の読み込みと管理APIの入れ替え）・`route_profile_service.py`（ひな形の読み込みと管理APIの入れ替え。軸・区分の入れ替えが同じ取引でひな形から外す口`services/route_profile_service.py: write_pruned_route_profiles`も持つ） |
| infrastructure | `material_coverage.py`（材料ごとの欠損割合の集計。DBの集計クエリと、道路網の配列の値の数え上げ）・`cost_axis_models.py`・`cost_axis_repository.py`・`road_class_models.py`・`road_class_repository.py`・`route_profile_models.py`・`route_profile_repository.py` |
| api | `material_catalog.py`（材料の欠損割合のエンドポイント）・`cost_axis_catalog.py`（`GET /api/cost-axes`で費用の軸の見せ方・総合のレンズ・色の物差しから刻んだ段を画面へ配る）・`cost_preference_request.py`（利用者の値を受ける要求の型`api/cost_preference_request.py: CostPreferenceRequest`と、地図のレンズのタイルがクエリで受ける口`api/cost_preference_request.py: cost_preference_query`）・`cost_axis_admin.py`・`road_class_admin.py`・`route_profile_admin.py`（どれも全体の読みと入れ替えの管理API）・`client_config.py`（`GET /api/client-config`。較正値・事故の収録年・道の区分・公開のひな形を画面へ配る） |

`material_sql.py`が**domainにある**のは、材料が何から導かれるかがdomainの知識だから。
道路網の配列を作る読み出し（`road_graph_repository.py: get_edge_material_arrays`）と本モジュールの
`material_coverage.py`が同じ式を参照する——infrastructureの各所がそれぞれSQLを書くと、
一方だけ変わったときに気付けない。

**材料の導出は、出どころ（材料の宣言の型。例: `domain/material_catalog.py: ProfileMaterial`）ごとに1本**。DBの材料は値式（`MaterialSpec.value_sql`）、断面から決まる
勾配と登りの量と、区間の上の点から決まる材料（`domain/material_catalog.py: PointMaterial`）は道路網の配列を作るときの計算（`domain/road_network_build.py`）、道の区分から作る材料は
区分の定義。探索・地図・派生データベースの書き出しは道路網の配列の同じ値を読み、欠損率の集計はDBの元データを数える。値式の
入力に対するあるべき値は`tests/test_material_values.py`が期待値の表で固定する。式が実在の列と、読み出しのFROM句に
ある別名だけを読むことも同じファイルが見る——値の表は別名を値で与えるため、綴りの合わない列や、
読み出しに無い別名を読む式は、値の表だけでは見つからない。

**地図は材料を道路網の配列から読む**。路面タイルは地図の線の層の値（配列の材料に区分を当てたもの）を焼き、押した道の小窓は
`tile_property`の名前で配列の値を出す（`domain/feature_materials.py: FeatureMaterials.tile_properties`）——材料を1つ足せば配列にも
列が増え、式を直せば地図と探索が一緒に変わる（配列の形の署名も変わり、配信中のタイルは作り直しになる）。
道の区分から作る材料は配列に列が無いので、`tile_property`を持てない。小窓への載せ方は型ごとに決まる:

| 型 | 載せ方 |
|---|---|
| 真偽 | 該当（1.0）のときだけ`true`。「該当しない」と値の無いものは載せない。タグの不在を「不明」とする真偽の材料（`coverage.missing_semantics`が`"unknown"`）は「不明」と「該当しない」が区別できなくなるので、小窓へ出すなら「不明」を値として持つ分類の材料にする（例: 路面の見込み） |
| 分類 | 値の文字列（値の無いものは載せない） |
| 数値 | 値（値の無いものは載せない） |

## 0次ハードフィルタと道の行ごとの避け方（`domain/hard_filters.py`・`domain/road_avoidance.py`）

`domain/hard_filters.py: compute_search_exclusion`が、探索の材料の表の0次フィルタに当たる区間（`domain/search_materials.py: SearchMaterials.hard_filtered`）と区分の列（`domain/search_materials.py: SearchMaterials.road_classes`）と、
リクエストが指定した行ごとの避け方の段から、Edgeごとに「探索から除く」と、費用に掛ける倍率の段（なるべく避ける・好む）を求める。
0次フィルタは法の決まり（`domain/hard_filters.py: ALWAYS_EXCLUDED_RULES`。交通規制の種類に当たる決まりも含む）がいつも全部効き、
リクエストでは切れない（要求の欄も持たない）。

要求の行の鍵は断らない（`api/routers/routes.py: RoadAvoidanceOverride`）。区分は管理DBが持ち、デプロイを待たずに直せるので、
直す前に読み込んだ画面が消えた行の鍵を送りうる。今の行へ揃えるのは`domain/road_avoidance.py: resolve_road_avoidance`で、
応答には揃えた後の今の行を全部返す。

- 0次フィルタは自転車がいつも通れない道（法の決まりの通行禁止と、OSM に自転車は通れないと書かれた道と、途中に鍵のかかった門か道をふさぐ柵・壁か自転車の通行止めと書かれた柵・門の点がある区間）を外す（法の決まりは`domain/legal_rules.py: PROHIBITED_RULES`、通れない点の種類は`domain/hard_spots.py: CLOSING_POINTS`）。降りれば通れる点（自転車止めの柵・踏み越し段・エレベーター）の区間は外さず、難所に出す。
  走れるが走りにくい道（国道等）は、0次フィルタではなく下の避け方で扱う。時刻で変わる事実（交通規制の種類ごとの材料。種類は`domain/traffic_regulation.py: REGULATION_SPECS`）を読むフィルタは、
  ルートは区間を通るころの時間帯の事実へ当て直し（`domain/timed_regulations.py: TimedRegulations`。区分の段と同じ判定の中で）、
  地図は出発時刻のコマの事実へ当てて焼く。
  法の決まりの通行禁止（`domain/legal_rules.py: PROHIBITED_RULES`）が名前・画面に出す名前と説明・該当する道の条件をまとめて持つ
  唯一の宣言。条件は道の区分と同じ形
  （`domain/road_conditions.py: conditions_match`）で事実の列に当てる。`compute_search_exclusion`は
  探索の材料の表が組んだときに求めた「どれかのフィルタに当たる」の配列を読み、フィルタごとの専用引数・専用フィールドは持たない。
  フィルタを足しても変わるのはこの辞書だけ。法の決まりの名前と説明は画面の設定の`road_classes.avoidance`の行（`domain/road_class_catalog.py: AvoidanceRowView`）に
  選べない行（`selectable`が偽・既定は「通らない」・鍵は`<HARD_FILTER_PROPERTY>.<名前>`）として、法の決まりの見出し（`heading`は地図の層
  「自転車の通行規制」のid）の下に並びの先頭で載せて配る。路面タイルは道の当たるフィルタの名前を焼き
  （`domain/hard_filters.py: HARD_FILTER_PROPERTY`。判定は探索と同じ`hard_filter_column`）、地図は縞で描く。
  区間を片方の向きに通ってはいけない一方通行の逆向きは、向きの通行禁止（`domain/legal_rules.py: DIRECTED_PROHIBITED_RULES`）が持ち、
  事実は区間のその向きの行だけが持つ。路面タイルは縞でなく、生成が辿れる
  向き（`domain/drawn_roads.py: ONE_WAY_PROPERTY`）で示す。ただし、物理で辿れる向きを全部塞がれた区間（その時刻に両向きとも塞がる区間）は、
  塞ぐ向きの通行禁止の名前（例: `one_way`）を路面タイルの0次ハードフィルタの名前に載せ、縞で描く（`domain/road_features.py: TravelRows.closed`）。フィルタは区分の宣言とは別に持つ——区分は管理DBで直せるが、
  通れない道を外すことは直してはいけない。
  タグが無い道は除外しない（判断材料が無い区間まで一律に除外すると探索対象が過度に狭まるため、不明な場合は許可し費用の側へ委ねる）。
- **交通規制の種類に当たる決まり**: 通行止め（`domain/legal_rules.py: PROHIBITED_RULES`の`closure`）と一方通行の逆向きは、交通規制の
  種類の材料を読む通行禁止で、ほかの通行禁止と同じく選べない「通らない」の行になる（法の決まりは利用者が変えられない。規制が誤って
  いれば、元の OSM を直す）。読む規制は出どころが OSM のものだけ（`domain/osm_regulations.py`）。時間帯つきの規制は、レグの見込みの
  時間帯に効く組で材料を決め直し、そのレグの0次ハードフィルタを作り直す（`domain/timed_regulations.py`）。
  曲がる所の決まり（指定方向外進行禁止。`domain/legal_rules.py: TURN_PROHIBITED_RULES`）は道に当たらないので区分の列も行も持たず、
  探索は自転車も対象で効いている禁止の曲がりを通らない（`domain/timed_regulations.py: RegulationJudgement.turns`。足し方は
  [ルーティングエンジン](routing-engine.md)の曲がる所の規制の段落）。
- **道の区分ごとの避け方**: 除外の設定（管理DBの道の区分。`domain/road_classes.py: RoadClassDefinitions.avoidance_classifications`）が
  指す公開した分け方の区分ごとに、「好む」「少し好む」「通る」「少し避ける」「なるべく避ける」「通らない」を選ぶ（行の鍵は`<分け方>.<区分>`。選べないとした区分は行にならない）。
  区間が行に当たるかは、地図がその分け方の線を塗るのと同じ区分の列（`domain/road_classes.py: class_material_id`）から求める。
  「通らない」の行に当たる区間は除き、「なるべく避ける」の行に当たる区間は所要時間に較正値`avoidance.avoid_cost_multiplier`を、
  「好む」の行に当たる区間は較正値`avoidance.prefer_cost_multiplier`を掛けて費用にし、「少し」の段はそれぞれの平方根を掛ける
  （倍率の対数で「通る」との真ん中。`domain/road_avoidance.py: level_multipliers`・`domain/leg_costs.py: LegCostComposer`）。
  倍率は代償には掛けない。好むと避けるは別の定義で、避ける側の逆数にしない。1つの区間が複数の行に当たれば、分け方の中では
  「通る」から所要時間を一番大きく変える段（倍率の対数の絶対値。差が浮動小数の誤差に収まる段は同じに見て、好む側と避ける側で同じなら
  避ける側）を取り、分け方どうしは
  取った段の数（好む −2〜なるべく避ける +2。`domain/road_avoidance.py: AVOIDANCE_LEVEL_STEPS`）を足して両端で止めた段が効く
  （通らないは足さずに必ず効き、通るは何も指定していない扱い。`domain/road_avoidance.py: level_strengths`・`domain/road_avoidance.py: road_avoidance_masks`）。
  道の種類を避けても、同じ道の自転車レーンを好めば和らぎ、分け方の数だけ強くはならない。どの場面でどの行を優先するかを個別に
  決めない。分け方の中で足さないのは、1つの分け方の2つの区分に当たる道（区分の組）が、区分の数だけ強く効かないため。
  組んだ段と同じ向きで一番強い行（同じ強さなら先の分け方の行）を、倍率を決めた行の代表として組んだ段と一緒に区間ごとに残し、ルートの区間の
  `avoidance_stretches`（代表の行と組んだ段ごとの長さと、倍率が所要時間から足し引きした秒）として返す。段は代表の行の段でなく組んだ段で、
  地図の道の避け方の色と、秒を出した倍率の段に揃う。画面はこれを地図のルートの両脇の線の
  理由として区間の小窓に出し、どの行が効いたかを自分で推し量らない。管理DBの区分の既定には、通るのほかのどの段も置ける（通るは上書きの行を持たない）。
  要求に無い行は、管理DBが持つ既定の段を取る。画面に配る段の名前は向きの言葉（好む・避ける等。`domain/road_avoidance.py: AVOIDANCE_LEVEL_NAMES`）で、倍率の数を出さない。
  並びは較正値の倍率の順で、管理画面で倍率を変えると並びが変わりうる。段ごとの強さは
  順位（`domain/road_class_catalog.py: AvoidanceLevelView.strength`）で配り、倍率の数は配らない。
  倍率は物理の外の標準の人の好みの定義で、出典は無い（[設計原則](../../architecture/design-principles.md)構造仕様13）。
- `motor_vehicle=no`（自転車可の車両通行禁止）はここでは扱わない。自転車は法的に通行
  可能なため0次のハード除外対象にはしない。

## 材料の求め方は1本（読む経路は粒度ごとに分かれる）

材料の値の求め方は`MaterialSpec.value_sql`だけが知っている。読む経路は粒度ごとに分かれるが、
**どの経路も材料の一覧を持たず、式も持たない**——DBが値を返し、受け取る側は列を並べるだけ。

| 経路 | 入口 | 粒度 |
|---|---|---|
| 道路網の配列の材料 | `road_graph_repository.py: get_edge_material_arrays` | 有向の区間（取込範囲の道路網） |

区間の値を持つ`em`は、区間の番号の式を渡して読む（`material_joins.py: material_from_clause`。渡さずに読む式は断る）。

**暗黙の前提**: 取込はタグを絞らない（`batch/source_adapters/osm_pbf.py`がタグを全部`attrs`へ入れる）。どのキーも
`attrs`に在るため、値式はそこから読んでよい。**捨てると後から解釈を変えられない**という
理由で全部持つ設計で、許可リストは持たない。

**この1本道が壊れたときに起きること**: 経路ごとに式を書くと、片方だけ変更されたときに
同じ道の同じ場所で地図の色とルートの費用・内訳の数字が食い違う。費用はほかの軸でも決まるため、
食い違ってもルートは返り続け、誰も気づかない。

## 探索の材料の表（`domain/search_materials.py`）

`domain/search_materials.py: build_search_materials`が、切り出した範囲の材料（`EdgeMaterialColumns`）から、生成のたびに1回
`SearchMaterials`を組む。行は切り出した区間の順で、数値の材料は材料のidごとに区間の値が連続する行列で持つ。キャッシュしない。

- **運ぶ材料**は、所要時間が読む材料（`domain/cycling_speed.py: travel_model_material_ids`）と、費用の式が読む材料（道のストレスの軸の
  材料。`domain/cost_axes.py: burden_material_ids`）だけ。区間ごとの値の欠け（NaN）は
  取込の範囲全体の平均（坂の割合・停止要因の密度）で数え、平均で埋めた長さ（坂は測れない間の長さ、停止要因は区間の全体）の距離に対する割合を`missing_travel_data_share`で数える——区間の長さで数えると、短い間の標高の揺れ1か所で割合が何倍にもなる。
- **DBに無い材料**は、材料カタログにあれば値の無い列で読める（`domain/search_materials.py: ColumnsOrEmpty`が読まれたときに埋める。地図のフィーチャーの材料も同じ）。
- **分類の材料**（`highway`・路面の見込み等）は、道路網の置き場が持つ語彙への番号の列（`domain/attributes.py: CategoricalColumn`）
  のまま運ぶ。区分の表引き・0次条件・走行モデルの転がり抵抗は、語彙の値ごとに1回引いた表を番号で配る——区間ごとに値の
  文字列へ戻して1件ずつ引くと、区間数に比例したPythonの仕事になり、探索範囲の広い生成では1回に数秒単位で効く。
- **区間の幾何**（距離・方位・中点）も同じ行順で持つ。中点は通過予定時刻の推定と風の格子点の引き当てに使う。

## 費目の帳簿の式（`domain/ledger_costs.py`・`domain/cost_axes.py`）

構造は[評価モデル](../../architecture/evaluation-model.md)「費目の帳簿の式」。ここは実装の受け渡し。

- **費用の軸の定義**は表`cost_axis_definitions`（`infrastructure/cost_axis_models.py`。1行のJSONB）に全体を1つで持ち、
  管理API（`/api/admin/cost-axes`の GET・PUT）で全体を1回で読み書きする（道の区分と同じ）。起動時は区分の後に読み
  （`services/definitions_loading.py`）、行が無いか通らない定義なら起動を止める——探索・地図のレンズ・応答の内訳はどれも
  費用の軸の定義から組むので、定義の無いまま動く経路を持たない。検証（`domain/cost_axes.py: check_cost_axes`）は書き込みと
  起動時の両方が通し、道の区分を入れ替えるときも今の定義を新しい区分で通し直す——区分の重さは分け方のすべての区分に
  書かせるので、区分を足すと先に重さを足すまで区分の入れ替えが断られる。分け方に無い区分の重さは費用に効かないので断らず
  （重さを先に書いてから区分を足す・区分を先に消してから重さを消す順が通る）、どちらの書き込みも確定のあとに残っていれば
  警告のログを出す（`services/cost_axis_service.py: warn_surplus_class_weights`）。
- **ひな形**は、運営が名前（と、狭い所に出す略名）を付けて配る利用者の値（つまみ・軸ごとの倍率と無効・道の段の行ごとの段）の組で、表`route_profiles`
  （`infrastructure/route_profile_models.py: RouteProfilesRow`。1行のJSONB）に全体を1つで持ち、管理API（`/api/admin/route-profiles`の
  GET・PUT）で全体を1回で読み書きする。道の段の行の鍵は外部キーにしない（行は道の区分の全体から導く値で、表の行ではない）。
  書き込みは今の軸と行に無い名指しを断り、起動時に読む全体（区分 → 軸 → ひな形の順）が無い名を指していれば起動を止める。
  軸や区分を消す書き込みは、同じ取引でひな形からその設定を外し（`domain/route_profiles.py: without_missing_axes`・
  `domain/route_profiles.py: without_missing_rows`）、外したものを警告のログに出す——消した軸・行を指すひな形が残ると、次の起動が
  止まる。画面へは公開のものだけを`GET /api/client-config`の`route_profiles`で配り、書いていない軸・行は標準として扱われる。
- **合成**: `domain/leg_costs.py: LegCostComposer`は、レグごとの費用を「避け方の倍率 × 所要時間 ＋ 代償の秒」で組む。代償の体力は走行の模型が
  点の間ごとに重みを掛けて返し（`domain/cycling_speed.py: SegmentSpeedModel.ride`）、道のストレスは時刻に依らないのでリクエストに1回
  だけ求める。曲がる所の費用も同じ換算で組み（`LegCostComposer.transition_costs`）、探索へは`RoadGraphContext.transition_cost`
  で渡る。
- **利用者の値**: つまみと倍率は生成の要求の`cost_preference`（`domain/cost_preference.py: CostPreference`）で届く。標準の人の
  強さは交換比α・βの較正値が持ち、つまみはそれに掛ける比で、帳簿の較正値の束（`domain/ledger_costs.py: ledger_parameters`）が
  入口の写した較正値で組む——較正値を変えても利用者の値は標準のまま。倍率は書いていない軸を標準とし、条件のエコーへは
  今の費用の軸を全部書いた形（`CostPreference.resolved`）を返す。
- **費用を述べる文**: 避け方の倍率が何に掛かるかの名詞句（`domain/road_avoidance.py: AVOIDANCE_MULTIPLIER_WORDING`）は
  式の横に置き、生成物`route-generate-config.json`で配る。式を変えるときは、同じファイルの文を直す。
- **組み立ての部品**: 走行の模型の入力（転がり抵抗・押して歩く区間・担いで運ぶ区間・止まる出来事の待ちと漕ぎ出し・断面。`domain/leg_costs.py: travel_inputs`）と
  道のストレスの1kmあたりの重さ（`domain/leg_costs.py: burden_weights`）は、材料の列（材料id→区間の列）から組む関数で、探索の合成と
  地図のレンズ（[レンズ・フィーチャー値配信](dynamic-way-values.md)「費用の軸のレンズ」）が同じものを呼ぶ。代償の秒は軸ごとの内訳
  （`domain/ledger_costs.py: LedgerCosts.penalty_by_axis`）を持ち、その和が区間の代償の秒（`LedgerCosts.penalty_seconds`）になる。
- **ルートの内訳**: 経路の区間の代償は、探索がその区間に使った時刻の風で、経路上の行だけを解き直して求める
  （`domain/leg_costs.py: LegCostComposer.values_at_rows`が`domain/ledger_costs.py: LedgerCosts.row_seconds`を呼び、走行の模型は
  `SegmentSpeedModel.ride`に行を渡すとその行の点の間だけを解く）。1つ前の区間の終わりの速さも同じ計算で
  求めて渡す（`values_at_rows`の`before`）ので、探索の値（区間の値と、遷移の、勢いで変わる分の和）と同じになり、走りたい帯に沿う区間が無ければ、所要時間と内訳の和が探索の費用に合う（帯の倍率は探索の所要時間にだけ掛かり、内訳には入らないので、帯に沿う区間ではその割り引きの分だけ費用が和より小さい）。避け方の秒は、避け方の倍率と1の差 × 区間の所要時間
  （`domain/leg_costs.py: avoidance_seconds`。探索の費用も同じ式を読む）で、
  負の分（好む側の段）と正の分（避ける側の段）を分けて持つ（`domain/route.py: PenaltyBreakdown`の`preferred_seconds`・`avoided_seconds`）。
  曲がる所の漕ぎ出しの代償（`domain/ledger_costs.py: LedgerCosts.turn_penalty_by_axis`。その費目を持つ軸の秒）は、遷移の先の
  区間（案内する曲がる所なら、その距離と地点を持つ区間）の軸の秒に足す（`services/road_graph_candidates.py`）。区間の和が候補の内訳の
  軸の秒になり、曲がる所の多い区間はルートの線とグラフでその分だけ重く出る（地図の道の値は通る道筋を知らないので入れない）。
- **欠けの埋め方**: 停止要因の密度の欠けは、取込範囲全体の数値の材料の平均（`RoadNetwork.numeric_means`。道路網の配列を作るときに
  1回だけ求める）で埋める。道のストレスの軸の材料の欠けは、軸ごとに、取込範囲全体の材料のある道の1kmあたりの重さの距離で重みを
  付けた平均（`domain/leg_costs.py: burden_fills`）で埋め、道路網・区分の列・道のストレスの軸の費目の組ごとに1回だけ求めて取っておく
  （`services/graph_service.py: network_burden_fills`。軸の名前やレンズの段を直しても求め直さない）。道路網の層は材料ごとの値
  （`domain/road_network.py: network_material_column`）だけを渡し、軸ごとの重さは費用の層が求める。道のストレスを材料の値の平均で
  埋めて折れ線に通すと、折れ線が曲がる所で道の重さの平均と食い違うので、区分の材料も数値の材料も重さにしてから平均する
  （`domain/cost_axes.py: LinearBurden.weights`等）。
  停止要因の密度は所要時間（待ち）と体力（漕ぎ出し）の両方に同じ値を使う。

## 管理DBの定義（道の区分・費用の軸）

道の分け方と区分（条件）・地図の線の層・転がり抵抗の較正値の割り当て・押して歩く区分・担いで運ぶ区分・車道に付く区分・引いた地図で描かない区分・避け方を選ぶ行に出す分け方と区分ごとの既定は、管理DBの表
（`infrastructure/road_class_models.py`）が、費用の軸は上の表`cost_axis_definitions`が正本で、コードは写しも既定も持たない。

- **形の良し悪しは表の制約だけが決める**（[設計原則](../../architecture/design-principles.md)構造仕様15）。鍵の綴り・参照先の実在・
  並びの重なり等は制約が守り、appは読む前・書く前に確かめ直さない。外部キーは取引の終わりまで遅らせるので、全体を消して入れ直す
  書き込みは入れ替えた後の形で確かめられる。制約で表せない良し悪し（条件が重なる・条件の値の綴りが事実の語彙に無い）は判定せず、
  振り分けの式が1つの答えを出す: 2つ以上の区分に当たる道は当たった区分の組（`domain/attributes.py: VALUE_SEPARATOR`でつなぐ）を持ち、避け方は当たった区分の行のうち一番強い段（分け方の中の組み方。`domain/road_avoidance.py: road_avoidance_masks`）で、地図の線は利用者が選んだ今の段で一番強い区分の色で描く。知らない事実はどの道にも無い事実として扱う。
- **避け方を選ぶ行に出す分け方の区分は、道そのものの属性で条件を書く**: ルートの関係（サイクリングルートに入る等）・周りの土地・ほかの
  道とのつながりから作った材料は、避け方を選ぶ行の区分の条件にしない。一般道でも自転車の道につながるだけで好む段が付き、道の種類として
  選ぶ人の意図とずれる。分け方どうしは段の数を足すので、ずれた区分はほかの分け方の避け方も打ち消す。材料に「道そのものの属性か」の
  印は持たせず（材料の作り方とは一致せず、区分を足すのは人が話して決める操作で、止める回数が少ない）、区分を足すときに本番のデータで
  中身を確かめる。タグが道自身の属性でも、地図を描いた人がほかの道の事情で値を付けたもの（自転車の路線の計画で付けた自転車指定等）は
  この決まりでも見分けられないので、ほかの物理のタグと組み合わせた条件で避ける。
- **コードの宣言と費用の軸が名指す値は、入れ替えるときだけ確かめる**。事実・まとめ先・色の段・較正値の名が宣言に無い
  （`domain/road_classes.py: undeclared_references`）か、今の費用の軸が新しい区分で通らない（`domain/cost_axes.py: check_cost_axes`）
  入れ替えは断る。区分と費用の軸の書き込みは直列にしない（管理画面で書くのは1人）ので、2つを同時に書くと、確かめてから
  確定するまでの間に相手の定義が入れ替わりうる。
- **管理APIは全体の読みと全体の入れ替えだけ**。入れ替えは1つの取引で、表の制約・上の確かめに通らなければ何も変えずに409で
  断りの文を返す。確定してからプロセス内の全体を差し替え、起動時も表から読む（単一プロセスが前提）。管理APIのDB障害は、どの口でも
  503で返す（`api/failure_replies.py: install_failure_replies`）。
- **画面の設定は解決した形で配る**（`GET /api/client-config`の`road_classes`の欄。`domain/road_class_catalog.py`）。公開した分け方
  だけを出し、色・層の説明のうち区分から組む部分をbackendが決める。区分の説明は意味の文だけで、条件は管理の経路
  （`/api/admin/road-classes`）でだけ見せる。
- **避け方を選ぶ行の見出しは地図の層から作る**: 管理DBの見出しは除外に出す分け方ごとに1つで、名前は分け方の名前、並びは凡例の層の並び
  （`domain/road_classes.py: published_map_layers`）。見出しの名前・並びを別に持たないので、凡例と避け方を選ぶ行は食い違わない。
  除外に出す分け方は地図の線の層でなければならない（外部キー）——凡例に無い見出しを作らない。法の決まりの行（0次ハードフィルタの
  行）は先頭の1つの見出しにまとめ、見出しは地図の層「自転車の通行規制」（`domain/map_display.py: BICYCLE_RESTRICTION_LAYER_ID`・
  `BICYCLE_RESTRICTION_LABEL`）と同じにする。行の`heading`が見出しを指し、`section`・`class_key`は路面タイルから道を引く鍵のまま。
- **区分の小見出しは管理DBの小見出しの表が持つ**（表`road_class_groups`。分け方ごとの小見出しの名前と並び）。区分は入る小見出しの鍵
  （`road_classes.group_key`。Noneは小見出しの無い区分）だけを持ち、名前を区分の行ごとに写さない。区分の並びは小見出しの無い区分が先で、
  続いて小見出しの並び→その中の区分の`sort_order`（`domain/road_classes.py: RoadClassification.ordered_classes`）。凡例の区分
  （`RoadClassView.group`）と避け方を選ぶ行（`AvoidanceRowView.group`）は同じ並びで小見出しの名前を持つので、どちらも同じ小見出しで並ぶ。
  小見出しは見せ方だけで、振り分け・段の決め方・行の鍵には効かない。
- **区分の略名は区分の行が持つ**（`road_classes.short_label`。Noneは略名の無い区分）。狭い所に出す名前で、凡例の区分
  （`domain/road_class_catalog.py: RoadClassView.short_label`）と道路タブの行（`domain/road_class_catalog.py: AvoidanceRowView.short_label`）に同じ値を配り、
  どこで略名を使うかは受け取る側が決める。分け方の略名（`road_classifications.short_label`）も同じ扱いで、道路タブの見出し
  （`domain/road_class_catalog.py: AvoidanceSectionView.short_label`）に配る。全体の型の欄に既定を持たないので、欄を省いた入れ替えは断る（省いた全体を書くと略名が消える）。
- **費用の軸と総合の略名は、軸の見せ方が持つ**（`domain/cost_axes.py: AxisPresentation.short_label`。Noneは略名の無い軸）。`GET /api/cost-axes`が名前と並べて配り、
  使う所は受け取る側が決める。欄は省けて、省いた全体を書くと略名は消える（管理APIの`GET`の全体を直して`PUT`する）。
- **地図の線の層の値もbackendが決める**（`domain/road_classes.py: layer_columns`）。値は区分の鍵か「データなし」で、地図の線
  （路面タイルに焼く）とルートの区間の帯が同じ値を読む。地図は条件を当てない。
- **本番へは管理APIで全体を入れる**（`PUT /api/admin/road-classes`・`PUT /api/admin/cost-axes`）。全体のJSONは本番の今の全体
  （`GET`）から作り、リポジトリの外に置く（[本番のデータ](../../../.claude/skills/production-data/SKILL.md)）。
- **区分の鍵は読み替えない**: 区分の鍵を改める・分ける・合わせると、前の鍵で選んだ避け方は既定の段で読まれる
  （`domain/road_avoidance.py: resolve_road_avoidance`）。費用の軸が前の鍵に重さを書いていれば入れ替えは断られるので、費用の軸を
  先に直す。

## 材料カタログ（`domain/material_catalog.py`）

費用の式・地図・走行モデルが参照する材料（material）の正式カタログ。`MATERIAL_CATALOG: dict[str, MaterialSpec]`が単一ソース。

`domain/material_catalog.py: MaterialSpec`は、出どころと値の型ごとの型（`domain/material_catalog.py: DbCategoricalMaterial`等）の和で、
その種類で持てない欄は型の既定に固定され、宣言に書くと mypy が落とす。主なフィールド:

| フィールド | 意味 |
|---|---|
| `dtype` | `"numeric"`/`"boolean"`/`"categorical"` |
| `unit` | 値の単位（凡例・数値表示用、無次元・真偽値・カテゴリ値は空文字）。生成物`material-catalog.json`がfrontendへ届け、frontendは単位を持たない（唯一の正）。**`material-catalog.json: label`へ単位を書かない**——ラベルと単位を別々に組み立てる画面で「制限速度(km/h) 35km/h」のように二重になる |
| `tile_property` | MVTタイルへ既に焼き込み済みのプロパティ名。`None`はタイルに載らない材料。列は`value_sql`から組む（上の「タイルへ焼く列」）ので、持つ材料は DB の材料だけ |
| `primary_attribute` | 対応する一次属性（`PRIMARY_ATTRIBUTES`の宣言そのもの。idの文字列では指さない）。材料idと一次属性id（frontendの`primaryAttributes.ts`が使う名前空間）は名前が異なるため明示的に対応させる |
| `value_sql` | その材料の値をDBから求めるSQL式。DB の材料だけが持つ。タイルへ焼く材料は必ず持つ |
| `coverage` | 欠損率の測り方。way単位・区間単位・対象外の3択で、**どれかを必ず持つ**（どちらの一覧にも載っていない材料を型として作れなくする） |
| `value_labels` | categorical材料の値ごとの日本語ラベル対訳表（生成物`material-catalog.json`が届ける）。持つ材料は分類の材料だけ |
| `not_applicable_values` | OSMで「これではない」と明記する値（`bridge=no`等）。押した道の窓は当てはまらない事実として出さない。持つ材料は DB の分類の材料だけ |
| `road_fact` | 押した道の窓に「この道の事実」として出すか、出す順（`domain/material_catalog.py: RoadFact.order`）と、値が無くても「不明」として出すか。出せるのはタイルの名前を持つ分類か真偽の材料 |

- **費用の式が参照する材料は、正規化された生データ（数値・boolean・単純categorical）に統一する。** 地図表示・API応答向けの
  人間可読な分類ラベル（「この道は自転車レーンあり」のような優先順位付きの多値分類）は道の区分（管理DB）の関心事で、材料にしない。
- 材料の「登録」（本カタログに載る）と「費用の軸での利用」（道のストレスの軸の`burden.material`が名指す）は独立している。
- 材料自体はGUIから追加・編集・削除できない（コード変更＋デプロイが前提）。frontendが材料を知る
  経路はビルド時の生成物`material-catalog.json`（`scripts/export_openapi.py`）だけで、実行時のAPIでは
  配らない——材料は再デプロイでしか変わらないため、実行時に取りに行くと取得失敗という状態だけが増える。
  生成物の`label`は「論理名 - 物理名」（`MaterialSpec.full_label`）、`name`は論理名だけ
  （一般向けの画面・地図のポップアップ向け）。
- コードが名指しで読む材料（例: 勾配・路面の良否）は、同じファイルのid定数（`GRADIENT_PERCENT`等）で
  指し、カタログのキーにも同じ定数を使う。文字列で書き写すと、綴りがずれたときに読む側が材料を
  見つけられず、黙って欠損（全区間が舗装路扱いになる等）として扱う。
- 土地被覆の割合材料は`edge_landcover.lc_*`（区間単位。
  [静的道路属性・タイル配信](static-road-attributes.md)）が持つクラス別の割合で、
  **どのクラスが割合列を持つかは`domain/landcover.py: PerLandcoverClass`の欄が単一の正本**で、クラスごとの表（表示の
  `domain/landcover.py: LANDCOVER_CLASSES`・画素値・粗度長）はこの型で書くので、クラスを足すと書き漏らした表を型の検査が落とす。
  列指向テーブル・集計SQL・読み出しは、そこから導いた`domain/landcover.py: PERCENT_FIELDS`（割合列の名前の順）を読む。
  配布元のラスタの画素値と割合列の対応は`infrastructure/source_models.py: LULC_CLASS_PIXELS`が持つ。材料もクラスの宣言から1クラス1材料で生成する（材料idは割合列の名前、
  表示名はクラスの表示名から作る）ため、クラスを足せば材料も揃って増える。列の名前の規則
  （`lc_<鍵>`）は`landcover.py: landcover_key`だけが持つ。
  **材料の値式は`em.lc_*`だけを読み、区間の値が無いときに道1本の値へ落とさない**——区間の値は全区間ぶん
  計算されており、落とす先は同じ道の平均でしかない。地図のタイルも区間の値を読み、値の同じ続いた区間をつなぐだけで道1本に
  均さない——均すと、同じ場所で地図の色と内訳の数字が食い違う。

  **欠損判定に1クラスを名指ししない。** 判定も読み出し列もクラスの宣言から導く
  ——名指しすると、クラスを1つ足して既存行を埋め戻す前に、その列がNULLというだけで
  行ごと捨てる。
  **1つの道のストレスの軸で複数のクラスを足さないこと**——割合の合計が100%へ固定されているため
  同じ地面を二重に数える（[設計原則](../../architecture/design-principles.md)構造仕様14）。
- 値式は`domain/material_sql.py`の組み立て関数から作る（タグの正規化・タグ値の一致・
  数値パース・件数の密度化・タグが無いときの非該当）。同じ判定を材料ごとに書き写さないため、
  判定を直すと全材料へ同時に効く。

### 値式が参照するエイリアス

値式は**材料の数が増えてもエイリアスが増えない**形で設計する。元データの出どころごとに
1つのエイリアスを用意し、材料はそのどれかの列を指す。

| エイリアス | 元データ | ここから生える材料 |
|---|---|---|
| `w` | 生の道（`source_features`の`source='osm_way'`のうち道路網に入れる道［`domain/traffic.py: route_network_way_sql`］を、よく引くタグを列へ出した副問い合わせ。`infrastructure/source_models.py: ways_source_sql`） | `surface`・`lit`・`maxspeed_kmh`・`bridge`・`smoothness`等 |
| `re` | 区間の行（`road_edges`） | `highway`・距離（密度の分母） |
| `em` | 区間に付く値（主キーが区間の鍵の派生の表） | 標高・件数の密度・区間単位の土地被覆 |
| `wm` | 道1本に付く値（主キーが道の鍵の派生の表） | way単位の土地被覆・道の曲がり具合・自転車ルートの関係等 |

`em`・`wm`を与えるJOINは、どの経路でも`material_joins.py: material_from_clause`が組み立てる。式が読む列を
宣言（`derived_models.py`）から引き、その列を持つ表だけを主キーで外部結合する。宣言に無い列を読む式は組み立てる時点で
送出し、区間の表どうし（道の表どうし）が同じ名前の列を持つとimportの時点で送出する（別名の列の出どころが決まらない）。
区間へ結ばずに値のある区間だけを数える欠損割合は、式が読む区間の値の表を同じ宣言から引き（`material_joins.py: edge_material_table`）、
その表を直に`em`として走査する。

**行の有無と値の有無を分ける。** `w`の行が無い（求めた区間がDBに無い・取込で消えた道を、派生を
作り直すまでの区間が指す）ときはタグ由来の材料が不明（NULL）になり、行があればタグが無くても非該当（false）として
確定する（`tag_absent_is_false_sql`。タグから作る真偽の材料が使う）。探索の配列でも
真偽の材料は数値の行列に1.0/0.0で載り、不明は`NaN`のまま届く（`material_catalog.material_array_columns`）——真偽の行列に
載せると欠損を持てず、不明が非該当に化ける。件数も同じで、集計行が無ければ不明、行があれば
載っていないキーは0件。集計前を0件として読むと、全区間が「停止要因ゼロ」と扱われてルート選択が静かに歪む。

`MaterialDType`（`numeric`/`boolean`/`categorical`）は、元データの出どころを
増やしても増えない。

**エイリアスを足してよいかの判定基準**: その材料の兄弟が今後増えるなら、既存の
エイリアスの列として足す。新しいエイリアスを足すのは、元データの表そのものが増えるとき
だけ（読む経路のFROM句の全部へ同じ名前で用意する必要がある）。区間・道の値の表を足すだけなら、`em`・`wm`の列が
増えるだけで別名は増えない。

### 材料カタログのAPI（`api/routers/material_catalog.py`）

材料の一覧そのものはAPIで配らない（上記）。ここにあるのは実データを読まないと答えられないものだけ。

| エンドポイント | 認可 | 内容 |
|---|---|---|
| `GET /api/admin/material-catalog/coverage` | Basic認証必須 | 材料ごとの欠損割合（下記）。全表走査を伴うため認可なしには公開しない |

## 材料の欠損割合（`infrastructure/material_coverage.py`・`services/material_coverage_service.py`）

欠損データを取込側で推測して埋めるのではなく、欠損の実態を管理画面
（[開発者ツール（frontend）](../frontend/developer-tools.md)「材料」タブ）で可視化し、
埋めるかどうかの判断は費用の軸の定義の側へ委ねる。「欠損」は元データ（OSMタグ・派生テーブルの行）の
不在を指し、探索が不在をどう扱うかは`missing_semantics`として併記する。

材料id→「どの母集団の、どの条件が成り立てば欠損か」は各材料の`MaterialSpec.coverage`が宣言し、
`material_coverage_specs()`がカタログから集めて`MATERIAL_COVERAGE_SPECS`（導いた値で、宣言ではない）にする。

| 母集団 | 対象 | 判定 |
|---|---|---|
| `"way"` | 道路網に入れる生の道の全行（`infrastructure/source_models.py: WAYS_SOURCE_SQL`） | `missing_condition`（生の道の列・`tags` JSONBのみで構成したSQL真偽式、`domain/material_sql.py`の共有断片から組み立てる）。全way材料を`count(*) FILTER`で1回の走査にまとめる（`_way_coverage_sql`、`FROM {WAYS_SOURCE_SQL} AS w`） |
| `"edge"` | `road_edges`全行 | `present_condition`（区間の値（別名`em`）が値を持つときに真のSQL条件式）。区間の値の表は区間への外部キーと同じ主キーを持ち区間1本に行は0か1なので、値のある区間は区間へ結ばずにその表だけを走査して数え、総数は`road_edges`の件数とする。式が読む表は宣言から引き（`material_joins.py: edge_material_table`）、edge材料を`count(*) FILTER`で表ごとに1回の走査にまとめる（`_edge_coverage_sql`）。判定式が区間の形（`re`）を読むなら区間へ結ぶ形に戻す |
| `"edge"`（道路網の配列） | 道路網の配列の区間（区間ごとに一番若い行） | 配列を作るときに区間の断面から求める材料（`domain/material_coverage_spec.py: NetworkMaterialCoverageSpec`）。DBに列が無いので、配列の値が無い（NaN）区間を数え、総数は配列の区間の数とする |

- **「行がある」と「値がある」を混同しない**。派生の表は区間ごとに行を持ち、値を出せない列は
  NULLのまま残す（土地被覆の`lc_*`がそう。NULLの意味は[静的道路属性](static-road-attributes.md)「値が無ければNULL」）。
  行の有無だけで数えると、値がNULLの行を「データあり」と数えてしまう。判定は探索が実際に読む**列**のNULLまで見る。
- `missing_semantics`: `"unknown"`（欠損は不明値[NaN/None]として扱われる）／`"definite"`（欠損は確定値[タグ不在=非該当等]として
  扱われる）。宣言はタグの不在の意味で、値の式がそれに合わせて`NULL`か`false`を返し、配列では読み替えない
  （真偽の材料はどちらでも数値の行列へ載り、`NULL`を`NaN`で持つ）。
- `CoverageExcluded(reason=...)`: 集計対象外の材料とその理由（NOT NULL列由来の`oneway`、生データの道のCHECK
  `source_features_way_has_kind`でhighwayを必ず持つ`highway`等）。
  欠損し得ない材料を集計対象へ置かない——欠損の判定が常に0件を数える式になり、DBが持つ前提を式の側でもう一度持つことになる。
  管理画面はこの理由をそのまま表示する。
- **どちらか一方を必ず持つことは型が保証する**: `MaterialSpec.coverage`は必須で、
  way単位・Edge単位・対象外の3択（`domain/material_coverage_spec.py: MaterialCoverage`）のいずれかしか取れない。
  「どちらの一覧にも載っていない材料」を作れないため、網羅性を確かめるテストは要らない。
- `MaterialCoverageService.get_material_coverage`はDB例外を握りつぶさず伝播させ、アプリ共通の例外の扱い
  （`api/failure_replies.py`）が503で返す（診断用APIのため空レポートへ倒して「欠損0件」に見せない）。
  `api/dependencies.py: get_material_coverage_service`はタイル配信と分けた長く持つ側のプールのセッションを渡す（全表走査が
  1本の接続を長く持つため、タイル配信の接続と取り合わせない）。
- 欠損の扱いと母集団の画面の名前（管理画面の欠損率の見出し・説明）は、`domain/material_coverage_spec.py: MISSING_SEMANTICS_DISPLAY`・`domain/material_coverage_spec.py: POPULATION_LABELS`が持ち、生成物`vocabulary.ts`で画面へ届く。
