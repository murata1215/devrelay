# 2026-11-25 ポータルの更新情報を「What's New」風に（1 行一覧 + 詳細ページ）

## 背景
ポータル（`/portal`）中央のニュースは、コミット歴を AI がまとめた技術寄りの箇条書き 1 件だけだった。
ユーザー要望「技術的ではなく『案件タグを入力しないと会話できなくなりました。使い方は…』のように詳しく。
一覧は 1 行、その先は別ページ。流行りの感じで、最近の Backlog 改修も含めてにぎやかに」。

## 変更
- データ形式（後方互換）: `PortalNewsItem` に任意の `emoji` / `summary`（一覧の 1 行、120 字）/ `tags`（最大 5 個、各 20 字）。
  `body` は詳細ページの本文（Markdown）とし上限 4000 → 8000 字。server `services/portal-rules.ts`・web `lib/portal-rules.ts` の両方で正規化
- 一覧（`PortalPage.tsx` の NewsBox）: 見出し「✨ 更新情報」、先頭はグラデーションのヒーローカード、以降は
  絵文字タイル・タイトル・1 行説明・日付/種別/NEW（7 日以内）/#タグ の行。本文があれば詳細ページへ、本文が無く link だけなら外部、
  どちらも無ければリンクにしない（portal.json のお知らせは折り返して全文表示）
- 詳細ページ `/portal/news/:id`（新規 `PortalNewsPage.tsx`、ログイン不要）: 既存 `GET /api/portal/news` を id で引き、
  本文は `MarkdownBody` で表示。前後の記事・ポータルへ戻る。API 追加なし
- 純関数（web）: `newsSummaryLine` / `isNewsFresh` / `portalNewsPagePath` / `findNewsNeighbors`
- `portal:news` CLI: AI への指示を「emoji・title・summary・tags・body（## 何が変わった？ / ## 使い方 / ## ひとこと）」に変更、
  `parseAiNewsJson` を拡張、maxTokens 800 → 2000。AI 無しのときも `summary`・絵文字を付ける
- 記事（`D:\portal\news\items.json`、`source: "manual"`、変更前は `items.json.bak-20261125`）: 11 月まとめ・小さな改善・
  Backlog 連携・Backlog 自動更新・スレッド自動命名・テーマと Enter 送信ロック・案件タグ必須・利用料・引継ぎ `n make` の 9 本を追加

## 検証
- server `tests/portal-rules.test.mjs` 16 pass（新規 3 件）、web 全 1086 pass（新規 4 件）。server 全体の失敗 6 件は既存の Linux パス・権限前提
- items.json を dist の `normalizeNewsItems` に通し 10 件すべて新項目付きで読めることを確認
- `devrelay-build.cmd` で IIS 配置済み

## 反映
- サーバー再起動が必要（再起動前は emoji / summary / tags がサーバーで落とされ、一覧は本文先頭行で表示される）
- DB 変更なし・Agent の `u` 不要
