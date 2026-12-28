# 技術選定・実行環境の制約

**コードからは導けない制約だけを書く。** 「このバージョンへ上げられない理由」「本番の設定を
既定から変えた理由」「デプロイの前後関係」は、実装には「そうなっている」事実しか残らず、
この文書だけが持つ。依存ライブラリのバージョン・デプロイ・実行環境に触る変更は、
着手前にここを読む。

## 採用しているもの

| 領域 | 採用 | 備考 |
|---|---|---|
| Frontend | Next.js (App Router) + TypeScript + MapLibre GL JS + React | バージョンの正本は`frontend/package.json` |
| Frontendスタイリング | Tailwind CSS + Radix UI + `frontend/src/components/ui/`（CSS Modulesは使わない） | 使い分け基準・Design Token・意図的に作らないものは[frontend-design-system.md](../modules/frontend/frontend-design-system.md) |
| Frontendのデータ取得 | TanStack Query（`@tanstack/react-query`） | 取得の共有・取り直し・状態の骨格。MIT（依存の`@tanstack/query-core`も同じ）で、商用で使える。対応するReactは18・19（パッケージの`peerDependencies`）。使い方は[page-composition.md](../modules/frontend/page-composition.md)「データ取得の骨格」 |
| FrontendのAPIの呼び出し | openapi-fetch（`openapi-typescript`の生成物からパス・問い合わせ・本文・応答の型を推論する） | MIT（依存の`openapi-typescript-helpers`も同じ）で、商用で使える。版の制約は下記。使い方は[page-composition.md](../modules/frontend/page-composition.md) |
| Frontendの日本語の折り返し | BudouX（`budoux`。文を言葉のまとまりに分ける） | Apache-2.0（依存の`linkedom`等はISC・MIT・BSD-2-Clause）で、商用で使える。CSSの`word-break: auto-phrase`はiPhoneのSafariとFirefoxが対応しない（MDNの互換表の元データ）ため、Chromeがその中で使うBudouXで分ける。使うのは文を分ける部品（`Parser`と日本語のモデル）だけ。依存の`linkedom`は、ブラウザ向けの組み立てではブラウザ用の部品に置き換わる（パッケージの`browser`の欄）。使い所は`frontend/src/components/ui/GuideText/GuideText.tsx` |
| Frontendの画面の文 | next-intl（`frontend/messages/ja.json`の辞書を ID で引き、ID の誤りを型で止める） | MIT（依存は`use-intl`・`@formatjs/*`等がMIT、辞書の抜き出しが使う`@swc/core`がApache-2.0）で、商用で使える。URL に言語を入れない1言語の使い方で入れている（言語の切り替えは持たない）。置き場と引き方は[frontend-design-system.md](../modules/frontend/frontend-design-system.md)の対象ファイル表 |
| Frontendアイコン | lucide-react（汎用の形）＋自前のSVG（このアプリ固有の概念の形） | 振り分けと線の太さのそろえ方は`frontend/src/components/ui/icons/icons.tsx`（土台と自前の形）・`frontend/src/components/ui/icons/lucideIcons.tsx`（lucideの包み）。lucideはISC（一部のアイコンはFeather由来でMIT）で、商用で使える |
| Backend | Python + FastAPI | バージョンの正本は`backend/requirements.txt` |
| DB | PostgreSQL + PostGIS | 生データ層・派生層・MVT生成（`ST_AsMVT`）の唯一の系統。**取込範囲外は「データ未整備」として扱い、外部APIへのフォールバックを持たない**。ルート生成には`DATABASE_URL`への実接続が必須 |
| ルーティング | 自前のRoad Graph単一構成 | 外部ルーティングAPIへの依存は無い。[route-generation.md](route-generation.md) |
| 地図タイル | OpenFreeMap（APIキー不要）を画面（MapLibre）が配信元から直に読む | 下記「地図タイルプロバイダ」 |
| 天候（予報） | 気象庁MSM（Open-MeteoがAWS Open Dataで公開する前処理済み`.om`をローカル同期） | 外部の気象予報APIを実行時に叩かないため、レート制限・クォータの制約を受けない |
| 天候（実測）・防災 | 気象庁の公開API（アメダス・警報・ナウキャスト・キキクル・洪水予報）・環境省WBGT | 予報と統合しない。数値予報モデルの出力は公式発表の代わりにならない |
| 標高 | 国土地理院DEMタイル（APIキー不要、日本国内限定） | 評価の材料（勾配）は取得のバッチだけが叩き、**ルート生成・評価が実行時に取りに行く経路は無い**。地図の地形の陰影は、backendが実行時に取りに行ってTerrain-RGBへ変換し、取ったタイルをディスクに持つ。色別標高図は画面が地理院から直に読む（下の「地図タイルプロバイダ」） |
| 土地被覆 | Esri × Impact Observatory の10m LULC（GeoTIFF） | リポジトリに持たず、元の取り直し（`backend/ops/source_refresh.sh`）がVMへ取得し、配信のコンテナへは読み取り専用でマウントする |
| 立ち寄り先の地点 | Overture Maps の places（GeoParquet）を DuckDB（MIT）で取込の範囲だけ切り出す | 取得と取込のバッチだけが使う（`backend/requirements-batch.txt`）。利用条件と版の入れ替えは[data-sources.md](data-sources.md) |
| 本番DBの退避先 | Oracle Cloud Object Storage（非公開のバケット） | 本番VMのtimerがDBの全体の書き出しを置き、前の1個を消す（無料の枠に1個だけ入る）。仕組みと登録の手順は[production-data/SKILL.md](../../.claude/skills/production-data/SKILL.md)付録「DBのバックアップ」 |
| タスクの流れのゲート | Cloudflare Workers（`tools/flow-gate/wrangler.toml`。Webhookを受けるWorkerと、Cloudflare Accessで守る回答フォームのWorker） | アプリの外の運用の道具で、本番の利用者の経路に無い。公開するトークンは下の「秘密の値とトークン」、決まりは[flow.md](../conventions/flow.md) |

## 地図タイルプロバイダ

`tile.openstreetmap.org`は使えない。bulk／プログラム的アクセスに対するブロックポリシーを
持ち（`x-blocked`ヘッダーで拒否）、本番はもちろん開発環境でも安定しない。MapLibre GL JS
向けにAPIキー無しで提供されているOpenFreeMapのベクタースタイルを使っている。
画面（MapLibre）がOpenFreeMapの公式の口を直に読み、backendは取り次がない。外部のデータは、配信元への負荷を利用者の数に
比例させないようbackend経由にする方針（2026-08-30のユーザーの方針。気象庁のタイル等が対象）があるが、下地の地図は対象外とする
（2026-11-15のユーザーの判断）——OpenFreeMapの利用規約はウェブサイトやアプリへ組み込んで使うことを許し、閲覧と要求の数に上限を置かず、
オフライン保存の上限を超えて自動でデータを集めることを禁じるので、画面から直に読むのが案内どおりの使い方になる。
地理院の色別標高図も、画面が地理院の公式の口（`backend/app/domain/gsi_tiles.py: RELIEF_TILE_URL`、生成物で届く）を直に読み、
backendは取り次がない。これも同じ方針の対象外とする（2026-11-15のユーザーの判断）——地理院タイルは、ウェブサイトやアプリが
実時間で読み込んで使うことを、出典の明示だけで申請なしに認めており（[タイル一覧](https://maps.gsi.go.jp/development/ichiran.html)
「ご利用について」）、backendにためても速くならない（2026-11-15に開発機から z12 の9枚を測った最初のバイトまでの中央値で、
ためた backend から約0.13秒、地理院から直に約0.10秒）。地形の陰影は、地理院の標高タイルを MapLibre が読む形へ変換する要があるので、
backendが取りに行く。
**利用規約は本番運用の節目ごとに読み直し**（条件の記録は[data-sources.md](data-sources.md)）、必要なら専用プロバイダ（APIキー方式）へ
切り替える。

## `maplibre-gl`のWorkerは自分で配る

`maplibre-gl`はWorkerのスクリプトURLを ``new URL(`./${file}`, import.meta.url)`` という動的
テンプレートリテラルで解決する。Next.jsのバンドラ（Turbopack / Webpack のいずれも）はこれを
静的解析できず、Workerが空のページを読み込むため、スタイル処理・タイル取得が**永久に止まる**
（`isStyleLoaded()`が`true`にならない）。

そこで**Workerの実体を`public/`から配り、`setWorkerUrl`でそこを指す**。複製は
`frontend/scripts/copy-maplibre-worker.mjs`が`predev`/`prebuild`/`prebuild:e2e`で`node_modules`から行い、
リポジトリには置かない。Workerはsharedチャンクを**自分のURLからの相対**でimportするため、
2本を同じディレクトリへ置く。代償は**sharedチャンクを二重に配る**こと（バンドル内と
静的配信で1本ずつ）。

`configureMaplibreWorker()`（`frontend/src/components/BaseMap/maplibreWorker.ts`）は**Mapを作る前に**
呼ぶ。呼ばないと上の症状に戻る。

## `@maplibre/maplibre-gl-style-spec`はキャレット無しで完全固定する

このパッケージの`createExpression`は、地図のpaint/filter式が正しいことをテストで検証する
ための評価器として使っている。しかし**地図が実際に式を評価するのは`maplibre-gl`が内部に
持つ同パッケージ**である。両者の版がずれると、テストが通る式が実機では別の意味になりうる
（テストの評価器だけが新しい構文を受け付ける等）。`maplibre-gl`側の依存範囲に収まる版を
選び、キャレットで勝手に動かないよう固定する。**`maplibre-gl`を上げるときは、上げた先が
要求する範囲にこの固定版が収まっているかを併せて確認する。**

## `openapi-fetch`は0.16系に留める

0.17.0は応答・本文の型を`Readable`/`Writable`（`openapi-typescript-helpers`）で包み直し、その変換が配列の要素を
取り出して配列へ戻すため、**タプルが配列になる**（契約の`[number, number][]`が`number[][]`として届く）。このアプリの
契約は折れ点・分布の階級などでタプルを使い、推論した応答を生成物の型（`components["schemas"]`）へ渡すと型検査で落ちる。
上流の報告は[openapi-ts/openapi-typescript#2632](https://github.com/openapi-ts/openapi-typescript/issues/2632)で、
直す変更（#2673・#2842）は2026-09-27時点で取り込まれていない。0.16.0は同じ変換を持たず、実行時の実装は
0.17.0と同じ（差は長さ0の応答の判定だけ）。`package.json`の`^0.16.0`は0.x系のキャレットなので0.17へは上がらない。
**上げるときは、上げた先でタプルを含む応答（例: `GET /api/admin/cost-axes`の道のストレスの折れ点`points`）の
推論した型がタプルのままかを`tsc --noEmit`で確かめる。**

## DependabotのPull Requestは、同じ版を取り込んだタスクが閉じる

Dependabotは、masterが同じ版になってもPull Requestを閉じないことがあり、閉じる条件は公式の文書に無い。依存の版上げを
取り込むタスクは、同じ版を出しているDependabotのPull Requestをissueの本文に番号で名指し、完了の条件に
「dependabot の #<番号> が閉じている」を書く（判定役は、issueが名指したDependabotのPull Requestだけを担当が閉じてよいものと
読む）。閉じるのは実装担当で、マージのあとの残りとして済ませる:
`gh pr view <番号> -R ridecompass/ride-compass --json state`が`OPEN`なら
`gh pr close <番号> -R ridecompass/ride-compass --comment "<取り込んだ Pull Request> で同じ版を取り込んだ"`で閉じる。

## 走行モードが頼るブラウザの制約

走行モード（画面の作りは[page-composition.md](../modules/frontend/page-composition.md)「走行モード」）は、自転車に固定した
スマホのブラウザで、画面を点けたまま使う前提で作る。前提を決めているのは次のブラウザの決まり。

- **位置は見えている文書にだけ届く**: `watchPosition`は、文書が見えていない間の位置の変化を届けず、見えたあとも溜めておいた分を
  届けない（[W3C Geolocation](https://www.w3.org/TR/geolocation/)「Request a position」）。画面が消えると走った道のりが途切れる。
- **画面を点けたままにする頼み（Screen Wake Lock）は、文書が隠れると外れる**: 隠れた文書は頼めず、見えたときに頼み直す必要がある
  （[W3C Screen Wake Lock](https://www.w3.org/TR/screen-wake-lock/)「Handling document loss of visibility」）。
- **向きを読む許しは、利用者の操作の中でしか求められない**: `DeviceOrientationEvent.requestPermission()`は、許しがまだ決まって
  いない間は利用者の操作の中で呼ばないと断られる（[W3C Device Orientation](https://www.w3.org/TR/orientation-event/)
  「requestPermission()」）。この口を持つのはiPhoneのSafariで、ほかのブラウザは許しを求めずに向きを届ける。Safariは、既に許した・断った
  答えは操作の外でもそのまま返し、まだ聞いていないときだけ`NotAllowedError`で断る（[WebKitの`DeviceOrientationEvent::requestPermission`](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/dom/DeviceOrientationEvent.cpp)）。
- **読み上げは、利用者の操作のあとでしか始められず、画面が隠れると止まる**: Chrome はページが利用者の操作を一度も受けていない間は
  `speechSynthesis.speak()`を断る（[Chrome 71 の削除](https://developer.chrome.com/blog/chrome-71-deps-rems/)）。iPhone の Safari は最初の読み上げを
  利用者の操作の中でしか始めず、一度始めればその後は操作の外でも読む（[WebKit の`SpeechSynthesis.cpp`](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/Modules/speech/SpeechSynthesis.cpp)の`speak`）。
  Android の Chrome は画面が見えていない間は読み上げを始めず、話している途中なら止める（[Chromium の`tts_environment_android_impl.cc`](https://chromium.googlesource.com/chromium/src/+/main/content/browser/speech/tts_environment_android_impl.cc)の`CanSpeakNow`）。
  日本語の声は端末の読み上げエンジンが持ち、Android は端末に日本語の声が入っていなければ読めない。ほかのアプリの音（音楽）との重なり方は標準の決まりが無い。
- **裏に回したタブは捨てられることがある**: スマホのブラウザはメモリが足りないと、裏のタブを捨て、戻ったときに読み込み直す
  （Chromeは[Page Lifecycle API](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)の`discarded`）。画面の中の
  状態だけに持った値は消えるので、走行中のルートは端末へ一時保存する。

## Windows: `uvicorn --reload`の多重プロセス

Windowsでは`uvicorn --reload`がリローダー親プロセスとワーカー子プロセス
（`multiprocessing.spawn`）に分かれる。親だけを`taskkill`すると子が孤児化して同じポートに
残り、**古い設定のまま応答し続ける**。`.env`を編集してもAPIの挙動が変わらない場合は、
`netstat -ano | findstr :8000`でそのポートを握っている全PIDを確認し、すべて終了してから
起動し直す。

- `.env`の変更は`--reload`のファイル監視対象外のため、変更後は完全な再起動が要る。
- 複数ファイルを短時間に連続編集すると`watchfiles`の再読み込みが1回分しか発火せず、
  古いコードのまま動き続けることがある。挙動が古いままに見えたら再起動する。

## 本番の宛先（frontendのオリジンからbackendへ届くのは一部だけ）

**本番の宛先は、リポジトリの根の`production-origins.json`だけが持つ。** ワークフロー（像のビルド・デプロイ・デプロイのあとの
確かめ）と道具（例: `prod_route_check.py`）はそこから読む。値を書くしかない所（下の表・担当の設定の説明の文等）は、
宛先が変わったら、このファイルと同じ Pull Request で直す。マージすると、
`ci.yml: changes`がこのファイルの変更をbackendとfrontendの両方の変更に数えるので、frontendの像が新しい宛先で作られて出て、
backendのデプロイがCORSの許可へ新しいfrontendの宛先を足す。

| | 宛先 | 中身 |
|---|---|---|
| frontend | `https://ridecompass.app` | Oracle Cloud VM（backendと同じ）。VMのnginxがTLS（certbot）を終端し、`127.0.0.1:3000`のコンテナへ渡す。backendのCORSの許可に無ければ、`deploy-backend.yml`がデプロイのたびに足す |
| backend | `https://api.ridecompass.app` | Oracle Cloud VM。VMのnginxがTLS（certbot）を終端し、`127.0.0.1:8000`のコンテナへ渡す。nginxの設定は`client_max_body_size`を置かず、要求の本文の上限は既定の1MB（超えると413） |

**名前と証明書はリポジトリの外にある。** ドメイン`ridecompass.app`はCloudflare Registrarで取り、DNSもCloudflareが持つ（Cloudflare Registrarは
Cloudflareのネームサーバーを使うのが条件。公式の文書[Cloudflare Registrar](https://developers.cloudflare.com/registrar/)）。2つの名前のAレコードが
VMの公開IPを指し、Cloudflareは中継しない（Proxy statusはDNS only）。**VMの公開IPが変わったら、CloudflareのDNSの2行を直す。**
証明書は2つの名前を1枚に入れたcertbotの`ridecompass.app`で、certbotのnginxの部品（`python3-certbot-nginx`）で更新し、更新のたびに
nginxを読み直す。nginxの設定はVMの`/etc/nginx/conf.d/`にある。**VMのnginxやcertbotを入れ替えたら、`certbot renew --dry-run`が通るかを見る**
（nginxの部品はUbuntuの`nginx`に依るので、nginxを消すと一緒に外れ、更新が黙って失敗し続ける）。更新の失敗はVMのログにしか
残らないので、毎日の本番の確かめ（`.github/workflows/prod-route-check.yml`）が2つの宛先の証明書の残りの日数を見て、
certbotが更新を試み始めてから10日たっても更新されていなければ落ちる（`backend/scripts/prod_cert_check.py`）。

**VMの入口は、OCIのセキュリティリスト（手前の門）とVMのiptables（2枚目の門。`netfilter-persistent`で保存）の両方で同じ形に絞る。**
外から届くのは、80番・443番（TCP）と443番（UDP。HTTP/3）、22番（SSH。開発機の接続元のIPが動くので絞らない）、
5432番（DB。開発機の接続元のIPだけ。本番を読む道具が手元から直接繋ぐ）。それ以外は閉じ、backendの8000番とfrontendの3000番は
外から届かない（前段のnginxが同じVMの中から繋ぐ）。VMに外から届くIPv6の番地は無い。**開発機の接続元のIPが変わったら、
OCIとiptablesの5432番の行を直す。** 規則は`oci network security-list get`と`sudo iptables -S INPUT`で読む。

**画面がbackendを呼ぶ宛先は、像のビルドのときに埋め込まれる。** ブラウザからのAPIは`NEXT_PUBLIC_API_URL`、タイルは
`NEXT_PUBLIC_TILE_BASE_URL`（[static-map-layers.md](../modules/frontend/static-map-layers.md)）、rewritesと管理画面の転送の先は
`BACKEND_INTERNAL_URL`で、`frontend/scripts/image.mjs`が3つともbackendの宛先にして像のビルドへ渡す（撮影の道具も同じ組を使う）。

**frontendのオリジンからbackendへ届くのは、`frontend/next.config.ts`のrewritesにあるタイル類と、管理画面の
転送（`/admin/api/…`→backendの`/api/admin/…`、Basic認証をサーバー側で付ける）だけ。** それ以外のAPI
（例: `/api/cost-axes`・`/api/region/road-inspector`・`/health`）をfrontendのオリジンへ投げると、
Next.jsのHTMLの404が返る（backendの404はJSON）。本番のAPIを手で叩くとき・道具から引くときは、backendの
宛先へ直接投げる。frontend自身の口（`/api/version`）はfrontendのオリジンにだけある。開発機で画面を本番のデータで開くときだけ、APIも`/prod/…`で本番のbackendへ転送する（[setup.md](setup.md)「開発機の画面を本番のデータで開く」）。

## デプロイの反映確認（backend/frontendで注入元が異なる）

デプロイが実際にサービスへ反映されたかを、デプロイ操作をしたブラウザ以外からでも確認
できるよう、両方にデプロイ識別情報を返すエンドポイントを置いている。

| | 稼働先 | `commit`の注入元 |
|---|---|---|
| frontend | Oracle Cloud VM | `deploy-frontend.yml`が像のビルドへコミットを渡し、像の`GIT_COMMIT`に入れる（`frontend/Dockerfile`） |
| backend | Oracle Cloud VM | デプロイワークフローがVM上で`git rev-parse HEAD`を実行し、`GIT_COMMIT`として`docker run`へ渡す |

ローカル開発ではどちらの環境変数も無いため`null`になる。`started_at`（プロセス起動時刻、
モジュール読み込み時に一度だけ評価）は、デプロイのたびに再起動される運用のため直近
デプロイの目安にもなる——`commit`が変わっていなくても、再起動自体が起きたかを確認できる。

確認は`GET /health`（backend）と`GET /api/version`（frontend）の`commit`を、手元の
`git rev-parse HEAD`と突き合わせる。frontendの版は、画面のメニューの頭でも見られる（`commit`の頭8文字）。

**backendのデプロイは、masterのCIが通ったコミットを、本番プロセスに届く変更があるときだけ
出す。** `ci.yml`の`deploy-backend`が、masterへのpushで`ci-ok`（このワークフローの検査の全部の結論）が
通ったときだけ`deploy-backend.yml`を呼ぶ——どれかが赤ならデプロイは起動しない。ただし文書・コメントの名指しの検査
（`named-references`）だけは、masterでは`ci-ok`に数えず、デプロイを止めない（下の「文書の整合は、置き場に依らずいつも走るジョブに置く」）。呼ばれた側は、本番で
動いているコミット（コンテナの`GIT_COMMIT`）からCIを通ったコミットまでの差分を
`backend/scripts/deploy_gate.py`で見て、出すかを決める。

- **差分の起点は直前のpushではなく、本番で動いているコミット。** CIが赤で出せなかった変更は、
  次にCIを通ったコミットの差分にそのまま含まれて出る（直前のpushとの差分では、テストだけを
  直したコミットがコードの変更を運ばず、その変更が次の変更まで出なくなる）。
- **出すのはCIを通ったそのコミットで、masterの先端ではない**（先端はCIを通っていないことがある）。
  後から終わった古いCIの実行は、本番のコミットより古ければ出さない。判定とデプロイは1つの
  ジョブで1本ずつ走る。
- **本番が既にこのコミットで動いているときは、入れ替えずに入れ替えの後の確かめだけを走らせる**（`deploy_gate.py`の`verify`。frontendも同じ）。
  確かめで落ちた実行を打ち直したとき、確かめを飛ばして成功で終わると、成功が「確かめ直して通った」ことを意味しなくなる。
  同じコミットを入れ替え直すのは、手動の起動（`workflow_dispatch`）だけである（打ち直しは入れ替えないので、壊れたコンテナのままなら赤が続く）。
- **入れ替えたコンテナが、今ビルドしたコミットとして`/health`に応答するまで待つ。** `docker run -d`は起動の成否を
  見ないため、起動が止まったまま作り直しや再起動を繰り返すコンテナでもUpのまま成功扱いになる。上限までに応答しなければ、
  コンテナの状態と再起動回数・ログの末尾を出してジョブを失敗させる。応答までの秒数は毎回ジョブのログに出る。上限は60秒で、
  本番の実測（コンテナを入れ替えてから応答まで4秒）の十数倍——起動時に走るのはDBからの道の区分・費用の軸の定義と較正値の読み込みだけで、
  上限に届くのは起動が止まったときに限る。起動が遅くなる変更を入れたら、ログの秒数を見て上限を決め直す。
- **入れ替えたあと、本番のスキーマと出したコードのORMの宣言の差を測る**（同じイメージで`scripts/schema_gap.py`）。
  新しいコードの読み書きを壊しうる差（本番に足りない表・列・制約・索引、型・NULL許容・既定値の値の違い、本番だけが持つ制約・一意の索引・
  既定値の無いNOT NULLの列）が1件でもあればジョブを失敗させ、差の行をログに出す。本番が宣言より多く持つだけの差（宣言に無い表、NULLを許すか
  既定値のある宣言に無い列、宣言に無い既定値、一意でない索引）は、ログに出すだけで落とさない。積み上げ式のmigrationは持たず、差は人が本番で埋める。
  埋めるのは、新しいコードが書く・読む表や列なら出す前（.claude/rules/deployment-sync.md「コミットと同時に揃えるもの」）、
  古いコードが読む列を消す・新しいコードが宣言しただけで読まない表を作るなら出した後で、
  **測るのは入れ替えの後、出すのは止めない**——前で止めると、出した後に埋める差がデプロイを止めて埋められなくなる。
  出した後に消す列・既定値は、消すまで本番が多く持つ差なので落とさない（落とすと、消すまでの間の関係ないマージのデプロイも赤になり続ける）。
  消すのは、その差を持つ本番の作業の対話作業の issue の約束で、デプロイの約束ではない。宣言しただけの表は、作るまで本番に足りない差として
  落ちる（読むかどうかを道具が見分けられないため）。
  赤のまま次のデプロイも出る（判定は本番のコミットからの差分で、前の実行の成否を見ない）ので、差を埋めるまで毎回赤になる。
  下の「本番でルートを作る確かめ」とは別の段にし、互いの失敗で飛ばさない（差が続く間も確かめは回る）。
- **探索のJIT（numba）のコンパイル結果はイメージの組み立てで焼く**（`backend/Dockerfile`の`compile_search_kernels`）。
  焼かないと、コンパイル結果の置き場がコンテナの書き込み層のためコンテナの入れ替えで消え、デプロイ後の最初のルート
  生成がコンパイルを払う（本番の都心40kmで初回11.9秒・2回目5.1秒、差の大半がコンパイル）。
  **numbaのキャッシュは、組み立てた機械のCPUの型
  （LLVMのtriple・CPU名・CPUの機能）と、元のファイルの更新時刻・大きさが実行時と一致するときだけ読まれる**
  （numbaの`core/caching.py`: 索引の鍵に`codegen.magic_tuple()`、索引の印に`st_mtime`・`st_size`）。今はVMの上で
  組み立ててそのVMで動かすので一致する。**組み立てを別の機械（CIのランナー等）へ移すと、エラーも出ずに焼いたものが
  読まれなくなり、初回のコンパイルが戻る**——移すときは、実行する機械で1回コンパイルする段を別に置く。
- **CIを待つぶん、反映はpushからCIの所要だけ遅れる。** 急ぎの修正でも待つ。待たずに出す手段は
  `deploy-backend.yml`の手動起動（`workflow_dispatch`）で、選んだrefの先端を判定なしで出す。

本番へ届くファイル（`deploy_gate.py: deploy_paths`。gitのpathspecとして`git diff --name-only`に当てさせる）は、
イメージに入るもの——`backend/Dockerfile`と、出したいコミットのそのDockerfileがCOPYするもの——と、イメージの外から届くもの
（`deploy_gate.py: HOST_PATHS`）である。イメージに入らないもの（テスト・lint設定等）は、COPYしないことで外れ、
別の一覧を持たない。`backend/ops/`（VMのホストで動くsystemdのユニットとシェル）はイメージに入らないが`HOST_PATHS`に入る
——デプロイがVMの作業コピーをそのコミットへ揃えて`systemctl daemon-reload`を打つことでだけ届く。イメージには入るが本番
プロセスが読まないもの（`export_openapi.py`とそれだけが読む表示値の宣言）は`deploy_gate.py: NOT_DEPLOYED`が外す。
表示値の変更は生成物（`frontend/src/types/generated/`）を経由してfrontendのデプロイで
画面へ届くため、backendのコンテナを入れ替える理由にならない。**外したモジュールを本番側が
importすると、その変更だけが本番へ届かなくなる**（エラーにならず古い値で動き続ける）。
`backend/tests/structure/test_deploy_exclusions.py`がその一覧とDockerfileから母集団を
導いてこれを検査する。

**frontendのデプロイも、masterのCIが通ったコミットを出す。** `ci.yml`の`deploy-frontend`が、
`deploy-backend`と同じ条件で、`deploy-backend`が終わってから（結果は問わない）`deploy-frontend.yml`を呼ぶ——最後の確かめが管理画面の読む口が
backendにあるかを見るので、同じコミットで足した口はbackendが先に出ていなければ無いと出る。像は同じCIの実行の`frontend-image`が`frontend/Dockerfile`で本番と同じ引数で
作り、e2eと全状態の走査がその中のアプリを試し、GitHubのコンテナの置き場（`ghcr.io/<リポジトリの持ち主>/ride-compass-frontend:<コミット>`）へ
置いたもの——**本番に出る中身は、CIが試した中身と同じ**。呼ばれた側は作り直さず、VMにその像を置き場から取らせて入れ替える。

- **像はarm64で作り、arm64で試す。** VMはAmpere A1（arm64）で、像の中にはCPUの種類ごとの部品（`sharp`）が入るので、
  `frontend-image`と`e2e`はarm64のランナーで走る（e2eはその像から取り出したアプリを起こすので、像と同じ種類でないと動かない）。
- **VMに置き場の資格を置かない。** 取るときだけ、そのジョブの`GITHUB_TOKEN`をSSHの標準入力で渡して`docker login`し、取り終えたら`docker logout`する。
- **出すかはVMで動いているコンテナの`GIT_COMMIT`で決める。** CIを通ったコミットが本番のコミットか、その祖先なら出さない
  （後から終わった古いCIの実行）。本番のコミットが読めない・履歴に無いときは出す。この見分けはbackendと同じ道具
  （`backend/scripts/deploy_gate.py`の`--any-change`）が持つ。このワークフローは変更のパスでは振り分けず、`ci.yml`が`frontend/`の変更があるときと、master の push で deploy-frontend のジョブの定義が変わったときに呼ぶ（下の「CIの実行枠」）。
- **入れ替えは、止めてから起こす。** 新旧が3000番を取り合うので、入れ替えの数秒はnginxが502を返す。起こしたあと、VMの中で
  `/api/version`がそのコミットになるまで待ち（上限60秒。待った秒数は毎回ジョブのログに出る）、外からも本番の宛先の`/api/version`を見る。
  管理画面からは、本番 DB を集計しない管理 API の口の1つを取り次げるかと、管理画面が読む口がVMの backend の`/openapi.json`に
  全部あるかを見る（集計する口は待たない。所要が本番 DB の大きさで決まるため）。
  判定・入れ替え・待ちは1つのジョブで1本ずつ走るので、後から終わった古いCIの実行が新しいコミットを上書きしない。
- 待たずに出す手段は`deploy-frontend.yml`の手動起動（`workflow_dispatch`）で、選んだrefの先端から像を作り、判定なしで出す。

**タイルプロパティを削除する変更はデプロイ順序に制約がある。** backendとfrontendは別
サービスとして入れ替わり、同じコミットではbackendが先に出る（上の`deploy-frontend`の待ち）。プロパティの**追加**は
常に後方互換（旧フロントは知らないプロパティを無視する）だが、**削除**を含む世代を
backendが先に配信すると、そのプロパティの有無を見ている旧フロントの凡例フィルタが
全地物に一致し、対象レイヤーが一時的に「不明」表示になる。frontendの変更を先のコミットで
出してから、backendの削除を出す。

## 本番でルートを作る確かめ

**本番のbackendと本番の実データで、利用者の主な操作（ルートを作る・編集したルートを評価する）が通るかを外から見る。** CIの層は
どれも本番の実データを通さない（e2eは応答がモックで、`frontend/e2e-live/`はCIに載らず、担当が変更のときに手で回すだけ）。
`backend/scripts/prod_route_check.py`が、画面の既定の条件で生成を1回頼み、終わるまで結果を聞く。候補が0件なら失敗にする。
続けて、作った候補どうしを共に通る地点で乗り換えた経路（`prod_route_check.py: spliced_edge_ids`）の評価を1回頼み、評価が
返らない・乗り換えを試せる候補の組が無い・ジョブが失敗したときも失敗にする（乗り換えの評価は生成と別の範囲の作り方を通るので、
生成が通っても乗り換えだけが壊れうる）。応答の中身（区間の値・代償の内訳）はコードだけで決まるのでCIのテストが見て、ここでは
見ない。軸の定義の誤りも見ない（定義は管理APIで出し入れし、入れるときに型が検める）。本番には書き込まない。

- **回すのは2か所。** `deploy-backend.yml`が出したあと（出さなかった実行・入れ替えの段で落ちた実行では回さない。
  スキーマの差の段の成否には左右されない）と、
  `prod-route-check.yml`が毎日1回。本番の値はデプロイを伴わずにも変わる（派生データの作り直し・取込・外部の観測の取込の
  止まり）ので、デプロイのあとだけでは次のデプロイまで気づけない。どちらも落ちたら
  GitHub Actionsの失敗の知らせが届き、出したものは戻さない。決まった時刻の起動（`schedule`）は、GitHubが混むと遅れ、
  ひどく混むと取りこぼされ、publicのリポジトリに60日動きが無いと止められる（公式の「Events that trigger workflows」の
  `schedule`）。
- **上限**: 生成と乗り換えの評価を合わせて待つのは`backend/scripts/prod_route_check.py: GENERATION_LIMIT_SECONDS`（120）秒までで、超えたら失敗にする。段には`timeout-minutes`の3分を置く。
  2026-10-10に本番で同じ条件を測った値は、デプロイで再起動した直後の1回目が生成36.6秒（結果を聞いた回数21）、2回目以降が
  約4秒で、上限は再起動の直後の生成の約3倍（乗り換えの評価の所要は未計測）。デプロイのあとの確かめはいつも再起動の直後の形になる。
- **利用者への影響**: 本番は生成を同時に決まった本数までしか受けないので、確かめの生成が走っている間（約4秒、再起動の直後は
  約40秒。乗り換えの評価の所要は未計測）に利用者の生成が重なると、上限を超えた分は枠の空きを待たされ、待てる数か時間を超えた分は混み合いとして断られる。
- **受け付ける全長の上限（`domain/route_request.py: MAX_ROUTE_DISTANCE_KM`）の距離は試さない。** 上限の距離の探索範囲は、
  1本で`services/graph_service.py: SearchMemory`の予算の大半を取り、走っている間は利用者の生成をほぼすべて混み合いとして
  断らせる。上限の距離はほかの生成と重なれば混み合いとして断られうる距離で、確かめが通らなくても利用者への約束が破れたとは
  読めず、確かめの持ち時間の中で上限の距離を作れる所要も未計測である。

## 本番の点のタイルの確かめ

**本番のbackendで、点の密な所の点のタイルが上限の中で空でなく返るかを外から見る。** タイルを作る問い合わせが遅いと、地図に点が
出るまで待たされる。返ったタイルが空なら点の無い所と同じ見た目で、画面を見ても不具合と気づきにくい。点のタイルのテストは小さな見本の点で束ね方を見ていて、テストのDBに本番の規模の点は無いので、
作る時間はこの確かめでしか見ない。`backend/scripts/prod_point_tile_check.py`が、点の層（`infrastructure/point_tile_layers.py: POINT_TILE_LAYERS`）
ごと・配る倍率ごとに、点の密な所（`prod_point_tile_check.py: DENSE_POINT`）を含む1枚を公開の口で取り、200で返らない・空のタイル
（`infrastructure/vector_tile.py: encode_empty_tile`の形）・`prod_point_tile_check.py: TILE_LIMIT_SECONDS`（10）秒を超えたのどれかなら、
層・倍率・時間・大きさを出して失敗にする。本番には書き込まない。

- **回すのは2か所。** `deploy-backend.yml`が出したあと（上の「本番でルートを作る確かめ」と別の段で、互いの失敗で飛ばさない）と、
  `prod-route-check.yml`が毎日1回（ジョブ`point-tiles`）。点の数は取込・派生の作り直しでデプロイを伴わずに増える。
- **配信のディスクのキャッシュに当たったタイルは、作る時間を測らない。** 作れたタイルは世代ごとにディスクへ残り、
  範囲の外の空のタイルは残さない（`infrastructure/region_tile_cache.py: serve_region_tile`）。束ねるSQLを変えると世代が
  変わるので、デプロイのあとの確かめは作り直しを測る。DBの障害は503で返る。
- **上限**: 2026-10-28に本番のDBで新宿駅の真ん中を含むタイルを作った所要は、点の層と倍率のどれも1.4秒以内（ridecompass/ride-compass#1395の
  直したSQL。直す前の補給・停止要因のz12は33.8秒で、配信は20.6秒で17バイトの空のタイルを返した）。同じ日に直したSQLを出したあと、
  公開の口から取った所要は0.5〜3.1秒（一番遅いのは約1.3MBの立ち寄り先のz12）。上限は作り直しの所要の約7倍にする。

## CIの実行枠（リポジトリがpublicである間の前提）

**GitHub Actionsの実行時間は、リポジトリがpublicである間は課金も分数の上限も無い。** GitHubの
公式（[Actionsの課金](https://docs.github.com/en/billing/concepts/product-billing/github-actions)）は、
publicリポジトリで標準のGitHubホストランナーを使う実行を無料としている。残る制約は
[Actionsの制限](https://docs.github.com/en/actions/reference/limits)で、Freeプランでは同時に
動くジョブの数と1ジョブの実行時間（6時間）に上限がある。同時実行の上限を超えた分は失敗せず、
空くまで待つ。

この前提の上で、CIは次のように組んである。

- どの出来事でCIが走るかは.claude/skills/run-checks/SKILL.md「検査の置き場（手元・作業ブランチのCI・masterのCI）」が持つ。
  作業ブランチへのpushで走らせないのは、検査はPull Requestの実行で済み、誰も待たないpushの実行で枠を使わないため。
  backendの本番へのデプロイは、masterへの
  pushでCIが通ったときだけ`ci.yml`から呼ばれる（上の「デプロイの反映確認」）。
- `ci.yml`は、同じref（master・Pull Requestごと）の実行を1本ずつ動かし、待ちは一番新しい1件だけにする（`concurrency`）。
  後のコミットは前の変更を全部含み、古いコミットの実行はデプロイにもマージの判断にも使わないため。Pull Requestは
  新しいpushで走っている実行も打ち切り、masterは走っている実行を最後まで走らせる（デプロイが同じ実行の中で走るので、
  途中で切らない）。Pull Requestの題名・説明文の書き直し（`edited`）は中身を変えないので、走っている実行を打ち切らずに終わりを待ち、
  その実行が成功していれば検査を回し直さない（`changes`の`tested`）。打ち切った・待ちから外した実行のコミットにはCIの結論が残らないので、結論は最新のコミットで読む
  （.claude/skills/run-checks/SKILL.md「CIの結論を読む」）。ゲートの公開（`deploy-gate`）も同じ実行の中で走るので、masterの
  前の実行が終わるまで待つ。
- ジョブの分け方・キャッシュは、所要時間と同時実行の枠で決める（理由は各ワークフローのコメント）。
- **`ci.yml`は検査を2段に並べ、落ちた版の残りを走らせない。** 軽い検査（静的検査・単体のテスト・像の確かめ）を段1で
  並べて走らせ、重い検査（e2e・全状態の走査）は段1のどれも落ちず・取り消されずに終わったときだけ始める。段に分けたぶん通る版の
  待ちは延び、延びる幅は段1の一番長いジョブで決まるので、段1のジョブの持ち時間（`timeout-minutes`）を待ちの予算として詰めてある
  （決め方は`ci.yml`の先頭）。段1の検査が予算を超えて延びたら持ち時間で切られ、上げるか・速くするか・段2へ移すかをその変更で決める。
  重い検査のジョブを細かく割って待ちを縮めることはしない——待ちを決めているのは、検査の所要より同時に動くジョブの数の上限で、
  ジョブごとに用意（containerの用意・`npm ci`）を払う本数を増やすと、取り合いのときの待ちが延びる。
- **どのジョブを走らせるかは、変わった置き場で決める。** 置き場（`backend/`・`frontend/`・`scripts/`）はどれも自分のテストを自分の中に
  持ち、`ci.yml: changes`は変わったファイルの頭からどの置き場が変わったかだけを見て（本番の宛先の`production-origins.json`は、
  両方の像が読むのでbackendとfrontendの両方に数える）、その置き場の検査（backendならテスト・api-contract・
  像の確かめ、frontendならテスト・e2e・全状態の走査・api-contract・像の確かめ、`scripts/`なら道具のテスト）とデプロイを走らせる。
  それ以外の変更（文書・タスク管理・ほかのワークフロー）では、置き場に依らないジョブ（文書の整合・ゲートの検査等）だけを走らせる。`ci.yml`と`.github/actions/`を変えたら、
  定義が変わったジョブ（使う`.github/actions/`の手順が変わったジョブと、それらが出力を読むジョブを含む）だけを足して走らせ、ほかのジョブは
  置き場で決める。手順の変わっていないジョブのテストを回しても定義の確かめにはならず、ジョブどうしのつながりはいつも走る`doc-reading-tests`の
  ワークフローを読むテストが見る。ジョブの外（`on`・`concurrency`等）が変わったときは、全部を走らせる。
  YAMLとして読んだ中身で比べ、コメントだけの変更は定義の変更に数えない（`run`のシェルの中のコメントは中身なので数える）。置き場の外を読むテストは読む側の置き場へ置き（backendのための道具は`backend/scripts/`）、それでも外のファイルを読むなら、そのファイルを読む側の置き場の判定に足す（道具のテストが`scripts`の判定に当たらない外のファイルを読むと、`scripts/tests/conftest.py`が落とす）。
  走らせるジョブの組は`changes`の段だけが持ち、ジョブの`if`と`ci-ok`が読む。
- **masterのpushの`changes`は、pushの実行が成功した一番近い祖先と比べる。** 直前のコミット
  （`github.event.before`）と比べると、直前の実行が失敗で終わったか待ちのまま取り消された（上の`concurrency`）とき、その変更が
  検査もデプロイもされないまま、次の文書だけの変更の実行がそれを飛ばして成功で終わる。デプロイだけが落ちた実行のあとは、
  確かめ済みのテストも走り直すが、余分に走るだけで抜けはしない。
- **masterのpushは、取り込んだPull RequestのCIが同じ中身を検査済みなら、検査を回し直さない。** Pull RequestのCIは先頭へ
  その時のmasterを合わせた版を検査するので、比べる相手が親（親の実行が成功している）で、先頭が親を含み、先頭とマージのコミットの
  木が同じで、その先頭のCIが成功していれば、同じ中身を検査済みとみなし、frontendの像・デプロイ・ゲートの公開と、
  いつも走るジョブ（下の`docs-consistency`等）だけを走らせる。CIの定義を変えたときと、確かめられないときは、置き場のとおり回す。
- **Pull Requestの`changes`は、検査するマージのコミットの基の側の親と比べる。** `pull_request`の出来事の`base.sha`は
  Pull Requestへpushしたあとに基の先端が進んでも新しくならず、そのまま比べるとその間に基へ入った変更が差に混ざる
  （`.github/actions/pr-base`）。
- **タスク管理は製品のCIと分ける。** タスク管理の置き場（`.github/taskflow-paths`。ゲートの`tools/flow-gate/`と
  担当のワークフロー）の検査とゲートの公開は`ci.yml`の`flow-gate`・`deploy-gate`が持ち、置き場に依らずいつも走る。
  `ci.yml: changes`はその置き場だけの変更で製品のジョブを走らせず、backend・frontendのデプロイも起動しない。
  置き場の定義は、総量の計測（`scripts/review_checks.py: TASKFLOW_PREFIXES`）が読む。
- **ワークフローは`paths`で飛ばさず、いつも起こす。** コードのリポジトリは、master へ入れる前に必須チェック
  （`ci.yml`の`ci-ok`。このワークフローの検査の全部の結論）が通ることを求める。ワークフローごと飛ばすと必須チェックが Pending のまま残り、
  Pull Request がマージできない（公式の「Troubleshooting required status checks」）。ジョブを飛ばすのは
  `changes`ジョブが決め、ジョブの`if`で飛ばしたものはスキップとして必須チェックを通る。
- **文書の整合は、置き場に依らずいつも走るジョブに置く。** 文書の整合の検査（`scripts/review_checks.py docs`）は
  文書だけの変更こそが対象なので、`changes`の決める組に入れず、常に走る`ci.yml`の`docs-consistency`に置く。
  ワークフローを読むテスト（`doc-reading-tests`）と、文書・コメントの名指しの実在の検査（`named-references`）と、backendの外のPythonと
  shの静的検査（`repo-wide`）も同じく常に走らせる。名指しの検査はPull Requestでは`ci-ok`に数えるが、masterのpushでは数えず、`e2e`もそれを
  待たない。名指しのずれは利用者に届く壊れではなく、それで本番への反映を止めない。落ちれば実行の結論は失敗になり、ゲートがmasterの落ちとして
  直すissueを起こす。`backend`のジョブはこのテストを走らせない（走らせると、backendを変えたmasterのpushでまた反映を止める）。
- **1つの持ち主（タスクの issue・master）が同時に動かせるジョブは、レーンの数までにする。** 同時に動くジョブの上限は
  組織全体で1つで、GitHub の標準の道具には持ち主ごとの取り分が無い（`strategy.max-parallel` は1回の実行の中だけ、
  `concurrency` は同じ group を1本ずつにするだけ）。そこで、ランナーを取るジョブはどれも、ジョブの `concurrency` の group を
  「<鍵>-lane-<レーン>」にし、`queue: max` で待たせる。group はワークフローをまたいでリポジトリで1つなので、同じ鍵のジョブは
  レーンの数より多くは動かず、多い分は取り消されずに順に待つ。持ち主の数×レーンの数が組織の上限を超えた分は、ふつうの順番待ちになる。
  - 鍵は、Pull Request なら元のブランチ（タスクの作業ブランチ `orch/tasks-<番号>`）、push・定時・手の起こしなら ref の名前。
    担当（`claude-task.yml`）は、起こすときの入力の issue から作業ブランチの名を組む。
    本番へ出す・公開するジョブは、どの ref から起こしても行き先が1つなので、鍵を master に決めてある。
  - レーンは決め打ちで、ジョブごと（matrix なら行ごと）にどのレーンかを書く。式に余りの演算が無く、空いたレーンを取り合う形は
    書けない。担当は持ち時間いっぱいまで動くので、レーン0を担当だけに与え、ほかのジョブはレーン1以降に置く（同じレーンに置くと、
    担当が終わるまで待つ）。同じ実行の中で並んで始まるジョブは別のレーンへ、長いジョブは始まりの
    短いジョブとだけ同じレーンへ置き、Pull Request の CI の通しの長さを延ばさない。
  - ワークフローを足す・ジョブを足すときは、どのジョブにもレーンを書く。

**privateにしたら、この節の前提が崩れる。** 公式の同じページによれば、Freeプランのprivate
リポジトリは標準ランナーで月2,000分までで、支払い方法が未登録なら使い切った時点で実行が止まる
（登録済みなら超過分が課金される）。privateへ切り替えるときは、切り替えの前に次を見直す:
Pull RequestごとにCIを走らせるか、古い実行を打ち切るか（`concurrency`）、文書・運用の道具
だけの変更でジョブを飛ばす範囲（`ci.yml: changes`）、ジョブの分け方とキャッシュ。検査の門を
CIだけに置いているため、CIの分数が尽きると検査そのものが止まる。

## 秘密の値とトークン

**どのトークンが誰の名義で、どこへ届き、どこで使われているかは、GitHub・Cloudflareの画面にもコードにも
まとまって無く、この表だけが持つ。** 値はここに書かない。トークンを作る前に、この表で今あるものを使えないかを
見る。トークンを作る・消す・権限や届く範囲を変えるときは、同じ変更でこの表を直す。どの名義でどこへ書くかの
決まりは[flow.md](../conventions/flow.md)「担当」の「名義」が持つ。

| 入れた場所 | 名前 | 中身（作った人・Resource owner・届く範囲・権限・期限） | 使う所 |
|---|---|---|---|
| ridecompass/ride-compassのActionsの秘密の値 | `CODE_TOKEN` | hidakagitが作ったfine-grained。Resource ownerはridecompassで、届くのはridecompass/ride-compassだけ。Actions・Contents・Issues・Pull requests・Variables・Workflowsは読み書き（Workflowsは2026-10-09に足した。担当が`.github/workflows/`を自分でpushする）、Commit statusesは読むだけ。期限は未記録 | `claude-task.yml`（checkout・Claudeの連携・ghの既定） |
| 同 | `FLOW_BOT_TOKEN` | hidakagit-botが作ったfine-grained。届くのはridecompass/ride-compass-tasksだけ。Contentsは読み書き（担当の手番の記録をリリースへ置く）。期限2027-09-29 | 担当と流れの道具が置き場へ書く。開発機ではユーザー環境変数の同じ名前 |
| 同 | `CLAUDE_CODE_OAUTH_TOKEN` | Claudeの契約のトークン（GitHubのトークンではない） | `claude-task.yml` |
| 同 | `CLOUDFLARE_API_TOKEN`・`CLOUDFLARE_ACCOUNT_ID` | Cloudflare | ゲートと回答フォームの公開（`ci.yml`の`deploy-gate`） |
| 同 | `ORACLE_VM_HOST`・`ORACLE_VM_SSH_KEY` | 本番のVM | backendとfrontendのデプロイ |
| ゲートのWorker（`ridecompass-gate`） | `APP_ID`・`APP_KEY`・`WEBHOOK_SECRET` | GitHub Appの鍵とWebhookの秘密 | ゲート |
| 回答フォームのWorker（`ride-compass-answer`） | `APP_ID`・`APP_KEY`・`FORM_TOKEN` | `FORM_TOKEN`はhidakagitが作ったfine-grained `ridecompass-answer-form-2`。Resource ownerはridecompassで、届くのはridecompass/ride-compass-tasksだけ。期限2027-09-29 | 回答フォームの答えをhidakagitの名義で書く |

## DBの版（本番が正本）

**本番DBの版が正本で、CIと`docker-compose.yml`はそれに従う。本番の版を上げたら、同じ変更で
CIと`docker-compose.yml`も上げる。** CIが本番と違う版で合否を決めると、関数・プランナーの
挙動の差がCIで通って本番で違う形になる。

| | PostgreSQL | PostGIS | 入れ方 |
|---|---|---|---|
| 本番 | 18 | 3.6 | Oracle Cloud VM（Ubuntu 24.04・aarch64）へ、PostgreSQL公式のaptリポジトリ（PGDG）のパッケージ |
| CI（`ci.yml`のbackendジョブ） | 18 | 3.6 | `ubuntu-24.04-arm`ランナーへ、本番と同じ配布元・同じパッケージ名で入れる |
| ローカル・クラウドのセッション（`docker-compose.yml`） | 18 | 3.6 | `postgis/postgis:18-3.6`イメージ（Debian） |

- **揃えるのはメジャー版まで。** パッチ・マイナーは同じ配布元の最新に追従する（CIは実行の
  たびにその時点の最新、本番はVMでaptを更新した時点の版）。本番の実際の版は
  `backend/scripts/run_probe.py --in-container`で`SELECT version()`・`postgis_full_version()`を
  引いて確かめる。CIの版は実行ごとの注釈（`DB`）に出る。
- **DB側のGEOS・PROJ（PostGISの空間演算・座標変換を担う）も、本番・CIともPGDGの版**
  （`libgeos-c1t64`・`libproj25`・`proj-data`）。Ubuntu本体のアーカイブにも同じパッケージ名の
  古い版があり、PGDGの`postgresql-18-postgis-3`はどちらでも入る。**本番でaptを更新すると
  GEOS・PROJも進む**——CIは実行のたびにPGDGの最新を入れるので、本番のaptを長く止めると
  CIだけが先へ進む。本番の実際のGEOS・PROJの版も`postgis_full_version()`（上）で読める。
- 開発機（Windows）は別の配布物で、版が揃わない（PostgreSQL 18.6・PostGIS 3.6.2・
  GEOS 3.14.1dev・PROJ 8.2.1。2026-09-23）。GEOS・PROJの挙動差が効く検査（土地被覆の帯の形等）は
  CIで判定する。
- **CIのbackendジョブは本番と同じaarch64で動かす。** `postgis/postgis`のイメージはamd64しか
  配っていない（Docker Hubの説明の「Supported architecture」）ため、arm64のランナーでは
  サービスコンテナにできず、ランナーへ直接入れている。GitHubの標準ランナーのarm64は、
  リポジトリがpublicである間は無料（下の「CIの実行枠」）。
- CIは`backend/Dockerfile`のイメージの中ではなく、ランナーのPython（`setup-python`）で
  テストする。版はそのイメージの`FROM`から取る（`.github/actions/python/action.yml`）。Pythonの依存はwheelが自前のライブラリ（GEOS・PROJ等）を同梱するため本番と
  同じものになるが、**wheelに同梱されないOSのライブラリ**（例: rasterioが要る`libexpat`）の
  差はCIのテストでは見えない。それはCIの`backend-image`（本番と同じDockerfile・aarch64の像の中の
  `import app.main`）で止まる。
- `postgis/postgis`の18以降のイメージは、データの置き場（`VOLUME`）が`/var/lib/postgresql`で、
  17以前（`/var/lib/postgresql/data`）と違う。データ形式もメジャー版の間で互換が無く、
  旧版のボリュームは新しい版で開けない。

## 本番PostgreSQLの設定（既定から変えたものと、その理由）

既定から変えた設定はここへ理由つきで残す。**理由の無い設定変更を増やさない**——
なぜそうなっているか分からない値は、次に誰かが戻すか、別の値を足して悪化させる。

**`jit = off`**（`ALTER DATABASE`で両DBへ設定）。材料を引くクエリは材料ごとにCASE式を
並べるため式が非常に多く、JITのコンパイル代を回収できない。PostgreSQL自身の出力:

```
JIT: Functions: 45
Timing: ... Optimization 369.2ms, Emission 440.7ms, Total 924.7ms
Execution Time: 1605.6 ms      （jit=off なら 678.6 ms）
```

実行1,605msのうち925msがコンパイルそのもので、実処理の678msより高い。発動条件の
`jit_above_cost`は推定コストの高さを見るが、推定コストは行数だけでなく**式の数**でも
上がるため、式が多いだけで行数はそこそこのクエリでも発動する。**式の少ないクエリは
ほぼ変わらず、式の多いクエリだけが1.7倍速くなる**という非対称が、この説明を裏づける。

`ALTER DATABASE`の設定は**新規接続から効く**。稼働中のコンテナの既存接続には次の
デプロイまで反映されない。

## 本番VMの自動更新の時刻

**自動更新（`unattended-upgrade`）は毎日 04:30（日本時間）に、ずらさずに回す。** Ubuntu の既定（`apt-daily-upgrade.timer` の
06:00 UTC から最大60分のずらし）のままだと、ライブラリを入れたあとの起こし直し（Ubuntu 24.04 の `needrestart` は既定で自動）が
PostgreSQL を毎日決まらない時刻に十数秒止め、走っている派生の作り直しと利用者の要求を切る。利用の少ない時刻で、毎日 03:17 からの
DB のバックアップの書き出しの後に置く。派生の作り直しは、この時刻を避けて流す。

VM の上書きは `/etc/systemd/system/apt-daily-upgrade.timer.d/override.conf`（`OnCalendar=*-*-* 04:30:00 Asia/Tokyo`・
`RandomizedDelaySec=0`）で、デプロイは届けない（VM で手で置いた）。消して `systemctl daemon-reload` を打てば Ubuntu の既定へ戻る。
VM が止まっていて時刻を逃した回は、`Persistent=true`（既定）で起動のときに回る。

## 本番のログ

**backend のコンテナと、別のコンテナで打つバッチ（派生の作り直し・取込）は、ログを VM の journal へ送る（`--log-driver=journald`）。**
Docker の既定（`json-file`）のログはコンテナに付き、デプロイがコンテナを消して作り直すたびに一緒に消える。journal へ送った分は
コンテナを消しても残り、運用者への警告や本番で起きたことの調べに後から読める。

- **残る期間**: VM の journald は既定の設定のまま（`/var/log/journal` があるので、ディスクに残す）。期限は決めず、容量の上限
  （journald の `SystemMaxUse=` の既定。ファイルシステムの10%か4GBの小さい方）に届いたら古いものから消える。backend のログは1日に
  1MB に届かない量なので、上限に届くまでは数か月分が残る。期限を言い切る要が出たら `MaxRetentionSec=` を VM の設定に足す。
- **読み方**: 開発機から SSH で、`sudo journalctl CONTAINER_NAME=<コンテナの名前> --since "<日時>"`（配信のコンテナは
  `ridecompass-backend`。`docker run --rm` のバッチは名前を付けなければ Docker が付けた名前になるので、`IMAGE_NAME=ridecompass-backend:latest`
  で絞って日時で見分ける）。動いているコンテナの分は `docker logs` でも読める。
- **応答の速さの1行**: 配信のコンテナは、外部I/Oとキャッシュの記録（`backend/app/infrastructure/debug_log.py: log_external_call`。地図のタイルの
  `region:<道の区間の線のレイヤー>-tile`・`region:<点のレイヤー>-tile`・`region:landcover-tile`・レンズの`region:lens`等）を時計の10分ちょうどで区切り、その間に記録の
  あった種類ごとに1行を INFO で出す（コンテナを止めるときも、その時点までの分を出す）。書式は
  `[summary:<種類>] window_s=<区切りの秒> calls=<件数> errors=<誤りの数> hit_rate=<持ちに当たった割合。持ちを見ない種類は-> <組>_ms=n:<件数>,p50:<中央値>,p90:<90%点>,max:<最大>`
  で、組は持ちに当たった要求（`hit`）・当たらなかった要求（`miss`）・持ちを見ない要求（`nocache`）のうち件数のあるもの。所要はミリ秒で、
  中央値と90%点は比が1.1の刻みの上端で出す（真の値より最大で1割大きい）。起動の直後の区切りは10分より短い（`window_s`で分かる）。
  種類ごとに拾うには `sudo journalctl CONTAINER_NAME=ridecompass-backend --since "<日時>" -o cat | grep -F "[summary:region:road_surface-tile]"`。

根拠は Docker の journald ドライバの公式の文書（https://docs.docker.com/engine/logging/drivers/journald/ ）と
journald.conf（https://www.freedesktop.org/software/systemd/man/latest/journald.conf.html ）。

## 本番Redisの設定

Redisは失っても上流から取り直せる短命キャッシュ専用の層で、**正本データを持たない**（方針は[caching.md](../../.claude/rules/caching.md)）。
本番はOracle Cloud VMへネイティブに導入する（backendコンテナが`--network=host`のため
追加設定なしで到達できる）。ローカル開発は`docker-compose.yml`のredisサービス。

`/etc/redis/redis.conf`へ`maxmemory 2gb`・`maxmemory-policy volatile-lru`を設定する
（VM全体のメモリをPostgreSQL・backendコンテナと分け合うための配分）。**上限を外すと、
用途を広げたときに同居するVM全体のメモリを圧迫する。** 現行のキーはすべてTTL付きの
ため`volatile-lru`（TTL付きキーの中からLRUで退避）を選ぶ。

## Docker構成

`docker-compose.yml`（ルート直下）がローカル開発用に frontend / backend / postgres
（`postgis/postgis`）/ redis を定義する。名前付きの永続化ボリュームはpostgresだけが持ち、backendは
タイルの永続キャッシュを残すためにホストのディレクトリ（`backend/data`）を載せる。
クラウドのセッション（Claude Code on the web）はこのうちpostgres・redisだけを使い、
backend・frontendはネイティブで動かす（[setup.md](setup.md)「クラウドのセッション」）。
クラウドでは外への通信がホストのプロキシ経由でしか通らず、コンテナの中からは直接出られないため、
`apt-get`・`npm ci`を含むbackend・frontendのイメージはビルドの途中で止まる（イメージの取得は
dockerdが行うので通る）。

本番はこの構成をそのまま使わない——backendとfrontendはOracle Cloud VM上のDockerコンテナ、
PostgreSQLとRedisは同じVMへネイティブに置く。
