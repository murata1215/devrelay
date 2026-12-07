# MCP `list_projects` に「最近使った順」オプションを追加（2026-12-06）

## 背景・きっかけ

ユーザーから「音声（ランニング中など）から DevRelay を操作するとき、『さっきの続き』を
再開しやすくしたい」という要望があった。MCP `list_projects`（`apps/server/src/mcp/tools.ts`）は
引数ゼロで `orderBy: { name: 'asc' }` 固定・全件返却だったため、どのプロジェクトを最後に
触ったのか分からず、直近に何をしていたかの手掛かりも無かった。

## 調査で判明した前提

- **`Project.lastUsedAt` は書き込みコードが存在しない**（`prisma.project.update` の全呼び出しに
  当該フィールドが無い）。既存 `GET /api/projects` の `orderBy: { lastUsedAt: 'desc' }` は実質
  ソート無しだった（同じく `GET /api/machines`・`document-api.ts` にも同様の無効ソートあり。
  これは今回の要望が生まれた根本原因の一つと見られるが、別件として本サイクルでは触らない）。
- `Session.lastActiveAt`（最終プロンプト送信時刻。`touchSessionActivity()` が
  submit_instruction/ask_project/チャット全経路で更新する）が唯一の信頼できる一次情報源。
- ビルド（`BuildLog`）は必ず exec プロンプト送信の `Session` に属し、そのプロンプト送信自体が
  同じ `Session.lastActiveAt` を更新するため、ビルド単独が最新アクティビティになることは
  構造的に無い。よって `Session` の集約だけで「最後の指示/質問/ビルド」の新しい方を表せる
  （AI 応答到着時刻は意図的に含めない。要望に無く、`Message` への追加集約が要る割に順位が
  ほぼ変わらないため）。
- 一時セッション（`teamexec_`/`crossquery_`/`askdesc_`/`raw_`）は既存の
  `buildEphemeralSessionIdExclusion()`（`thread-scope.ts`）で必ず LIMIT 手前の `where` で除外。

## 設計判断

- **DB 変更なし**。`Project` に新しい時刻列を足さず、`Session.lastActiveAt`/`startedAt` の
  `groupBy` 集約（`_max`）から導出する。`max(COALESCE(lastActiveAt, startedAt))` は
  `greater(max(lastActiveAt), max(startedAt))` と数学的に同値（1 行内で常に
  `startedAt <= lastActiveAt ?? startedAt` が成り立つため）。証明はコードコメントに残した
  （`services/project-recency.ts`）。
- **後方互換は「キー構成まで完全一致」**。`sortBy` 省略・キルスイッチ OFF 時は従来のコードパスを
  そのまま通し、返却 JSON の 7 キー（`id/name/path/machine/machineId/online/aiTool`）以外は
  一切出さない。`sortBy:'recent'` のときだけ `lastActivityAt`/`lastThreadTitle`/
  `lastBuildSummary`/`lastThreadId` を追加する。
- **概要は 1 本に合成せず 2 フィールドに分ける**（ユーザー承認時の指定）。スレッド題名
  （`lastThreadTitle`、`title > autoTitle` の既存優先順位）と最新ビルド要約
  （`lastBuildSummary`）を別々に返す。どちらを「直近の作業概要」として使うかは呼び出し側
  （AI）の判断に委ねる。
- **キルスイッチ `DEVRELAY_MCP_LIST_RECENT`**（既定 ON、`'0'` 明示でのみ無効。既存の
  `DEVRELAY_MCP_ASK` 等と同じ流儀）。OFF のときは `sortBy:'recent'` を渡しても `'name'` に
  強制的に落とし、`limit` も無視する（完全な従来挙動への縮退）。
- **N+1 回避**: `sortBy:'recent'` でも追加クエリは常に 3 本（`Session.groupBy` 1 本、
  slice 後の `topIds` に対する直近スレッド取得 1 本、最新ビルド取得 1 本）。概要取得クエリは
  **limit で絞った後**に実行するため、プロジェクトが何件あっても読む行数は `limit` 件に収まる。

## 実装

- 新規 `apps/server/src/services/project-recency.ts`: 判定・整形の純関数群
  （`isListProjectsRecentEnabled`/`normalizeListProjectsOptions`/`resolveProjectActivityAt`/
  `sortProjectsByRecency`/`normalizeSummaryText`）。外部 import ゼロ（`thread-scope.ts`/
  `thread-list-filter.ts` と同じ流儀）。
- `apps/server/src/mcp/tools.ts` の `list_projects`: 任意引数 `sortBy`（`'name'`|`'recent'`）・
  `limit` を追加。`sortBy==='name'` 分岐は従来コードそのまま（limit 指定時のみ `take` を追加）、
  `sortBy==='recent'` 分岐でのみ上記の集約・整形を行う。

## テスト

- `apps/server/tests/project-recency.test.mjs`: 純関数の単体テスト（34 ケース）。
- `apps/server/tests/mcp-list-projects-wiring.test.mjs`: `tools.ts` のソース静的ガード
  （`late-output-wiring.test.mjs`/`knowledge-wiring.test.mjs` と同じ手口）。
  `sortBy`/`limit` 引数の存在、`normalizeListProjectsOptions()` 経由、`Session.groupBy` /
  直近スレッド取得の両方が `buildEphemeralSessionIdExclusion()` を経由すること、新フィールドが
  `sortBy==='recent'` 分岐にのみ出ること、`name` 分岐の返却キーが従来の 7 つだけであることを検証。
- `cd apps/server && node --test tests/` 全 2602 件 green（`tracked-imports.test.mjs` 含む）。

## 発見したが本サイクルでは対応しなかった事項

- `README.md:150` の MCP ツール数表記「8 tools」は実際には 14 ツールに増えており古い
  （別件、ドキュメント整合性のみの問題）。
- `list_projects` の既存コードは `machine.lastSeenAt` を select しているが返却に使っていない
  （デッドな select。今回の変更でも手を付けていない）。
- `GET /api/projects`・`GET /api/machines`・`document-api.ts` の `orderBy: { lastUsedAt: 'desc' }`
  が実質無効（`Project.lastUsedAt` 書き込み経路が無いため）。MCP とは別経路であり、本サイクルの
  スコープ外。

## DB 変更

なし。

## 影響範囲・ロールバック

`DEVRELAY_MCP_LIST_RECENT=0` を `.env` に設定し再起動すれば、`list_projects` は
`sortBy`/`limit` 引数を一切無視して導入前と完全に同一の挙動に戻る。
