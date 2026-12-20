---
name: production-data
description: "本番の元を取り直す・派生データを作り直す・本番へ道の区分と費用の軸の変更を入れる・元の取り直しとDBのバックアップを登録する・本番DBを失ったときに戻す手順。本番のデータに触る作業の前に使う。"
---

## 元の取り直し

- 対象: 全部の元（`backend/app/batch/source_profile.yaml`）を上流から最新で取り直し、全部取り込み直し、派生を全部作り直す。本番VMの
  systemdのtimer（`backend/ops/ridecompass-source-refresh.timer`）が週1回起こし、`backend/ops/source_refresh.sh`が別のコンテナで
  取得 → 取込 → 作り直しを順に打つ。仕組みは[横断基盤](../../../docs/modules/backend/cross-cutting-infrastructure.md)「元の取り直し」。
- 変えた元・段だけを本番へ効かせるとき（元の取込の宣言や段のコードを変えた等）は、全部を流さず、変えた元だけを取り込み直し、
  下の「派生データの作り直し」の表で選んだ段だけを作り直す。同じ形の別のコンテナ（下の「派生データの作り直し」のコマンドの`/app/raster`も
  マウントしたもの）の中で順に打つ。配布物が置き場にあれば取得（`fetch_cli --source <元>`）は飛ばしてよい:

  ```
  sh -c 'set -e; python -m app.batch.ingest_cli --source <元>; python -m app.batch.derive_cli --stages <段>...'
  ```

  `/health`の`source_refresh_age_hours`は全部の取り直しの印で、この打ち方では進まない。
- 全部を急ぐとき（元を足した・配布物を次の回より前に入れたい・前の回が落ちた）は、同じserviceを手で起こす。本番へ書くので、
  開発機の対話のセッションが打つ（[dev-session/SKILL.md](../dev-session/SKILL.md)「本番へ書く」）:

  ```
  sudo systemctl start --no-block ridecompass-source-refresh.service
  sudo journalctl -u ridecompass-source-refresh.service -f
  ```

  最後に「全部の元を取り直し、取り込み直し、作り直しました」が出て、`curl -fsS http://localhost:8000/health`の
  `source_refresh_age_hours`が0.0なら済み。
- 落ちた回は印を書かず、そこで止まる。取得が落ちればその元の置き場には前のファイルが残り（取ったものの記録は消えている）、
  取込が落ちれば前の生データが、作り直しが落ちれば前の派生データが残る。
  知らせは毎日の見張り（`/health`の`source_refresh_age_hours`。上限8日）が落ちて届く。理由はserviceのjournalにある。
- 定期の回が走る間に手で取込・作り直しを打つと、後から始めた方が止まる（下の「派生データの作り直し」の最後の行）。
  時刻はtimerの`OnCalendar=`が持つ。

## 派生データの作り直し

- 対象: 定期の回（上の「元の取り直し」）を待たずに派生を作り直したいとき（理由がどれであっても打つのは同じ
  1コマンド。`app/batch/derive_cli.py`が段の順に作り直す単一の入口）。
- ルール: **本番VM（SSHで入る）で、稼働中のbackendコンテナではなく別のコンテナをメモリ上限付きで立てて**
  打つ（手元の端末から打つと開発DBに効き、本番は古いまま。稼働中のコンテナで打つと、メモリ上限まで使い切ったときに
  コンテナごとOOM killされてサービス全体が止まる。`--memory`付きの別のコンテナなら止まるのはバッチだけ。上限は元の取り直し（`backend/ops/source_refresh.sh`）と同じにする）:

  ```
  sudo docker run --rm --network=host --memory=6g --memory-swap=6g --log-driver=journald \
    -v /home/ubuntu/ridecompass-cache-data:/app/data \
    --env-file /home/ubuntu/ridecompass-backend.env \
    ridecompass-backend:latest \
    python -m app.batch.derive_cli
  ```

  `--log-driver=journald` で打った分のログは、打った端末を閉じても VM の journal に残る（読み方は
  [tech-stack.md](../../../docs/architecture/tech-stack.md)「本番のログ」）。

- 住所の区画の段は、住所の生データ（`abr`）の取込が無いと止まり、作り直し全体が何も入れ替えない。初めて流す前は、上の
  「元の取り直し」を手で起こす。

- **`/app/data`のマウントを外さない**（同じ入口が道路網全体の配列`data/road_network/`を作ってから表を入れ替える。配列は本番で数分かかる。
  外すと配列がコンテナと一緒に消え、表だけが入れ替わってルート生成は古い配列を読み続ける）。
  途中で落ちたとき（配列を作れなかったときを含む）は何も入れ替わらず、backendは前の表と配列を読み続けるので、原因を直して打ち直す。
- 取込（`app.batch.ingest_cli`）は派生の表・派生の世代・道路網の配列を変えない。取り込んだら続けて派生を作り直す。
  地図のタイルは生データも直接読むが、焼いておいたタイルを捨てるのは続けて作り直した派生の入口なので、取り込んだだけでは地図は前のタイルを配り続ける。
- 作り直す段は、上のコマンドの末尾に`--stages <段>...`で選ぶ（選ばなければ全部の段。本番では標高の段だけでも、道路網の配列と入れ替えまで含めて約1時間17分（2026-11-16 の実測））。選んだ段の出力を
  読む後ろの段は入口が足し、道路網の配列は毎回作る。何が変わったかの自動判定は無いので、変えたもの（取り直した元・段のコード・
  較正値・派生の表）を持つ段を、段の宣言（`app/batch/derive_cli.py: STAGES`の`sources`・`tuning`・`tables`）から選ぶ。どの段も読まない元は、
  取り込むだけで作り直さない。道路網の配列だけが読む較正値なら`network`（段を流さず配列だけを作る）。迷ったら段を選ばずに全部を流す。
- **段のコードを変えて全部を作り直す前に、変えた SQL を本番のひとつながりの小さい範囲で、大きさを変えて2回流す**（`backend/scripts/run_probe.py`
  から、取引を取り消す形で。試しの文は`statement_timeout`を短くして打つ——止めたあとも本番 DB に長い文が残り、取り消しが権限で断られることがある）。
  2回で1件あたりの時間が揃うことと、変える前の形と値が同じ（または狙いどおりに違う）ことを見てから全部を打ち、全体の見込みはこの1件あたりから出す。
  あわせて変えた文を、範囲で絞らずに本番で `EXPLAIN`（`ANALYZE` を付けない。走らせずに計画だけを読む）し、見積もりの行数が読む表の行数の桁を大きく越える
  結合が無いことを見る（CI のテスト DB は小さく、本番の規模でだけ崩れる計画を写さない。小さい範囲の試しも、範囲の外の行を数えない計画になる）。
  ただし1件あたりの時間を決めるのが読む量（標高ならタイルの枚数）のときは、点や区間の数でなく、全体で読む量から見積もる（密な範囲の試しは
  全体の読む量を写さない）。抜き取り（`TABLESAMPLE`）は使わない（点が散り、タイル1枚あたりの点の数のような密度が全体と変わる）。
- **値を変える直しで作り直すときは、最初の作り直しの前に、その段の自己流の決まりを全部、標準（例: 標高なら GraphHopper）と並べて直しきる**。
  1つずつ直して作り直すと、1回に1時間を越える作り直しが直しの数だけ重なる。効き目が小さいことは、自己流の決まりを残す理由にしない。
- 取込と作り直しは同時に走らない（後から始めた方が止まる。終わってから打ち直す）。手で打つ前に、VM で
  `systemctl list-timers ridecompass-source-refresh.timer` の次の回（`NEXT`）を読み、作り直しの見込みがそれまでに終わらないなら、定期の回が
  終わってから打つ（あとから始まった定期の回が止まると、元の取り直しは次の週まで来ない）。作り直しとバックアップが走っている間は、
  `backend/scripts/run_probe.py` は打たずに断る（入れ替える表を読む取引と錠を取り合い、作り直しが落ちる）。DBのバックアップの書き出し（毎日03:17（日本時間）から
  30分ほど）の間に打った取込と作り直しも止まる。仕組みは[静的道路属性](../../../docs/modules/backend/static-road-attributes.md)「派生」。

## 本番へ効かせたい道の区分・費用の軸の変更は、本番の管理APIへ入れる

- 対象: 道の区分（分け方・区分の条件・地図の線の層・転がり抵抗の割り当て・利用者が避け方を選ぶ行の設定）と費用の軸の定義（体力の軸の
  見せ方・道のストレスの軸・総合のレンズ）を変える全ての作業。どちらも各環境のDBの表が正本で、管理API
  （`/api/admin/road-classes`・`/api/admin/cost-axes`）の全体の`GET`・`PUT`だけで読み書きする（仕組みは
  [費用・材料](../../../docs/modules/backend/evaluation-scoring.md)「管理DBの定義（道の区分・費用の軸）」）。
- ルール: **DBは環境ごとに独立していて、その環境の管理APIがそのDBをメンテナンスする**。
  開発DBだけ変えてタスクを完了扱いにしない——本番へ効かせるなら本番の管理APIへ入れる。環境間で内容を転送する仕組みは持たない。
  **リポジトリは定義の写しを持たない**ため、再ダンプの手順は無い。
- 入れ方: 本番の`GET`が返す今の全体を取り、変える所だけを直した全体のJSONを作って、同じ口へ`PUT`する。担当は打たず、
  開発機の対話のセッションが打つ（[dev-session/SKILL.md](../dev-session/SKILL.md)「本番へ書く」）。
  今の全体と書く全体の差（項目ごとの「前 → 後」）を issue に書いてから書く。宛先はリポジトリの
  `production-origins.json`から読み、認証情報は`backend/.env.oracle.local`の`ADMIN_BASIC_AUTH_USERNAME`・`ADMIN_BASIC_AUTH_PASSWORD`に置く。
  JSONはリポジトリの外（作業ツリーの外の手元の置き場）に置き、コミットしない——定義は較正の値を持ち、公開のリポジトリへ写さない
  （[data-sources.md](../../../docs/architecture/data-sources.md)「OSM から作った値と独自の層」）。記録はタスクの issue に書き、そこにも
  定義の値を写さない。本番の写しとして直し続けない（次に変えるときは本番の今の全体から新しいJSONを作る）。
- 道の区分と費用の軸は、入れ替えるときに互いを確かめる（区分を入れ替えると今の費用の軸を新しい区分で通し直し、費用の軸は今の
  区分で通す）。表の制約か確かめに通らなければ、何も変えずに409と断りの文を返す。今ある分け方へ区分を足すときは費用の軸へ重さを先に書き、
  区分を消すときは区分を先に消してから重さを消す。分け方そのものを足すときは、道の区分を先に入れてから、その分け方の材料
  （`class:<分け方>`）を読む軸を費用の軸へ書く（費用の軸の確かめは、知らない分け方の材料を断る）。その途中に残る分け方に無い区分の重さは断られず、backend のログに警告
  「費用の軸に分け方に無い区分の重さが残っています」が出る（読み方は [tech-stack.md](../../../docs/architecture/tech-stack.md)「本番のログ」）。
- 新しい版でしか読めない値（新しい欄・役割の値）を入れる前に、VM で `systemctl is-active ridecompass-source-refresh` を見て、
  元の取り直しが走っていれば終わるのを待つ（走っている回は前の版の像で動き、新しい値を読めない）。
- 完了の条件: `PUT`の応答が書いた全体と一致し、本番の公開の口（区分は`GET /api/client-config`の`road_classes`、費用の軸は
  `GET /api/cost-axes`）に変えた分が出ていること。

## 付録

作業の前には読まない。一度きりの準備（登録）と、災害時の手順。

### 元の取り直しの登録

- VMを作り直したらやり直す。土地被覆のラスタ（`/home/ubuntu/ridecompass-raster`）も、新しいVMではこの初回が置く。
- 登録（1回。VMにSSHで入って打つ。ユニットはデプロイが揃える作業コピーのものを`systemctl link`で指す）。初回を手で流し、成功で
  終わったのを見てから、timerを有効にする。1回は取得・取込・作り直しで3時間ほど（取得30分・取込1時間・作り直し1時間半ほど）かかり、
  timerの時刻は、DBのバックアップ（毎日03:17（日本時間）から30分ほど）・VMの自動更新（毎日04:30。PostgreSQLを止める）のあとに置いてある。1回が延びて重なりそうなら、timerの`OnCalendar=`を変える:

  ```
  sudo systemctl link /home/ubuntu/ridecompass-repo/backend/ops/ridecompass-source-refresh.service \
    /home/ubuntu/ridecompass-repo/backend/ops/ridecompass-source-refresh.timer
  sudo systemctl start --no-block ridecompass-source-refresh.service
  sudo journalctl -u ridecompass-source-refresh.service -f
  sudo systemctl enable --now ridecompass-source-refresh.timer
  systemctl list-timers ridecompass-source-refresh.timer
  ```

### DBのバックアップ

- 対象: 本番DBの全体（管理APIで入れた道の区分・費用の軸の定義と較正値、生データ・派生データ）。
  仕組みは[横断基盤](../../../docs/modules/backend/cross-cutting-infrastructure.md)「本番DBのバックアップ」。
- ルール: 本番VMのsystemdのtimerが毎日03:17（日本時間）に、DBの全体を`pg_dump`（custom形式・圧縮あり）して、
  Oracle Cloud Object Storageの非公開バケットへ`db/<UTCの時刻>.dump`として置き、前の回のものを消す。残すのは、バケットに
  1個（無料の枠の10GBに1個だけ入る）と、VMのDBのディスクの`/mnt/pgdata/ridecompass-backup/latest.dump`に1個。
  置けたら時刻を書き、backendの`/health`が`admin_data_backup_age_hours`（最後に置けてからの時間）を返す。
  **VMを作り直したら、下の登録の1.〜4.をやり直す**。
- 登録（1回。Oracle Cloudのコンソールと、VMにSSHで入って打つ）:
  1. バケットを作る: コンソールの Storage → Buckets で、ホームリージョン（無料枠はホームリージョンだけ）に
     標準の層・既定の見え方（公開しない）で作る（例: `ridecompass-admin-data`）。ネームスペースは同じ画面か、
     テナンシの詳細の「Object Storage namespace」に出る。
  2. VMを動的グループに入れる: Identity → Dynamic groups で、ルール`instance.id = '<VMのインスタンスのOCID>'`
     の動的グループを作る（例: `ridecompass-vm`。OCIDはコンソールのインスタンスの詳細に出る）。
  3. そのバケットのオブジェクトの一覧・作成・削除・読み出しだけを許す（読み出しは、下の「本番DBを失ったとき」でバケットから取るため。
     上書きの権限は足さない）: Identity → Policies で、バケットのあるコンパートメントに次の4文のポリシーを作る。
     ```
     Allow dynamic-group ridecompass-vm to manage objects in compartment <コンパートメント名> where all {target.bucket.name='ridecompass-admin-data', request.permission='OBJECT_INSPECT'}
     Allow dynamic-group ridecompass-vm to manage objects in compartment <コンパートメント名> where all {target.bucket.name='ridecompass-admin-data', request.permission='OBJECT_READ'}
     Allow dynamic-group ridecompass-vm to manage objects in compartment <コンパートメント名> where all {target.bucket.name='ridecompass-admin-data', request.permission='OBJECT_CREATE'}
     Allow dynamic-group ridecompass-vm to manage objects in compartment <コンパートメント名> where all {target.bucket.name='ridecompass-admin-data', request.permission='OBJECT_DELETE'}
     ```
     動的グループをDefault以外のアイデンティティ・ドメインに作ったときは、`dynamic-group '<ドメイン名>'/'ridecompass-vm'`と書く。
     バケットがテナンシのルートのコンパートメントにあるときは、`in compartment <コンパートメント名>`の代わりに`in tenancy`と書く
     （場所の書き方は公式の文書「Policy Syntax」の Location）。ルートを`compartment`で書くと、コンソールが
     `Compartment {<ルートの名前>} does not exist or is not part of the policy compartment subtree`で断る。
  4. VMで設定ファイルを置き、ユニットを登録し、1回打って確かめてからtimerを有効にする（ユニットはデプロイが
     揃える作業コピーのものを`systemctl link`で指す）:
     ```
     sudo mkdir -p /etc/ridecompass
     printf 'OCI_NAMESPACE=%s\nBACKUP_BUCKET=%s\n' '<ネームスペース>' 'ridecompass-admin-data' | sudo tee /etc/ridecompass/admin-data-backup.env
     sudo systemctl link /home/ubuntu/ridecompass-repo/backend/ops/ridecompass-admin-data-backup.service \
       /home/ubuntu/ridecompass-repo/backend/ops/ridecompass-admin-data-backup.timer
     sudo systemctl start ridecompass-admin-data-backup.service
     sudo journalctl -u ridecompass-admin-data-backup.service -n 30 --no-pager
     sudo systemctl enable --now ridecompass-admin-data-backup.timer
     systemctl list-timers ridecompass-admin-data-backup.timer
     ```
     1回は30分ほどかかる。`journalctl`の最後に「DBの全体を置きました object=db/…」が出て、コンソールのバケットにそのオブジェクトが
     1個だけ見え、`curl -fsS http://localhost:8000/health`の`admin_data_backup_age_hours`が0.0なら済み。
- 動いているかを見る: 止まると、毎日06:23（日本時間）の`.github/workflows/prod-route-check.yml`のジョブ`backup`が落ち、
  GitHub Actionsの失敗の知らせが届く（backendの`/health`の`admin_data_backup_age_hours`を読む。上限は
  [横断基盤](../../../docs/modules/backend/cross-cutting-infrastructure.md)「本番DBのバックアップ」）。落ちた理由はVMで`systemctl list-timers ridecompass-admin-data-backup.timer`
  （前回・次回）と`sudo journalctl -u ridecompass-admin-data-backup.service --since -2d`。

### 本番DBを失ったとき

- 対象: 本番DB（またはVMごと）を失った・誤操作で壊したとき。
- 戻る材料: 上の「DBのバックアップ」の書き出し1個。戻すと、DBは書き出した時点の全体（管理データ・生データ・派生データ）になる。
  それより後の管理画面の変更と取込は戻らないので、要るならやり直す。走りの記録（表 `ride_tracks`）は利用者が送ったもので取り直せず、
  書き出しより後に送られた分は失われる。
- 戻すファイルを取る: VMのDBのディスクが残っていれば`/mnt/pgdata/ridecompass-backup/latest.dump`を使う。残っていなければ、
  VMからバケットの`db/`のオブジェクトを取る（登録の2.〜4.を済ませたVMで。書き出しの8GBほどが2分ほどで取れる）:
  ```
  set -a; . /etc/ridecompass/admin-data-backup.env; set +a
  cfg=$(mktemp -d); echo '{}' > "$cfg/config.json"; sudo mkdir -p /mnt/pgdata/restore && sudo chmod 1777 /mnt/pgdata/restore
  oci() { sudo docker --config "$cfg" run --rm --network=host -v /mnt/pgdata/restore:/restore ghcr.io/oracle/oci-cli:latest --auth instance_principal "$@"; }
  name=$(oci os object list --namespace "$OCI_NAMESPACE" --bucket-name "$BACKUP_BUCKET" --prefix db/ --query 'data[-1].name' --raw-output)
  oci os object get --namespace "$OCI_NAMESPACE" --bucket-name "$BACKUP_BUCKET" --name "$name" --file /restore/restore.dump
  ```
  取れたら、大きさがバケットの値（`oci os object head … --query '"content-length"'`）と同じで、`sudo -u postgres pg_restore --list <ファイル>`が
  目録を出すことを確かめる。コンソールのStorage → Buckets → バケット → `db/`からダウンロードして`scp`で送ってもよい。
- 戻す順番（本番VMで。DB名・利用者は`/home/ubuntu/ridecompass-backend.env`の`DATABASE_URL`のもの）:
  1. backendを止める: `sudo docker stop ridecompass-backend`（コンテナが無ければ飛ばす）
  2. DBが無ければ、利用者とDBを作る（利用者は書き出しに入らない）:
     ```
     sudo -u postgres createuser --pwprompt <利用者>
     sudo -u postgres createdb --owner=<利用者> <DB名>
     ```
  3. 戻す（表を作り直して行を入れる。30GBのDBを`--jobs=1`で戻して37分かかった）:
     ```
     sudo chmod 644 <ファイル>
     sudo -u postgres pg_restore --clean --if-exists --jobs=4 --dbname=<DB名> <ファイル>
     ```
  4. 書き出しのあとに較正値を宣言へ足していたら、その行は戻したDBに無く、backendは起動のときに
     「較正値の行がありません（本番の表へ行を入れてから起動する）: <id>」で止まる（宣言は初めの値を持たない）。名指された行を、
     その較正値を足したタスクの issue に記録した値で表`tuning_overrides`へ入れてから起動する。書き出しのあとに管理画面で変えた
     較正値・道の区分・費用の軸も戻らないので、上の「戻る材料」のとおり要ればやり直す。
  5. 書き出しのあとに派生を作り直していたら、道路網の配列の置き場（`/home/ubuntu/ridecompass-cache-data/road_network/`の中）を消す
     （戻したDBより新しい世代の置き場が残ると、backendはそれを読む）。
  6. `deploy-backend.yml`を`workflow_dispatch`で打つ（ラスタを取り、道路網の配列が無ければ作り、backendを起動する）。
     戻ったことを確かめる:
     ```
     curl -fsS http://localhost:8000/health
     curl -fsS http://localhost:8000/api/cost-axes | head -c 300
     sudo docker logs --tail 50 ridecompass-backend 2>&1 | grep -E '道の区分|費用の軸の定義|較正値'
     ```
     `/health`が応答し、ログに「道の区分を読み込みました」と「費用の軸の定義を読み込みました axes=<戻した軸の数>」が出ていれば済み。
  7. VMを作り直したときは、上の「DBのバックアップ」の登録の2.〜4.をやり直す（動的グループのルールはVMのOCIDを指す）。
