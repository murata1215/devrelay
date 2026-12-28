# 会社リポジトリ（TISA）への取り込み注意

本家（`git@github.com:murata1215/devrelay.git`）の変更を会社リポジトリへ取り込む人（人間・AI どちらも）が
読む文書。取り込み単位ごとに節を作り、**新しい順に上へ積む**運用にする。

DB 変更の一般的な手順（`git merge` → `SCHEMA.sha256` の衝突解決 → `pnpm build` → テスト →
`db:status` → psql 適用 → 再起動）は `doc/db-changes-tisa.md` を参照（ここでは重複させない）。
DB 変更台帳そのものの規約は `doc/db-changes.md`。

## 毎回の共通チェックリスト

取り込み単位に関わらず毎回効くもの。

1. 取り込み元のコミット範囲を記録する（`git log origin/main` で確認したハッシュ）
2. 衝突しやすいファイルと解決方針（原則「両方の変更を残す」）:
   - `apps/server/db/changes/SCHEMA.sha256`（1列目はマージ後の実測値 `sha256sum apps/server/prisma/schema.prisma | cut -c1-16`、2列目は本家 `INDEX.tsv` の最大番号のファイル名のまま）
   - `apps/server/db/changes/INDEX.tsv`（本家行・TISA 行の両方を残す。append-only）
   - `apps/server/prisma/schema.prisma`
   - `CLAUDE.md`（環境変数表・詳細ドキュメントリンクが両系列で増えていく）
   - `doc/changelog.md`・`doc/devlog/INDEX.md`（新しい順に積む運用。本家・TISA 双方のエントリを残す）
   - `apps/web/tsconfig.test.json`（新規 `src/lib/*.ts` の `include` 追加で競合しやすい）
   - `apps/web/src/i18n/messages.ts`（キー追加が同じ箇所に集中しやすい）
3. `apps/web/src/pages/ChatPage.tsx` の行数ピン（`apps/web/tests/knowledge-source-guards.test.mjs` の
   `countLines('src/pages/ChatPage.tsx')`）は会社側の実測値に合わせて更新する。`countLines` は
   `content.split('\n').length` なので **`wc -l` の値 + 1**。過去に更新漏れ事故あり（commit `e917b46`）
4. `pnpm build` → 各ワークスペースで `node --test tests/`。`agents/macos` を並列実行すると
   Node test runner の既知 flaky（`Unable to deserialize cloned data due to invalid or unsupported version.`）
   が出ることがある。失敗したファイルは単体実行（`node --test tests/<file>.test.mjs`）で再確認し、
   単体で通れば無関係と判断してよい
5. `pnpm --filter @devrelay/server db:status` で未適用の DB 変更を確認し、表示された順
   （本家 → TISA）で psql 適用（アプリと同じロール、`postgres` 等の superuser では流さない）。
   適用後は `information_schema.columns` で列の存在を検証する
6. サーバー再起動（`DEVRELAY_SERVICE_RESTART_CMD` に従う。会社サーバーは NSSM）
7. `agents/*` に変更があれば、各 Agent マシンでチャットの `u`（実行中の会話があれば保留されるので
   急ぐ場合は `u force`）
8. 新しいキルスイッチの既定値を確認する（既定 ON で新しく動き出す機能があるか）

---

## ブラウザ保存名を公開パスごとに分離（2026-12-28）

- **DB 変更なし・Agent `u` 不要・サーバー再起動不要**。Web の再ビルド（`DEVRELAY_WEB_BASE` 指定）と配置のみ
- **挙動の変化**: サブパス配信の利用者は、更新後に**一度だけ再ログイン**が必要。ルート配信は変化なし
- 旧 `token` などの保存値は引き継がず、削除もしない
- ピン止めタブ・タブ名・チャット表示設定はサーバー保存分から戻る。通知バナーの「あとで」と
  ポータルの既読はやり直しになる
- 会社側独自の保存値でアカウントに紐づくものは `lib/base.ts` の `storageKey()` を通す
- **戻し方**: スイッチは無い。`git revert` して Web を再ビルド

## Bash コマンド判定の厳格化（2026-12-27）

- **取り込み後は全機体で `u` を推奨**（linux・macos・Windows の CLI 版。Electron 版は不要）
- **DB 変更なし**。サーバーは再起動が必要
- **挙動の変化**: プランモードで拒否されるコマンドが増える。解釈できない入力、表示に関わらない
  環境変数の前置き、ファイルの保存・送信を伴う引数などは拒否される。`/dev/null` への出力は通る。
  「常に許可」は、全コマンドが許可ルールに一致しない場合は人に確認する
- **共用調査**: `u` 前の機体は Bash を使えず Read/Grep/Glob のみになる
  （capability `cross-ask-shared-investigation-strict`）
- **戻し方**: スイッチは無い。`git revert` して `u`

## MCP からのタスク登録（2026-12-28）

- **DB 適用が必要**: `0047_scheduled_task_review.sql`（0046 の後。**サーバー再起動より先**。未適用だとタスク機能だけ止まる）
- **挙動の変化**: MCP ツールが 3 つ増える（`DEVRELAY_TASKS=1` のときだけ）。タスク API は OAuth で発行したトークンを 403 にする
- **発行済みの OAuth トークン**: 接頭辞が無いためログイン用と区別できず、最後の利用から最長 30 日は通る
- **Agent**: `u` 不要
- **戻し方**: `DEVRELAY_MCP_TASKS=0`（MCP ツールのみ。OAuth の拒否は戻らない）

## タスク（定期実行）段階1（2026-12-27、2026-12-28 に作り替え）

- **DB 適用が必要**: `0046_scheduled_tasks.sql`（新規 3 表のみ）。適用するまで `DEVRELAY_TASKS` は `0` のまま
- **依存の追加**: `croner`（`pnpm install` が必要）
- **Agent**: タスクのための `u` は不要（既存の実行に送る）
- **実行先の条件**: 「全ツール自動許可」が ON の機体のプロジェクト
- **取り込みはまとめて**: 作り替えの途中のコミット（`62713b1`）単体はサーバーがビルドできない
- **戻し方**: `DEVRELAY_TASKS=0`

## 2026-12-26 取り込み（機能一覧画面）

- `/features`（システム管理者のみ、`DEVRELAY_SYSTEM_ADMIN_EMAILS`）が増える。既存機能の挙動は変わらない
- DB 適用なし、Agent の `u` 不要。サーバー再起動のみ
- **会社側独自の画面・コマンド・MCP ツール・スキル・`DEVRELAY_*` は `services/feature-catalog.ts` に追記が必要**
  （未追記だと `tests/feature-catalog.test.mjs` が失敗する）

---

## 2026-12-08 取り込み（脆弱性診断対応）

- **DB 変更なし・Agent `u` 不要**
- **暗号化形式が変わる**: `SETTINGS_ENCRYPTION_KEY` を設定済みの環境（会社サーバー）は、取り込み後に保存した
  設定から新形式 `v2:` になる。旧データはそのまま読める。**コードを前の版に戻すと `v2:` の値は読めない**
  （戻す前に UserSettings をバックアップから復元するか、該当の API キーを入れ直す）。
  `pnpm settings:rekey` で旧データも書き直せる（任意）
- ログイン失敗が 15 分に 10 回で 429（戻し方 `DEVRELAY_LOGIN_RATE_LIMIT=0`）。IIS 経由で接続元 IP が
  正しく渡らないと全員が同じ IP と数えられるので、取り込み後に誤った 429 が出ないか確認する
- `/health` の詳細は社内 IP にだけ返す（戻し方 `DEVRELAY_HEALTH_DETAIL=all`）
- 未定義ルートの 404 本文は `{"error":"Not found"}`

---

## 2026-12-08 取り込み（機能設定の組織単位化）

- **DB 0044**（`Organization.featureDefaults`）を psql で適用してから再起動する
- 組織タブ「機能設定」で指定した項目は `.env` の該当行より**優先**される（未指定は従来どおり `.env`）
- 共有リンク保存期間を組織で指定すると、各自の個人設定は使われなくなる
- Agent の変更なし（`u` 不要）
- 戻し方: `.env` に `DEVRELAY_ORG_FEATURE_DEFAULTS=0`

---

## 2026-12-07 プロジェクトモデル固定

- **挙動が変わる**: `l sonnet` などの裸の指定は個人設定ではなく**プロジェクトのモデル固定**になる。
  個人設定は `l me:…`（`l plan:…` / `l <tool>:…` は当面従来どおり）。利用者への周知が必要
- **DB**: `0043_project_session_ai_model.sql` を**再起動より先に**適用（列が無いと Project/Session の読み出しが失敗する）
- **Agent `u`**: 不要
- **戻し方**: `DEVRELAY_PROJECT_MODEL=0`（固定を見ない・`l` は従来の個人設定。列は残してよい）

---

## 2026-12-05 取り込み（マージコミット `71f7914`、2026-09-25 のブランチを遅延マージ）

raw-completion（ゲーム席用の素の completion API）に任意の `effort`（思考量）指定と、
Agent 側タイムアウト時の実際の abort を追加。dangou-card から `claude-opus-4-8`/
`claude-sonnet-5` を呼ぶと thinking が伸びすぎてタイムアウトし、かつタイムアウト後も
Claude Code が裏で走り続けてサブスク枠を空費する問題への対策。

- **DB変更なし**
- **Agent 側（linux/macos）変更あり**。取り込み後、各 Agent マシンで `u` が必要
- **新しい capability**: `raw-completion-effort`（`effort` 指定時のみ要求、未対応の旧
  Agent は自動フォールバックせず 400 で弾く）
- **既存呼び出し元への影響なし**: `effort` 未指定なら payload にキー自体が乗らず、
  既存の挙動は完全に不変
- **実機 E2E は未検証**（dangou-card 相当のプロジェクトがこちらに存在しないため）。
  会社側で raw-completion（ゲーム席）機能を使っていなければ実質無関係
- マージの詳細（コンフリクト解消方針・9ファイルの扱い）は commit `71f7914` の
  コミットメッセージ全文を参照（`git show 71f7914`）

---

## 2026-12-04 取り込み（本家コミット `c3d816e` → `bf2e3e8`）

未コミットだった6サイクル分（78ファイル）を2コミットに整理して push したもの。

### ⚠️ 2コミットは必ずセットで取り込むこと（片方だけの cherry-pick は不可）

コミット分割時の作業ミスにより、以下2ファイルが**本来はコミット1（`c3d816e`）側の変更**なのに
誤ってコミット2（`bf2e3e8`）に含まれている:

- `packages/shared/src/types.ts`（`web:command` payload の `sessionId` 追加、`web:error` payload の
  `projectId`/`sessionId` 追加 — いずれもスレッド宛先バグ根治サイクルの型）
- `packages/shared/src/i18n.ts`（`thread.targetNotFound` 等3キー — 同サイクルのエラー文言）

`c3d816e` 単体だと `apps/server/src/platforms/web.ts` が参照する `payload.sessionId` が
`types.ts` に存在せず **型エラーでビルドが通らない**。`bf2e3e8` まで含めれば（＝2コミットを
まとめて取り込めば）最終状態は完全で、`pnpm build` 全6ワークスペース green・主要パッケージの
テストも green であることを確認済み。**2コミットを1セットとして扱うこと。**

### 入っている6サイクルの一覧

| サイクル | 日付 | 詳細 |
|---|---|---|
| 要約スイッチサイクル | 2026-11-28 | `doc/devlog/2026-11-28_reply_summary_toggle.md` |
| 入力下書きのスレッド単位化 | 2026-11-30 | `doc/changelog.md` 内に記載（devlog なし） |
| スレッド宛先バグ根治サイクル | 2026-11-30 | `doc/devlog/2026-11-30_thread_target.md` |
| Pulse覗き見タブバー広がりバグ根治 | 2026-12-02 | `doc/devlog/2026-12-02_pulse_server_filter.md` |
| ゴースト進捗トラッカー根治+コンテキスト使用率の誤算出修正 | 2026-12-02 | `doc/devlog/2026-12-02_phantom_progress_and_context_metric.md` |
| 使用モデル誤判定根治サイクル | 2026-12-03 | `doc/devlog/2026-12-03_used_model_resolution.md` |

### DB 変更: `0040_project_reply_summary_enabled.sql`

`Project.replySummaryEnabled`（boolean、既定 `false`）を追加。適用コマンド（Windows の psql、
`doc/db-changes-tisa.md` と同じ方式）:

```bash
export DATABASE_URL="$(sed -n 's/^DATABASE_URL="\{0,1\}\(.*[^"]\)"\{0,1\}$/\1/p' apps/server/.env | tail -1 | sed 's/?.*$//')"
export PGCLIENTENCODING=UTF8
"/c/Program Files/PostgreSQL/18/bin/psql" "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -f apps/server/db/changes/0040_project_reply_summary_enabled.sql
```

適用後の検証:

```sql
SELECT column_name, data_type, column_default, is_nullable
  FROM information_schema.columns
 WHERE table_name = 'Project' AND column_name = 'replySummaryEnabled';
-- replySummaryEnabled | boolean | false | NO が1行返ればOK

SELECT name FROM "DbChange" WHERE name LIKE '0040%';
-- 0040_project_reply_summary_enabled.sql が返ればOK（適用済み）
```

### Agent 側の変更あり

`agents/{linux,macos,windows}` に変更がある（ゴースト進捗根治・使用モデル誤判定根治サイクル分）。
取り込み後、各 Agent マシンでチャットの `u` を実行すること。

### 挙動が変わる点（会社の人への周知が必要）

- **Windows Agent はコンテキスト警告が出なくなる。** 壊れた指標（実機で1171%等の異常値）を
  表示し続けるより安全という判断による意図的な削除。Windows Agent が主力の環境では事前周知を推奨
- 会話履歴の Model 列の表示が変わる（読み出し時の補正のみ、DB は書き換えない）。
  **金額は変わらない**＝ Usage 画面（TISA0002 由来）のコスト集計に影響しない
- 要約スイッチは `Project.replySummaryEnabled` 既定 `false` なので、何もしなければ従来どおり
  全文表示が続く。`DEVRELAY_RESPONSE_SHARE` も既定 `0` のため公開リンクも発行されない
- スレッド宛先が fail-closed 化（左のハイライトと窓の中身がズレている瞬間は、推測で送らず
  送信を拒否して案内を出す、という新しい挙動が増える）
- Pulse（会話履歴レール）の覗き見でタブバーの絞り込みが変わらなくなる

### 新しい環境変数（いずれも既定 ON、`.env` 編集は不要）

`DEVRELAY_WEB_COMMAND_TARGET`・`DEVRELAY_SESSION_INFO_SELF_ONLY`・`DEVRELAY_REARM_REQUIRE_INFLIGHT`。
詳細は `CLAUDE.md` の環境変数表を参照。

### 問題が出たときの戻し方

| 症状 | 戻し方 |
|---|---|
| 要約機能で問題 | プロジェクトの「要約」トグルを OFF（既定 OFF なので通常は未発生）。組織全体で止めるなら `DEVRELAY_REPLY_SUMMARY=0` |
| スレッド宛先の fail-closed が過敏 | `DEVRELAY_WEB_COMMAND_TARGET=0` / `DEVRELAY_SESSION_INFO_SELF_ONLY=0`。WebUI だけ戻すならブラウザで `localStorage.setItem('devrelay-thread-target','0')` |
| Pulse の絞り込み変更が不要 | ブラウザで `localStorage.setItem('devrelay-server-filter-keep','0')` |
| ゴースト進捗根治のロールバック | `DEVRELAY_REARM_REQUIRE_INFLIGHT=0` |
| 入力下書き・使用モデル表示の変更 | 専用キルスイッチなし。戻す場合は `git revert` |

## MCP 承認待ちプラン（2026-12-21、DB 0045）
- 取り込み時: `apps/server/db/changes/0045_session_pending_plan.sql` を人が psql で適用（アプリと同じロール）→ サーバー再起動。Agent 変更なし（`u` 不要）。
- 挙動変化: MCP に `list_pending_plans`/`approve_plan`/`reject_plan` が増える。既存ツールは不変。
- 戻し方: `DEVRELAY_MCP_PENDING_PLANS=0`（3ツール未登録＋記録/消去停止）。TISA 側の DB 変更連番とは衝突しない（本家連番 0045）。

## MCP スレッド続き書き込み（2026-12-21）
- 取り込み時: DB 変更なし・Agent 変更なし（`u` 不要）。**MCP 承認待ちプラン（0045）の取り込みが前提**（`pending-plan-rules.ts` / `list_pending_plans` を拡張しているため）。サーバー再起動のみ。
- 挙動変化: MCP に `list_threads`/`post_to_thread`/`get_thread_turn` が増える。承認済み MCP スレッドに追記して出たプランが `approve_plan` で承認できる。既存ツールは不変。
- 戻し方: `DEVRELAY_MCP_THREAD_CONTINUE=0`（3ツール未登録）。
