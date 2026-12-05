# ゴースト進捗トラッカー根治 + コンテキスト使用率の誤算出修正（2026-12-02）

## 背景・症状

ユーザー報告:「会話は1ターンしか行っていない新規スレッドなのに、"処理中... 27分経過" が止まらず、
コンテキスト使用率が 1171% という明らかにおかしい値で警告が出続ける」。`ps -ef` で確認した実際の
Claude プロセスは既に終了しており、AI 自体は正しく応答を完了していた。

実機のサーバーログ（`.pm2/logs/devrelay-server-out.log`）で再現を確認:

```
📥 AI Output received: isComplete=true, length=12212   ← 本来の応答（会話はここで完了）
💾 Usage data saved: duration=267481ms
📥 AI Output received: isComplete=false, length=93      ← 完了後に届いた #291-B コンテキスト警告
⚠️ No tracker found for session ... — attempting to re-arm
🔁 Re-armed progress tracker for session ... (late output after tracker loss)
```

**2つの独立したバグが重なっていた:**

1. Agent 側（`connection.ts`）の `#291-B` コンテキスト警告ロジックが、AI 応答の完了通知
   （`isComplete:true`）を送った**後**に、警告文を `isComplete:false` の別メッセージとして
   追送していた。サーバー側は完了時点で進捗トラッカーを破棄済みのため、この遅延出力が
   `ensureTrackerForLateOutput()`（再起動耐性サイクル 2026-11-25、既定ON）によって
   ゴーストの進捗トラッカーとして再武装され、二度と完了が来ないまま
   ハードタイムアウト（既定150分）まで「処理中... N分経過」が表示され続けた。
2. コンテキスト使用率の算出式そのものが壊れていた。`result`（SDK）/stream-json の `usage`
   フィールドは Claude Agent SDK のドキュメント上「MAIN AGENT LOOP ONLY、per-turn」＝
   1ターン内で agentic loop が行った**全 API 呼び出しの合計**であり、現在のコンテキスト
   ウィンドウの占有量ではない。これを `cache_read_input_tokens / contextWindow * 100` として
   扱っていたため、ツール呼び出しを繰り返すターンでは軽く100%を超える値になり
   （実測 1171% ≒ 234万トークン、200Kの窓にあり得ない値）、壊れた指標を警告として
   出し続けていた。

## 修正内容

### 1. サーバー: ゴースト tracker の根治（`DEVRELAY_REARM_REQUIRE_INFLIGHT`、既定ON）

`apps/server/src/services/late-output-rules.ts` を新設（外部 import ゼロの純関数）。
`ensureTrackerForLateOutput()`（`session-manager.ts`）が tracker を再武装する前に、
実行中ターン台帳（`inFlightTurns`、サイクル3.1・経路を問わず一元管理）にそのセッションの
エントリがあるかを確認するようにした。無ければ「サーバー視点では既にターンは完了している」と
判断し、再武装せず出力を捨てる。`DEVRELAY_UPDATE_BUSY_GUARD=0`（台帳自体が populate
されない設定）のときは誤連動防止のため常に許可する（再起動復元の巻き添え事故を避けるため）。

これは Agent 側の設計がどうであれ、「完了後に遅延して届く無関係な出力」全般に効く
二重の安全策（根治2）であり、根治1（下記）が将来別の経路で漏れても機能する。

### 2. Agent（linux/macos/windows 3機種共通）: 警告を完了メッセージに統合

`connection.ts` の `maybeWarnContext()`（sendMessage を直接呼ぶ）を `buildContextWarningSuffix()`
（文字列を返すだけ）に変更。`OutputCallback` に第6引数 `contextUsage` を追加し、
完了時の `sendMessage` 呼び出し1回の中で `responseText + skippedOutputNotice +
buildContextWarningSuffix(contextUsage)` として本文に連結する。新しいメッセージは一切作らない。

### 3. Agent（linux/macos、Claude SDK 経路）: `Query.getContextUsage()` で正しい値を取得

`ai-runner.ts` の `sendPromptToAiSdk()` 内、従来の自前計算（`cache_read_input_tokens /
contextWindow`）を SDK 公式の `sdkQuery.getContextUsage({ detail: 'summary' })`
（`/context` コマンドと同じ算出ロジック、追加コストなし）に置き換えた。

### 4. Agent（linux/macos/windows 3機種共通）: `output-parser.ts` の壊れた式を削除

`parseStreamJsonLine()`（stream-json 汎用パーサ）の `result` メッセージからの
`cache_read_input_tokens` ベースの percentage 算出を削除した（壊れた指標を出すよりは
出さない方が安全という既存方針、#355 のループガード判定と同じ考え方）。
この式が実際に生きていたのは **Windows が claude を spawn で実行する経路のみ**
（linux/macos は claude を SDK 経由で実行するため元々到達しない）。SDK の
`getContextUsage()` に相当する手段が CLI 標準出力からは得られないため、Windows は
当面コンテキスト警告自体が出なくなる（壊れた値を見せ続けるよりは安全、という判断）。

## 影響範囲・キルスイッチ

- DB 変更なし。サーバー API・WS プロトコルの型変更なし（Agent 内部のコールバック引数のみ）。
- `DEVRELAY_REARM_REQUIRE_INFLIGHT`（既定 `1`）で根治2 だけをロールバック可能。
- 既存の `DEVRELAY_PROGRESS_REARM` / `DEVRELAY_UPDATE_BUSY_GUARD` は無改造。

## 検証

- `pnpm build` 全体 green。
- `apps/server`: 新規 `late-output-rules.test.mjs`（10 tests）・
  `late-output-wiring.test.mjs`（4 tests）green。フルスイート 2506 件中 2504 pass
  （残り2件は本サイクル以前からの未コミット作業由来の既存失敗で無関係、後述）。
- `agents/linux` / `agents/macos` / `agents/windows`: `tsc --noEmit` green、
  各エージェントのテストスイート green（`output-callback-tdz.test.mjs` をコールバック
  シグネチャの変更に合わせて更新。他の単発失敗は一時ディレクトリ競合による並列実行時の
  フレーキーで、単体実行では pass することを確認済み）。
- 実機再起動・実際の長時間ターンでの確認は未実施（次回 `u` 後の実運用で確認予定）。

## 残課題（次サイクル候補）

- Windows の `claude` 実行経路（spawn + stream-json）には SDK の `getContextUsage()` に
  相当する正しい取得手段が無い。Windows でも `claude --model ... --output-format
  stream-json` が `/context` 相当の構造化データを出す方法が無いか、将来調査する。
- Devin のプランターン巻き戻し通知（`connection.ts` の `finally` 内 `sendGuardNotice`）も
  同種の「完了後の出力」だが、今回の根治2（サーバー側ガード）により今後は配信されず
  捨てられる。本来は専用の通知経路（`agent:ai:notice` 等）で届けるべきで、別サイクルで検討する。
