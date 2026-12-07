# プロジェクトモデル固定サイクル（2026-12-07）

## きっかけ
各社の LLM が麻雀 BOT を作る企画で、opencode のプロジェクトごとに GLM / Kimi / DeepSeek などを
固定したい。従来のモデル設定は「人 × AI × plan/exec」だけで、opencode は 1 つしか持てなかった。

## 仕様
| コマンド | 範囲 | 保存先 |
|---|---|---|
| `l <番号\|モデル>` | プロジェクト（今のスレッドの固定は外す） | `Project.aiModel` |
| `l! <番号\|モデル>` | このスレッドだけ | `Session.aiModel` |
| `l off` / `l! off` | 解除 | null |
| `l me:…` | 個人設定（従来の `l`） | UserSettings |
| `l` / `l!` | 一覧と実効モデル | — |

- 優先順位: スレッド → プロジェクト → 個人設定 → 組織既定 → CLI 標準。plan/exec 共通。
- 固定値は、それを決めた AI で実際に動くターンにだけ使う（`a!`・無断差し替え対策）。
- 組織がモデルをロックしている人には固定が効かず、設定もできない。
- `a` / `a!` / WebUI の「AI」列で AI が実際に変わると、対応する固定を外す。
- 旧書式 `l plan:…` / `l exec:…` / `l <tool>:…` は当面個人設定のまま（案内を表示）。
  裸の `l sonnet` はプロジェクトの固定に意味が変わった。
- モデルを決めるのは `sendPromptToAgent` / `execConversation` の 2 か所だけなので、
  チャット・ask・teamexec・MCP の全経路に効く。Agent の変更なし。

## 変更
- DB 0043: `Project.aiModel` / `Session.aiModel`
- `services/project-model-rules.ts` 新設、`command-parser.ts` / `command-handler.ts` / `agent-manager.ts`
- `PUT /api/projects/:id/ai-model`、Agent Settings の「モデル」列
- キルスイッチ `DEVRELAY_PROJECT_MODEL`（既定 1）
- 併せて修正: Discord/Telegram の `l` がチャット側の ID で個人設定を読み書きしていた（DB の User.id に解決）
