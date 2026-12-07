# 再起動案内の cwd 事故根治サイクル（2026-12-07）

## 背景・きっかけ

ユーザーがチャットのスクリーンショット（`devrelay@x220-158-18-103:~$` で
`pnpm --filter @devrelay/server restart:when-idle` を実行したログ）を提示し、「これってうまく
動いている？」と質問。出力は

```
testflight/pixql  |  WARN  The field "pnpm.onlyBuiltDependencies" was found...
No projects matched the filters in "/home/devrelay"
```

の2行のみで、**再起動コマンドは実行されず、しかも exit 0 で正常終了したように見えた**。

### 真因

- ユーザーはホームディレクトリ（`/home/devrelay`）で実行していた。
- `/home/devrelay` には `package.json` は無いが、配下の `testflight/*` に pnpm workspace の
  痕跡（`pnpm.onlyBuiltDependencies` 付き `package.json`）があるため、pnpm はそこを workspace
  ルートとみなして配下を走査する。
- `@devrelay/server` はそこに存在しないため `--filter` が1件もマッチしない。
- pnpm は既定で `failIfNoMatch: false` のため、**マッチ0件はエラーではなく警告止まりで
  exit 0 になる**（`/pnpm/pnpm.io` の公式ドキュメントで確認。`--fail-if-no-match` フラグ自体は
  存在するが、根本対策にはならない——後述）。
- 案内文の出どころは `CLAUDE.md:29-34`（毎プロンプトに全文載る一次ソース）で、`cd` を伴わない
  裸の `pnpm --filter @devrelay/server restart:when-idle` をそのまま案内していた。

## 変更内容

### 1. ルートに専用スクリプトを新設（`--filter` 経由を廃止）

`/opt/devrelay/package.json` に3本追加:

```json
"restart:server": "node apps/server/dist/scripts/restart-when-idle.js",
"restart:server:status": "node apps/server/dist/scripts/restart-when-idle.js --status",
"restart:server:force": "node apps/server/dist/scripts/restart-when-idle.js --force"
```

- `--filter` のマッチ失敗という失敗モード自体を構造的に無くした。`package.json` が無い場所で
  `pnpm restart:server` を打つと pnpm 自身が `ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND` で
  **非ゼロ終了する**（実機確認済み、下記）。
- `--status`/`--force` を別スクリプトに分けたのは、`pnpm run restart:server --force` のように
  引数で渡すと `--force` が pnpm 自身の既知フラグと衝突する恐れがあるため。
- `apps/server/package.json` の既存 `restart:when-idle` スクリプト（`pnpm --filter
  @devrelay/server restart:when-idle`、リポジトリルートから実行する分には引き続き動く）は
  後方互換のため無改造。

### 2. CLI を cwd 非依存にする

`apps/server/src/scripts/restart-when-idle.ts`: `import 'dotenv/config'`（cwd の `.env` を
暗黙に読む）から、`__dirname`（`import.meta.url`）基準で `apps/server/.env` を明示指定する形に
変更。

```ts
const SERVER_ENV_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.env');
loadDotenv({ path: SERVER_ENV_PATH });
```

ルートから `pnpm restart:server` で起動する設計に変えたため、cwd がリポジトリルートになり
`apps/server/.env` を暗黙には読めなくなることへの対応（会社の Windows 機等、ルートに `.env` を
置いていない環境で `DEVRELAY_SERVICE_RESTART_CMD` が無視され既定の `pm2 restart` に
フォールバックしてしまう事故を防ぐ）。`INFLIGHT_STATE_PATH` は元々 `__dirname` 基準だったため
変更不要。

### 3. 案内文の出どころを修正

- `CLAUDE.md`: ビルド&デプロイ節を `cd /opt/devrelay && pnpm restart:server` 形式に変更。
  「DevRelay 自身の開発時の注意」に「再起動案内は必ず `cd <path> && ` から始める」ルールを追加。
  `DEVRELAY_INFLIGHT_STATE_FILE` の説明文中の旧コマンド形も更新。
- `rules/project.md`: AI が出す案内例のテンプレを `pm2 restart devrelay-server devrelay-agent`
  （Agent を pm2 に登録しない方針と矛盾していた旧案内）から `cd /opt/devrelay && pnpm
  restart:server` に変更。
- `doc/onprem-windows-setup-guide.md`: `cd C:\devrelay\apps\server` + `node dist\scripts\...`
  の直叩き形から `cd C:\devrelay` + `pnpm restart:server` を第一候補に変更（旧形式は cwd 非依存
  になったため引き続き動くことを注記）。チェックリストの文言も更新。
- `README.md` / `README_JA.md`: PM2 チートシートに `pnpm restart:server` の案内を追加し、
  `pm2 restart devrelay-server devrelay-agent` を削除。

### 4. 機械的ガード

新規 `apps/server/tests/restart-guidance.test.mjs`:
- ルート `package.json` の3スクリプトが `apps/server/dist/scripts/restart-when-idle.js` を
  直接指し、`--filter` を経由していないこと
- `CLAUDE.md` の案内行が `cd /opt/devrelay && pnpm restart:server` であり、`cd` 無しの旧案内が
  復活していないこと
- `rules/project.md` の案内例（コードフェンス内）に `devrelay-agent` が含まれないこと
- `restart-when-idle.ts` が `import 'dotenv/config'` を実コードとして使っていないこと

## やらないことにした対策（理由）

- **`pnpm-workspace.yaml` への `failIfNoMatch: true`**: pnpm は「実行した場所の workspace 設定」
  しか読まないため、`/home/devrelay`（別 workspace）で打った今回のケースには効かない。さらに
  `pnpm-workspace.yaml` から `failIfNoMatch` を読む対応は pnpm 12.10.0 以降の機能で、本機の
  pnpm は 10.30.0（インストール済みバンドルで確認）のため無視される可能性が高い。
- 他スクリプト（`db-status.ts`・`portal-news.ts` 等）の dotenv 読み込み方式の一括変更は、今回の
  事故とは無関係で影響範囲が広がるため対象外。

## 検証結果

- `pnpm build`（モノレポ全体）→ green
- `cd apps/server && node --test tests/` → 2641 tests pass / 0 fail（新規9件含む）
- `cd apps/web && pnpm test` → 1296 tests pass / 0 fail
- `cd packages/shared && node --test tests/` → 230 tests pass / 0 fail
- 実機確認:
  - `cd /home/devrelay && pnpm restart:server:status` → `ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND`
    で **exit code 1**（旧形式は exit 0 で素通りしていた。これが今回の核心的な修正）
  - `cd /opt/devrelay && pnpm restart:server:status` → 正常に状況表示、exit code 0
  - `/tmp` という無関係な cwd から絶対パスで直接 `node .../restart-when-idle.js --status` を
    実行し、`apps/server/.env` の値（`DATABASE_URL`・`DISCORD_BOT_TOKEN`）が正しく読めることを
    `process.env` 直接確認で検証（cwd 非依存の実証）
  - 旧形式 `cd /opt/devrelay && pnpm --filter @devrelay/server restart:when-idle -- --status`
    も引き続き動作することを確認（後方互換）

DB 変更なし。Agent 側の変更なし（`u` 不要）。

## 変更ファイル一覧

- `package.json`（変更、ルート）
- `apps/server/src/scripts/restart-when-idle.ts`（変更）
- `apps/server/tests/restart-guidance.test.mjs`（新規）
- `CLAUDE.md`（変更）
- `rules/project.md`（変更）
- `README.md` / `README_JA.md`（変更）
- `doc/onprem-windows-setup-guide.md`（変更）

未コミット（ユーザーの指示があれば commit + push する。他に未コミットの作業が複数サイクル分
ステージされているため、別コミットに分ける）。
