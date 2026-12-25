---
paths:
  - "backend/app/**"
  - "frontend/src/types/generated/**"
  - "backend/scripts/export_openapi.py"
---

# デプロイ・DB同期の作業標準

コード変更と本番環境（DB・デプロイ）の同期について、「作業として何を完了条件に含めるか」の運用ルールだけを書く。
個々のモジュールの設計・実装事実は`docs/modules/*.md`が持つ。

本番DBを失ったときの作り直しは`.claude/skills/production-data/SKILL.md`の付録の「本番DBを失ったとき」（その材料は同じ付録の「DBのバックアップ」）、
派生データの作り直しは`.claude/skills/production-data/SKILL.md`の「派生データの作り直し」。

## コミットと同時に揃えるもの

次は**同一コミットで**実施する。

- **backend側のAPIルーター・Pydanticモデル・レジストリ・domain定数を変更したら**、
  `backend/scripts/export_openapi.py`→`cd frontend && npm run generate:api`を実行し、
  `git diff --exit-code -- frontend/src/types/generated/`がクリーンであることを確認する。
  応答のルートの候補（`RouteCandidate`）の欄を足す・消す・意味を変えたら、`frontend/src/features/ride/rideSession.ts: RIDE_ROUTE_VERSION`を
  1つ上げる（上げないと、走行中に端末へ保存した前の形の候補を今の形として読む）。
- **API・ドメイン概念・レイヤー種を新設するタスクは、完了条件へ
  docs/architecture/・docs/modules/の追従を既定で含める**（書き分けはdocs/architecture/README.md「書き分け」）。
  どちらもコード変更と同一コミットで更新する。
- **既存の仕組みと技術的に別方式の新しい配信・レンダリング機構（例: 地図の配信と別に、
  フィーチャーの鍵でレンズの材料を配る口）を新設するときは、
  着手前に`docs/architecture/design-principles.md`の構造仕様3・8（1本道の追加点）がこの新しい機構にも
  適用されるかを点検し、適用されるなら軸ごとのファイル・関数・定数・propを新設しない
  汎用設計にする**。
- **MVT焼き込み値（CASE式・材料タグ・domain純関数）を変更したら**、生成物
  （region-tile-config.json）を同一コミットで再生成する（タイル世代は手で上げない。`app/infrastructure/cache_identity.py`参照）。
- **道の区分と費用の軸の定義（表`cost_axis_definitions`）の追加・削除・調整は、すべて管理API
  （`/api/admin/road-classes`・`/api/admin/cost-axes`の全体の`GET`・`PUT`）で行う。**
  **正本は本番DBだけ**で、リポジトリは定義の写しを持たない。
  本番の既存の表は`create_tables()`が宣言の変更に追従しないので、差は人が本番で埋める（デプロイが入れ替えの後に
  測る。docs/architecture/tech-stack.md「デプロイの反映確認（backend/frontendで注入元が異なる）」の`schema_gap.py`）。
  ビルド時の生成物（`frontend/src/types/generated/`）はコードの宣言から決め、DBを読まない。
  DBのバックアップは`.claude/skills/production-data/SKILL.md`の付録の「DBのバックアップ」。
  完了扱いにする条件は`.claude/skills/production-data/SKILL.md`の「本番へ効かせたい道の区分・費用の軸の変更は、本番の管理APIへ入れる」
  （開発DBのみの反映で完了扱いにしない）。
- **較正値を宣言（`app/domain/tuning.py: TUNING_PARAMETERS`）に足したら、本番の表`tuning_overrides`にその行を入れてから
  masterへ入れる（マージする）**。値の正本は表だけで、行が無いと本番の backend が起動しない（今のコードは宣言に無いidの行を
  読まないので、先に入れてよい）。宣言から消したら、出したあとに本番の行を消す。入れ方・消し方は上の表を足す・消すときと同じ。
- **地面の m の投影（`app/domain/geo.py: GROUND_M_PROJ`・`app/domain/geo.py: GROUND_M_SRID`）を変えたら、本番の`spatial_ref_sys`の行を
  DBの管理者として書き直してから masterへ入れる（マージする）**。アプリの利用者は表を読めるだけで、行が無い・違うと本番の backend が
  起動しない。打つ文は`app/infrastructure/ground_m_srs.py: UPSERT_SQL`から出す。
- **既存DBの行データを新しいコードが読めなくなる変更（Pydanticモデルの破壊的変更等）を
  含む`backend/**`の変更は、本番DBのデータ移行を完了させてからmasterへ入れる（マージする）**。
  masterに入ってCI（`.github/workflows/ci.yml`）が通ると、backendは本番へ自動デプロイされ、止める仕組みは無い
  （新しいコードが本番DBに残る旧い形のデータを読めないと、`services/cost_axis_service.py: refresh_cost_axes`等の fail-fast で本番の backend が起動に失敗する）
  （コンテナを入れ替えるかの振り分けは`backend/scripts/deploy_gate.py`が正本）。
  対応順序は事前に次のいずれかを選ぶこと: 1) 本番DBのデータ移行を先に完了させてから
  マージ（移行を即座に行えなければ、終わるまでmasterへ入れずに待つ）、2) 新旧両方の形式を一時的に許容する後方互換コードを
  経由して段階的に移行する。
- **コードが新しく読む表・列を足す`backend/**`の変更も、本番DBに空の表（列）を作ってからmasterへ入れる（マージする）**。
  本番に無い表を読むコードが出ると、その表を読む口がデプロイのあと失敗し、派生の作り直しも本番の今の表を写して作業用のスキーマを作るので動かない。
  読まずに宣言だけ足す表は、出したあとに作ってよい（作るまでは本番に足りない差として、デプロイのスキーマの差の段が落ちる）。
  既存の表へ足す制約（CHECK・外部キー等）は、表・列と一緒に先に作らず、宣言を入れる Pull Request をマージする直前に作る。
  本番だけが持つ制約は、その段が新しいコードの書き込みを壊しうる差として落とすので、先に作って待つと、その間の関係の無いマージの
  master の検査も全部落ちる。
  古いコードが読む列・既定値を宣言から消したら、出したあとに本番で消す（消すまでは本番が多く持つ差で、段は出すだけで落とさない）。
  消す本番の作業は、対話作業の issue の約束として持つ。空の表のDDLは手で書かず、ORMの宣言（`app/infrastructure/orm_base.py: declared_metadata`）から
  `sqlalchemy.schema`の`CreateTable`・`CreateIndex`をPostgreSQLの方言でcompileして出す。マージの前の本番への書き込みの進め方は
  docs/conventions/flow.md「担当」の「自動で進めないもの」。

