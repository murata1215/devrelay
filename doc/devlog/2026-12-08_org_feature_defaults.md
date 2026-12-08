# 機能設定の組織単位化（2026-12-08）

## 背景・きっかけ
会社サーバーでクロスユーザー Team・会話の引き継ぎ・共用調査・公開共有リンクを切り替えるたびに
`.env` 編集と再起動が必要だった。組織タブ（案件タグと同じ場所）から管理者が切り替えたいという要望。

## 決めたこと
- 対象 8 キー: crossTeam / crossTeamPublish / crossAskResume / crossAskResumeTtlDays /
  crossAskResumeMaxTurns / sharedInvestigation / responseShare / shareTtlDays。
  `DEVRELAY_CROSS_TEAM_EXEC` は現状到達不可のため対象外
- 優先順位: 組織 → 環境変数 → 既定。共有リンク保存期間のみ **組織 → 個人 → env → 30**（ユーザー決定 B 案）
- どの組織を見るか: クロス機能は同一組織が強制されているので依頼者・所有者どちらでも同じ。
  共用調査と共有リンクはセッション/プロジェクト所有者
- DB は JSON 列 1 本（`allowedIpRanges`/`aiModelDefaults` と同じ方式）
- 公開共有リンクの閲覧時も所有者の組織設定を見る（当初案「発行時のみ判定」から変更。env だけで
  判定すると、組織 ON・env OFF のとき発行したリンクが 404 になるため）。組織で OFF にすると
  発行済みリンクも（1 分キャッシュ後に）閉じる
- 組織設定の読み取りに失敗した場合は環境変数のみにフォールバック（DB 未適用でも従来挙動）

## 実装
| 内容 | ファイル |
|---|---|
| 判定・適用値・部分更新 | `apps/server/src/services/org-feature-defaults.ts` |
| API | `apps/server/src/routes/organization.ts`（`GET/PUT /api/org/features`） |
| クロス機能の配線 | `cross-team-authz.ts` / `cross-ask-runner.ts` / `routes/api.ts` / `platforms/web.ts` / `document-api.ts` |
| 共有リンク | `response-share.ts`（`resolveSharePolicyForSession`）/ `response-share-rules.ts` / `response-split.ts` / `response-share-api.ts` |
| WebUI | `components/OrgFeatureSettings.tsx` / `pages/SettingsPage.tsx` / `lib/api.ts` |

## 検証
- `pnpm build` 全ワークスペース green、server 2696 / web 1296 green、`require(` 混入 0
- 実機確認（組織タブでの切り替え）は DB 適用・再起動後にユーザー側で実施

## DB 変更・適用手順
`0044_organization_feature_defaults.sql`（`Organization.featureDefaults TEXT`）。
```
cd /opt/devrelay && psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -f apps/server/db/changes/0044_organization_feature_defaults.sql
cd /opt/devrelay && pnpm restart:server
```

## ロールバック
`.env` に `DEVRELAY_ORG_FEATURE_DEFAULTS=0` を足して再起動（保存値は無視され env のみになる）。
