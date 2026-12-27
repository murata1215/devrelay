-- ============================================================
-- 0046 / 2026-12-27 / commit -
-- サイクル: タスク（定期実行）段階1
-- 内容: ScheduledTask / ScheduledTaskRun / ScheduledTaskEdit を新規作成（既存テーブルは変更しない）
-- 注意: 新規表のみ。backfill なし。DEVRELAY_TASKS=1 にする前に適用する
-- 適用ロール: アプリと同じロール（本番は devrelay_user）。postgres / superuser では流さない
--             （2026-11-11 の 42501 所有者ずれ事故の再発防止）
-- 適用: psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -f apps/server/db/changes/0046_scheduled_tasks.sql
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

CREATE TABLE IF NOT EXISTS "ScheduledTask" (
  "id"                  TEXT NOT NULL,
  "userId"              TEXT NOT NULL,
  "name"                TEXT NOT NULL,
  "description"         TEXT NOT NULL DEFAULT '',
  "prompt"              TEXT NOT NULL,
  "cron"                TEXT NOT NULL,
  "timezone"            TEXT NOT NULL DEFAULT 'Asia/Tokyo',
  "projectId"           TEXT NOT NULL,
  "graceMinutes"        INTEGER NOT NULL DEFAULT 180,
  "timeoutMinutes"      INTEGER NOT NULL DEFAULT 30,
  "enabled"             BOOLEAN NOT NULL DEFAULT true,
  "autoStoppedAt"       TIMESTAMP(3),
  "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
  "nextRunAt"           TIMESTAMP(3),
  "activeRunId"         TEXT,
  "deletedAt"           TIMESTAMP(3),
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"           TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ScheduledTask_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ScheduledTask_enabled_nextRunAt_idx" ON "ScheduledTask"("enabled", "nextRunAt");
CREATE INDEX IF NOT EXISTS "ScheduledTask_userId_idx" ON "ScheduledTask"("userId");

CREATE TABLE IF NOT EXISTS "ScheduledTaskRun" (
  "id"            TEXT NOT NULL,
  "taskId"        TEXT NOT NULL,
  "userId"        TEXT NOT NULL,
  "scheduledFor"  TIMESTAMP(3) NOT NULL,
  "trigger"       TEXT NOT NULL,
  "state"         TEXT NOT NULL DEFAULT 'pending',
  "outcome"       TEXT,
  "reason"        TEXT,
  "graceDeadline" TIMESTAMP(3) NOT NULL,
  "deadlineAt"    TIMESTAMP(3),
  "sentAt"        TIMESTAMP(3),
  "startedAt"     TIMESTAMP(3),
  "endedAt"       TIMESTAMP(3),
  "disconnectedAt" TIMESTAMP(3),
  "machineId"     TEXT,
  "projectId"     TEXT,
  "machineName"   TEXT,
  "projectName"   TEXT,
  "sessionId"     TEXT,
  "promptSent"    TEXT,
  "responseHead"  TEXT,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ScheduledTaskRun_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ScheduledTaskRun_taskId_scheduledFor_key" ON "ScheduledTaskRun"("taskId", "scheduledFor");
CREATE INDEX IF NOT EXISTS "ScheduledTaskRun_state_idx" ON "ScheduledTaskRun"("state");
CREATE INDEX IF NOT EXISTS "ScheduledTaskRun_taskId_createdAt_idx" ON "ScheduledTaskRun"("taskId", "createdAt");
CREATE INDEX IF NOT EXISTS "ScheduledTaskRun_sessionId_idx" ON "ScheduledTaskRun"("sessionId");

CREATE TABLE IF NOT EXISTS "ScheduledTaskEdit" (
  "id"        TEXT NOT NULL,
  "taskId"    TEXT NOT NULL,
  "userId"    TEXT NOT NULL,
  "field"     TEXT NOT NULL,
  "before"    TEXT NOT NULL,
  "after"     TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ScheduledTaskEdit_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ScheduledTaskEdit_taskId_createdAt_idx" ON "ScheduledTaskEdit"("taskId", "createdAt");

-- 適用記録
INSERT INTO "DbChange" ("name", "no", "appliedBy")
VALUES ('0046_scheduled_tasks.sql', 46, current_user)
ON CONFLICT ("name") DO NOTHING;
