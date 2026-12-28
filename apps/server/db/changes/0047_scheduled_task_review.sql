-- ============================================================
-- 0047 / 2026-12-28 / commit -
-- サイクル: タスクの MCP 登録（T2）
-- 内容: ScheduledTask.createdVia / reviewedAt と ScheduledTaskEdit.via を追加し、
--       MCP から登録して未確認のタスクが有効にならないことを CHECK 制約で保証する
-- 注意: 0046 の適用後に流す。backfill なし（既存の行は createdVia='web'）。サーバーの再起動より先に適用する
-- 適用ロール: アプリと同じロール（本番は devrelay_user）。postgres / superuser では流さない
-- 適用: psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -f apps/server/db/changes/0047_scheduled_task_review.sql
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

ALTER TABLE "ScheduledTask" ADD COLUMN IF NOT EXISTS "createdVia" TEXT NOT NULL DEFAULT 'web';
ALTER TABLE "ScheduledTask" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);
ALTER TABLE "ScheduledTaskEdit" ADD COLUMN IF NOT EXISTS "via" TEXT NOT NULL DEFAULT 'web';

-- MCP から登録して人が確認していないタスクは、有効にできない
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ScheduledTask_unreviewed_disabled_check' AND conrelid = 'public."ScheduledTask"'::regclass
  ) THEN
    ALTER TABLE "ScheduledTask" ADD CONSTRAINT "ScheduledTask_unreviewed_disabled_check"
      CHECK (NOT ("createdVia" = 'mcp' AND "reviewedAt" IS NULL AND "enabled"));
  END IF;
END $$;

-- 適用記録
INSERT INTO "DbChange" ("name", "no", "appliedBy")
VALUES ('0047_scheduled_task_review.sql', 47, current_user)
ON CONFLICT ("name") DO NOTHING;
