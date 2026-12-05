# Pulse覗き見タブバー広がりバグ根治（2026-12-02）

## 背景・症状

右レール「会話履歴」（Pulse）から別グループのプロジェクトを1件クリックして覗いただけで、
チャットタブバーの「アクティブサーバー（右レール Servers で選んだタブグループ）絞り込み」が
解除され、タブバーが2行表示から4行表示に広がってしまう既存バグが報告された。ユーザーは
タブを増やす操作をしていないにも関わらず、見た目上タブが急増したように見える。

## 原因

タブバーは `activeServerId` で `tabs` を絞り込んで表示している（`visibleTabs`）。一方、
`followActiveServerForProject()`（#371 由来）は、選んだプロジェクトが現在のアクティブサーバーに
属さないとき、そのプロジェクトを含む別のサーバーを探し、見つからなければ `activeServerId` を
`null`（＝「すべて」）へ黙って落として永続化する処理になっていた。これ自体は「絞り込みから
消えるタブがアクティブになる」事故を防ぐための正当な対策だった。

ところが、Pulse（会話履歴レール）の行クリックは `handleSelectPreviewProject` 経由でこの関数を
必ず通るため、「ただ覗いただけ」の操作が、どのグループにも属さないプロジェクトを対象にした
場合に絞り込みが解除され、`tab_order` に溜まっていた全タブ（過去のタブ増殖バグ時代の残骸を
含む）が一斉に表示されてしまっていた。

## 修正内容

`apps/web/src/lib/server-filter-rules.ts`（新規、外部 import ゼロの純関数、
`tab-order-rules.ts`/`tab-preview-rules.ts` と同じ流儀）を新設し、「Pulse の覗き見
（`SelectIntent: 'preview'`）」と「実際に使い始める操作（`'explicit'`）」を区別した。

- `decideServerFollow()`: `intent === 'preview'` のときは常に `{ action: 'keep' }`（絞り込みに
  一切触れない）。`'explicit'`（サイドバー行クリック・タブクリック等）のときは従来どおり追従する。
- `selectVisibleTabs()`: 絞り込み中でも「現在のプレビュータブ（最大1枚）」だけは例外的に表示対象に
  含める。Pulse で別グループのプロジェクトを覗いた直後も、そのタブ自体は見えている必要があるため。
  プレビュータブが同時に複数存在することは `tab-preview-rules.ts` の不変条件（最大1枚）により
  構造的に起きないため、#369（他グループのタブが残る退行）の再発リスクは無い。

`ChatPage.tsx`:
- `followActiveServerForProject(projectId, registerToActiveServer, intent = 'explicit')` に
  `intent` 引数を追加。`handleSelectPreviewProject`（Pulse の行クリック）からは `'preview'` を渡す。
- `visibleTabs` の算出を `selectVisibleTabs()` に差し替え。

## キルスイッチ

WebUI 側: `localStorage.setItem('devrelay-server-filter-keep', '0')` で `isServerFilterKeepEnabled()`
が false になり、Pulse からの呼び出しも常に `'explicit'` 扱いに戻る（本サイクル導入前と同一挙動）。
既定は有効（キー未設定 or `'0'` 以外）。サーバー側の変更は無いため、サーバー側キルスイッチは無い。

## 検証

- `pnpm build`（apps/web 含む）green。
- 新規テスト: `apps/web/tests/server-filter-rules.test.mjs`（`decideServerFollow`/`selectVisibleTabs`
  の純関数テスト）、`apps/web/tests/server-filter-source-guards.test.mjs`（`ChatPage.tsx` が
  実際に `server-filter-rules.ts` の関数を呼んでいることを静的に検証する、他モジュールと同じ
  source-guard パターン）。既存 `lite-shell-rules.test.mjs`・`tab-preview-rules.test.mjs` にも
  関連ケースを追加。
- 実機確認: Pulse から他グループのプロジェクトを覗いても絞り込みが変わらないこと、覗いた
  タブ自体は表示されること、サイドバー行クリック等の明示操作では従来どおり絞り込みが追従する
  ことを確認予定（次回ビルド反映後）。

## 影響範囲

- DB 変更なし、Agent 側変更なし（`u` 不要）。WebUI のみの変更のため、`pnpm build` 後の
  サーバー再起動（ブラウザへの反映）が必要。
