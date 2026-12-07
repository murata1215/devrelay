-- ============================================================
-- 0043 / 2026-12-07 / commit -
-- サイクル: プロジェクトモデル固定
-- 内容: Project.aiModel と Session.aiModel（どちらも TEXT・NULL 可）を追加。
--       プロジェクト単位（`l`）・スレッド単位（`l!`）でモデルを固定する。
-- 注意: 特記事項なし（単純な ADD COLUMN ×2。backfill なし）。
--       サーバー再起動より先に適用すること（列が無いと Project/Session の読み出しが失敗する）。
-- 適用ロール: アプリと同じロール（本番は devrelay_user）。postgres / superuser では流さない
-- 適用: psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -f apps/server/db/changes/0043_project_session_ai_model.sql
-- ============================================================
SET search_path TO public;
SET lock_timeout = '5s';
SET statement_timeout = '60s';

-- 台帳（どのファイルからでも単独適用できるよう、ヘッダで作る）
CREATE TABLE IF NOT EXISTS "DbChange" (
  "name"      TEXT NOT NULL,
  "no"        INTEGER NOT NULL,
  "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "appliedBy" TEXT,
  CONSTRAINT "DbChange_pkey" PRIMARY KEY ("name")
);

-- 誤爆ガード（3 段。apps/server/db/changes/README.md 参照）
DO $$
DECLARE app_role text;
BEGIN
  IF to_regclass('public."Machine"') IS NULL THEN
    RAISE EXCEPTION 'DevRelay の DB ではありません（public."Machine" が無い）。接続先 % を確認してください。新規 DB 構築はこのフォルダの担当外です（README.md 参照）', current_database();
  END IF;
  IF (SELECT usesuper FROM pg_user WHERE usename = current_user) THEN
    RAISE EXCEPTION 'superuser (%) では適用しないでください。アプリと同じロールに切り替えてから適用してください', current_user;
  END IF;
  SELECT tableowner INTO app_role FROM pg_tables WHERE schemaname = 'public' AND tablename = 'Machine';
  IF current_user <> app_role THEN
    RAISE EXCEPTION 'current_user=% は "Machine" の所有者 % と異なります', current_user, app_role;
  END IF;
END $$;

ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "aiModel" TEXT;
ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "aiModel" TEXT;

-- 適用記録
INSERT INTO "DbChange" ("name", "no", "appliedBy")
VALUES ('0043_project_session_ai_model.sql', 43, current_user)
ON CONFLICT ("name") DO NOTHING;
