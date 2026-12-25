"""作業の見込みの根拠に、担当が1つの issue の実装に使った時間を、変更の行数の帯ごとに出す。

母集団: ridecompass/ride-compass の Claude Task の成功した直近の実行（既定300回）のうち、実装担当の実行（題名が
`#<番号> 実装`で始まるもの。検証担当の実行は数えない）で、`#<番号>`がマージした Pull Request の題名の`tasks#<番号>`と結べたもの。issue ごとに実行の時間を足し、Pull Request の追加と削除の行を足す。
出すのは返事の待ちを含まない、担当が動いていた時間。

使い方: GH_TOKEN=$FLOW_BOT_TOKEN python scripts/estimate.py [<実行の数>]
"""

import json
import re
import statistics
import subprocess
import sys
from datetime import datetime

REPO = "ridecompass/ride-compass"
BANDS = ((50, "〜50行"), (200, "51〜200行"), (500, "201〜500行"), (None, "501行〜"))


def gh(*args: str) -> list[dict]:
    out = subprocess.run(["gh", *args, "-R", REPO], capture_output=True, text=True, encoding="utf-8", check=True)
    return json.loads(out.stdout)


def minutes(run: dict) -> float:
    start, end = (datetime.fromisoformat(run[k].replace("Z", "+00:00")) for k in ("startedAt", "updatedAt"))
    return (end - start).total_seconds() / 60


def main(argv: list[str]) -> int:
    limit = argv[0] if argv else "300"
    spent: dict[int, float] = {}
    for run in gh("run", "list", "--workflow", "Claude Task", "--status", "success", "--limit", limit,
                  "--json", "displayTitle,startedAt,updatedAt"):
        if m := re.match(r"#(\d+) 実装(?: |$)", run["displayTitle"]):
            spent[int(m[1])] = spent.get(int(m[1]), 0) + minutes(run)
    lines: dict[int, int] = {}
    for pr in gh("pr", "list", "--state", "merged", "--limit", "400", "--json", "title,additions,deletions"):
        if m := re.match(r"tasks#(\d+)", pr["title"]):
            lines[int(m[1])] = lines.get(int(m[1]), 0) + pr["additions"] + pr["deletions"]
    bands: dict[str, list[float]] = {}
    for n in spent.keys() & lines.keys():
        label = next(name for top, name in BANDS if top is None or lines[n] <= top)
        bands.setdefault(label, []).append(spent[n])
    print("変更の行数 | 件数 | 中央値 | 8割が収まる | 最大（担当の実行の合計、分）")
    for _, label in BANDS:
        if xs := sorted(bands.get(label, [])):
            print(f"{label} | {len(xs)} | {statistics.median(xs):.0f} | {xs[int(len(xs) * 0.8)]:.0f} | {xs[-1]:.0f}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
