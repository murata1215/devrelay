/**
 * 機能一覧 API（システム管理者限定）。
 *
 * 判断（残す/やめる/保留）とメモは記録するだけで、機能の動作は一切変えない。
 * 保存先は本人の UserSettings（`feature_decisions`、DB 変更なし）。
 */
import { FastifyInstance } from 'fastify';
import { authenticate } from './auth.js';
import { requireSystemAdmin, type MinimalRequest } from '../services/system-admin.js';
import { getUserSetting, setUserSetting, SettingKeys } from '../services/user-settings.js';
import { applyFeatureDecision, parseFeatureDecisions } from '../services/feature-catalog.js';
import { collectFeatureInventory, USAGE_WINDOW_DAYS } from '../services/feature-inventory.js';

/** 同じ人の保存が重なっても上書きで消えないように直列化する */
const saveQueues = new Map<string, Promise<unknown>>();

function enqueue<T>(userId: string, task: () => Promise<T>): Promise<T> {
  const run = (saveQueues.get(userId) ?? Promise.resolve()).then(task, task);
  saveQueues.set(userId, run.catch(() => undefined));
  return run;
}

export async function featuresApiRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);

  app.get('/api/features', async (request, reply) => {
    if (!requireSystemAdmin(request as unknown as MinimalRequest, reply)) return;
    const userId = (request as any).user.id as string;
    const [features, raw] = await Promise.all([
      collectFeatureInventory(userId),
      getUserSetting(userId, SettingKeys.FEATURE_DECISIONS),
    ]);
    return { features, decisions: parseFeatureDecisions(raw), windowDays: USAGE_WINDOW_DAYS };
  });

  app.put('/api/features/:id/decision', async (request, reply) => {
    if (!requireSystemAdmin(request as unknown as MinimalRequest, reply)) return;
    const userId = (request as any).user.id as string;
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { decision?: unknown; memo?: unknown };
    const result = await enqueue(userId, async () => {
      const current = parseFeatureDecisions(await getUserSetting(userId, SettingKeys.FEATURE_DECISIONS));
      const applied = applyFeatureDecision(current, id, body, new Date());
      if (applied.ok) {
        await setUserSetting(userId, SettingKeys.FEATURE_DECISIONS, JSON.stringify(applied.next));
      }
      return applied;
    });
    if (!result.ok) return reply.status(400).send({ error: result.error });
    return { decision: result.next[id] ?? null };
  });
}
