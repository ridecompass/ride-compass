---
name: dev-session
description: "開発機の対話のセッションでタスクを進める決まり（対話作業の issue でタスクを持つ・本番へ書く・裏の作業役に任せる・担当との違い）。開発機でタスクを触る前に使う。"
---

## 開発機の対話のセッション

導く原則: 1・3・7。

開発機の対話のセッション（と、それが任せる裏の作業役）も、.claude/skills/task-work/SKILL.md の「実装担当」「検証担当」の手順で進める。
違いは次の表のとおりで、表に無いことは担当と同じ。

| 項目 | 担当（Actions） | 開発機の対話のセッション |
|---|---|---|
| タスクを持つ | 担当の実行がある間、ゲートがその担当の種類（実装・検証）にして振り出さない | ラベル「開発機で作業中」を付けて持つ（下の「持つ」） |
| 依存 | 担当のワークフローが入れてある | 要る道具を動かすときだけ、作業ツリーごとに `npm ci --prefix frontend` から入れる（docs/architecture/setup.md「作業ツリーどうしで node_modules を共有しない」）。backend は .claude/skills/run-checks/SKILL.md「開発機でのbackendテストの回し方」 |
| 本番 | 接続情報を持たない（`docs/conventions/flow.md`「自動で進めないもの」） | 読める（`run_probe.py`）。書くのは下の「本番へ書く」 |
| マージ | 検証担当がマージする | 検証担当と同じ確かめ（.claude/skills/task-work/SKILL.md「検証担当」の1〜5）を自分でして、満たしていれば聞かずにマージする |
| 答え | 回答フォーム | ユーザーがチャットで決めたことを、Claude が issue に記録する（.claude/skills/ask/SKILL.md「答え」。答えを待つ問いがあれば `answer.mjs` で） |

- **決まりの出どころ**: どちらも CLAUDE.md と、そこから指す docs/・`.claude/` の rules・skills・commands と `.claude/settings.json` のフックを読む。
  開発機にしか無い置き場（ユーザーの CLAUDE.md・`.claude/settings.local.json`・自動の記憶）には決まりを置かない。
- **持つ**: タスクを触る（issue へ書く・作業ブランチへ push する・Pull Request を出す・マージする）前に、そのタスクにラベル「開発機で作業中」
  （`tools/flow-gate/flow.config.json: devLabel`）を `node .claude/skills/dev-session/scripts/hold.mjs <番号>` で付ける（付いている間は振り出されず、担当者は Claude）。
  道具は、その issue の担当の実行が動いていれば付けずに断るので、終わってから打ち直す。自分で起こして持つ issue は、起こすときに `new-issue.mjs --hold` で付ける。
  触り終えたら、やったことをそのタスクの issue に書き、`hold.mjs <番号> --release` でラベルを外す（外し忘れると、タスクは振り出されないまま残る）。
  対話作業の issue（開発機でしかできない約束のある作業）も同じに持ち、果たした条件にチェックを付ける（条件が全部済めばゲートが閉じる）。
- **待ちを見張る**: Pull Request の CI・マージのコミットの master の CI・担当の実行・本番への反映を待つときは、止まって待たずに裏で見張り
  （`gh pr checks <番号> -R ridecompass/ride-compass --watch`、`gh run watch <id> -R ridecompass/ride-compass --exit-status`、担当の実行は
  `gh run list -R ridecompass/ride-compass -w claude-task.yml` を終わるまで繰り返す）、通れば次の手（マージ・確かめ）へ進み、区切りごとに知らせる。
  デスクトップアプリの CI の見張りは、CI が通っても会話を起こさない。
- **止める**: 起こした issue・担当の実行が誤っていると気づいたら、その場で `node .claude/skills/dev-session/scripts/stop.mjs <番号>`
  （`GH_TOKEN=$FLOW_BOT_TOKEN` を付ける）で保留にする。保留を見たゲートが担当の実行を取り消す。止めたことと理由を issue に書き、保留を解くのは
  ユーザーに任せる。
- **裏の作業役に任せる**: その場で手順を書き起こさず、task-work の担当の手順で進めるよう渡し、対話作業の issue を閉じない・問いを書かない、とだけ足す。
- **広く複雑な作り直しは手元で通す**: 1つの親の下で部品と画面をまたいで作り直すもの（部品を作り、その部品で画面を組む子が多いもの）は、
  子を担当へ振り出さず、全部の子を持って（上の「持つ」）止まらずに進める——子ごとに担当へ渡すと、部品の持ち主と使い方が子ごとにずれ、
  問いのたびに流れが止まる。子ごとに Pull Request を出し、出す前に .claude/skills/simplify/SKILL.md・code-review・親で決めた持ち主から
  外れていないかの確かめを済ませる。止まるのはユーザーの判断が要るときだけで、問いはまとめて出す。
- **本番へ書く**: 打つスクリプトは開発機の `C:\Users\h7g4b\ride-compass-ops\`（コミットしない）へ置く。
  - 書く・作り直す・設定を変える: タスクの issue のやること・完了の条件が求めるものは、聞かずに Claude が打つ（書くことはその issue で決まっている）。
    打つ前に、前の値（`run_probe.py` の読み取り・管理APIの `GET` の全体等）を issue に書く。
  - 消す（本番のデータを失い、戻せないもの）: 消えるものと戻せないことをチャットで見せ、ユーザーの言葉をもらってから打つ。
  - 定期の仕組み（例: 元の取り直し・DB のバックアップ）: ユーザーが中身を見て登録に合意した仕組みが本番へ書くのは、登録のときの
    合意を根拠にし、回ごとに言葉を取らない。登録する・時刻を変える・止める・手で起こすのは Claude が打つ操作で、上の行のとおり。

  打ったあと、前後に読んで比べるもの（`run_probe.py` の読み取り等）で確かめ、打ったものと結果を issue に記録する（消したときはユーザーの言葉も）。
