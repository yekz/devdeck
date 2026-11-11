/** 预览壳用的真实快照：由 C:\Users\<user>\AppData\Roaming\DevDeck\cleanup-logs\last-scan.json 生成，扫一次刷新一次。 */
export const scanFixture = {
  "ok": true,
  "action": "scan",
  "dryRun": true,
  "trigger": "manual",
  "keepDays": 3,
  "cutoff": "2026-11-08T16:00:00.000Z",
  "scannedAt": "2026-11-11T11:56:34.178Z",
  "totals": {
    "bytes": 4661489221,
    "files": 6106,
    "dirs": 1087,
    "reclaim": 3140286826,
    "removed": 0,
    "confirm": 0
  },
  "includeConfirm": false,
  "items": [
    {
      "id": "workbuddy",
      "name": "WorkBuddy",
      "status": "installed",
      "probes": [
        {
          "path": "~\\.workbuddy",
          "exists": true
        },
        {
          "path": "%APPDATA%\\WorkBuddy",
          "exists": true
        }
      ],
      "reclaim": 76811020,
      "confirmBytes": 0,
      "files": 4,
      "dirs": 0,
      "groups": [
        {
          "kind": "log",
          "bytes": 107742850,
          "files": 154,
          "dirs": 0,
          "reclaim": 76811020,
          "entries": [
            {
              "path": "~\\.workbuddy\\logs",
              "mode": "entries",
              "risk": "safe",
              "files": 0,
              "dirs": 0,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 0,
              "scanBytes": 30931830,
              "scanFiles": 150,
              "note": "",
              "samples": []
            },
            {
              "path": "%APPDATA%\\WorkBuddy\\CrashReport",
              "mode": "files",
              "risk": "safe",
              "files": 4,
              "dirs": 0,
              "bytes": 76811020,
              "confirmBytes": 0,
              "pending": false,
              "units": 4,
              "scanBytes": 76811020,
              "scanFiles": 4,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\WorkBuddy\\CrashReport\\reports\\49ad2f22-e4dd-400e-8b37-bf2dd5584416.dmp",
                  "bytes": 38412416,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\WorkBuddy\\CrashReport\\reports\\14db3843-a2ec-4c0a-8488-21452063a1de.dmp",
                  "bytes": 38398352,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\WorkBuddy\\CrashReport\\metadata",
                  "bytes": 212,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\WorkBuddy\\CrashReport\\settings.dat",
                  "bytes": 40,
                  "files": 1,
                  "kind": "file"
                }
              ]
            }
          ]
        },
        {
          "kind": "cache",
          "bytes": 0,
          "files": 0,
          "dirs": 0,
          "reclaim": 0,
          "entries": [
            {
              "path": "%APPDATA%\\WorkBuddy",
              "mode": "cache-scan",
              "risk": "safe",
              "files": 0,
              "dirs": 0,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 0,
              "scanBytes": 0,
              "scanFiles": 0,
              "note": "",
              "samples": []
            }
          ]
        }
      ],
      "keep": [
        {
          "path": "%APPDATA%\\WorkBuddy\\codebuddy-sessions.vscdb",
          "bytes": 12288,
          "why": "会话状态库，删了会丢历史"
        }
      ]
    },
    {
      "id": "workbuddyai",
      "name": "WorkBuddy AI",
      "status": "installed",
      "probes": [
        {
          "path": "~\\.workbuddy-ai",
          "exists": true
        }
      ],
      "reclaim": 790816,
      "confirmBytes": 0,
      "files": 59,
      "dirs": 5,
      "groups": [
        {
          "kind": "log",
          "bytes": 51403407,
          "files": 245,
          "dirs": 5,
          "reclaim": 790816,
          "entries": [
            {
              "path": "~\\.workbuddy-ai\\logs",
              "mode": "entries",
              "risk": "safe",
              "files": 59,
              "dirs": 5,
              "bytes": 790816,
              "confirmBytes": 0,
              "pending": false,
              "units": 9,
              "scanBytes": 51403407,
              "scanFiles": 245,
              "note": "",
              "samples": [
                {
                  "path": "~\\.workbuddy-ai\\logs\\sandbox",
                  "bytes": 492783,
                  "files": 6,
                  "kind": "dir"
                },
                {
                  "path": "~\\.workbuddy-ai\\logs\\startup",
                  "bytes": 226210,
                  "files": 30,
                  "kind": "dir"
                },
                {
                  "path": "~\\.workbuddy-ai\\logs\\vendor-extract.log",
                  "bytes": 42334,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.workbuddy-ai\\logs\\installer.log",
                  "bytes": 11947,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.workbuddy-ai\\logs\\migration",
                  "bytes": 5436,
                  "files": 9,
                  "kind": "dir"
                },
                {
                  "path": "~\\.workbuddy-ai\\logs\\register.log",
                  "bytes": 5273,
                  "files": 1,
                  "kind": "file"
                }
              ]
            }
          ]
        }
      ],
      "keep": []
    },
    {
      "id": "dsh",
      "name": "dsh",
      "status": "installed",
      "probes": [
        {
          "path": "~\\.dsh",
          "exists": true
        }
      ],
      "reclaim": 22210313,
      "confirmBytes": 0,
      "files": 146,
      "dirs": 0,
      "groups": [
        {
          "kind": "cache",
          "bytes": 22181909,
          "files": 144,
          "dirs": 0,
          "reclaim": 22181909,
          "entries": [
            {
              "path": "%APPDATA%\\DSH Desk",
              "mode": "cache-scan",
              "risk": "safe",
              "files": 144,
              "dirs": 0,
              "bytes": 22181909,
              "confirmBytes": 0,
              "pending": false,
              "units": 144,
              "scanBytes": 22181909,
              "scanFiles": 144,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\DSH Desk\\Cache\\Cache_Data\\data_3",
                  "bytes": 4202496,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\DSH Desk\\Cache\\Cache_Data\\f_000070",
                  "bytes": 3392213,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\DSH Desk\\Cache\\Cache_Data\\f_000071",
                  "bytes": 1544154,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\DSH Desk\\Cache\\Cache_Data\\data_2",
                  "bytes": 1056768,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\DSH Desk\\GPUCache\\data_2",
                  "bytes": 1056768,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\DSH Desk\\Cache\\Cache_Data\\f_00006e",
                  "bytes": 782439,
                  "files": 1,
                  "kind": "file"
                }
              ]
            }
          ]
        },
        {
          "kind": "log",
          "bytes": 47456,
          "files": 8,
          "dirs": 0,
          "reclaim": 28404,
          "entries": [
            {
              "path": "~\\.dsh\\logs",
              "mode": "entries",
              "risk": "safe",
              "files": 2,
              "dirs": 0,
              "bytes": 28404,
              "confirmBytes": 0,
              "pending": false,
              "units": 2,
              "scanBytes": 47456,
              "scanFiles": 8,
              "note": "",
              "samples": [
                {
                  "path": "~\\.dsh\\logs\\startup-2026-11-01T07-31-46.193Z-c85f486b-28fa-4bcc-902a-4d9bc7efe77c.log",
                  "bytes": 14202,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.dsh\\logs\\startup-2026-11-01T07-48-20.930Z-cb5a3d4b-5d59-4e7b-ac7a-95a6b3a6fb64.log",
                  "bytes": 14202,
                  "files": 1,
                  "kind": "file"
                }
              ]
            }
          ]
        }
      ],
      "keep": []
    },
    {
      "id": "dshdesktop",
      "name": "DSH Desktop",
      "status": "empty",
      "probes": [
        {
          "path": "%APPDATA%\\@deepseek-ai\\dsh-desktop",
          "exists": true
        }
      ],
      "reclaim": 0,
      "confirmBytes": 0,
      "files": 0,
      "dirs": 0,
      "groups": [
        {
          "kind": "log",
          "bytes": 224175,
          "files": 10,
          "dirs": 0,
          "reclaim": 0,
          "entries": [
            {
              "path": "%APPDATA%\\@deepseek-ai\\dsh-desktop\\logs",
              "mode": "files",
              "risk": "safe",
              "files": 0,
              "dirs": 0,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 0,
              "scanBytes": 224175,
              "scanFiles": 10,
              "note": "",
              "samples": []
            }
          ]
        }
      ],
      "keep": [
        {
          "path": "%APPDATA%\\@deepseek-ai\\dsh-desktop\\plugin-operations\\operations.jsonl",
          "bytes": 233685,
          "why": "插件操作台账，不是日志"
        }
      ]
    },
    {
      "id": "qoder",
      "name": "Qoder",
      "status": "installed",
      "probes": [
        {
          "path": "~\\.qoder",
          "exists": true
        },
        {
          "path": "%APPDATA%\\com.qoder.app.stable",
          "exists": true
        }
      ],
      "reclaim": 149889499,
      "confirmBytes": 0,
      "files": 745,
      "dirs": 4,
      "groups": [
        {
          "kind": "cache",
          "bytes": 111118318,
          "files": 168,
          "dirs": 0,
          "reclaim": 111118318,
          "entries": [
            {
              "path": "%APPDATA%\\com.qoder.app.stable",
              "mode": "cache-scan",
              "risk": "safe",
              "files": 168,
              "dirs": 0,
              "bytes": 111118318,
              "confirmBytes": 0,
              "pending": false,
              "units": 168,
              "scanBytes": 111118318,
              "scanFiles": 168,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\com.qoder.app.stable\\Code Cache\\js\\fb373a846a972a22_0",
                  "bytes": 9374272,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\com.qoder.app.stable\\Cache\\Cache_Data\\data_3",
                  "bytes": 4202496,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\com.qoder.app.stable\\Cache\\Cache_Data\\f_000001",
                  "bytes": 2347738,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\com.qoder.app.stable\\Code Cache\\js\\8f9889d1208c8ffd_0",
                  "bytes": 2312112,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\com.qoder.app.stable\\Code Cache\\js\\d4fb910a6488ef44_0",
                  "bytes": 1259880,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\com.qoder.app.stable\\Cache\\Cache_Data\\data_2",
                  "bytes": 1056768,
                  "files": 1,
                  "kind": "file"
                }
              ]
            }
          ]
        },
        {
          "kind": "log",
          "bytes": 38771181,
          "files": 577,
          "dirs": 4,
          "reclaim": 38771181,
          "entries": [
            {
              "path": "~\\.qoder\\logs",
              "mode": "entries",
              "risk": "safe",
              "files": 559,
              "dirs": 3,
              "bytes": 38600763,
              "confirmBytes": 0,
              "pending": false,
              "units": 538,
              "scanBytes": 38600763,
              "scanFiles": 559,
              "note": "",
              "samples": [
                {
                  "path": "~\\.qoder\\logs\\runs",
                  "bytes": 36054822,
                  "files": 6,
                  "kind": "dir"
                },
                {
                  "path": "~\\.qoder\\logs\\sdk-daemon-58068-1793125066764.log",
                  "bytes": 151486,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.qoder\\logs\\qoder-context.log",
                  "bytes": 132828,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.qoder\\logs\\sdk-daemon-16528-1792868375522.log",
                  "bytes": 102295,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.qoder\\logs\\sdk-daemon-19956-1793067360364.log",
                  "bytes": 97280,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.qoder\\logs\\sdk-daemon-31376-1792985914118.log",
                  "bytes": 87045,
                  "files": 1,
                  "kind": "file"
                }
              ]
            },
            {
              "path": "%APPDATA%\\com.qoder.app.stable\\logs",
              "mode": "entries",
              "risk": "safe",
              "files": 18,
              "dirs": 1,
              "bytes": 170418,
              "confirmBytes": 0,
              "pending": false,
              "units": 1,
              "scanBytes": 170418,
              "scanFiles": 18,
              "note": "",
              "samples": []
            }
          ]
        }
      ],
      "keep": []
    },
    {
      "id": "qodercn",
      "name": "QoderCN",
      "status": "installed",
      "probes": [
        {
          "path": "~\\.qoder-cn",
          "exists": true
        },
        {
          "path": "%APPDATA%\\com.qodercn.app.stable",
          "exists": true
        }
      ],
      "reclaim": 685173636,
      "confirmBytes": 0,
      "files": 2923,
      "dirs": 1013,
      "groups": [
        {
          "kind": "log",
          "bytes": 805640770,
          "files": 3501,
          "dirs": 1013,
          "reclaim": 678553028,
          "entries": [
            {
              "path": "~\\.qoder-cn\\logs\\runs",
              "mode": "entries",
              "risk": "safe",
              "files": 1931,
              "dirs": 968,
              "bytes": 392695337,
              "confirmBytes": 0,
              "pending": false,
              "units": 968,
              "scanBytes": 437884076,
              "scanFiles": 1971,
              "note": "",
              "samples": [
                {
                  "path": "~\\.qoder-cn\\logs\\runs\\2026-11-07T00-09-41-416+08-00-sieike-p14164",
                  "bytes": 63546316,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "~\\.qoder-cn\\logs\\runs\\2026-10-27T16-43-53-050+08-00-ybvspc-p39352",
                  "bytes": 20296534,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "~\\.qoder-cn\\logs\\runs\\2026-10-30T12-43-38-213+08-00-tqz227-p4932",
                  "bytes": 18772458,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "~\\.qoder-cn\\logs\\runs\\2026-10-19T13-08-56-332+08-00-ed36hv-p24688",
                  "bytes": 15001956,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "~\\.qoder-cn\\logs\\runs\\2026-10-21T19-47-27-487+08-00-edjkh9-p27788",
                  "bytes": 11162972,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "~\\.qoder-cn\\logs\\runs\\2026-11-04T10-04-53-237+08-00-nxrffo-p35404",
                  "bytes": 10277383,
                  "files": 2,
                  "kind": "dir"
                }
              ]
            },
            {
              "path": "~\\.qoder-cn\\logs\\sessions",
              "mode": "entries",
              "risk": "safe",
              "files": 969,
              "dirs": 39,
              "bytes": 285817366,
              "confirmBytes": 0,
              "pending": false,
              "units": 39,
              "scanBytes": 318312492,
              "scanFiles": 1291,
              "note": "",
              "samples": [
                {
                  "path": "~\\.qoder-cn\\logs\\sessions\\E--Program-Files-Qoder-CN--qoder-versions-0-4-11",
                  "bytes": 141940479,
                  "files": 196,
                  "kind": "dir"
                },
                {
                  "path": "~\\.qoder-cn\\logs\\sessions\\E--Program-Files-Qoder-CN--qoder-versions-0-5-1",
                  "bytes": 73471534,
                  "files": 69,
                  "kind": "dir"
                },
                {
                  "path": "~\\.qoder-cn\\logs\\sessions\\E--projects-startkit",
                  "bytes": 29595322,
                  "files": 417,
                  "kind": "dir"
                },
                {
                  "path": "~\\.qoder-cn\\logs\\sessions\\E--projects-lottery-h5",
                  "bytes": 17971697,
                  "files": 70,
                  "kind": "dir"
                },
                {
                  "path": "~\\.qoder-cn\\logs\\sessions\\C--Users-<user>--qoder-cn-worktrees-app-73c537-mtj",
                  "bytes": 7490100,
                  "files": 7,
                  "kind": "dir"
                },
                {
                  "path": "~\\.qoder-cn\\logs\\sessions\\E--projects-yeshomedesign",
                  "bytes": 5435626,
                  "files": 132,
                  "kind": "dir"
                }
              ]
            },
            {
              "path": "~\\.qoder-cn\\logs",
              "mode": "files",
              "risk": "safe",
              "files": 0,
              "dirs": 0,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 0,
              "scanBytes": 11265548,
              "scanFiles": 2,
              "note": "",
              "samples": []
            },
            {
              "path": "%APPDATA%\\com.qodercn.app.stable\\logs",
              "mode": "entries",
              "risk": "safe",
              "files": 11,
              "dirs": 6,
              "bytes": 40325,
              "confirmBytes": 0,
              "pending": false,
              "units": 6,
              "scanBytes": 38178654,
              "scanFiles": 237,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\com.qodercn.app.stable\\logs\\20261104-020451.781-18268-daf34fc7",
                  "bytes": 6783,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\com.qodercn.app.stable\\logs\\20261102-035210.205-40828-3fe9f501",
                  "bytes": 6782,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\com.qodercn.app.stable\\logs\\20261104-015554.989-47020-52da379d",
                  "bytes": 6782,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\com.qodercn.app.stable\\logs\\20261105-141830.025-23924-9e4c2daa",
                  "bytes": 6779,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\com.qodercn.app.stable\\logs\\20261106-160939.314-32044-b332eb60",
                  "bytes": 6654,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\com.qodercn.app.stable\\logs\\20261102-035127.008-13176-4ad112b4",
                  "bytes": 6545,
                  "files": 1,
                  "kind": "dir"
                }
              ]
            }
          ]
        },
        {
          "kind": "cache",
          "bytes": 13557280,
          "files": 44,
          "dirs": 0,
          "reclaim": 6620608,
          "entries": [
            {
              "path": "%APPDATA%\\com.qodercn.app.stable",
              "mode": "cache-scan",
              "risk": "safe",
              "files": 12,
              "dirs": 0,
              "bytes": 6620608,
              "confirmBytes": 0,
              "pending": false,
              "units": 12,
              "scanBytes": 13557280,
              "scanFiles": 44,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\com.qodercn.app.stable\\GPUCache\\data_3",
                  "bytes": 4202496,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\com.qodercn.app.stable\\GPUCache\\data_2",
                  "bytes": 1056768,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\com.qodercn.app.stable\\Cache\\Cache_Data\\index",
                  "bytes": 524656,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\com.qodercn.app.stable\\DawnGraphiteCache\\index",
                  "bytes": 262512,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\com.qodercn.app.stable\\DawnWebGPUCache\\index",
                  "bytes": 262512,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\com.qodercn.app.stable\\GPUCache\\index",
                  "bytes": 262512,
                  "files": 1,
                  "kind": "file"
                }
              ]
            }
          ]
        }
      ],
      "keep": [
        {
          "path": "%APPDATA%\\com.qodercn.app.stable\\main.sqlite",
          "bytes": 1457844224,
          "why": "账号与工作区状态库（>1.3GB），删了要重新登录"
        },
        {
          "path": "%APPDATA%\\com.qodercn.app.stable\\remote-control.sqlite",
          "bytes": 793399296,
          "why": "会话远端控制状态库"
        },
        {
          "path": "~\\.qoder-cn\\repos",
          "bytes": 0,
          "why": "代码仓缓存，删了下次要重新拉"
        }
      ]
    },
    {
      "id": "qoderwake",
      "name": "QoderWake",
      "status": "installed",
      "probes": [
        {
          "path": "~\\.qoderwake-cn",
          "exists": true
        }
      ],
      "reclaim": 96020079,
      "confirmBytes": 0,
      "files": 264,
      "dirs": 2,
      "groups": [
        {
          "kind": "log",
          "bytes": 96020079,
          "files": 264,
          "dirs": 2,
          "reclaim": 96020079,
          "entries": [
            {
              "path": "~\\.qoderwake-cn\\logs",
              "mode": "entries",
              "risk": "safe",
              "files": 9,
              "dirs": 0,
              "bytes": 470297,
              "confirmBytes": 0,
              "pending": false,
              "units": 9,
              "scanBytes": 470297,
              "scanFiles": 9,
              "note": "",
              "samples": [
                {
                  "path": "~\\.qoderwake-cn\\logs\\qoderwake_startup_diagnostics.log",
                  "bytes": 148409,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.qoderwake-cn\\logs\\qoderwake-restart-handoff.ps1",
                  "bytes": 118146,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.qoderwake-cn\\logs\\qoderwake_lifecycle.log",
                  "bytes": 109425,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.qoderwake-cn\\logs\\qoderwake-tray.log",
                  "bytes": 78146,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.qoderwake-cn\\logs\\qoderwake-restart-handoff.log",
                  "bytes": 8345,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.qoderwake-cn\\logs\\qoderwake.crash.err.log",
                  "bytes": 4989,
                  "files": 1,
                  "kind": "file"
                }
              ]
            },
            {
              "path": "~\\.qoderwake-cn\\data\\native-cli",
              "mode": "logs-scan",
              "risk": "safe",
              "files": 255,
              "dirs": 2,
              "bytes": 95549782,
              "confirmBytes": 0,
              "pending": false,
              "units": 2,
              "scanBytes": 95549782,
              "scanFiles": 255,
              "note": "每个版本 hash 下都有 logs/runs/*.log，逐层扫 logs 目录",
              "samples": [
                {
                  "path": "~\\.qoderwake-cn\\data\\native-cli\\b29af12a2c9f952590e642845d2cdda5d564323e8a7dbd0f5938a9f9b3647d57\\logs\\runs",
                  "bytes": 95513905,
                  "files": 170,
                  "kind": "dir"
                },
                {
                  "path": "~\\.qoderwake-cn\\data\\native-cli\\b29af12a2c9f952590e642845d2cdda5d564323e8a7dbd0f5938a9f9b3647d57\\logs\\sessions",
                  "bytes": 35877,
                  "files": 85,
                  "kind": "dir"
                }
              ]
            }
          ]
        },
        {
          "kind": "cache",
          "bytes": 0,
          "files": 0,
          "dirs": 0,
          "reclaim": 0,
          "entries": [
            {
              "path": "~\\.qoderwake-cn",
              "mode": "cache-scan",
              "risk": "safe",
              "files": 0,
              "dirs": 0,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 0,
              "scanBytes": 0,
              "scanFiles": 0,
              "note": "",
              "samples": []
            }
          ]
        }
      ],
      "keep": []
    },
    {
      "id": "trae",
      "name": "Trae",
      "status": "empty",
      "probes": [
        {
          "path": "~\\.trae",
          "exists": true
        },
        {
          "path": "%APPDATA%\\Trae",
          "exists": false
        }
      ],
      "reclaim": 0,
      "confirmBytes": 0,
      "files": 0,
      "dirs": 0,
      "groups": [],
      "keep": []
    },
    {
      "id": "traecn",
      "name": "Trae CN",
      "status": "installed",
      "probes": [
        {
          "path": "~\\.trae-cn",
          "exists": true
        },
        {
          "path": "%APPDATA%\\Trae CN",
          "exists": true
        }
      ],
      "reclaim": 5491986,
      "confirmBytes": 0,
      "files": 11,
      "dirs": 6,
      "groups": [
        {
          "kind": "log",
          "bytes": 12251542,
          "files": 126,
          "dirs": 6,
          "reclaim": 5491986,
          "entries": [
            {
              "path": "%APPDATA%\\Trae CN\\logs",
              "mode": "entries",
              "risk": "safe",
              "files": 8,
              "dirs": 4,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 4,
              "scanBytes": 2566552,
              "scanFiles": 115,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\Trae CN\\logs\\20261105T175923",
                  "bytes": 0,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\Trae CN\\logs\\20261108T093517",
                  "bytes": 0,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\Trae CN\\logs\\20261108T093851",
                  "bytes": 0,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\Trae CN\\logs\\20261108T200527",
                  "bytes": 0,
                  "files": 2,
                  "kind": "dir"
                }
              ]
            },
            {
              "path": "%APPDATA%\\Trae CN\\Crashpad",
              "mode": "entries",
              "risk": "safe",
              "files": 3,
              "dirs": 2,
              "bytes": 5491986,
              "confirmBytes": 0,
              "pending": false,
              "units": 3,
              "scanBytes": 6541955,
              "scanFiles": 6,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\Trae CN\\Crashpad\\reports",
                  "bytes": 5491872,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\Trae CN\\Crashpad\\metadata",
                  "bytes": 114,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\Trae CN\\Crashpad\\attachments",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                }
              ]
            },
            {
              "path": "%APPDATA%\\Trae CN\\monitor",
              "mode": "entries",
              "risk": "safe",
              "files": 0,
              "dirs": 0,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 0,
              "scanBytes": 3143035,
              "scanFiles": 5,
              "note": "",
              "samples": []
            }
          ]
        },
        {
          "kind": "cache",
          "bytes": 37427700,
          "files": 129,
          "dirs": 0,
          "reclaim": 0,
          "entries": [
            {
              "path": "%APPDATA%\\Trae CN",
              "mode": "cache-scan",
              "risk": "safe",
              "files": 0,
              "dirs": 0,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 0,
              "scanBytes": 37427700,
              "scanFiles": 129,
              "note": "",
              "samples": []
            }
          ]
        }
      ],
      "keep": [
        {
          "path": "%APPDATA%\\Trae CN\\ModularData\\ai-agent\\database.db",
          "bytes": 632168448,
          "why": "AI 会话状态库（603MB），删了丢历史"
        },
        {
          "path": "~\\.trae-cn\\memory",
          "bytes": 0,
          "why": "项目记忆与逐日会话小结"
        }
      ]
    },
    {
      "id": "doubao",
      "name": "Doubao",
      "status": "installed",
      "probes": [
        {
          "path": "%LOCALAPPDATA%\\Doubao\\User Data",
          "exists": true
        },
        {
          "path": "%APPDATA%\\Doubao",
          "exists": true
        }
      ],
      "reclaim": 114,
      "confirmBytes": 0,
      "files": 2,
      "dirs": 4,
      "groups": [
        {
          "kind": "log",
          "bytes": 7111731,
          "files": 43,
          "dirs": 4,
          "reclaim": 114,
          "entries": [
            {
              "path": "%LOCALAPPDATA%\\Doubao\\User Data\\sdk_storage\\log",
              "mode": "files",
              "risk": "safe",
              "files": 0,
              "dirs": 0,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 0,
              "scanBytes": 6062855,
              "scanFiles": 37,
              "note": "",
              "samples": []
            },
            {
              "path": "%LOCALAPPDATA%\\Doubao\\User Data\\Monitor",
              "mode": "entries",
              "risk": "safe",
              "files": 0,
              "dirs": 0,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 0,
              "scanBytes": 1048722,
              "scanFiles": 3,
              "note": "",
              "samples": []
            },
            {
              "path": "%LOCALAPPDATA%\\Doubao\\User Data\\Crashpad",
              "mode": "entries",
              "risk": "safe",
              "files": 2,
              "dirs": 4,
              "bytes": 114,
              "confirmBytes": 0,
              "pending": false,
              "units": 6,
              "scanBytes": 154,
              "scanFiles": 3,
              "note": "",
              "samples": [
                {
                  "path": "%LOCALAPPDATA%\\Doubao\\User Data\\Crashpad\\metadata",
                  "bytes": 114,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%LOCALAPPDATA%\\Doubao\\User Data\\Crashpad\\attachments",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                },
                {
                  "path": "%LOCALAPPDATA%\\Doubao\\User Data\\Crashpad\\reports",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                },
                {
                  "path": "%LOCALAPPDATA%\\Doubao\\User Data\\Crashpad\\saman_oneshot_clean_lock",
                  "bytes": 0,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%LOCALAPPDATA%\\Doubao\\User Data\\Crashpad\\sbox_sdk_dumps",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                },
                {
                  "path": "%LOCALAPPDATA%\\Doubao\\User Data\\Crashpad\\sdk_dumps",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                }
              ]
            }
          ]
        },
        {
          "kind": "cache",
          "bytes": 44570664,
          "files": 1042,
          "dirs": 0,
          "reclaim": 0,
          "entries": [
            {
              "path": "%LOCALAPPDATA%\\Doubao\\User Data",
              "mode": "cache-scan",
              "risk": "safe",
              "files": 0,
              "dirs": 0,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 0,
              "scanBytes": 44570664,
              "scanFiles": 1042,
              "note": "",
              "samples": []
            }
          ]
        }
      ],
      "keep": [
        {
          "path": "%LOCALAPPDATA%\\Doubao\\User Data\\Default",
          "bytes": 0,
          "why": "LevelDB 状态（000003.log 不是日志，是数据库日志）"
        },
        {
          "path": "%LOCALAPPDATA%\\Doubao\\User Data\\sandbox_runtime",
          "bytes": 0,
          "why": "沙箱运行时，删了要重装组件"
        }
      ]
    },
    {
      "id": "opencode",
      "name": "OpenCode",
      "status": "installed",
      "probes": [
        {
          "path": "%APPDATA%\\ai.opencode.desktop",
          "exists": true
        },
        {
          "path": "%LOCALAPPDATA%\\opencode",
          "exists": false
        }
      ],
      "reclaim": 25388730,
      "confirmBytes": 0,
      "files": 552,
      "dirs": 2,
      "groups": [
        {
          "kind": "cache",
          "bytes": 25126148,
          "files": 515,
          "dirs": 0,
          "reclaim": 25126148,
          "entries": [
            {
              "path": "%APPDATA%\\ai.opencode.desktop",
              "mode": "cache-scan",
              "risk": "safe",
              "files": 513,
              "dirs": 0,
              "bytes": 25126148,
              "confirmBytes": 0,
              "pending": false,
              "units": 513,
              "scanBytes": 25126148,
              "scanFiles": 515,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\Cache\\Cache_Data\\data_3",
                  "bytes": 4202496,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\GrShaderCache\\data_3",
                  "bytes": 4202496,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\Code Cache\\js\\dd8338ce9541e514_0",
                  "bytes": 1443512,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\Cache\\Cache_Data\\data_1",
                  "bytes": 1056768,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\Cache\\Cache_Data\\data_2",
                  "bytes": 1056768,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\GPUCache\\data_2",
                  "bytes": 1056768,
                  "files": 1,
                  "kind": "file"
                }
              ]
            }
          ]
        },
        {
          "kind": "log",
          "bytes": 262582,
          "files": 39,
          "dirs": 2,
          "reclaim": 262582,
          "entries": [
            {
              "path": "%APPDATA%\\ai.opencode.desktop\\logs",
              "mode": "files",
              "risk": "safe",
              "files": 37,
              "dirs": 0,
              "bytes": 262542,
              "confirmBytes": 0,
              "pending": false,
              "units": 37,
              "scanBytes": 262542,
              "scanFiles": 37,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\logs\\20261027T021506\\renderer.log",
                  "bytes": 79935,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\logs\\20261027T035039\\renderer.log",
                  "bytes": 54460,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\logs\\20261026T132841\\main.log",
                  "bytes": 33254,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\logs\\20261027T011652\\renderer.log",
                  "bytes": 25766,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\logs\\20261027T015800\\renderer.log",
                  "bytes": 16903,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\logs\\20261026T132841\\renderer.log",
                  "bytes": 16457,
                  "files": 1,
                  "kind": "file"
                }
              ]
            },
            {
              "path": "%APPDATA%\\ai.opencode.desktop\\Crashpad",
              "mode": "entries",
              "risk": "safe",
              "files": 2,
              "dirs": 2,
              "bytes": 40,
              "confirmBytes": 0,
              "pending": false,
              "units": 4,
              "scanBytes": 40,
              "scanFiles": 2,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\Crashpad\\settings.dat",
                  "bytes": 40,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\Crashpad\\attachments",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\Crashpad\\metadata",
                  "bytes": 0,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\ai.opencode.desktop\\Crashpad\\reports",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                }
              ]
            }
          ]
        }
      ],
      "keep": []
    },
    {
      "id": "codex",
      "name": "Codex",
      "status": "empty",
      "probes": [
        {
          "path": "~\\.codex",
          "exists": false
        },
        {
          "path": "~\\Documents\\Codex",
          "exists": true
        }
      ],
      "reclaim": 0,
      "confirmBytes": 0,
      "files": 0,
      "dirs": 0,
      "groups": [],
      "keep": []
    },
    {
      "id": "claude",
      "name": "Claude",
      "status": "empty",
      "probes": [
        {
          "path": "~\\.claude",
          "exists": true
        }
      ],
      "reclaim": 0,
      "confirmBytes": 0,
      "files": 0,
      "dirs": 0,
      "groups": [],
      "keep": [
        {
          "path": "~\\.claude\\projects",
          "bytes": 0,
          "why": "会话记录（jsonl 对话），删了没法 --resume"
        },
        {
          "path": "~\\.claude\\skills",
          "bytes": 0,
          "why": "技能文件"
        }
      ]
    },
    {
      "id": "qianwen",
      "name": "千问",
      "status": "installed",
      "probes": [
        {
          "path": "%APPDATA%\\tongyi",
          "exists": true
        },
        {
          "path": "%APPDATA%\\Qianwen",
          "exists": true
        }
      ],
      "reclaim": 1721,
      "confirmBytes": 0,
      "files": 7,
      "dirs": 3,
      "groups": [
        {
          "kind": "cache",
          "bytes": 1680,
          "files": 4,
          "dirs": 0,
          "reclaim": 1680,
          "entries": [
            {
              "path": "%APPDATA%\\tongyi",
              "mode": "cache-scan",
              "risk": "safe",
              "files": 4,
              "dirs": 0,
              "bytes": 1680,
              "confirmBytes": 0,
              "pending": false,
              "units": 4,
              "scanBytes": 1680,
              "scanFiles": 4,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\tongyi\\Code Cache\\js\\index-dir\\the-real-index",
                  "bytes": 1584,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\tongyi\\Code Cache\\wasm\\index-dir\\the-real-index",
                  "bytes": 48,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\tongyi\\Code Cache\\wasm\\index",
                  "bytes": 24,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\tongyi\\Code Cache\\js\\index",
                  "bytes": 24,
                  "files": 1,
                  "kind": "file"
                }
              ]
            }
          ]
        },
        {
          "kind": "log",
          "bytes": 41,
          "files": 3,
          "dirs": 3,
          "reclaim": 41,
          "entries": [
            {
              "path": "%APPDATA%\\tongyi\\logs",
              "mode": "entries",
              "risk": "safe",
              "files": 0,
              "dirs": 0,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 0,
              "scanBytes": 0,
              "scanFiles": 0,
              "note": "",
              "samples": []
            },
            {
              "path": "%APPDATA%\\tongyi\\ulog",
              "mode": "entries",
              "risk": "safe",
              "files": 0,
              "dirs": 0,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 0,
              "scanBytes": 0,
              "scanFiles": 0,
              "note": "",
              "samples": []
            },
            {
              "path": "%APPDATA%\\tongyi\\crashDumps",
              "mode": "entries",
              "risk": "safe",
              "files": 3,
              "dirs": 3,
              "bytes": 41,
              "confirmBytes": 0,
              "pending": false,
              "units": 5,
              "scanBytes": 41,
              "scanFiles": 3,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\tongyi\\crashDumps\\settings.dat",
                  "bytes": 40,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\tongyi\\crashDumps\\wpk",
                  "bytes": 1,
                  "files": 1,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\tongyi\\crashDumps\\attachments",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\tongyi\\crashDumps\\metadata",
                  "bytes": 0,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\tongyi\\crashDumps\\reports",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                }
              ]
            }
          ]
        }
      ],
      "keep": []
    },
    {
      "id": "zcode",
      "name": "ZCode",
      "status": "installed",
      "probes": [
        {
          "path": "~\\.zcode",
          "exists": true
        },
        {
          "path": "%APPDATA%\\ZCode",
          "exists": true
        }
      ],
      "reclaim": 93434292,
      "confirmBytes": 0,
      "files": 982,
      "dirs": 0,
      "groups": [
        {
          "kind": "cache",
          "bytes": 91952023,
          "files": 977,
          "dirs": 0,
          "reclaim": 91952023,
          "entries": [
            {
              "path": "~\\.zcode\\cli\\plugins\\cache",
              "mode": "cache",
              "risk": "safe",
              "files": 968,
              "dirs": 0,
              "bytes": 91908294,
              "confirmBytes": 0,
              "pending": false,
              "units": 968,
              "scanBytes": 91908294,
              "scanFiles": 968,
              "note": "",
              "samples": [
                {
                  "path": "~\\.zcode\\cli\\plugins\\cache\\zcode-plugins-official\\computer-use\\0.6.5\\node_modules\\@img\\sharp-win32-x64\\lib\\libvips-42.dll",
                  "bytes": 19125144,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.zcode\\cli\\plugins\\cache\\zcode-plugins-official\\computer-use\\0.6.4\\node_modules\\@img\\sharp-win32-x64\\lib\\libvips-42.dll",
                  "bytes": 19125144,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.zcode\\cli\\plugins\\cache\\zcode-plugins-official\\node-repl-host\\0.6.1\\dist\\mcp\\server.js",
                  "bytes": 5618452,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.zcode\\cli\\plugins\\cache\\zcode-plugins-official\\pdf\\0.2.2\\dist\\server.mjs",
                  "bytes": 5108536,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.zcode\\cli\\plugins\\cache\\zcode-plugins-official\\spreadsheets\\0.2.1\\dist\\ui\\sheets.wasm",
                  "bytes": 4345449,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.zcode\\cli\\plugins\\cache\\zcode-plugins-official\\spreadsheets\\0.2.1\\dist\\ui\\bundle-0.txt",
                  "bytes": 3132371,
                  "files": 1,
                  "kind": "file"
                }
              ]
            },
            {
              "path": "~\\.zcode\\v2\\cache",
              "mode": "cache",
              "risk": "safe",
              "files": 7,
              "dirs": 0,
              "bytes": 43657,
              "confirmBytes": 0,
              "pending": false,
              "units": 7,
              "scanBytes": 43657,
              "scanFiles": 7,
              "note": "",
              "samples": [
                {
                  "path": "~\\.zcode\\v2\\cache\\content-bundles\\295465de-797d-413c-935d-1c2c133d0307\\d5f34e2cf6d7289294f1138bd0dfe6eb791518588885ecb6dfa0d34e9dd6c8e1\\index.html",
                  "bytes": 29990,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.zcode\\v2\\cache\\content-bundles\\295465de-797d-413c-935d-1c2c133d0307\\570aac77453f535288183e70a9c0478ad0cafec8db1c75433b5e741271fb5f35\\banner.js",
                  "bytes": 9440,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.zcode\\v2\\cache\\content-bundles\\295465de-797d-413c-935d-1c2c133d0307\\570aac77453f535288183e70a9c0478ad0cafec8db1c75433b5e741271fb5f35\\quota.js",
                  "bytes": 2058,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.zcode\\v2\\cache\\content-bundles\\295465de-797d-413c-935d-1c2c133d0307\\d5f34e2cf6d7289294f1138bd0dfe6eb791518588885ecb6dfa0d34e9dd6c8e1\\quota.js",
                  "bytes": 1260,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.zcode\\v2\\cache\\content-bundles\\295465de-797d-413c-935d-1c2c133d0307\\570aac77453f535288183e70a9c0478ad0cafec8db1c75433b5e741271fb5f35\\index.html",
                  "bytes": 351,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.zcode\\v2\\cache\\content-bundles\\295465de-797d-413c-935d-1c2c133d0307\\570aac77453f535288183e70a9c0478ad0cafec8db1c75433b5e741271fb5f35\\.bundle.json",
                  "bytes": 329,
                  "files": 1,
                  "kind": "file"
                }
              ]
            },
            {
              "path": "%APPDATA%\\ZCode\\session",
              "mode": "cache-scan",
              "risk": "safe",
              "files": 2,
              "dirs": 0,
              "bytes": 72,
              "confirmBytes": 0,
              "pending": false,
              "units": 2,
              "scanBytes": 72,
              "scanFiles": 2,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\ZCode\\session\\Shared Dictionary\\cache\\index-dir\\the-real-index",
                  "bytes": 48,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\ZCode\\session\\Shared Dictionary\\cache\\index",
                  "bytes": 24,
                  "files": 1,
                  "kind": "file"
                }
              ]
            }
          ]
        },
        {
          "kind": "log",
          "bytes": 1482269,
          "files": 5,
          "dirs": 0,
          "reclaim": 1482269,
          "entries": [
            {
              "path": "~\\.zcode\\cli\\log",
              "mode": "files",
              "risk": "safe",
              "files": 5,
              "dirs": 0,
              "bytes": 1482269,
              "confirmBytes": 0,
              "pending": false,
              "units": 5,
              "scanBytes": 1482269,
              "scanFiles": 5,
              "note": "",
              "samples": [
                {
                  "path": "~\\.zcode\\cli\\log\\zcode-2026-10-27.jsonl",
                  "bytes": 459737,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.zcode\\cli\\log\\zcode-2026-10-28.jsonl",
                  "bytes": 339641,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.zcode\\cli\\log\\zcode-2026-10-29.jsonl",
                  "bytes": 336798,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.zcode\\cli\\log\\zcode-2026-10-30.jsonl",
                  "bytes": 332426,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "~\\.zcode\\cli\\log\\zcode-2026-10-31.jsonl",
                  "bytes": 13667,
                  "files": 1,
                  "kind": "file"
                }
              ]
            },
            {
              "path": "~\\.zcode\\v2\\logs",
              "mode": "entries",
              "risk": "safe",
              "files": 0,
              "dirs": 0,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 0,
              "scanBytes": 0,
              "scanFiles": 0,
              "note": "",
              "samples": []
            }
          ]
        }
      ],
      "keep": [
        {
          "path": "~\\.zcode\\cli\\plugins",
          "bytes": 0,
          "why": "已安装插件本体，只清其中的 cache 目录"
        }
      ]
    },
    {
      "id": "pi",
      "name": "PI",
      "status": "empty",
      "probes": [
        {
          "path": "~\\.pi",
          "exists": true
        }
      ],
      "reclaim": 0,
      "confirmBytes": 0,
      "files": 0,
      "dirs": 0,
      "groups": [],
      "keep": []
    },
    {
      "id": "codebuddy",
      "name": "CodeBuddy",
      "status": "installed",
      "probes": [
        {
          "path": "~\\.codebuddy",
          "exists": true
        },
        {
          "path": "~\\.codebuddycn",
          "exists": true
        },
        {
          "path": "%APPDATA%\\CodeBuddy CN",
          "exists": true
        }
      ],
      "reclaim": 40338049,
      "confirmBytes": 0,
      "files": 4,
      "dirs": 10,
      "groups": [
        {
          "kind": "log",
          "bytes": 41724060,
          "files": 105,
          "dirs": 10,
          "reclaim": 40338049,
          "entries": [
            {
              "path": "%APPDATA%\\CodeBuddy CN\\CrashReport\\reports",
              "mode": "files",
              "risk": "safe",
              "files": 3,
              "dirs": 0,
              "bytes": 40334736,
              "confirmBytes": 0,
              "pending": false,
              "units": 3,
              "scanBytes": 40334736,
              "scanFiles": 3,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\CodeBuddy CN\\CrashReport\\reports\\3ccbee2f-9c7a-4913-a3b7-594acf3a866a.dmp",
                  "bytes": 38750896,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\CodeBuddy CN\\CrashReport\\reports\\8e8caa35-ff05-49c1-801f-8e217e85e62f.dmp",
                  "bytes": 960816,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%APPDATA%\\CodeBuddy CN\\CrashReport\\reports\\1c6123eb-176c-40be-9a39-1a6692226473.dmp",
                  "bytes": 623024,
                  "files": 1,
                  "kind": "file"
                }
              ]
            },
            {
              "path": "%APPDATA%\\CodeBuddy CN\\logs",
              "mode": "entries",
              "risk": "safe",
              "files": 1,
              "dirs": 10,
              "bytes": 3313,
              "confirmBytes": 0,
              "pending": false,
              "units": 10,
              "scanBytes": 3313,
              "scanFiles": 1,
              "note": "",
              "samples": [
                {
                  "path": "%APPDATA%\\CodeBuddy CN\\logs\\20260813T111436",
                  "bytes": 3313,
                  "files": 1,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\CodeBuddy CN\\logs\\20260811T220424",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\CodeBuddy CN\\logs\\20260812T131214",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\CodeBuddy CN\\logs\\20260813T151130",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\CodeBuddy CN\\logs\\20260814T115055",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                },
                {
                  "path": "%APPDATA%\\CodeBuddy CN\\logs\\20260815T213120",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                }
              ]
            },
            {
              "path": "~\\.codebuddy\\logs",
              "mode": "entries",
              "risk": "safe",
              "files": 0,
              "dirs": 0,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 0,
              "scanBytes": 1386011,
              "scanFiles": 101,
              "note": "",
              "samples": []
            }
          ]
        }
      ],
      "keep": []
    },
    {
      "id": "ima",
      "name": "ima.copilot",
      "status": "installed",
      "probes": [
        {
          "path": "%LOCALAPPDATA%\\ima.copilot",
          "exists": true
        }
      ],
      "reclaim": 63656127,
      "confirmBytes": 0,
      "files": 59,
      "dirs": 3,
      "groups": [
        {
          "kind": "cache",
          "bytes": 60729562,
          "files": 30,
          "dirs": 0,
          "reclaim": 60729562,
          "entries": [
            {
              "path": "%LOCALAPPDATA%\\ima.copilot\\User Data",
              "mode": "cache-scan",
              "risk": "safe",
              "files": 30,
              "dirs": 0,
              "bytes": 60729562,
              "confirmBytes": 0,
              "pending": false,
              "units": 30,
              "scanBytes": 60729562,
              "scanFiles": 30,
              "note": "",
              "samples": [
                {
                  "path": "%LOCALAPPDATA%\\ima.copilot\\User Data\\component_crx_cache\\e49893b98c83dc690e096b143f7a84ad0e3a5a140c7503238e9f439584176afb",
                  "bytes": 23369177,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%LOCALAPPDATA%\\ima.copilot\\User Data\\component_crx_cache\\7b81444b063f81e77c527c5589e86836cc2f7328deb2772300ccc7dc9e2510c3",
                  "bytes": 22692383,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%LOCALAPPDATA%\\ima.copilot\\User Data\\extensions_crx_cache\\39ecf9732245481b670f9b47bf13d62c819978daaacd8109463eed359deef3b8",
                  "bytes": 6823014,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%LOCALAPPDATA%\\ima.copilot\\User Data\\component_crx_cache\\4448b37acb13eb51a842a8ebc85ea826729571c7293f2213d855d3a76cb9a4f8",
                  "bytes": 2650095,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%LOCALAPPDATA%\\ima.copilot\\User Data\\component_crx_cache\\b061cc3e71ec55b90783a92c929c9cabd7aa5627b2c4fee45dc9fad2d9085112",
                  "bytes": 1461819,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%LOCALAPPDATA%\\ima.copilot\\User Data\\component_crx_cache\\c52c62a7c50daf7d3f73ec16977cd4b0ea401710807d5dbe3850941dd1b73a70",
                  "bytes": 1114805,
                  "files": 1,
                  "kind": "file"
                }
              ]
            }
          ]
        },
        {
          "kind": "log",
          "bytes": 2926605,
          "files": 30,
          "dirs": 3,
          "reclaim": 2926565,
          "entries": [
            {
              "path": "%LOCALAPPDATA%\\ima.copilot\\User Data\\bugly\\logs",
              "mode": "entries",
              "risk": "safe",
              "files": 28,
              "dirs": 1,
              "bytes": 2926565,
              "confirmBytes": 0,
              "pending": false,
              "units": 1,
              "scanBytes": 2926565,
              "scanFiles": 28,
              "note": "",
              "samples": []
            },
            {
              "path": "%LOCALAPPDATA%\\ima.copilot\\User Data\\Crashpad",
              "mode": "entries",
              "risk": "safe",
              "files": 1,
              "dirs": 2,
              "bytes": 0,
              "confirmBytes": 0,
              "pending": false,
              "units": 3,
              "scanBytes": 40,
              "scanFiles": 2,
              "note": "",
              "samples": [
                {
                  "path": "%LOCALAPPDATA%\\ima.copilot\\User Data\\Crashpad\\attachments",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                },
                {
                  "path": "%LOCALAPPDATA%\\ima.copilot\\User Data\\Crashpad\\metadata",
                  "bytes": 0,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%LOCALAPPDATA%\\ima.copilot\\User Data\\Crashpad\\reports",
                  "bytes": 0,
                  "files": 0,
                  "kind": "dir"
                }
              ]
            }
          ]
        }
      ],
      "keep": []
    },
    {
      "id": "workbuddyext",
      "name": "WorkBuddy 扩展",
      "status": "installed",
      "probes": [
        {
          "path": "%LOCALAPPDATA%\\WorkBuddyExtension",
          "exists": true
        }
      ],
      "reclaim": 144079865,
      "confirmBytes": 0,
      "files": 35,
      "dirs": 0,
      "groups": [
        {
          "kind": "log",
          "bytes": 144079865,
          "files": 35,
          "dirs": 0,
          "reclaim": 144079865,
          "entries": [
            {
              "path": "%LOCALAPPDATA%\\WorkBuddyExtension\\Logs",
              "mode": "files",
              "risk": "safe",
              "files": 35,
              "dirs": 0,
              "bytes": 144079865,
              "confirmBytes": 0,
              "pending": false,
              "units": 35,
              "scanBytes": 144079865,
              "scanFiles": 35,
              "note": "",
              "samples": [
                {
                  "path": "%LOCALAPPDATA%\\WorkBuddyExtension\\Logs\\VSCode\\2026-07-13\\20260709110852__5a662b122019a7dc1b70d05e0ee074e4.log",
                  "bytes": 19232439,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%LOCALAPPDATA%\\WorkBuddyExtension\\Logs\\VSCode\\2026-07-16\\20260715170924__2f043f5f2e4adf325d562f739b758f73.log",
                  "bytes": 14510377,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%LOCALAPPDATA%\\WorkBuddyExtension\\Logs\\VSCode\\2026-07-15\\20260715170923__7a42975083952ff7ffc4604fb25f365c.log",
                  "bytes": 12703849,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%LOCALAPPDATA%\\WorkBuddyExtension\\Logs\\VSCode\\2026-07-15\\unknown-workspace__0943646edce6afd40ba580bf0ccd807a.log",
                  "bytes": 11766034,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%LOCALAPPDATA%\\WorkBuddyExtension\\Logs\\VSCode\\2026-07-16\\unknown-workspace__0943646edce6afd40ba580bf0ccd807a.log",
                  "bytes": 11127996,
                  "files": 1,
                  "kind": "file"
                },
                {
                  "path": "%LOCALAPPDATA%\\WorkBuddyExtension\\Logs\\VSCode\\2026-07-09\\unknown-workspace__0943646edce6afd40ba580bf0ccd807a.log",
                  "bytes": 7401439,
                  "files": 1,
                  "kind": "file"
                }
              ]
            }
          ]
        }
      ],
      "keep": []
    },
    {
      "id": "coze",
      "name": "Coze",
      "status": "installed",
      "probes": [
        {
          "path": "%APPDATA%\\Coze",
          "exists": true
        }
      ],
      "reclaim": 1048576,
      "confirmBytes": 0,
      "files": 1,
      "dirs": 1,
      "groups": [
        {
          "kind": "log",
          "bytes": 1048576,
          "files": 1,
          "dirs": 1,
          "reclaim": 1048576,
          "entries": [
            {
              "path": "%APPDATA%\\Coze\\monitor",
              "mode": "entries",
              "risk": "safe",
              "files": 1,
              "dirs": 1,
              "bytes": 1048576,
              "confirmBytes": 0,
              "pending": false,
              "units": 1,
              "scanBytes": 1048576,
              "scanFiles": 1,
              "note": "",
              "samples": []
            }
          ]
        }
      ],
      "keep": []
    },
    {
      "id": "baidudazi",
      "name": "百度搭子",
      "status": "missing",
      "probes": [
        {
          "path": "%LOCALAPPDATA%\\BaiduDazi",
          "exists": false
        },
        {
          "path": "%APPDATA%\\BaiduDazi",
          "exists": false
        },
        {
          "path": "~\\Documents\\BaiduDazi",
          "exists": false
        }
      ],
      "reclaim": 0,
      "confirmBytes": 0,
      "files": 0,
      "dirs": 0,
      "groups": [],
      "keep": []
    },
    {
      "id": "temp",
      "name": "系统临时",
      "status": "installed",
      "probes": [
        {
          "path": "C:\\Users\\ADMINI~1\\AppData\\Local\\Temp",
          "exists": true
        }
      ],
      "reclaim": 1735952003,
      "confirmBytes": 0,
      "files": 312,
      "dirs": 34,
      "groups": [
        {
          "kind": "temp",
          "bytes": 2944086748,
          "files": 30806,
          "dirs": 34,
          "reclaim": 1735952003,
          "entries": [
            {
              "path": "C:\\Users\\ADMINI~1\\AppData\\Local\\Temp",
              "mode": "temp",
              "risk": "safe",
              "files": 312,
              "dirs": 34,
              "bytes": 1735952003,
              "confirmBytes": 0,
              "pending": false,
              "units": 34,
              "scanBytes": 2944086748,
              "scanFiles": 30806,
              "note": "只删白名单模式命中的子项",
              "samples": [
                {
                  "path": "C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\dsh-ops-niu-exec-YvpynW",
                  "bytes": 809123137,
                  "files": 265,
                  "kind": "dir"
                },
                {
                  "path": "C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\D88CBFEC-6F02-436D-8341-2E717E8F9086",
                  "bytes": 473956352,
                  "files": 1,
                  "kind": "dir"
                },
                {
                  "path": "C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\dsh-ops-niu-exec-j7DEGY",
                  "bytes": 14894080,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\dsh-ops-niu-exec-V9lTKX",
                  "bytes": 14894080,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\dsh-ops-niu-exec-wZuVfp",
                  "bytes": 14894080,
                  "files": 2,
                  "kind": "dir"
                },
                {
                  "path": "C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\dsh-ops-niu-exec-XOalHo",
                  "bytes": 14894080,
                  "files": 2,
                  "kind": "dir"
                }
              ]
            }
          ]
        }
      ],
      "keep": []
    }
  ],
  "failed": [],
  "logPath": null
} as unknown;
