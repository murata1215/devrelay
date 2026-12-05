# ゴースト進捗ボックス根治サイクル（2026-12-03）

## 症状

MCP `ask_project` で作られた質問スレッド（`fwjg2507-FMVD34003/opencode`、opencode CLI）で、
WebUI のチャット画面に `🔵 処理中... (180s) [停止]` が表示されたまま消えなくなった
（ユーザー報告「なんか変な状態、返事は完了して要るっぽいけど」）。

## 事実確認（pm2 ログ）

対象セッション `cmx7jsoqo00dv10qrqc5y6kjf` は 21:47:58 に正常完了していた。

```
📥 AI Output received: isComplete=true, length=268
💾 Usage data saved: duration=undefinedms, models=opencode-go/glm-5.3
📥 Queued message for offline client mcpask:cmls7hcvq0000burtgarfepxj:cmx7jsoqo00dv10qrqc5y6kjf (2 pending)
🔔 FCM send user=cmls7hcvq0000burtgarfepxj reason=response tokens=1 ok=0 fail=1 codes={"messaging/invalid-argument":1}
[Knowledge] Done: message=cmx7jviuo00e010qrnjgzfwoh chunks=1
```

`finalizeProgress()` の `finally` で `progressTrackers.delete(sessionId)` まで走り切っており、
サーバー側の 8 秒ごとの `web:progress` 送信は完全に停止していた（ボックス内の文面が
`⏱️ 2分経過` で固まっていたのがその証拠）。つまり**サーバーは正常。残っていたのは
ブラウザ側の `Tab.progress` state だけ**で、秒数（180s）は `ProgressIndicator`
（`ChatPage.tsx`）のローカル経過タイマー（1秒ごと自走、依存配列 `[]`、停止条件は
アンマウントのみ）が増やし続けていた。

直近の「ゴースト進捗トラッカー根治」（2026-12-02、`late-output-rules.ts`）とは別件
（当該サイクルはサーバー側 tracker が生き残るバグで、今回はサーバー側は正常）。

## 構造的な原因（3つの関門＋復旧手段ゼロ）

進捗ボックスを消す手段は従来 `web:response` 受信時の `clearProgressOnTab` だけで、
この 1 通は次の 3 つの関門を全部通らないと効かない。

1. **`sessionParticipants` 登録**: `finalizeProgress()` は参加者リストの chatId にしか送らない。
   WS が切れると `removeWebParticipantFromAllSessions()`（`platforms/web.ts`）がそのタブを
   全セッションの participant から外す。再接続では自動復帰しない（`//connect` か
   `POST /api/sessions/:id/switch` を撃つまで）。MCP `ask_project` の疑似クライアント
   （`mcpask:<userId>:<sessionId>`、platform=`'web'` で登録）は常にこの状態。
2. **`shouldRouteToTab()`**（`thread-routing-client.ts`）: payload とタブの sessionId が
   両方あって不一致なら drop。
3. **`suppressConnectRef`**（`ChatPage.tsx`）: `//connect` 送信中は本文の種類を見ずに
   無条件でクリアを抑止していた。

そして、どれか1つで落ちたときの**復旧手段が1つも無かった**:
スレッド切替・再接続時の negative ack 無し、REST 再取得 (`loadHistory`) は `progress` に
触らない、停止ボタン（`k`）も `web:response` を経由しない経路があり消えない、`web:error`
でもクリアされない、時間による自動失効も無い。

## 対策（4層、すべて DB 変更なし）

### A. サーバー: ターン終了シグナル（`web:turn:ended`）

`sessionParticipants` 登録に依存しない負のシグナルを新設。`progressTrackers.delete()` する
2箇所（`stopProgressTracking()` / `finalizeProgress()` の `finally`）から、セッション所有者の
全ブラウザタブへ `broadcastWebRawMessageToUser()`（サイクルO1 で導入済み、tool 承認横取り
防止と同じ設計）で無条件に配信する。新規 `services/turn-end-signal.ts`（純関数、
`isTurnEndSignalEnabled`/`decideTurnEndEmit`）。`startProgressTracking()` 冒頭の
「新しいターン開始前の既存 tracker 掃除」だけは `{ emitTurnEnd: false }` で抑止する
（ターンの終了ではないため）。

### B. サーバー: 切替・接続時の「実行中でない」通知

- `POST /api/sessions/:id/switch`: `isSessionRunning(sessionId)` が false なら切替先タブに
  `web:turn:ended(reason:'not-running')` を送る。
- `setupWebClientWebSocket()`（WS 接続時）: アクティブ進捗の復元が空振りで、かつ
  `currentSessionId` があるなら同様に送る（再接続直後にゴーストを抱えたタブを回収する）。

### C. WebUI: 厳密クリア

新規 `lib/progress-lifecycle-rules.ts`（純関数）。

- `decideProgressClear()`: 関門3の根治本体。`suppressConnect` が true でも、本文が実際に
  接続応答（`isConnectAckMessage()`）のときだけクリアを抑止する。`//connect` 処理中に
  割り込んだ本物の回答は通して clear する。
- `decideTurnEndedClear()`: `web:turn:ended` 受信時、`shouldRouteToTab`/`suppressConnectRef`
  を一切通さず、進捗自身が持つ sessionId（`ProgressInfo.sessionId`、受信時に埋め込む）との
  一致だけでクリアする。
- `handleSessionInfo`: 採用した sessionId が切り替わるとき、保持していた進捗が別セッションの
  ものなら一緒に破棄する（残すと以後 `shouldRouteToTab` で永久に drop される既存の穴）。
- `web:error` 受信時も進捗をクリアする。

### D. WebUI: 自己修復ウォッチドッグ（最後の安全網）

`isProgressStale()`: `web:response`/`web:turn:ended` のどちらも届かないまま既定90秒
（サーバー更新間隔8秒の10倍以上）経過した進捗を 5秒間隔のタイマーで失効させる。
**WS 切断中はカウントしない**（切断中もローカルタイマーで経過を見せ続ける既存の設計意図を
壊さないため）。

## キルスイッチ

- `DEVRELAY_TURN_END_SIGNAL`（サーバー、既定 `1`）: `0` で A/B を無効化（`web:turn:ended` を
  一切送らない。本サイクル導入前と同一）。
- `localStorage.setItem('devrelay-progress-heal', '0')`（WebUI、既定 ON）: C/D を丸ごと無効化
  （`decideProgressClear` は旧実装と完全同一の無条件 suppress に戻る）。

## 変更ファイル

- 新規: `apps/server/src/services/turn-end-signal.ts`
- 新規: `apps/web/src/lib/progress-lifecycle-rules.ts`
- 変更: `packages/shared/src/types.ts`（`ServerToWebMessage` に `web:turn:ended` 追加）
- 変更: `apps/server/src/services/session-manager.ts`（`emitTurnEnded()` 新設・配線）
- 変更: `apps/server/src/routes/api.ts`（`/api/sessions/:id/switch` に negative ack）
- 変更: `apps/server/src/platforms/web.ts`（WS 接続時の negative ack、`getUserContext` 呼び出し位置の並べ替え）
- 変更: `apps/web/src/hooks/useWebSocket.ts`（`web:turn:ended` 受信・`onProgressClear` に本文を同送・`web:error` でも progress clear を呼ぶ）
- 変更: `apps/web/src/pages/ChatPage.tsx`（`clearProgressOnTab`/`updateProgressOnTab` 書き換え、`handleTurnEnded` 新設、`handleSessionInfo` の古い進捗リセット、自己修復ウォッチドッグ）
- テスト: `apps/server/tests/{turn-end-signal,turn-end-wiring}.test.mjs`、
  `apps/web/tests/{progress-lifecycle-rules,progress-lifecycle-source-guards}.test.mjs`
- `apps/web/tsconfig.test.json` に `progress-lifecycle-rules.ts` を追加
- `apps/web/tests/knowledge-source-guards.test.mjs` の ChatPage.tsx 行数ピンを更新
  （4999 → 5098）

## 検証

- `pnpm build` 全6ワークスペース green（CJS 混入チェック `grep -c 'require(' dist/assets/index-*.js` = 0）。
- `node --test`: packages/shared 214/214、apps/server 2526/2526、apps/web 1256/1256、
  agents/linux 1884/1886（skip 2）、agents/macos 934/934（skip 3）全て green
  （`pnpm -r test` の並列実行時に agents/macos・agents/linux で稀に発生するテストランナー起因の
  flaky failure を確認したが、各パッケージを単独実行すると再現せず、本サイクルの変更対象外
  のファイルであることも確認済み）。
- 実機確認は未実施（ビルド完了後、再起動してから確認予定）。

## やらなかったこと

- DB スキーマ変更（不要）。
- Agent 側の変更（Agent は正常に `isComplete:true` を送っている）。
- `sessionParticipants` 設計そのものの作り直し（影響範囲が大きすぎるため、
  「participant 登録に依存しない終了シグナル」で迂回した）。
