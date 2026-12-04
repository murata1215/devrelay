# スレッド宛先バグ根治サイクル（2026-11-30）

## 背景・症状（実機報告）

WebUI のチャット画面（classic = `apps/web/src/pages/ChatPage.tsx`）で、左のスレッド一覧の
ハイライトと、チャット窓に表示されている会話と、実際に AI が応答するスレッドの 3 つが
食い違う既存バグが報告された。

実機で起きたこと:

1. スレッド①（`testflight` を実行したスレッド）を開いていた
2. その窓で「こんにちは」を送った
3. 返事は①の窓に出たが、内容は別スレッド②（無関係な作業スレッド）の文脈だった
4. 開き直すと「こんにちは」は②に保存されていた

表示の乱れではなく、**ユーザーが見ていないスレッドに向かって AI プロンプトが送られていた**。
同じ状態で `e`（exec）を送れば、意図しないスレッド＝意図しない作業文脈でコードが書き換わる
リスクがあった。

## 原因（3層）

1. **送信フレームが宛先を持たない**: `web:command` の payload は `{ text, files?, projectId? }`
   のみで `sessionId` が無く、サーバーは `ChannelSession.currentSessionId`（ブラウザタブ単位で
   1本のみ）だけで宛先を決めていた。
2. **`//connect` の無言フォールバック**: プロジェクトタブ切替のたびに `//connect <projectId>`
   を送るが宛先スレッドを伝えておらず、`decideConnectTarget()` が「候補に無い preferred」を
   無言で `lastActiveAt` 最新スレッドへフォールバックしていた。
3. **窓とハイライトの非同期**: `handleSessionInfo`（`web:session_info` 受信）が `tab.sessionId`
   だけ書き換え、履歴が既にロード済みだと本文を読み直さなかった。

配送ゲート自体（`shouldRouteToTab`）は正しく動作していた。壊れていたのは「宛先の決定」と
「窓の同期」。

## 設計方針

「クライアントが見ているスレッドが宛先の正」とし、ずれていたら推測で送らず拒否する
（誤配送より送信拒否を優先、fail-closed）。

### サーバー側

- `packages/shared/src/types.ts`: `web:command` payload に `sessionId?: string` を追加（省略時は
  従来どおり）。`web:error` payload に `projectId?`/`sessionId?` を追加。
- `apps/server/src/services/thread-target-guard.ts`（新規）: 宛先スレッドの検証（存在 → 所有 →
  一時セッション → プロジェクト一致 → マシン一致）を純関数として実装。
  - `planWebCommandTarget`/`decideValidatedTarget`: `web:command` の宛先決定（DB 検証は宛先を
    宣言したときだけ）。
  - `decideConnectExplicit`: `//connect` の無言フォールバックを構造的に到達不能にする（検証を
    通った explicit は必ず `handleProjectConnect` の candidates か ended 候補に含まれることを
    保証）。
  - `not-found`/`not-owner` は同一文言で拒否（他人のスレッドの存在を漏らさない既存 404 規約）。
  - `status:'ended'` は拒否せず復活させる（一覧から選んだ＝使う意思表示とみなす）。
- `apps/server/src/platforms/web.ts`: `web:command` の処理順を「宛先検証 → projectId ヒント
  フォールバック → `//connect`」に変更（宛先が確定/拒否されていればヒントフォールバックを
  撃たない）。`emitSessionInfoIfChanged` は既定で送信元タブのみへ再送（他ブラウザタブへの
  無条件ファンアウトを縮小）。

### WebUI 側

- `apps/web/src/lib/project-connect-rules.ts`（新規）: プロジェクトタブ切替時、`tab.sessionId`
  が既知なら `POST /api/sessions/:id/switch`（REST、既存の所有者チェック・ended 復活・404
  fail-closed）に寄せ、`//connect` を送らない。未確定・Agent 再接続時は従来どおり `//connect`
  （宛先が既知ならそれも同送）。
- `apps/web/src/lib/send-target-rules.ts`（新規）: 送信時、ハイライト（`tab.sessionId`）と窓の
  中身（`tab.historySessionId`）が文字列として不一致なら送信しない（入力は消さず自己修復）。
- `apps/web/src/lib/session-info-rules.ts`（新規）: `web:session_info` 受信時、サーバー主導の
  不意のスレッド変更を検知したら本文を `loadHistory(..., 'replace')` で入れ直す（窓とハイライト
  の食い違いの直接修正）。入力下書きのスレッド単位化サイクル（同日）の不変条件「下書きは一切
  動かさない」を維持。
- `apps/web/src/components/lite/lite-shell-rules.ts`: `decideThreadRowAction` に
  `displayedSessionId`（optional）を追加。ハイライトは一致済みだが窓の中身が食い違う行を
  再クリックしたとき再同期を許す（`/lite` の `readOnly` 経路は未指定のため無影響）。

## キルスイッチ

| スイッチ | 既定 | OFF で戻る挙動 |
|---|---|---|
| `DEVRELAY_WEB_COMMAND_TARGET`（server） | `1` | 宛先検証を一切行わず、従来の `ChannelSession` 経由決定のみ |
| `DEVRELAY_SESSION_INFO_SELF_ONLY`（server） | `1` | `web:session_info` を全 web 参加者へファンアウト（従来どおり） |
| `devrelay-thread-target`（WebUI・localStorage、`'0'` で OFF） | ON | sessionId 同送・REST switch 統合・窓の再同期・送信 fail-closed を全て無効化 |

## DB 変更

なし。Agent 側の変更もなし（`u` 不要）。

## テスト

- `apps/server/tests/thread-target-guard.test.mjs`（新規、33 ケース）
- `apps/server/tests/thread-target-wiring.test.mjs`（新規、処理順の固定）
- `apps/web/tests/project-connect-rules.test.mjs` / `send-target-rules.test.mjs` /
  `session-info-rules.test.mjs`（新規）
- `apps/web/components/lite/lite-shell-rules.ts` の `decideThreadRowAction` 回帰テスト追記
- `pnpm -r build` 全6パッケージ green。`apps/server` 2437 件・`apps/web` 1214 件・
  `agents/linux` 1873 件（既存の無関係な skip 2 件を除き全 green）

## 実機未確認

本サイクルはコード変更・テストまで完了。実機（ブラウザ）での動作確認（プロジェクトタブ往復・
誤配送再現→解消・fail-closed 拒否・ended 復活・行クリック復旧）はユーザー側での検証待ち。
