// 生成物。`backend/scripts/export_openapi.py`が書き出す。手で編集しない。
export const vocabulary = {
  "warningBadge": {
    "jma": [
      {
        "level": "advisory",
        "label": "注意報",
        "color": "#f59e0b"
      },
      {
        "level": "warning",
        "label": "警報",
        "color": "#dc2626"
      },
      {
        "level": "severe_warning",
        "label": "危険警報",
        "color": "#be123c"
      },
      {
        "level": "emergency_warning",
        "label": "特別警報",
        "color": "#9333ea"
      }
    ],
    "flood": [
      {
        "level": "advisory",
        "label": "氾濫注意報",
        "color": "#f59e0b"
      },
      {
        "level": "warning",
        "label": "氾濫警報",
        "color": "#dc2626"
      },
      {
        "level": "severe_warning",
        "label": "氾濫危険警報",
        "color": "#be123c"
      },
      {
        "level": "emergency_warning",
        "label": "氾濫特別警報",
        "color": "#9333ea"
      }
    ],
    "wbgt": [
      {
        "level": "advisory",
        "label": "注意",
        "color": "#4d7c0f"
      },
      {
        "level": "warning",
        "label": "警戒",
        "color": "#ca8a04"
      },
      {
        "level": "severe_warning",
        "label": "厳重警戒",
        "color": "#ea580c"
      },
      {
        "level": "emergency_warning",
        "label": "危険",
        "color": "#b91c1c"
      }
    ]
  },
  "weatherCategories": [
    {
      "key": "clear",
      "label": "晴れ",
      "codes": [
        0
      ]
    },
    {
      "key": "cloudy",
      "label": "くもり",
      "codes": [
        3
      ]
    },
    {
      "key": "rain",
      "label": "雨",
      "codes": [
        61,
        63,
        65
      ]
    },
    {
      "key": "snow",
      "label": "雪",
      "codes": [
        71,
        73,
        75
      ]
    }
  ],
  "materialPopulations": [
    {
      "key": "way",
      "label": "Way"
    },
    {
      "key": "edge",
      "label": "Edge"
    }
  ],
  "logLevels": [
    "DEBUG",
    "INFO",
    "WARNING",
    "ERROR",
    "CRITICAL"
  ],
  "materialMissingSemantics": [
    {
      "key": "unknown",
      "title": "データの欠けになる材料",
      "hint": "元データが無い区間は値が分からない。費用はその区間を、取込の範囲全体の分布の平均で埋めて数える。",
      "affects_evaluation": true
    },
    {
      "key": "definite",
      "title": "タグ不在を「該当なし」と読む材料（参考）",
      "hint": "タグが無いのは「該当なし」で、データの欠けではない。",
      "affects_evaluation": false
    }
  ],
  "sourceRunStatuses": [
    {
      "key": "running",
      "label": "実行中か中断"
    },
    {
      "key": "failed",
      "label": "失敗"
    },
    {
      "key": "succeeded",
      "label": "成功"
    }
  ],
  "placeKinds": [
    {
      "key": "address",
      "label": "住所"
    },
    {
      "key": "facility",
      "label": "施設"
    }
  ],
  "placeMatchLevels": [
    {
      "key": "prefecture",
      "label": "都道府県",
      "area": true
    },
    {
      "key": "city",
      "label": "市区町村",
      "area": true
    },
    {
      "key": "ward",
      "label": "区",
      "area": true
    },
    {
      "key": "oaza",
      "label": "大字・町",
      "area": true
    },
    {
      "key": "aza",
      "label": "字・丁目",
      "area": true
    },
    {
      "key": "block",
      "label": "街区・地番",
      "area": false
    },
    {
      "key": "point",
      "label": "地点",
      "area": false
    }
  ],
  "climbAxisId": "ascent",
  "stoppingAxisId": "stopping"
} as const;
