# 2026-12-05 案件タグを組織単位で選べるようにする（使わない／任意／必須）

## 背景・きっかけ

ユーザーからの指摘「案件表示するしないって設定でわけれない？」「任意の設定ってどっかでできたっけ？」
「組織設定に入れたいけど可能？」の3往復で方針を決めた。

チャット入力欄の上の「🏷 案件」欄（2026-11-19 サイクルで追加、`Session.usageCase`、コスト集計用）は、
これまで「使う／使わない」を出し分ける手段が無かった。唯一の制御は `DEVRELAY_USAGE_CASE_REQUIRED`
（既定 OFF、`'1'` で必須）というサーバー全体の環境変数 1 個だけで、欄自体を消すには `DEVRELAY_USAGE=0`
で Usage（コスト集計）機能ごと止めるしかなかった。

会社環境（TISA）では案件タグを必須にしたい一方、別の環境では「使わない」「任意のまま」を選びたい、
という要望があり、**組織（Organization）単位で `使わない / 任意 / 必須` の3択を選べる管理者設定**を追加した。

## 決めたこと

- 3択ひとつにまとめる設計にした（表示の有無と必須の有無を別々のトグルにしない）。
- 保存先は `Organization.usageCaseMode`（`String?`、null=未設定）。DB に1列追加が必要（0041）。
- 優先順位: **組織設定 → 新環境変数 `DEVRELAY_USAGE_CASE_MODE` → 旧環境変数
  `DEVRELAY_USAGE_CASE_REQUIRED=1`（'required' 読み替え） → 既定 'optional'**。
  判定は純関数 `decideUsageCaseMode()`（`services/usage-rules.ts`）に一本化。
- 旧 `DEVRELAY_USAGE_CASE_REQUIRED` は削除しない（会社環境が今まさに使っているため、組織設定を
  導入しても挙動を変えないフォールバックとして残す）。
- 組織未所属のユーザーには組織設定は届かず、環境変数側（新→旧→既定）がそのまま効く
  （`resolveOrgUsageCaseMode()` が未所属時に `null` を返し、`decideUsageCaseMode()` が次段へ進む）。
- 「誰の組織設定を見るか」は画面を見ている本人（`request.user`）の組織。他人のスレッドを覗いて
  いても、表示・必須の判定は閲覧者自身の組織ポリシーに従う。
- `ChatPage.tsx` / `LitePage.tsx` は無改造。`CaseTagBar` が `mode === 'hidden'` のとき自分で
  `null` を返して消えるだけなので、行数ピンのトリップワイヤ（`knowledge-source-guards.test.mjs`）
  も更新不要だった。

## 実装

| 内容 | ファイル |
|---|---|
| DB: `Organization.usageCaseMode String?` 追加 | `apps/server/prisma/schema.prisma`、`apps/server/db/changes/0041_organization_usage_case_mode.sql`、`INDEX.tsv`、`SCHEMA.sha256`、`zz1_verify.sql` |
| 優先順位の純関数 `decideUsageCaseMode()` | `apps/server/src/services/usage-rules.ts`（既存 `isUsageCaseRequired()` は無改造・内部フォールバックとして再利用） |
| 組織の `usageCaseMode` を読む（DB アクセスのみ、判定はしない） | `apps/server/src/services/usage-service.ts` `resolveOrgUsageCaseMode()` |
| 既存 Usage API に `mode` を合流 | `apps/server/src/routes/usage-api.ts`（`GET /api/usage/case-settings`・`GET /api/usage/sessions/:sessionId/case`。`required` フィールドは互換のため残し、追加で `mode` を返す） |
| 組織設定の読み書き API | `apps/server/src/routes/organization.ts` `GET /api/org/usage-case`（メンバー全員）・`PUT /api/org/usage-case`（admin のみ、`requireOrgAdmin()` 再利用） |
| WebUI クライアント | `apps/web/src/lib/api.ts`（`UsageCaseMode` 型、`usage.getCaseSettings()`/`getCase()` の戻り値に `mode` 追加、`org.getUsageCase()`/`setUsageCase()` 新設） |
| 設定画面（組織タブ・admin のみ） | `apps/web/src/pages/SettingsPage.tsx`（IP アクセス制限カードの直後に「案件タグ」カード。ラジオ4択: サーバー既定に従う／使わない／任意／必須） |
| 案件欄を隠す | `apps/web/src/components/CaseTagBar.tsx`（`ThreadCaseState.mode` 追加、`mode === 'hidden'` で `null` を返す） |

## 決めていない・やらなかったこと

- 個人ごとに自分の画面だけ案件欄を隠す設定（localStorage ベース）は今回入れていない。
  組織設定で `hidden` にできるため不要と判断した。将来必要になれば追加できる（サーバー変更ゼロ）。
- AI プロバイダー設定の組織強制（`aiModelDefaults`）とは別の専用カラムにした
  （JSON マップへの相乗りは、キー検証が AI 用に閉じており混乱の元になるため見送った）。

## 検証

- `cd apps/server && pnpm test` → 2536/2536 green（新規 `decideUsageCaseMode` ケース7件含む）
- `cd apps/web && pnpm test` → 1265/1265 green（既存のみ、行数ピン不変）
- `cd packages/shared && pnpm test` → 214/214 green（無関係・非退行確認）
- `pnpm build`（モノレポ全体）→ green。`grep -c 'require(' apps/web/dist/assets/index-*.js` → 0
- `npx prisma generate` 実行済み（Prisma Client に `usageCaseMode` 反映）
- 実機でのブラウザ確認・DB 適用は未実施（人間が実行する手順は後述。ビルド・テストのみ）

## DB 変更・適用手順

`apps/server/db/changes/0041_organization_usage_case_mode.sql` を人間が `psql` で適用する
（`doc/db-changes.md` の決まりどおり、アプリと同じロールで。superuser 不可）。

```bash
cd /opt/devrelay
set -a; . ./.env; set +a
psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -f apps/server/db/changes/0041_organization_usage_case_mode.sql
psql "$DATABASE_URL" -c "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'Organization' AND column_name = 'usageCaseMode';"
psql "$DATABASE_URL" -c "SELECT name, \"appliedAt\", \"appliedBy\" FROM \"DbChange\" WHERE name = '0041_organization_usage_case_mode.sql';"
pnpm --filter @devrelay/server restart:when-idle
```

会社サーバー（TISA）へ取り込むときも同じ SQL を同じ手順で流す（`doc/merge-notes.md` 参照）。
取り込み後、組織設定で「必須」を選べば `.env` の `DEVRELAY_USAGE_CASE_REQUIRED=1` を消してよい
（組織設定が優先されるため、残したままでも挙動は変わらない）。
