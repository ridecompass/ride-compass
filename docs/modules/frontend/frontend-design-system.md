# フロントエンド デザイン基盤（Tailwind CSS + Radix UI + components/ui/）

## 1. 目的・適用範囲

`frontend/src/components/ui/`は、Radix UI（振る舞い）とTailwind CSS（見た目）を束ねる共通UI部品の層。
**画面の見た目はこの層だけが決める**——画面は部品を置き、並べ方（flex・grid・gap・位置・幅）だけを
Tailwindのユーティリティで書く。CSS Modulesは使わない（CSSのファイルは`globals.css`だけ）。
採用済みのRadixのパッケージは`frontend/package.json`の`@radix-ui/*`を見る。

**対象ファイル**

| レイヤー | ファイル |
|---|---|
| components/ui（部品） | `Button/Button.tsx`（押すと1回動く。`Button/Button.tsx: variant`が役割、`Button/Button.tsx: size`が大きさ。`type`未指定時は`"button"`）・`Toggle/Toggle.tsx`（押して切り替える。押下状態は呼び出し側が持つ）・`ToggleGroup/ToggleGroup.tsx`（並んだ選択肢から1つを選ぶ。選んでいるものは外れない）・`Tabs/Tabs.tsx`（タブの列とタブの見た目。Root・ContentはRadixのものを出す）・`Popover/Popover.tsx`（押すと開く浮きパネル（吹き出しの器。開け閉めは「5-6」）。中身はdocument.body直下へ描く。開くボタン`Popover/Popover.tsx: PopoverTrigger`は印`data-usage-opens`を付け、説明を見る状態がその説明に「中を見る」を出す。中身は、説明を見る状態の案内・説明の面を押すこと・そこへフォーカスが移ることでは閉じない。画面の端へ寄せて開くときに端と空ける幅は、どの浮きパネルも`Popover/Popover.tsx: POPOVER_COLLISION_PADDING_PX`）・`Input/Input.tsx`（1行・複数行・選択の入力欄。3つとも同じ枠）・`NumberInput/NumberInput.tsx`（入力途中の文字を部品が持つ数値欄。打つたびに渡すか、欄を離れたとき・Enterで渡すかを選ぶ）・`Text/Text.tsx`（文字の役割ごとの大きさ・太さ・色）・`Table/Table.tsx`（一覧表）・`Card/Card.tsx`（ひとまとまりの面）・`Callout/Callout.tsx`（本文の中の注意の1かたまり）・`FloatNotice/FloatNotice.tsx`（地図の上の部品の横に浮かべる知らせ。文と×を1つのカードに置き、時間では消さない。地図の左上の列に積む、名前の付いた操作の帯`FloatNotice/FloatNotice.tsx: FloatBar`も持つ）・`Badge/Badge.tsx`（名前の横に添える札）・`MarkLegend/MarkLegend.tsx`（一覧に出る印の読み方を、一覧の上に1行で並べる）・`GuideText/GuideText.tsx`（案内の文。改行で段落を、「・」の行で箇条書きを作り、言葉のまとまりの間でだけ折り返す。画面全体は`app/globals.css`の`word-break: auto-phrase`で句の切れ目で折るが、iPhone の Safari は対応しないので、Safari でも句で折りたい文はこれで描く）・`Dot/Dot.tsx`（状態の小さな丸）・`ShortLabel/ShortLabel.tsx`（狭い所に短い名前を見せ、読み上げは元の名前にする）・`Spinner/Spinner.tsx`（待っている間に回る輪。アイコンと同じ`svg`で、色は文字の色）・`LogLine/LogLine.tsx`（ログの1行）・`Dialog/Dialog.tsx`（`Dialog/Dialog.tsx: title`必須でアクセシブル名を型で強制。操作の前の確認の窓`Dialog/Dialog.tsx: ConfirmDialog`と、見えている範囲いっぱいに開く窓`Dialog/Dialog.tsx: ScreenDialogContent`も持つ。開け閉めは「5-6」）・`windowLayers.ts`（窓の開け閉めの決まり。浮く窓を1つにすること・Esc・スマホの「戻る」を器へ配る。「5-6」）・`Checkbox/Checkbox.tsx`（チェック。一部だけ入っている印と、色で何のチェックかを示す枠と塗りを持てる）・`Ruler/Ruler.tsx`（目盛りを横に滑らせ、真ん中に固めた針に合わせたコマを選ぶ。選んだ値は針の上の丸い札に、線の行へ重ねて出す（札の中身は呼ぶ側が押せるものへ替えられる）。線は等間隔（間隔は刻みの粗さに合わせて呼ぶ側が目盛りごとに渡す）で短・中・長の3段の長さを下の基線に揃え、段はコマの位置と長い線の周期から部品が決め（呼ぶ側は段を渡さない）、数字は長い線の下にだけ書き、目盛りの枠の端にかかって切れる数字は出さず、両端は線だけを薄く消す（数字は薄くしない）。並びの外（選べない）は空白にせず、薄い短い線と基線で枠の端まで続ける。針はどのコマでも真ん中から動かさず、先頭・末尾の近くでも並びの外の空きを見せたまま目盛りを流す。ドラッグ・ホイール・吸着はEmbla、キー操作と`role="slider"`の読み上げは部品が持つ）・`SplitRow/SplitRow.tsx`（左に名前・戻る操作、右に操作の組を置く1行。右の組が入らなければ組ごと次の段の右へ下げる）・`ControlRow/ControlRow.tsx`（名前と操作を並べる一覧の1行。名前を左の列で折り返し、操作を右の列に揃える）・`List/List.tsx`（同じ種類の行を縦に並べる一覧。行と行の間にだけ線を引く。行が文字だけなら`List/List.tsx: textRows`で線の上下を空ける） |
| lib | `cn.ts`（`cn.ts: clsx`で条件付きclassNameをまとめ、`tailwind-merge`で同じプロパティを指すクラスの後勝ちを解決する）・`paletteCssVariables.ts`（backendが配る色のうちCSSから参照するものを、CSS変数として流す） |
| 画面の文の辞書 | `frontend/messages/ja.json`（画面の文を名前空間ごとの ID で持つ。部品は`next-intl`の`useTranslations`、非同期の Server の部品は`getTranslations`で引く。backend が配る文は写さない）・`i18n/config.ts`（辞書と言語の設定。部品の外で引く口`i18n/config.ts: translate`）・`i18n/request.ts`（Server の部品へ辞書を渡す`next-intl`の口）・`i18n/appConfig.d.ts`（辞書の形を`next-intl`の型へ渡し、誤った ID・足りない差し込みの値を型で止める）。差し込みの値の型の宣言`messages/ja.d.json.ts`は`next dev`・`next build`・`next typegen`が書き出す生成物で、リポジトリに持たない |
| app | `globals.css`（デザイントークン・`@theme`登録・リセット・レスポンシブレイアウト・MapLibreのDOM上書き。下記8節） |

部品はいずれも`class-variance-authority`（variant管理）＋`cn()`を使うshadcn/ui方式
（npmパッケージ導入ではなくコピー&オウン）。

### 部品の層

見た目は下から5つの層で決まり、上の層は下の層だけを使う。値を変えるときは持ち主の層の1か所を変え、上の層は書き直さない。

| 層 | 置き場 | 持つもの |
|---|---|---|
| 0 値 | `app/globals.css` | 文字の大きさ（`@theme`の`--text-*`。名前は役割）・色（`--color-*`）・余白（Tailwindのスペーシングと`--space-*`）・角丸・影・重なり順（「3」）。値に付けた名前（`text-muted`・`rounded-sm`等）は1か所を指すので、どの層もこの名前で直に選ぶ（TS で名前の別名の表を作らない。見た目を共通にする単位は部品） |
| 2 部品 | `components/ui/` | 役割と値から、押せる所の広さ・枠・面・状態の見た目を持つ（「4」）。部品が付ける説明の印（`ui/usageMarks.ts`）もこの層 |
| 3 組み合わせた部品 | `components/`の`ui/`の外 | 部品を組んだ、機能をまたぐ形（地図の下の板・説明を見る状態・初回の案内等）。部品の役割を選び、並べ方を書く |
| 4 画面 | `features/`・`app/` | 部品と組み合わせた部品を置き、並べ方（flex・grid・gap・位置・幅）だけを書く。文字の大きさ・押せる所の大きさを値で書かない。色・字の太さ・行の高さ・角・影は層0の名前か部品の`variant`を選び（任意値の色や`#hex`を書かない）、幅・高さは段の値（`max-w-45`等）かほかの値から計算する形（`calc`・`min()`・変数）で書く。大きさを角括弧の長さ（`h-[44px]`等）で直に書かない（状態で変わる見た目も、前置き〔`data-[…]:`等〕で書かず、状態から役割を選ぶ）。どれも検査では縛らず、レビューで見る |

層2は層3を読まない（ほかの層の向きは
[directory-layout.md](../../architecture/directory-layout.md)「frontend」）。

## 2. 使い分け基準

- **新しいUI機構（スライダー・タブ・ボトムシート等）は、自前実装より先に定番ライブラリ
  （Radix UI・Embla等）で賄えないかを検討する。** 既存の`components/BottomSheet`だけは例外で、地図のピンチ
  ズームと衝突しないよう`touch-action`を実機で詰めた自前実装であり、暗幕なし・部分表示という
  独自要件を持つ——置き換えを検討するならこの挙動を壊さないかを先に確かめ、着手前に
  ユーザーへ相談する。
  - **vaul（Drawer）で置き換えない理由**: 暗幕なし（`modal={false}`）と部分表示（`snapPoints`）を
    組み合わせると、vaulが`body`へ`pointer-events: none`を付け、板を出している間は地図も
    押せなくなる。上流で報告されたまま直っていない（[vaul#509](https://github.com/emilkowalski/vaul/issues/509)・
    [#534](https://github.com/emilkowalski/vaul/issues/534)。2026-09-27時点でどちらもOpen）うえ、vaulの
    READMEは保守していないと明記している。`body`の値を戻す回避は、板の出し入れのたびに付け直されるため
    見張り続ける仕掛けが要る。地図が常に押せることはこの板の要件そのものなので、vaulへ移すのは
    上流が直ってから検討する。
- **見た目は部品が持つ。** 色・枠・角丸・影・文字の大きさと太さは`components/ui/`の部品（cvaのvariant）
  と層0の名前が持つ。画面は部品の役割（variant）か層0の名前を選び、並べ方だけを書く。1画面にしか無い形（地図のチップ・風向の
  ダイヤル等）も、色・角・影は層0の名前から選ぶ（無ければ値を層0へ足す）。同じ形が2か所目に出たら部品へ出す。
- **実績のある既成部品を既定にする。** 自前で持つのは、仕様が理由を持って要求している見た目・振る舞いだけ
  （例: 地図の上の操作は親の`pointer-events: none`を押せる部品だけが戻し、`touch-action: none`で地図の
  ピンチを守る＝`Button`の`float`。右上の列は拡大・縮小から下を1本の列にそろえる＝`mapCtrl`。面の色はテーマに従い、純正の側を`globals.css`が同じ色へ寄せる）。理由の書かれて
  いない色味・角丸・余白は、既成部品の既定へ寄せる（見た目が変わることを許容する）。
- **backendが源泉の値・名前・色は読む。** 生成物（`types/generated/`）とAPIが配る値（地図の配色・凡例の色・
  語彙の名前と段階の色〔`vocabulary.ts`〕等）を画面で書き直さない。CSSから参照する必要がある色は
  `lib/paletteCssVariables.ts`がCSS変数として流す。
- 同じ見た目のdivへ直接Tailwindクラスを都度書かない（「レイアウトのみで色を持たない」単純なケース——
  `flex flex-col gap-*`等——は画面が書く）。
- **余白の短縮形と、同じ辺を指す個別の形を1つの要素に並べない。** 部品の余白を呼び出し側で変えるときは、
  `cn()`が後勝ちで置き換えられる同じ種類（`px`同士等）にする。`p-2`と`px-3`を並べると先の方が効かない
  クラスとして残る（E2Eの余白ユーティリティの検査が落とす）。部品の土台（cvaの第1引数）は余白を持たない。

## 3. Design Token

| 種別 | 扱い |
|---|---|
| spacing | Tailwind既定のスペーシングスケール（0.25rem単位）を使う。`--space-*`（`var()`で読む所のための値）はそれと数値が一致し、幅で詰めない。使い方は「5-1」の余白の2段。板の中の左端の2本（「5-0」）は`@theme`の`--spacing-mark`（印の列の幅。`w-mark`）と`--spacing-name`（板の端から名前の列まで。`pl-name`）が持つ |
| radius | `--radius-xs/sm/md/lg`（4・6・10・16px）を`globals.css`の`@theme`へ登録済み。`rounded-xs/sm/md/lg`で使える |
| shadow | `--shadow-float`（浮いた面）・`--shadow-sheet`（地図の下の板の上の縁）・`--shadow-edge`（地図のボタンの1pxの縁）を`@theme`へ登録済み。`shadow-float`等で使える。`lib/cn.ts`の`tailwind-merge`は既定の名前しか影と知らないので、足した名前を`THEME_SHADOWS`で教える（`globals.css`と揃っていることは`structure/classNames.test.ts`が見る） |
| font-size | `globals.css`の`@theme`で、Tailwind既定の`--text-*`を消して置き直した1つの段で、名前は役割（caption 12px・hint 13px・body 14px・heading 15px・input 16px・title 22px〔板の外のページの見出し〕・glance-sm〜glance-lg は走行中に離れて読む字。板と小窓の中で使う組は「5-0」の文字の主従の型）。幅で詰めない。画面も部品も`text-caption`等の役割の名前で選び、役割ごとの組み合わせ（太さ・色と組む）は`ui/Text`の`textVariants`が持つ。任意値の文字の大きさ（角括弧に長さを書く形）は使わない。足した名前は`lib/cn.ts`の`THEME_TEXT`にも書く（`tailwind-merge`が知らない名前を文字の色と取り違えて消すため） |
| **color** | **`globals.css`の`@theme inline`で名前を付け、`text-muted`・`bg-surface`・`hover:bg-surface-hover`・`bg-surface/80`のようにTailwindの標準の色のクラスで使う。** 値は`:root`とダークの再定義が持ち、`@theme inline`は`--color-x: var(--color-x)`の形で名前だけを付ける（ユーティリティは`var(--color-x)`を読むので、ダークの再定義と配信の色〔`--color-route-splice`〕に従う。`@theme inline`へ値そのものを書くとユーティリティへ焼き込まれ、ダークが効かない）。Tailwind既定の色は`--color-*: initial`で消してあり、白と黒だけを置き直す。**綴り違い（`bg-surfce`）や既定の色（`text-red-500`）は、Tailwindが何も言わずにクラスを作らない**ので、`structure/classNames.test.ts`が`globals.css`をTailwindに読ませて、`frontend/src`の色・枠・輪・影のクラスがどれも作られることを見る。`style`で色を渡すところ（図・地図）は`var(--color-*)`で読む。**文字・アイコンの青と赤は`text-accent-text`・`text-danger-text`で塗る**——地に塗る`accent`・`danger`は白い文字を載せるためにダークでも濃いままで、文字・アイコンに使うとダークの暗い面に沈む |

### 重なり順（z-index）

画面全体で重なり合う層は`globals.css`の`:root`にある`--z-*`トークンがすべてで、各
部品・画面は素の数値を持たない（Tailwind v4 の変数の短い書き方`z-(--z-map-control)`で参照する）。Radix Portalで`document.body`直下へ出る要素同士は、
記述順ではなくこの値だけで前後が決まるため、**新しい浮動UIを足すときは既存のどの層より
上/下なのかをこの表で決める**。

| トークン | 値 | 層 |
|---|---|---|
| `--z-map-control` | 20 | 地図に重ねる操作系（「地図に表示する情報」と「負荷の色分け」・現在地ボタン・走行条件列） |
| `--z-map-popup` | 25 | MapLibreのポップアップ |
| `--z-map-detail` | 30 | 地図内の詳細パネル |
| `--z-bottom-sheet` | 45 | モバイルの地図の下の板（BottomSheet） |
| `--z-header-popover` | 46 | ヘッダー由来のポップオーバー（メニュー・警報バッジ・観測のパネル） |
| `--z-floating-panel` | 50 | 開発者向けFloatingPanel・`ui/Dialog` |
| `--z-top-popover` | 60 | 開いた時点で必ず見えるべき浮きパネル（`ui/Popover`の既定・「地図に表示する情報」の一覧・レンズ一覧・走行条件） |
| `--z-confirm-dialog` | 62 | 確認の窓（`Dialog/Dialog.tsx: ConfirmDialog`）。浮きパネルの中の操作から開いても、その上に出す |
| `--z-usage-guide` | 70 | 使い方の説明（案内の小窓・説明・部品の枠。開いているどの浮きパネルの部品を押しても、その上に出す） |

1つの部品の内側だけで重なる要素（読み込みオーバーレイ・sticky列見出し等）はこのスケールの
対象外で、素の小さい値のままでよい。

**存在しないトークン名を書かない**。`var(--color-text)`のように規約どおりの見た目でも
定義が無ければ継承値へ落ち、SVGの`fill`だとダークモードで文字が読めなくなる。
`globals.css`にも同一ファイル内にも定義の無い`var(--x)`参照は書かない（ほかの`.css`ファイルの
定義は数えない）。実行時に要素へ置く名前（`.ts`/`.tsx`のstyleのキー・`setProperty`へ渡す名前）と、
`dependencies`のUIライブラリが自分の要素へ置く名前（Radixの`--radix-*`等）は定義として数える。
`frontend/src/structure/cssTokens.test.ts`が`frontend/src`配下を走査して落とす。
対象は`.css`だけでなく、Tailwindのクラスでトークンを参照する`.ts`/`.tsx`（`w-[var(--x)]`・変数の短い書き方`w-(--x)`）も含む。フォールバック付き（`var(--x, 既定値)`）の参照と`theme(--x)`も同じく対象にする。

**テーマトークンにフォールバック（`var(--x, 既定値)`）を付けないこと。** フォールバックは
未定義であることを隠すだけで、トークン名の綴り違いはそのまま残る（同じトークン名なのに
参照ごとに実効値が違う、という状態になる）。フォールバックを使ってよいのは、呼び出し側が
インラインstyleで実行時に注入する変数
（定義がCSSに無いのが正しいもの）
だけ——これらは`.ts`/`.tsx`側がトークン名を文字列リテラルで持つため、チェックは
それを定義とみなして通す。

`@theme static`の値（角・影・文字の段）は、使わないものもroot要素へ出るので、`style`やCSSから`var(--radius-sm)`等で読める。`@theme`直前の
コメントには、Lightning CSSのコメント解釈に関する書き方の制約がある（`globals.css`の
該当コメント参照）。

## 4. 部品の作り方

- 部品は`cva`で役割（variant）と大きさ（size）を宣言し、呼び出し側の`className`を`cn()`で後に足す
  （tailwind-mergeが同じプロパティの後勝ちを解決する）。
- **状態の見た目は属性で書く**（`data-[state=on]:`・`data-[state=open]:`・`aria-expanded:`等）。Radixが付ける
  属性で切り替えると、状態を見た目のために二重に持たない。親の状態で子を変えるときは`group`/`group-data-*`、
  祖先の属性で変えるときは`in-data-*`を使う。
- 狭い画面だけの違いは`max-mobile:`（`--breakpoint-mobile`から導かれる）。
- 押して動く部品（`Button`等）は、使い方の文を省けない引数`usage`で受け取り
  `data-usage`へ書く（[ページ全体構成](page-composition.md)「使い方の説明」）。
- 部品の構造の目印が要るとき（テストが兄弟関係を見る等）は`data-slot`（shadcn/uiの慣習）を付ける。

## 5. 意図的に作らない・統合しないもの

- **FloatingPanel/BottomSheetとDialogの統合**: 前者2つはドラッグ移動（react-rnd）・高さドラッグ
  （自前pointerイベント）という専用の振る舞いを持ち、Dialogでは表現できないため統合しない。
  Dialogは新規の単純なモーダル要求（ドラッグ不要な確認ダイアログ等）向けの土台。
- **消すと戻せず、作り直しに手間のかかるものを消す操作は、`Dialog/Dialog.tsx: ConfirmDialog`を通す**（確かめるボタンを
  押したときだけ消す）。押し間違い1回で失わせないため。消した後に戻す知らせ（元に戻す）は持たない——知らせは数秒で消え、
  走行中のスマホでは見落とすと戻せない。すぐ置き直せるもの（地点の行から経由地・目的地を1つ消す・保存した地点〔探せば1回押して保存し直せる〕等）には付けない。保存した地点や履歴を消す印は、確かめるかに依らずごみ箱にする（✕は閉じる・選択の解除の印。「5-1」）。
  押し間違いで地図が大きく動き、見ていた所を見失う操作（拡大の印`features/map/ZoomToShowButton/ZoomToShowButton.tsx: ZoomToShowButton`で
  描ける拡大率まで拡大する）も、同じ窓で確かめてから動かす（確かめるボタンは消す操作の赤でなく、主操作の青）。
  開くボタンには`aria-haspopup="dialog"`と、窓が開いている間`true`の`aria-expanded`を付ける（全状態の走査がこれで窓を辿る。
  [testing-e2e.md](../../../.claude/rules/testing-e2e.md)パターン4「走査する画面の状態は、画面から辿る」）。

## 5-0. 全体の姿（地図が主役）

画面の主役は地図で、地図の上の板と部品は、地図を読むための道具として静かに置く。部品ごとの値（「5-1」）を守っても、
全体の揃え・余白・色が決まっていないと、画面は間延びして雑に見える。次の決まりを、部品の値より先に当てる。各項の根拠は節の末尾の表にある。

- **板は地図の上の部品と同じ密度にする**: 板の行・文字・押せる所の大きさは、地図の上の部品（拡大縮小・情報・色で見る）と
  同じ段から選び、板だけを大きく作らない。スマホで板が地図を覆うのは、全部を開いた段でも画面の高さの約3分の1までを目安にし、
  越える中身は段を踏んで見せる（下の「出すのは要るものだけ」）。
- **左端は2本にそろえる**: 板の端（画面の端から16px）と、印の列の右の名前の列（印22px＋間8px）。文字はこのどちらかから始め、
  行ごとに左端を変えない。文字のボタンは内の余白を外へ出し（`Button/Button.tsx: EDGE_START`）、文字を左端にそろえる。選んだ行の塗りは左端を動かさずに外へはみ出す。
- **まとまりは余白で見せ、箱は使わない。一覧の行の間にだけ線を引く**: 行を箱で囲まない。まとまりの中は4・8px、
  まとまりの間は16px（「5-1」の余白の2段）。線を引くのは、板の見出しと本文の境のような性質の違う領域の境と、一覧（同じ種類の行の縦の並び）の
  行と行の間だけ。一覧の線は`components/ui/List/List.tsx`が持ち、最初の行の上・最後の行の下には引かない。文の箇条書き・横の並び・
  値の表（`dl`）は一覧に数えない。
- **差は太さと色で付け、大きさは一段ずつ**: 見出しは本文より一段大きく太くし、名前は本文、補足は小さい文字かうすい色で付ける。
  見出しをそれより大きくして差を付けない。文字のうすい色は読める濃さ（「5-1」のコントラスト）を下回らない。板と小窓の中は、次の
  文字の主従の型の15・14・13・12pxだけを使い、17・16pxを使わない（入力欄の16pxは除く）。役ごとの組は`components/ui/Text/Text.tsx: textVariants`が持つ。

  | 段 | 大きさ・太さ | 役 | `textVariants` |
  |---|---|---|---|
  | 主 | 15px・700 | 板と小窓の見出し・強めた値・主役のボタン | `heading` |
  | 本 | 14px・400 | 行の名前・入れた値・選択肢 | `body` |
  | 従 | 13px・600〜700 | タブと切り替え・まとまりの名前（道路・出発時刻）・文字の操作（候補へ戻る・経由地を追加・標準に戻す） | `label` |
  | 補 | 13px・400 | 単位・説明・脇のボタン | `hint` |
  | 小 | 12px | 目盛り・件数・地図の部品の名前・まとまりの行に添える操作（項目） | `note` |

  従の操作は、付く名前より大きく・強くしない。

  奥へ入るほど一段ずつ小さくする（地図に表示する情報）: 浮いた一覧の名前は本の太字、まとまりの名前は小の太字、
  項目の行は補、行の中に開いた説明と凡例の行（一段奥）は小。中の切り替え（道路の色）は`ToggleGroup`の`compact`で、一覧の名前より
  大きくしない。
- **一覧の行は36pxにそろえる**: まとまりの中の行は詰めて並べ（行の間を空けない）、まとまりの間だけ16px空ける。一覧の上（タブの
  下の線との間）は空けて、線に行を付けない。行の中に開いた凡例の行（一段奥）は28pxで、チェックも28px四方
  （`components/ui/Checkbox/Checkbox.tsx`の`size="compact"`）。名前の右の添え（避け方の名前）は同じ行に置き、行を2段にしない。
- **名前と切り替えを並べる一覧は、2つの列に揃える**（地図に表示する情報）: 名前は左の列の中で言葉の切れ目で
  折り返し、切り替えは右の列に置いて行どうしで縦に揃える（`components/ui/ControlRow/ControlRow.tsx`）。名前が長くても
  操作を次の段へ下げず、名前が折り返す行だけ高くする。
- **段を選ぶ行は、名前の下の段に段の名前と目盛りを置く**（詳細設定の道路と負荷のまとまり）: 左に選んでいる段の名前、右に目盛りを置き、
  目盛りは行どうしで縦に揃う（`features/route/RouteSettingsPanel/LevelRow.tsx: LevelRow`）。色の付く段の名前は、段の色に本文の色を
  混ぜた同じ色合いの太字にし、地の上で 4.5:1 以上の濃さにする（段の色の表を文字のためにもう1つ持たない）。
- **色は意味のある所にだけ使う**: 青は主役のボタン・選んでいるもの・押せる文字に使う。地点の印の色と番号は地図のピンと同じにし、
  同じ色に別の意味を持たせない。
- **出すのは要るものだけ。残りは選んだとき・開いたときに出す**: 行ごとの操作のうち、選んでいる行にだけ要るもの（地図で置く・
  保存した地点）は選んでいる行にだけ出す。何の行かは印で分かるなら、呼び名の文字を並べない（読み上げの名前には含める）。
  段は2つまでにする（板の行 → 押して開く小窓か専用の画面）。
- **地図の上の部品は、地図から浮かせる**: 地図の色に埋もれないよう、細い線か薄い影を付ける（「5-1」のコントラスト）。
- **部品・地図・窓・知らせは、別の層の色で描く**: 全部を1つの面の色で描かず、どれが押して使う部品で、どれが上に重ねた窓で、どれが読む知らせかを色で見分けさせる。
  - 部品（地図のボタン・地図の上の操作・板）は部品の面（`bg-surface`。浮かせるものは`components/ui/Card/Card.tsx: cardVariants`の`float`か`Button`の`float`）。
  - 地図は地図の配色のまま、部品と知らせの下に置く。
  - 知らせ（アプリから利用者へ出る文。地図の上の知らせのカード・初回の案内・使い方の説明・走行中の上の帯・地図の読み込みの札・デバッグログの行等）は
    知らせの面（`bg-notice`）と青い帯（`notice-edge`。カードは左、上の帯は下の線）で描き、浮かせるカードは`cardVariants`の`notice`、
    吹き出しは`Popover/Popover.tsx: PopoverContent`の`tone="notice"`を使う。文字の色は部品と同じ名前で読むので、知らせの面はうすい文字も読める明るさ（暗い画面では暗さ）に保つ。
  - 走行中の次に曲がる所（`features/ride/TurnCard/TurnCard.tsx`）は、青の塗りに白い字で部品と見分けられるので知らせの面にしない。
  - 押して開く小窓・(i)から開く短い説明は、利用者が求めて開く部品の中身なので部品の面のまま描く。
  - 上に重ねる窓（確認の窓・結果を知らせる窓・浮いた板・ログインの窓）は、窓の面（`bg-window`。部品の面より一段沈め、暗い画面では一段明るい）と
    強い影（`shadow-window`）で描き、`cardVariants`の`window`を使う。窓は操作する場所なので、知らせの青は塗らない。画面いっぱいの窓（`Dialog/Dialog.tsx: ScreenDialogContent`）は
    重なる部品が無いので部品の面のまま描く。
    窓の中の区切りの線は窓の枠の色（`border-window-border`）、窓の中に並べるかたまり（状態の行等）は部品の面（`bg-surface`）で描く（窓の面と近い色の線・面は暗い画面・明るい画面の片方で消える）。
  - 失敗の文（窓の中のエラー・地図が描けない案内・コピーの失敗）は、赤みの面と左の赤い帯（`Callout/Callout.tsx`の`danger`）で描き、文字は本文の色で読ませる。

| 決まり | 根拠 |
|---|---|
| 板の密度・覆う高さ | Apple [Sheets](https://developer.apple.com/design/human-interface-guidelines/sheets)（止まる高さは中と大。中の段で段を踏んで見せる）／NN/g [Bottom Sheets](https://www.nngroup.com/articles/bottom-sheet/)（地図の地点の詳しさを、地図を操作し続けられる板で出す。長い中身や込み入った中身には使わない）。3分の1の目安は本アプリの値 |
| 左端を2本にそろえる | Material [Metrics & keylines](https://m1.material.io/layout/metrics-keylines.html)（スマホの端は16dp。アイコンに続く中身は1本の左端にそろえる。部品は8dpの格子、文字は4dpの格子） |
| 余白でまとめ、箱を控える | NN/g [Proximity](https://www.nngroup.com/articles/gestalt-proximity/)（近いものは同じまとまりに見え、近さは色や形の似かたより強く効く）・[Visual Hierarchy](https://www.nngroup.com/articles/visual-hierarchy-ux-definition/)（線や背景の入れ物は、余白で足りないときだけ控えめに使う） |
| 一覧の行の間に線を引く | 本アプリの決め。名前の下に段を置く2段の行（詳細設定の道路等）は、詰めて並べると余白だけでは行の境目が見えない。一覧ごとに引く・引かないを変えず、どの一覧も同じ形にする |
| 太さと色で差を付け、大きさは一段ずつ | Apple [Typography](https://developer.apple.com/design/human-interface-guidelines/typography)（重要な情報は太さ・大きさ・色で強調し、書体の数を少なく保つ）／NN/g [5 Principles of Visual Design](https://www.nngroup.com/articles/principles-visual-design/)（大きさはふつう3種類まで。文字を淡くして弱めるのは読みやすさを損ねる）／Material 3 [Typography](https://m3.material.io/styles/typography/type-scale-tokens)（本文の段 bodyMedium は14。[実装の値](https://github.com/androidx/androidx/blob/androidx-main/compose/material3/material3/src/commonMain/kotlin/androidx/compose/material3/tokens/TypeScaleTokens.kt)） |
| 色は意味のある所だけ | Apple [Color](https://developer.apple.com/design/human-interface-guidelines/color)（同じ色に別の意味を持たせない。色は強調が要る所だけに使う） |
| 要るものだけを先に出す・段は2つまで | NN/g [Progressive Disclosure](https://www.nngroup.com/articles/progressive-disclosure/)（はじめは大事な少数だけを出し、残りは求められたときに出す。段は2つまで）／Apple [Layout](https://developer.apple.com/design/human-interface-guidelines/layout)（大事なものから並べ、開く・入れ子で最初に見せる量を減らす） |
| 地図から浮かせる | Apple [Maps](https://developer.apple.com/design/human-interface-guidelines/maps)（地図に埋もれる部品には細い線か薄い影を付ける） |
| 部品・地図・窓・知らせを別の層の色で描く | Material 3 [Dialogs](https://m3.material.io/components/dialogs/specs)（窓は下の面と違う段の面と影で分け、状態の色を窓の面に塗らない。[実装の値](https://github.com/androidx/androidx/blob/androidx-main/compose/material3/material3/src/commonMain/kotlin/androidx/compose/material3/tokens/DialogTokens.kt)）／Carbon [Notification](https://carbondesignsystem.com/components/notification/style/)（知らせは種類ごとの面の色と左の帯。エラーは赤、案内は青）。本アプリの決め: 知らせが部品と同じ面・枠・影だと、地図のボタンの横に出た知らせがボタンの並びや開いたパネルの1つに見えて読み飛ばされる。青は「色は意味のある所だけ」の青（押せる・選んでいる）と同じ系統にし、色の意味を増やさない |

## 5-1. 押せる所とボタンの形

画面は、公開のアプリの設計の目安（Apple Human Interface Guidelines・Material Design 3・WCAG 2.2）に合わせる。各項の根拠は
節の末尾の「根拠」の表にある。部品がこの節の決まりをどう持つかは、末尾の「部品の形」にある。

- **見た目の高さは、重要度と主従の4段で分ける**: 主役の操作（ルート生成・走行開始。塗り）40px／主な選択（候補・タブ・選ぶ行）と
  行（地点の行・一覧の行）36px／脇の操作と移る口（条件変更・クリア・＋経由地・⋮・ⓘ・周回か目的地かの切り替え・距離）28px。全部を同じ高さに
  そろえると、どれが主役かが見えず、板が積み上がって間延びする。行ごとの箱で囲まない（行の境は一覧の線。「5-0」）。
- **押せる範囲は24px四方以上**（WCAG 2.2 の達成基準 2.5.8、AA）: 見た目の段の下限が押せる範囲の下限を満たす。主役だけは、
  見た目を変えずに見えない縁で押せる範囲を広げる。例外は文中のリンクと、地図の上の印（ルートの点・スポット等）だけ。
  画面の全状態の走査（`frontend/e2e/scans.ts: scanLayout`）は、24px四方に満たない押す所を落とす。大きさ・置き方・主従は
  検査で縛らず、モックと撮った画面を並べて人が決める（組み合わせ・動線・主従が絡み、1つの値では正しさを言えない）。
- **アイコンだけのボタンは、誰でも分かる記号に限る**: 閉じる（×）・戻る・拡大縮小・現在地・その他（⋮）・共有・開け閉めの山形・
  並べ替えのつまみ。ほかの操作は文字のボタンにし、文字の左にアイコンを添えてよい。アイコンの意味は、初めての人には伝わらない。
  例外は、区間の小窓の上の帯の地図を寄せる虫眼鏡（`features/map/MapView/MapPopupContent.tsx`。文字を並べると小窓の幅を押し広げる）。
- **押せる所の中の記号は、字の1.2倍**（本文14pxで約17px）: 押せる所の土台
  （`components/ui/Button/Button.tsx: pressable`。`Button`・`Toggle`・`ToggleGroup`・`Tabs`が共有する）が持ち、画面では記号の大きさを決めない。
  大きさを呼び出し側に任せる型（`Button`の`bare`等）と、印の大きさを自分で持つ地点の印（`components/PinMark/PinMark.tsx`）と操作の印だけが外れる。
- **操作の印は記号の文字で描かず、形で描く**（`components/ui/icons/marks.tsx`）: 戻る・閉じるは20px、開閉・行の先へ進む・足す・行を消すは16px。
  記号の文字は字の大きさに縛られて小さく読めない。辞書の文に印を入れず、印は部品の側で出す。
- **長押しの説明に頼らない**: 名前と使い方は、画面に見えている文字で伝える。PC でマウスを重ねたときに出す説明は補いで、
  そこにしか無いことを置かない（スマホに重ねる操作は無く、長押しで説明が出ることは知られていない）。
- **目立つ青のボタン（`Button`の`primary`）は1画面に1つ**: ほかの操作との差は、上の段（高さ）と見た目の強さ（塗り・枠・文字だけ）で
  付ける。同じ1組の選択肢（タブ・切り替え）は同じ段にそろえる。消す操作は青にしない（目立つボタンは、読まずに押されやすい）。
- **ボタンの文字は短い動詞**: 「保存」「走る」のように言い切り、折り返さず、「…」で切らない。入らない幅では、文字を
  縮めずに置き場（行・段・「その他」の奥）を変える。
- **下のタブは画面の行き来にだけ使う**: 手順の段（設定する・作る・選ぶ）や、今の画面に効く操作には使わない。
- **地図の上の板**: 上につまみを付け（引いて高さを変え、押すと段を送る。見た目は細い帯にし、押せる範囲は板の上の縁から地図の側へ見えない縁で広げる）、止まる高さは閉じる・開くの2段にする（どの顔でも、段を足して見え方の同じ段を作らない）。
  閉じても見出しの行と主役の1行は残し、地図だけにしても開き直す口と主役の操作を失わない。払うとその向きの段へ動く。段の高さは出した中身に合わせ（決め打ちの高さにすると、中身が短いと下が空く）、開いた段は画面の高さの
  6割を上限にして、越える中身は板の中で送る。込み入った設定は板に詰めず、専用の画面に出す。地図に重ねる板は同時に1つ。
- **文字の大きさ**: 本文は14px、補足（単位・注記）は12px以上、入力欄は16px（iOS Safari が入れるときに拡大しない大きさ）。板の中の組は「5-0」の文字の主従の型。
  アプリ全体で1つの段（「3. Design Token」）から選び、スマホの幅で詰めない。画面（`components/ui`の外）は文字の役割の名前（`text-caption`等）を
  選ぶだけで、大きさを値で書かない。
- **余白は2段**: まとまりの中は4・8px（`gap-1`・`gap-2`）、まとまりの間は16px（`gap-4`）。間を広く中を狭くして、まとまりを
  枠で囲まずに見せる。押せる所の大きさは部品が持ち、画面の側で書かない（「8」）。
- **コントラスト**: 文字は背景と4.5:1以上（大きな文字は3:1）。アイコン・押せる部品の輪郭・地図の上に置く部品は、隣の色
  （地図の上では地図の色）と3:1以上。ライトとダークの両方で満たす。
- **色だけで伝えない**: 状態・区分は、色に加えて形・文字・模様でも示す（読み上げの側は「5-3」）。
- **読み上げの名前は、見えている文字を含める**: 文字のボタンの`aria-label`は、見えている文字をそのまま含める
  （音声で操作する人は、見えている文字を言って押す）。
- **画面を小さく保つには、物を小さくせず、見せる物を減らす**: 押せる所と文字を縮めて詰めない。先に要るものだけを出し、
  残りは開く・次の画面へ送る（段を踏んで見せる）。
- **説明の文は2行まで**: 越えるなら言うことを減らすか、開いて読む形にする。
- **見れば分かることは書かない**: 押せない理由（目的地が無いと作れない等）や、操作の結果が見て分かることを文で添えない。
- **1つの操作に、1つの判断**: 「決めるか」と「いくつにするか」を印と目盛りに分けず、「なし」を選択肢の1つにして1つの操作で選ばせる。
- **詳しい設定は、押して開く**: 板には今の値を短く出す行だけを置き、押すとその行の下に詳しい操作（目盛り・探す欄）が開く。
- **スマホと PC は窓の幅で組み立てを分け、できること・中身の部品・語は共通にする**: 分けるのは並べ方（地図の下の板か横の
  パネルか）だけで、URL は分けない（同じ URL を開けば、どちらの幅でも同じものが出る）。幅の境目は`globals.css`の
  `--breakpoint-mobile`が持つ。

### 根拠

Material Design 3 のページは画面を描くのにスクリプトが要り、本文を機械で読めないので、同じ値を Google の Android の
公式の文書（Material の部品の実装の文書）で確かめた。

| 決まり | 根拠 |
|---|---|
| 見た目の段・押せる範囲は24px四方以上 | WCAG 2.2 [2.5.8](https://www.w3.org/TR/WCAG22/#target-size-minimum)（AA。24px。文中のリンクを例外にする。解説は、見た目を変えずに押せる範囲を広げるのは有益とする）。参考（この決まりの値にはしない）: Apple [Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons)・[Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（押せる範囲は44×44pt以上。見た目の部品より広くてよい）／Material 3 [Icon buttons](https://m3.material.io/components/icon-buttons)（押せる範囲は48×48dp以上。Android の[Make apps more accessible](https://developer.android.com/guide/topics/ui/accessibility/apps)「Use large, simple controls」）／WCAG 2.2 [2.5.5](https://www.w3.org/TR/WCAG22/#target-size-enhanced)（AAA。44px） |
| アイコンだけのボタンを限る・長押しに頼らない | Apple [Tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars)（タブにも文字の名前を付ける）／Material 3 [Buttons](https://m3.material.io/components/buttons)・[Icon buttons](https://m3.material.io/components/icon-buttons) |
| 目立つボタンは1つ・差は見た目の強さ・消す操作を青にしない | Apple [Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons)（目立つ形は最もありそうな操作に使い、数を少なく保つ。選ばせたいものは大きさでなく形で示す。消す操作に主の役割を与えない）／Material 3 [Buttons](https://m3.material.io/components/buttons) |
| 下のタブは画面の行き来だけ | Apple [Tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars)（操作を置かず、行き来に使う）／Material 3 [Navigation bar](https://m3.material.io/components/navigation-bar)（行き先は3〜5。[実装の文書](https://github.com/material-components/material-components-android/blob/master/docs/components/BottomNavigation.md)） |
| 板のつまみ・段・払って上下する・板は1つ | Apple [Sheets](https://developer.apple.com/design/human-interface-guidelines/sheets)（高さを変えられる板にはつまみを付ける。止まる高さは中と大。中の段で段を踏んで見せる）／Material 3 [Bottom sheets](https://m3.material.io/components/bottom-sheets)（つまみは押せる範囲48dpを取る。[実装の文書](https://github.com/material-components/material-components-android/blob/master/docs/components/BottomSheet.md)）／Apple [Maps](https://developer.apple.com/design/human-interface-guidelines/maps) |
| 文字の大きさ | 本アプリの値。Apple [Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（iOS の本文の既定は17pt、最小は11pt）の間で、板に一覧が収まる大きさにした |
| コントラスト・色だけで伝えない | WCAG 2.2 [1.4.3](https://www.w3.org/TR/WCAG22/#contrast-minimum)（文字4.5:1、大きな文字は3:1。大きな文字は18pt以上か太字の14pt以上）・[1.4.11](https://www.w3.org/TR/WCAG22/#non-text-contrast)（部品と図の要る部分は3:1）・[1.4.1](https://www.w3.org/TR/WCAG22/#use-of-color)／Apple [Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（4.5:1。ライトとダークの両方）・[Maps](https://developer.apple.com/design/human-interface-guidelines/maps)（地図の上の部品と地図の色の差） |
| 読み上げの名前に見えている文字 | WCAG 2.2 [2.5.3](https://www.w3.org/TR/WCAG22/#label-in-name) |
| 見せる物を減らす・説明を短く | Apple [Layout](https://developer.apple.com/design/human-interface-guidelines/layout)（大事なものから並べる）・[Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（いくつもの段の手順は、1画面に1つの操作へ分ける） |
| スマホと PC を窓の幅で分ける | Apple [Layout](https://developer.apple.com/design/human-interface-guidelines/layout)（窓の大きさの区分に合わせて組み立てを変える）／Material 3 [Breakpoints](https://m3.material.io/foundations/layout/applying-layout/window-size-classes)（縦のスマホはほぼ全部が600dp未満の区分に入る。Android の[Use window size classes](https://developer.android.com/develop/ui/compose/layouts/adaptive/use-window-size-classes)） |

### 部品の形

- **文字のボタンの大きさは1つ**（`Button`の`size="md"`。既定）。置き場ごとに大きさを変えない。アイコンだけのボタンは`size="icon"`で、
  名前は`aria-label`で渡す。上の帯の脇に並べる、記号だけでは分からない操作は、アイコンの下に短い名前を書く`size="stacked"`にする。窓・小窓・案内を閉じる印は`Button/Button.tsx: CloseButton`、見出しの左端の戻る口は`Button/Button.tsx: BackButton`。×の印は閉じる・選択の解除の印で、保存したもの・履歴を
  消す印はごみ箱にする（「5」）。
- **名前に対象を含む操作**（一覧の行の「表示」「削除」等）は、見える文字を動詞にし、読み上げの名前（`aria-label`）にどの項目かを
  含める（例: 「「自宅」を消す」）。読み上げの名前は見える文字を含める（上の「読み上げの名前は、見えている文字を含める」）。
- **置き場に入らない操作は「その他（⋮）」の奥へ**（`components/MoreMenu/MoreMenu.tsx`。項目は`components/MoreMenu/MoreMenu.tsx: MoreMenuItem`で、
  押すとメニューを閉じてから動く。頭の「メニュー」も同じ部品）。主役の操作は奥へ入れずに見せる。
- **置き場は効く範囲で決める**: 候補すべてに効く操作は見出しの行、選んだ候補1本の主役の操作はそのカードの中。
- **並べる行は、枠の箱で囲まず、一覧の線（`components/ui/List/List.tsx`）で分ける**（「5-0」）。行の高さは36px（「5-1」の見た目の段）。押すと別の画面・顔へ
  移る操作は右に先へ進む印を出す。
- **画面は共通の部品で組み、同じ形をその場で組まない**: 見出しの行（`components/ui/SplitRow/SplitRow.tsx`。
  左に名前・戻る・変える操作、右に件数や操作の組）・1つを選ぶカードの並び（`components/ui/ChoiceCards/ChoiceCards.tsx`。一覧の項目ごとに選ぶボタン［`aria-pressed`］を置き、群の区切りの線とカードの下の帯と、カードの上の縁にはみ出して載せる印［`marks`］を持つ。選んだものへの操作は並びの外に置く）。画面ごとに組むと形がばらつく。
  部品に無い形が要るときは、使う画面と同じ変更で部品を足す（使い手の無い部品は先に作らない）。

## 5-2. レイアウトが動かないための決まり

- **状態によって要否が変わるボタン・行は、出し入れせず常にマウントして`disabled`で示す。**
  条件付きレンダリングや`display:none`で消すと行の高さが変わり、隣接するボタンが上下にずれて、
  消える直前・直後のタップが別の要素へ当たる。見た目だけ消すなら`visibility`を使う。
- **固定幅のflex行に置くSVGには`flex-shrink:0`を明示する。** 既定の`flex-shrink:1`のままだと
  ChromiumがSVGのintrinsicサイズを解決できず幅0へ潰れ、**アイコンが黙って消える**。

## 5-3. 状態の伝え方

- **色だけで伝えている状態は、`aria-label`/`title`にも載せる。** 現在地マーカーの色で
  「GPSで取れた／既定値に倒れた」を示すような表現は、色を見分けられない利用者に届かない。
  見た目は色のままでよいので、同じ事実を必ず文字でも持たせる。
- **同じ行に並ぶ操作は、`aria-label`の文言を互いに変える。** 同名だとアクセシビリティ
  ツリー上でも`getByRole(name)`でも区別できず、テストは「どちらかに当たった」状態で通る。
- **UIの文言に開発用語を出さない。** 「デフォルト」「フォールバック」「キャッシュ」などは、
  初見の利用者が意味を取れる表現へ置き換える。
- **操作の仕方とその結果（〜すると〜します）を画面の文で説明しない。** 今できない・今は出ていないことは、行や部品の見た目
  （薄くする・押せなくする・印を出す等）と動きで伝え、文は読み上げ（`aria-description`等）にだけ持たせる。文で説明すると、
  利用者は開いて読んで初めて分かる。今できないことを今できる形へ戻す操作があるなら、印そのものをその操作にする。例: 今の拡大率で
  地図に描かない層の行は、チェックの代わりに拡大の印（`components/ui/icons/lucideIcons.tsx: ZoomRequiredIcon`）を置き、押すと確かめてから描ける
  拡大率まで地図を拡大する（`features/map/ZoomToShowButton/ZoomToShowButton.tsx: ZoomToShowButton`。読み上げの名前は「拡大して表示」）。
  印は透かして薄くせず、うすい色の語で出す（暗い地で「5-1」のコントラストを下回る）。

## 5-4. 画面の語

**利用者に見せる概念は、下の表の語1つで呼ぶ。** 同じものを画面ごとに別の語で呼ぶと、利用者は別のものだと読む。
frontendの文言（管理画面を除く）と、backendが配る文（`domain/map_display.py`の説明の文・画面に出るエラーの`detail`）と、
backendのdomainの宣言が持つ名前（ハードフィルタ・凡例の行・材料と材料の値の名前等）のどれにも効く。宣言をまたいで
同じ語は同じ集合を指し、違う集合には違う語を付ける。表に無い概念を画面に足すときは、行を足してから書く。

**画面の文は、すべて辞書（`frontend/messages/ja.json`）に置き、部品は ID で引く。** 部品のコードに画面の文を直に書かない
（直に書いた文は、辞書の語を直しても追いかけず古い語のまま残る）。いくつもの画面に出る名前は辞書の`common`に1つ置く。
辞書の文の中で、ほかの札・タブ・ボタン・入口の名前（「ルート設定」の「ルート生成」等）を指すときも手で書かず、`{generate}`等の引数にして
部品がその名前の鍵の値を渡す（手で書いた名前は、札を改名しても古いまま残る）。
部品の JSX の中に日本語の字を含む文字列を直に書くと lint（`frontend/eslint.config.mjs`の`no-restricted-syntax`）が落とす。JSX の外の
定数や`.ts`のファイルに書いた文は拾わないので、そこへ画面の文を置かない。

**語は、口語を使わず一般のアプリの語にする。** 基準は Microsoft の日本語のスタイルガイド
（https://download.microsoft.com/download/a/8/2/a822a118-18d4-4429-b857-1b65ab388315/jpn-jpn-StyleGuide.pdf ）と、
地図アプリの日本語のヘルプ（Google マップ・Apple マップ）にある画面の語。

- ボタン・メニュー・タブ・リストの項目・読み上げの名前は名詞句にし、ボタン名で従来から使われる漢語をとる（「削除」「検索」「追加」
  「表示」「適用」「キャンセル」。「消す」「探す」「足す」「見る」「やめる」の言い切りにしない）。
- くだけた語（走り・小窓・帯〔画面の部品の意味。道に引いた帯は下の表の語〕・板・口 等）を画面に出さない。文書・コードの呼び名を読み上げの名前に出さない。
- 地図アプリで決まった言い方があるものはそれに合わせる（経由地を追加・保存済み・凡例・現在地・出発地・目的地）。
- 説明の文はです・ます調。続いている処理は「〜中」、失敗は「〜できませんでした」、確かめる問いは「〜しますか?」。
- 下の表の「使わない語」は、同じものを別の語で呼ぶ揺れを止めるためのもので、一般のアプリの語を避けるためのものではない。

| 概念 | 画面の語 | 使わない語 |
|---|---|---|
| 避けたいものを通る代償を、所要時間に上乗せした秒として数えたもの（ルート・区間は分、地図の道は1kmあたりの秒で出す） | 負荷（「+18分」「総合の負荷 12秒/km」） | 難所（場所の意味と重なる）・走りにくさ・ロス |
| 負荷を分けて数える観点の1つ（登り・止まる回数・路面の振動等。倍率を選ぶ単位。backendの費用の軸） | 負荷の種類（1つずつは軸の名前そのもので呼び、並べて言うときは「軸ごとの倍率」のように「軸」と言ってよい） | 評価軸・費用の軸 |
| 総合の負荷に掛ける数（詳細設定の「負荷」の一番上の行。絵は地図の総合と同じ） | 総合（段の名前は向きの言葉「弱め」「標準」「強め」等。数を出さない） | 全体・負荷の強さ・重み・50% |
| 負荷の種類ごとに掛ける数（詳細設定の「負荷」の総合の下の行） | 割合（段の名前は向きの言葉「軽く見る」「標準」「重く見る」。数を出さない） | 重み・配分・50%・×2 |
| 負荷の種類を費用に入れないこと（詳細設定の「負荷」で倍率の段と並べて選ぶ。総合の無効は、全部の種類を入れない） | 含めない | 数えない・無効・×0・無視・未使用 |
| 道の区分ごとに費用に掛ける数（詳細設定の「道路」。好む・少し好む・通る・少し避ける・なるべく避ける・通らない。まとまりの名前は地図の道路のまとまりの名前（`lib/mapDisplay/overlayGroups.ts: MAP_OVERLAY_GROUP_LABELS`の`road`）） | 段の名前は向きの言葉（`backend/app/domain/road_avoidance.py: AVOIDANCE_LEVEL_NAMES`）で、掛ける数（「×0.5」等）を出さない。行ごとの選ぶ口は1本の目盛り（`components/ui/ToggleGroup/ToggleGroup.tsx`の`scale`）で、真ん中の長い目盛りが「通る」。ルートの線では好む・避けるの道を通った区間の両脇の線（好む＝実線・避ける＝破線）。地図の道路の色を「避け方ごと」（`map.overlay.roadColoringByAvoidance`）にすると、出している道路の層の道を避け方の色（好む＝緑・避ける＝橙・通らない＝赤、「少し」の段は同じ色相の薄い色）で塗り分ける | 回避・回避指定・段 |
| 地図の道路の層の線を、道の区分の色で描くか、詳細設定の道路の避け方の色で塗るか（地図の「地図に表示する情報」の項目のタブの道路の群。辞書の`map.overlay.roadColoring`） | 道路の色（種類ごと／避け方ごと。避け方ごとの間の詳細設定の道路への口は「避け方を変える」） | 段の色・色分け（色分けは負荷の色分けの語） |
| 全部の種類の負荷を合わせたもの（ルートの後に何も選んでいないときの色分け） | 総合の負荷 | 合計・合成 |
| 1つの種類の負荷か総合の負荷で、地図の道・ルートの線に色を付けること（地図の上の入口の名前。辞書`frontend/messages/ja.json`の`common.burdenPaint`） | 負荷の色分け（地図の上の入口は何も選んでいない間、短い形「負荷で色分け」〔辞書の`common.burdenPaintShort`〕を出し、読み上げはこの名前） | 色で見る・塗る・レンズ |
| 走行モードで地図をどれだけ広く見せるかの段（地図の右上のボタンで中・遠・近と回す） | 縮尺 | 倍率 |
| 場所の事実（標高・道路の種類・スポット等）を地図に重ねること（地図の左上の入口の名前は辞書の`map.overlay.listName`） | 地図に表示する情報（重ねる1つずつは「情報」） | レイヤ（地図アプリの語だが、何を重ねるかを言わない） |
| 候補の区間をほかの候補の道へ入れ替えて作ったルート | 組み合わせたルート（入口は「区間を入れ替える」、作る画面は「区間の入れ替え」） | 合成・差し替え・乗り換え（公共交通の語と重なる） |
| 区間の入れ替えで、今のルートの区間の代わりに通れるほかの候補の道（地図の線と、板の送りが選ぶもの） | 入れ替え先（入れ替える操作は「この道に入れ替える」） | 乗り換え先・候補（「候補」はルートの候補を指す） |
| 作った候補と置いた経由地・目的地を消して、最初からやり直すこと（出発地と条件は残す。候補の見出しのボタンと確認の窓） | クリア | 全消去・候補をすべて削除・リセット |
| 出発地へ戻って終わるルート（目的地を置かない・目的地が出発地と同じ） | 周回（ルート設定の2択の名前。周回の間の地点の一覧の終点は「出発地へ戻る」） | ループ |
| ルート全体の長さと、生成で合わせるその目標（「ルート設定」の距離の目盛り・候補のカード） | 距離（目標は「距離の目標」。全体は「総距離」、周回の1周は「1周の距離」） | 全長・長さ |
| 目盛りを横に滑らせて値を選ぶ部品（距離の目標・出発時刻・巡航速度。`components/ui/Ruler/Ruler.tsx`） | 目盛り | ルーラー・スライダー・定規・物差し |
| 一度に作る候補の数と、出てきた候補の数 | 件（「8件」「候補 8件」） | 本 |
| 運営が名前を付けて配る、負荷と道路の設定の組（標準も1つに数える。詳細設定の見出しの選び手と、管理画面のタブ） | プリセット（選び手は「プリセット {名前}」） | ひな形・走り方・テンプレート |
| 負荷と道路の設定が、標準とどのプリセットとも違うこと（選び手の名前と、一覧の末の押された行「カスタム（標準から N 件を変更）」） | カスタム | 自分で調整・ユーザー設定 |
| 負荷・道路を選ぶ入口と、その画面（「ルート設定」の条件の帯の「詳細設定」の区画と、PC の2枚目の板・スマホの窓） | 詳細設定（地図に表示した間の地図の上の札から開き直す口は「詳細設定を開く」） | 詳しい条件 |
| 負荷と道路の設定が標準から変わっていること（「詳細設定」の区画の値。どのプリセットかは問わない） | 変更あり（変えていなければ「標準」） | カスタム（標準ともどのプリセットとも違うときの名前） |
| 地図に走りたい道をなぞって描き、次のルート生成でその近くを描いた向きに通りやすくする入口（地図の右の列のボタン） | 道指定 | 描く・走る道・優先道 |
| 地図に点で出す場所（停止要因・補給・事故） | スポット | POI |
| 利用者が変えていないときに使う値 | 既定（既定値。詳細設定の負荷と道路では「標準」） | デフォルト・サーバー既定 |
| ルートを作り、データを配る側 | アプリ（主語に要るときだけ。名前は辞書の`common.appName`） | サーバー・ジョブ |
| OSM の highway=primary とその連絡路の道（番号が2桁以下の県道・市道） | 主要地方道 | 主要道・主要幹線道路 |
| OSM の highway=secondary・tertiary とその連絡路の道（主要地方道でない県道と、2車線以上の道） | 一般県道・2車線の道 | 主要道・地方主要道 |
| OSM の highway=trunk の道（一般国道） | 国道 | 幹線道路 |
| 車道から分けられた、自転車の通る道（専用の道も、車道に併設された道も） | 自転車道 | 専用の道だけの意味では使わない |
| 道路種別そのものが自転車用の道（OSM の highway=cycleway） | 自転車専用道 | 自転車道 |
| 地図を描いた人が付けた、自転車でその道を選びたいかの主観の評価（OSM の class:bicycle） | 自転車での走りやすさの評価 | 自転車クラス・おすすめ度 |
| OSM の maxspeed から読んだ、道で出してよい速さの上限（km/h。数の大小で比べる材料と、道の区分の条件に値を並べて書くために値ごとに分けた材料） | 制限速度（値ごとに分けた材料は「制限速度[値ごと]」） | 最高速度・速度制限・規制速度 |
| 道に沿って自転車の走る所を示す造り（分離した自転車道・自転車レーン・車と共用の帯。OSM の cycleway。地図の層と詳細設定の道路の見出し、材料の名前） | 自転車レーン・帯 | 自転車の通り道（ルートの語と区別できない） |
| 名前や種類を付けて案内される、自転車の道の連なり（OSM の自転車ルートの関係。道はそのメンバー。車と同じ一般道を通る区間も含む） | サイクリングルート（入っている道は「サイクリングルートに入る」。種類の名前は`backend/app/domain/material_value_labels.py: BICYCLE_ROUTE_NETWORK_VALUE_LABELS`）。山道を走るためのものは「MTBのルート」 | サイクリングロード（河川敷の道の呼び名と重なる）・自転車ルート（自転車レーン・帯と区別しにくい）・自転車道・自転車ネットワーク |
| ルートに使わない、歩行者用の道（地図の層の名前。種類ごとの行は`domain/footpaths.py: FOOTPATH_KINDS`の名前） | 歩行者用の道 | 歩道（種類の1つの名前に使う）・通行不可 |
| 距離に沿って標高と負荷を描くグラフ（題は辞書の`route.profile.chart`。負荷の軸を出す・消す札の行の、入りきらない札をまとめた札は`route.profile.other`、帯の凡例は`route.profile.shadeLegend`） | 標高グラフ（題は「標高と負荷」。札をまとめた札は「ほか N」、帯の凡例は「濃いほど負荷が大きい」） | 道のりのグラフ・プロファイル |
| ルート全体で登る高さの合計（応答の`elevation_gain_m`。標高グラフの見出しと、畳んだ標高グラフのボタン） | 獲得標高（「獲得標高 320m」） | 登り（坂の向きの語と重なる）・累積標高・上昇量 |
| 標高グラフの横軸の一部を図の幅いっぱいに広げること（2本指・Ctrl とホイール。戻すボタンは辞書の`route.profile.showWhole`） | 拡大（戻すのは「全体を表示」） | ズーム・リセット・元に戻す |
| 走った記録 | 走行ログ（1件ずつも「走行ログ」） | 走り・走りの記録 |
| 走行モードの間、電池・位置・地図の描き直しの回数等を1分ごとに集めたもの（開発者向けのメニューで写す） | 走行中の動作ログ | 走行の記録 |
| 走行モードで現在地の取得と画面の常時点灯を止めること | 一時停止 | 休止・休む |
| 地図の上で押した区間・道・点の中身を出す吹き出し | ポップアップ | 小窓・窓 |
| 地図に表示する情報・詳細設定の道路で、見出しの下に行を束ねたもの | グループ | まとまり |
| 予報の値を持つ地点（気象庁の数値予報モデルの格子点） | 予報地点 | 格子点 |
| 警察の交通規制の配布（JARTIC） | 交通規制情報 | 台帳 |
| 自転車に乗れない道（押せない階段等）を、自転車を担いで進むこと（管理画面の較正値「担いで運ぶ速度」の名前） | 担いで運ぶ | 担ぐ・抱える・持ち運ぶ・押して歩く（押して歩くは押して進む別の道） |
| 走っている間の速さ | 速度 | 速さ |
| 出発する時刻 | 出発時刻 | 出発の時刻 |
| 着く見込みの時刻 | 到着予定 | 到着予想・到達予想 |
| 住所・施設名から地点を見つけること | 検索（検索の結果は「検索結果」） | 探す・地点の候補（ルートの候補と重なる） |
| 項目・地点・記録を取り除くこと | 削除 | 消す・全消去 |
| 始めた操作を取りやめること | キャンセル | やめる |
| 地点・経由地を加えること | 追加（「経由地を追加」） | 足す |
| 画面・地図に出すこと（操作の名前） | 表示（「地図に表示」） | 見る・出す |
| 保存した値を今の条件にすること | 適用 | 反映・呼び出す |
| 今の時点の | 現在（「現在の設定」「現在の速度」） | いま・今の |

## 5-5. ブラウザ・ライブラリの既定に踏まれる所

- **Reactの`onWheel`で`preventDefault`は効かない。** React 17以降、ホイールイベントは
  ルートへ`passive: true`で委譲されるため、合成イベントの中で呼んでもコンソール警告に
  なるだけで止まらない。止めたいときは`useEffect`でDOMへ直に
  `addEventListener(..., { passive: false })`で張る。

## 5-6. 窓の開け閉め

窓の開け閉めは、窓ごとに書かず、層の器が1か所で決める（`components/ui/windowLayers.ts`と、器にした Radix の部品の標準）。窓を作る所は器を選んで中身を置くだけで、
閉じ方を書かない。同じ窓は、画面の状態によらず同じ操作で開き、同じ操作で閉じる。

| 層 | 器 | 開く | 閉じる |
|---|---|---|---|
| 浮く窓 | 吹き出し（`Popover/Popover.tsx`）・地図の小窓（`features/map/MapView/useMapPopupMount.tsx`） | 押した物が開く。アプリ全体で同時に1つで、新しく開くと前の窓を閉じる | ×・外の押下・Esc・開いた部品の押し直し |
| 浮いた板 | `components/FloatingPanel/FloatingPanel.tsx` | メニュー等から開く | ×・Esc |
| 確認の窓 | `Dialog/Dialog.tsx: ConfirmDialog` | 操作の前に開く | 選ぶ・×・Esc・スマホの「戻る」 |
| 全面の窓 | `Dialog/Dialog.tsx: ScreenDialogContent`（と`Dialog/Dialog.tsx: DialogContent`） | 操作の結果で開く | ×・Esc・スマホの「戻る」 |

- **吹き出しを開いている間は、ページのほかの部品と地図を押せず、外の押下は吹き出しを閉じるだけ**（Radix Popover の`modal`。
  開いている間、ほかは読み上げからも隠れる）。吹き出しを含む窓の中でも、別の窓でも同じ。説明を見る状態の間の押しは部品の説明を選ぶ
  操作なので、その間の吹き出しは`modal`にせず、押しで窓を閉じない。地図の小窓の外の押下は届く（地図の別の物を押すと、その物を開く）。
- **浮く窓の中の吹き出しは窓の一部として開き、浮く窓を取り合わない。中の(i)は、吹き出しを重ねずに窓の中へ説明を展開する。**
- **Esc は、最後に開いた窓だけを閉じる。** 上に吹き出しがあれば吹き出しだけを閉じる。地図の小窓の中身を替えたときは、新しく開いた窓に数える。
- **スマホの「戻る」は、全面の窓と確認の窓のうち最後に開いた窓だけを閉じる。** 開いている間、URL を変えない印の付いた履歴の項目を1つ積んで
  受ける（積まないとアプリから離れる）。「戻る」以外で全部閉じたら積んだ項目を戻す（残すと、閉じたあとの「戻る」が何も起こさない）。Next.js の
  App Router は`pushState`を自分の履歴として扱うので、ルーターを通さずに積める。
- **走行中のロックの間は、地図の小窓の中身を押せず、吹き出しを開いても地図の小窓は閉じない**（地図を押して開き直せず、鍵のボタンには雨粒も当たる。[ページ全体構成](page-composition.md)「走行モード」の「ロック」）。

## 6. テストパターン

`components/ui/InfoPopover/InfoPopover.test.tsx`（`InfoPopover`、Radix Popoverラッパー）を参照実装と
する。vitest + `@testing-library/react`で`render`/`screen`、`getByRole`/`aria-*`属性ベースの
アサーションに統一し、Radix内部のDOM構造には依存しない。`components/ui/*/*.test.tsx`も同じ方針。

**要素をクラス名で探さない**——見た目のクラスは部品の都合で変わる。役割・名前・`title`・`style`で探し、
構造の目印が要るときだけ`data-slot`を使う。部品が宣言したクラス文字列を書き写して突き合わせるテストは
書かない。テスト環境はTailwindの規則を作らないため、地図の上の部品を押せるかの
判定に要る`pointer-events-auto`の1規則だけを`vitest.setup.ts`が置く。

`Disclosure`（Radix Accordion）の本文は、閉じている間`hidden`で実際に隠れる。中身の挙動を
見るテストは、レンダー直後にその節を開いてからクエリする。開くときはトリガーへ`fireEvent.click`/`userEvent.click`を
当てる（開閉はReactの状態の更新なので、act()の外の生のDOMクリックでは次の描画が間に合わないことがある）。`aria-expanded`でトリガーを集める
ときは`:not([aria-haspopup])`で情報Popoverのトリガーを除く（同じ属性を持つ）。入れ子の
`Disclosure`は、開く操作を変化が無くなるまで繰り返す。

## 7. 実機確認の方法

地図UI変更と同様、Claude Codeの Browser ペインは MapLibre 同様に `isStyleLoaded` 等が進まない
既知の制約があり CSS の実描画確認に使えない。Playwright headless chromium を直接使う
（`frontend/node_modules/.bin/playwright`。`npx`は付けない）。ライト/ダーク確認は
`chromium.newPage({ colorScheme: "light" | "dark" })`で行う。画面を幅・ライト/ダークを選び、脚本どおりに進めて撮るなら
`frontend/scripts/capture.mjs`を使う（置き場と走らせ方は[run-checks/SKILL.md](../../../.claude/skills/run-checks/SKILL.md)「E2E・画面の撮影の走らせ方」）。

## 8. globals.cssのグローバルルールに関する方針

`globals.css`はデザイントークン・標準的なCSSリセット・レスポンシブレイアウト（インライン
styleでは`@media`が書けないための必然）・サードパーティ（MapLibre）のDOM上書きなど、
**「グローバルであること自体に意味がある」ルールに限定する**。「たまたま複数箇所で似た
見た目が必要だから」という理由でのブランケットルールは避け、部品か、その画面のクラスに持たせる。
ボタンの見た目の規則も置かない——全ボタン共通の見た目を置くと、部品の側で打ち消し忘れたプロパティが
そのまま素通しされる。キーボードのフォーカスの輪だけは、どの押せる要素にも同じものを出す。

### 押せる所の広さは、部品が自分で持つ

コンテナ配下の全`<button>`へ一律に`min-height`を掛けるようなブランケットルールは置かない。
一律適用は、既に自前の意図したサイズを持つ部品（`Toggle`のチップ・`components/ui/Checkbox`
等）を詳細度で潰す。

見た目の段と押せる範囲の下限（「5-1」の4段と24px四方）は、押す部品の土台（`Button`・`Toggle`・`ToggleGroup`の選択肢・`Tabs`のタブ・
`Checkbox`・`Disclosure`の見出し・`Input`）が持つ: 下限は`pressable`の`min-h-6 min-w-6`、段は`Button`の`size`（`lg` 40・`md` 36・
`sm` 28・`icon` 36・`iconSm` 28。`stacked`はアイコンと名前の2段で決まる）と、選択の部品の`min-h-9`（`ToggleGroup`の`compact`は28）。画面の側では押せる所の大きさを書かず、段を選ぶ。土台の外で押す所を作るもの（板の段を変えるつまみ・速度・距離・時刻の目盛り）も、
自分のクラスで持つ。見た目が小さい部品（(i)・チェックボックスの四角）は、押せる箱の中に小さく描く。画面の全状態の走査
（`frontend/e2e/scans.ts: scanLayout`）は、24px四方に満たない押す所を落とす。

`globals.css`に置いてよい要素の種類ごとのルールは、その種類の全体に共通し、部品ごとの意図が入り込む余地の無いものだけ
（例: text/number inputの文字を入力欄の段（16px）にし、高さを行の段の36pxにする）。とくにinputの16pxはiOS Safariの自動ズーム防止という
OSの挙動の抑止で、例外を許すと同じ不具合が再発しうるため、グローバルであることに必然性がある。

### ページを引っ張って読み直させない（地図の下の板を下ろす動き）

モバイルのブラウザは、ページの一番上でさらに下へ引く動きを引っ張って再読み込みと読み、作ったルートと条件を失わせる。
地図の下の板を下ろす動きがこれに当たらないよう、根の要素と板の部品で止める。根の要素の指定はどのページにも効く。

- **根の要素**: `globals.css`の`html`に`overscroll-behavior-y: none`。根の要素の値がビューポートに効き（CSS Overscroll
  Behavior Module Level 1）、Chrome（63以降）の引っ張って再読み込みを止める。
- **板の見出しの行**: `touch-action: pan-x`。縦の引く・払うは部品がタッチの出来事で読むので、縦のパンをブラウザへ渡さない。
- **板の中身**: `overscroll-behavior-y: contain`。一番上まで送ってさらに引いても、送りをページへ連ねない（送る中身が無いときも
  送りの端にいるとみなされ、連ならない。MDN）。

iOS Safari は`overscroll-behavior`で引っ張って再読み込みを止めない（WebKit Bug 275947）ので、
iPhone で止まるのは`touch-action`で縦のパンを渡さない見出しの行だけで、中身の上から引いた動きは止まらないことがある。
ヘッドレスの Chromium は引っ張って再読み込みを起こさないので、テストでは見ない（指定が付いていることを見るのは宣言の書き写しになる）。

### ページはピンチで拡大させない（2本指は地図の拡大に使う）

利用者が2本指を置くのはほぼ地図を拡大するためで、地図の下の板・ポップオーバー・ヘッダー等の上で
始まったピンチでもページ全体を拡大させない。これを`globals.css`の`@layer base`にある1つの規則
（全要素へ`touch-action: pan-x pan-y`）で持つ。1本指のパン（スクロール）は許し、`pinch-zoom`だけを
外す（ダブルタップの拡大も止まる）。

- **viewportの`user-scalable=no`・`maximum-scale`を使わない理由**: iOS Safari（iOS 10以降）は
  既定でこれらを無視する（MDN・WebKitブログ）。Android Chromeは従うが、効き方がブラウザで揃わない。
  `touch-action`はiOS Safari 13以降・Chromiumのどちらも`pinch-zoom`の有無を見る。
- **全要素へ掛ける理由**: `touch-action`は祖先との積で決まるが、WebKitはスクロール容器
  （`overflow: auto`/`scroll`）で祖先の値を打ち切り、容器の中を既定（auto）へ戻す
  （`Source/WebCore/style/StyleAdjuster.cpp`の`computeUsedTouchAction`）。Chromiumはスクロール
  容器でパンだけを戻し、ピンチの制限は受け継ぐ。`html`だけに掛けると、iOS Safariでは地図の下の板等の
  スクロール容器の中から始めたピンチがページを拡大する。
- **地図のピンチ**: 地図のcanvasとその容器の`touch-action`はMapLibre自身のスタイルシートが
  クラスで決め（`@layer base`より強い）、ピンチはMapLibreがタッチイベントで受け取って地図を拡大する。
- 部品が個別に持つ`touch-action`（チップの`none`・パネルの`pan-y`等）は、ドラッグを地図と
  スクロールのどちらへ渡すかを決めるためのもので、`pinch-zoom`を含まない限りこの規則を崩さない。
  `auto`・`manipulation`・`pinch-zoom`を部品へ書くと、その部品の上でページが拡大する。
- アクセシビリティの代償: ピンチでの拡大はできなくなる。WCAG 1.4.4（テキストのサイズ変更）は
  ブラウザ自身の拡大・文字サイズ設定のどれか1つで200%にできれば満たせるとしている。

E2E（ヘッドレスのChromium）が2つに分けて確かめる。地図のcanvas以外の部品から始めたピンチがページを
拡大しないことは、全状態の走査（`e2e/all-states.spec.ts`）がモバイル幅の画面の全状態で、部品ごとに2本指の
ピンチを送って見る（地図の下の板・ポップオーバー・ヘッダーの中も含む）。ピンチの間はアプリのタッチ・ポインタ・入力の
イベントを止める（指がつまみ・スライダーを動かして画面の状態を変えないように）ので、判定は上の`touch-action`の規則だけを
見る——部品の処理が`preventDefault`で拡大を止めていても通らない。地図の上のピンチが地図を拡大することは
`e2e/map-touch.spec.ts`が見る。iOS Safariの挙動は公式の文書とWebKitのソースを根拠にしている。

### `components/ui/`コンポーネント自身の自己防衛

`components/ui/Checkbox`は`globals.css`側の個別パッチに頼らず、コンポーネント自身が
`p-0 min-h-0`をTailwindユーティリティで明示している（`globals.css`の`@layer base`にある
`button`の既定paddingはTailwindの`utilities`レイヤーより弱いため通常は
上書きできるが、「上書きできる」ことと「実際に上書きしている」ことは別で、対象の
コンポーネントが明示的に宣言していない限りベースレイヤーの値がそのまま素通しされる）。
`components/ui/`へ新しいプリミティブを追加する際も、ベースレイヤーの既定値
（`button`のpadding等）と衝突しうるプロパティは、コンポーネント自身が明示的に
Tailwindユーティリティで上書き宣言すること。
