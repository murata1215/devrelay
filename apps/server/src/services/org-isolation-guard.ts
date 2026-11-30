/**
 * サイクルO1 段階0（2026-12-01）: サイクルO0（`doc/org-isolation-survey.md`）で確認した
 * 実在する組織越境経路5件を塞ぐための純関数群。
 *
 * 外部 import ゼロ（DB/ネットワーク非依存）に保ち、コンパイル済み dist を直接
 * `node --test` から import して単体検証できるようにする
 * （`thread-target-guard.ts` / `system-admin.ts` と同じ流儀）。
 *
 * 各関数は `enabled:false`（キルスイッチ OFF）のとき必ず「本サイクル導入前と同一の結果」を
 * 返す。本モジュール自体は `organizationId` の概念を一切持たない（段階0はカラム追加をしない）。
 */

/** キルスイッチ。既定 ON（'0' が明示されたときのみ無効、`isWebCommandTargetEnabled` 等と同じ流儀）。 */
export function isOrgIsolationFixesEnabled(raw: string | undefined): boolean {
  return raw !== '0';
}

// -----------------------------------------------------------------------------
// 1. ツール承認の横取り
// -----------------------------------------------------------------------------

/**
 * `handleToolApprovalUserResponse()` の呼び出し元が `actorUserId` を渡した場合に、
 * pending の持ち主と一致するかを判定する。
 *
 * - `enabled:false` → 常に `proceed`（従来どおり誰でも応答できる）
 * - `actorUserId` 未指定（Discord/Telegram 等、呼び出し元が userId を持たない）→ `proceed`
 *   （bot 経路の挙動を変えないための意図的な fail-open）
 * - `pendingUserId` が未解決（`machine.userId` が取れなかった極端なケース）→ `proceed`
 *   （ここで拒否すると誰も承認できず AI ターンが 12 時間タイムアウトまでハングするため）
 * - それ以外は厳密一致のみ `proceed`、不一致は `deny`
 */
export function decideApprovalActor(input: {
  enabled: boolean;
  pendingUserId?: string | null;
  actorUserId?: string | null;
}): { action: 'proceed' } | { action: 'deny' } {
  if (!input.enabled) return { action: 'proceed' };
  if (!input.actorUserId) return { action: 'proceed' };
  if (!input.pendingUserId) return { action: 'proceed' };
  if (input.pendingUserId !== input.actorUserId) return { action: 'deny' };
  return { action: 'proceed' };
}

/**
 * WebUI の `chatId`（`web:<userId>:<tabId>` / `mcp:<userId>:<sessionId>` /
 * `mcpask:<userId>:<askId>`）から userId 部分を取り出す。
 * 形式に一致しなければ null（Discord/Telegram の chatId 等は対象外）。
 */
export function parseClientChatIdUserId(chatId: string): string | null {
  const prefixes = ['web:', 'mcp:', 'mcpask:'];
  for (const prefix of prefixes) {
    if (chatId.startsWith(prefix)) {
      const rest = chatId.slice(prefix.length);
      const userId = rest.split(':')[0];
      return userId && userId.length > 0 ? userId : null;
    }
  }
  return null;
}

/** `broadcastToolApprovalToWeb()` が参加者 0 件のときに取るべき配信方針。 */
export type ApprovalFallbackPlan =
  | { mode: 'owner'; targets: string[] }
  | { mode: 'broadcast'; targets: string[] }
  | { mode: 'none'; targets: [] };

/**
 * セッション参加者が見つからない（サーバー再起動直後・ChannelSession 未復元等）ときの
 * フォールバック配信先を決める。
 *
 * - `enabled:false` → 従来どおり全 Web クライアントへ配信（`mode:'broadcast'`）
 * - `ownerUserId` が分かる → そのユーザーの全タブ（`allChatIds` を `parseClientChatIdUserId` で絞る）
 * - `ownerUserId` が分からない → 誰にも送らない（`mode:'none'`。履歴表示用の通知等、
 *   所有者不明のまま全体配信するより「届かない」方が安全という判断）
 */
export function decideApprovalFallbackTargets(input: {
  enabled: boolean;
  ownerUserId?: string | null;
  allChatIds: string[];
}): ApprovalFallbackPlan {
  if (!input.enabled) return { mode: 'broadcast', targets: input.allChatIds };
  if (!input.ownerUserId) return { mode: 'none', targets: [] };
  const targets = input.allChatIds.filter((chatId) => parseClientChatIdUserId(chatId) === input.ownerUserId);
  return { mode: 'owner', targets };
}

// -----------------------------------------------------------------------------
// 2. Agent WS のなりすまし
// -----------------------------------------------------------------------------

/** `DEVRELAY_AGENT_FRAME_MISMATCH` の解釈。既定 'normalize'。不正な値も安全側の 'normalize' として扱う。 */
export type AgentFrameMismatchPolicy = 'normalize' | 'reject';

export function resolveAgentFrameMismatchPolicy(raw: string | undefined): AgentFrameMismatchPolicy {
  return raw === 'reject' ? 'reject' : 'normalize';
}

export type AgentFrameDecision =
  | { action: 'accept'; machineId: string | null; mismatched: boolean }
  | { action: 'reject'; reason: 'unauthenticated' | 'machine-mismatch' };

/**
 * Agent WS の各フレームについて、認証済み machineId（WS 接続時に `agent:connect` で確定した
 * closure 値）と自己申告の `payload.machineId` を照合する。
 *
 * - `enabled:false` → 常に `accept`（payload の値をそのまま使う、本サイクル導入前と同一）
 * - `frameType === 'agent:connect'` → 常に `accept`（唯一の認証入口。認証前なので照合しない）
 * - 未認証（`authenticatedMachineId === null`）で `agent:connect` 以外 → `reject('unauthenticated')`
 * - `payloadMachineId` が欠落/空文字/空白のみ → 認証済み値で補完（`accept`、`mismatched:false`）
 * - 非空で一致 → `accept`、`mismatched:false`
 * - 非空で不一致 →
 *   - `mismatchPolicy:'normalize'`（既定）→ 認証済み値で上書きして `accept`、`mismatched:true`
 *     （実測: インストーラ提供機は `config.machineId` が常に空文字、`devrelay setup` 提供機は
 *     ローカル生成 nanoid を送り続ける。これを reject すると AI 応答が届かなくなる既存事故パターンのため、
 *     既定は「信用せず上書き」にする）
 *   - `mismatchPolicy:'reject'` → `reject('machine-mismatch')`
 */
export function decideAgentFrame(input: {
  enabled: boolean;
  frameType: string;
  authenticatedMachineId: string | null;
  payloadMachineId?: string | null;
  mismatchPolicy: AgentFrameMismatchPolicy;
}): AgentFrameDecision {
  if (!input.enabled) {
    return { action: 'accept', machineId: input.payloadMachineId ?? null, mismatched: false };
  }
  if (input.frameType === 'agent:connect') {
    return { action: 'accept', machineId: input.authenticatedMachineId, mismatched: false };
  }
  if (!input.authenticatedMachineId) {
    return { action: 'reject', reason: 'unauthenticated' };
  }
  const payloadValue = input.payloadMachineId?.trim();
  if (!payloadValue) {
    return { action: 'accept', machineId: input.authenticatedMachineId, mismatched: false };
  }
  if (payloadValue === input.authenticatedMachineId) {
    return { action: 'accept', machineId: input.authenticatedMachineId, mismatched: false };
  }
  if (input.mismatchPolicy === 'reject') {
    return { action: 'reject', reason: 'machine-mismatch' };
  }
  return { action: 'accept', machineId: input.authenticatedMachineId, mismatched: true };
}

// -----------------------------------------------------------------------------
// 4. bot トークンの取り違え
// -----------------------------------------------------------------------------

export type BotTokenSource = 'legacy' | 'owner-setting' | 'sole-setting' | 'env' | 'none';
export type BotTokenWarning = null | 'owner-token-missing' | 'ambiguous-candidates' | 'implicit-sole-owner';

/**
 * Discord/Telegram の bot トークンをどこから読むかを決める。
 *
 * - `enabled:false` → 常に `'legacy'`（従来どおり `findFirst({ where: { key } })` を使う）
 * - `ownerEmailConfigured:true` → その人の設定が見つかれば `'owner-setting'`、
 *   見つからなければ `'env'`（警告 `'owner-token-missing'`）
 * - `ownerEmailConfigured:false`（`DEVRELAY_BOT_OWNER_EMAIL` 未設定）:
 *   - 候補 0 人 → `'env'`（警告なし、現行と同一）
 *   - 候補 1 人 → `'sole-setting'`（＝現行と同一の結果。警告 `'implicit-sole-owner'` で
 *     owner 設定を促す）
 *   - 候補 2 人以上 → `'env'`（DB は使わない。`hasEnvToken:false` なら結局 `'none'` になる。
 *     警告 `'ambiguous-candidates'`）
 */
export function decideBotTokenSource(input: {
  enabled: boolean;
  ownerEmailConfigured: boolean;
  ownerTokenFound: boolean;
  candidateUserCount: number;
  hasEnvToken: boolean;
}): { source: BotTokenSource; warn: BotTokenWarning } {
  if (!input.enabled) return { source: 'legacy', warn: null };

  if (input.ownerEmailConfigured) {
    if (input.ownerTokenFound) return { source: 'owner-setting', warn: null };
    return { source: input.hasEnvToken ? 'env' : 'none', warn: 'owner-token-missing' };
  }

  if (input.candidateUserCount === 0) {
    return { source: input.hasEnvToken ? 'env' : 'none', warn: null };
  }
  if (input.candidateUserCount === 1) {
    return { source: 'sole-setting', warn: 'implicit-sole-owner' };
  }
  return { source: input.hasEnvToken ? 'env' : 'none', warn: 'ambiguous-candidates' };
}

// -----------------------------------------------------------------------------
// 5. inflight の見出し混入
// -----------------------------------------------------------------------------

/**
 * inflight の busy 詳細（スレッド見出し）を、このセッションの持ち主について表示してよいかを判定する。
 *
 * - `enabled:false` → 常に true（従来どおり全セッションの見出しを表示する）
 * - `allowedUserIds`（`DEVRELAY_SYSTEM_ADMIN_EMAILS` に一致する User.id の集合）に
 *   `sessionUserId` が含まれる場合のみ true
 * - `sessionUserId` が null、または `allowedUserIds` が空 → false（fail-closed）
 */
export function decideLabelVisible(input: {
  enabled: boolean;
  sessionUserId: string | null;
  allowedUserIds: string[];
}): boolean {
  if (!input.enabled) return true;
  if (!input.sessionUserId) return false;
  if (input.allowedUserIds.length === 0) return false;
  return input.allowedUserIds.includes(input.sessionUserId);
}
