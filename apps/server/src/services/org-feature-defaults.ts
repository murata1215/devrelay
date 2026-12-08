/**
 * 機能設定の組織単位化（2026-12-08）
 *
 * クロスユーザー系・公開共有リンク系の機能設定を、組織（`Organization.featureDefaults`、
 * JSON 文字列）で上書きできるようにする。`org-ai-defaults.ts` と同じ
 * 「専用テーブルを作らず JSON 列」方式。
 *
 * 優先順位:
 * - 通常のキー: 組織 → 環境変数 → 既定（環境変数の既定極性は既存の `is*Enabled()` に残す）
 * - `shareTtlDays` のみ: 組織 → 個人設定 → 環境変数 → 既定 30 日
 *   （`response-share-rules.ts` の `resolveShareTtlDays()`）
 *
 * キルスイッチ `DEVRELAY_ORG_FEATURE_DEFAULTS`（既定 ON）を `0` にすると組織レイヤーを
 * 丸ごと無視し、環境変数のみの挙動に戻る。
 *
 * `resolveOrgFeatureDefaults()` / `resolveOrgFlag()` 以外は DB に触れない純粋関数
 * （import しているのも同じく純粋なルールモジュールのみ）。
 */

import { prisma } from '../db/client.js';
import { isCrossTeamEnabled, isCrossAskResumeEnabled } from './cross-team-guard.js';
import { isCrossTeamPublishEnabled } from './cross-team-publish.js';
import { resolveCrossAskResumeTtlMs, resolveCrossAskResumeMaxTurns } from './cross-ask-resume-rules.js';
import { isSharedInvestigationEnabled } from './shared-investigation-rules.js';
import { isResponseShareEnabled, resolveShareTtlDays } from './response-share-rules.js';

/** boolean の設定キー */
export const ORG_FEATURE_BOOLEAN_KEYS = [
  'crossTeam',
  'crossTeamPublish',
  'crossAskResume',
  'sharedInvestigation',
  'responseShare',
] as const;

/** 数値の設定キーと許容範囲（`allowZero` は 0 = 無効化を意味するキー） */
export const ORG_FEATURE_NUMBER_KEYS = {
  crossAskResumeTtlDays: { min: 1, max: 365, allowZero: true },
  crossAskResumeMaxTurns: { min: 2, max: 500, allowZero: true },
  shareTtlDays: { min: 1, max: 365, allowZero: false },
} as const;

export type OrgFeatureBooleanKey = (typeof ORG_FEATURE_BOOLEAN_KEYS)[number];
export type OrgFeatureNumberKey = keyof typeof ORG_FEATURE_NUMBER_KEYS;
export type OrgFeatureKey = OrgFeatureBooleanKey | OrgFeatureNumberKey;

export type OrgFeatureDefaults = { [K in OrgFeatureBooleanKey]?: boolean } & { [K in OrgFeatureNumberKey]?: number };

/** 指定キーが boolean 設定キーかどうか */
export function isOrgFeatureBooleanKey(key: string): key is OrgFeatureBooleanKey {
  return (ORG_FEATURE_BOOLEAN_KEYS as readonly string[]).includes(key);
}

/** 指定キーが数値設定キーかどうか */
export function isOrgFeatureNumberKey(key: string): key is OrgFeatureNumberKey {
  return Object.prototype.hasOwnProperty.call(ORG_FEATURE_NUMBER_KEYS, key);
}

/** キー・値が組織設定として妥当かどうか（boolean は真偽値のみ、数値は整数かつ範囲内） */
export function isValidOrgFeatureValue(key: string, value: unknown): boolean {
  if (isOrgFeatureBooleanKey(key)) return typeof value === 'boolean';
  if (isOrgFeatureNumberKey(key)) {
    if (typeof value !== 'number' || !Number.isInteger(value)) return false;
    const range = ORG_FEATURE_NUMBER_KEYS[key];
    if (value === 0) return range.allowZero;
    return value >= range.min && value <= range.max;
  }
  return false;
}

/** 妥当なキー・値だけを残す（不明なキー・不正値は無視） */
export function sanitizeOrgFeatureDefaults(input: Record<string, unknown>): OrgFeatureDefaults {
  const result: Record<string, boolean | number> = {};
  for (const [key, value] of Object.entries(input)) {
    if (isValidOrgFeatureValue(key, value)) result[key] = value as boolean | number;
  }
  return result as OrgFeatureDefaults;
}

/** `Organization.featureDefaults` をパースする。壊れた値は空扱い（fail-open = 環境変数に従う） */
export function parseOrgFeatureDefaults(raw: string | null | undefined): OrgFeatureDefaults {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    return sanitizeOrgFeatureDefaults(obj as Record<string, unknown>);
  } catch {
    return {};
  }
}

/** 保存用の JSON 文字列に変換する。何も無ければ null（「未設定は null」方針） */
export function serializeOrgFeatureDefaults(map: Record<string, unknown>): string | null {
  const clean = sanitizeOrgFeatureDefaults(map);
  return Object.keys(clean).length === 0 ? null : JSON.stringify(clean);
}

/** 組織レイヤー全体のキルスイッチ（既定 ON、`'0'` のときだけ無効） */
export function isOrgFeatureControlEnabled(raw: string | undefined): boolean {
  return raw !== '0';
}

/** boolean 設定の実効値: 組織の指定があれば組織、無ければ環境変数側の判定結果 */
export function decideOrgFlag(orgValue: boolean | undefined, envValue: boolean): boolean {
  return orgValue ?? envValue;
}

/**
 * 数値設定の「raw 文字列」を決める。組織の指定があればそれを、無ければ環境変数の raw を返す。
 * 呼び出し側は既存のパーサ（`resolveCrossAskResumeTtlMs()` 等）にそのまま渡す
 * （clamp・既定値のロジックを二重に持たないため）。
 */
export function pickOrgNumberRaw(orgValue: number | undefined, envRaw: string | undefined): string | undefined {
  return orgValue !== undefined ? String(orgValue) : envRaw;
}

/** 画面に出す「実際の適用値」（組織設定 → 環境変数 → 既定の順で解決したもの） */
export type EffectiveOrgFeatures = Record<OrgFeatureBooleanKey, boolean> & Record<OrgFeatureNumberKey, number>;

/**
 * 組織設定と環境変数から実際の適用値を計算する。数値は 0 = 無効（resume の TTL/往復数のみ）。
 * `shareTtlDays` は組織未設定の場合サーバー既定を返す（各自の個人設定があればそちらが優先される）。
 */
export function computeEffectiveOrgFeatures(
  org: OrgFeatureDefaults,
  env: Record<string, string | undefined>,
): EffectiveOrgFeatures {
  return {
    crossTeam: decideOrgFlag(org.crossTeam, isCrossTeamEnabled(env.DEVRELAY_CROSS_TEAM)),
    crossTeamPublish: decideOrgFlag(org.crossTeamPublish, isCrossTeamPublishEnabled(env.DEVRELAY_CROSS_TEAM_PUBLISH)),
    crossAskResume: decideOrgFlag(org.crossAskResume, isCrossAskResumeEnabled(env.DEVRELAY_CROSS_ASK_RESUME)),
    sharedInvestigation: decideOrgFlag(org.sharedInvestigation, isSharedInvestigationEnabled(env.DEVRELAY_SHARED_INVESTIGATION)),
    responseShare: decideOrgFlag(org.responseShare, isResponseShareEnabled(env.DEVRELAY_RESPONSE_SHARE)),
    crossAskResumeTtlDays: resolveCrossAskResumeTtlMs(pickOrgNumberRaw(org.crossAskResumeTtlDays, env.DEVRELAY_CROSS_ASK_RESUME_TTL_DAYS)) / (24 * 60 * 60 * 1000),
    crossAskResumeMaxTurns: resolveCrossAskResumeMaxTurns(pickOrgNumberRaw(org.crossAskResumeMaxTurns, env.DEVRELAY_CROSS_ASK_RESUME_MAX_TURNS)),
    shareTtlDays: resolveShareTtlDays(env.DEVRELAY_SHARE_TTL_DAYS, null, org.shareTtlDays),
  };
}

/**
 * `PUT /api/org/features` の部分更新を適用する。`null` は「未設定に戻す」。
 * 不明なキー・不正な値が 1 つでもあれば何も変えずにエラーキーを返す。
 */
export function applyOrgFeaturePatch(
  current: OrgFeatureDefaults,
  patch: Record<string, unknown>,
): { ok: true; next: OrgFeatureDefaults } | { ok: false; key: string } {
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (!isOrgFeatureBooleanKey(key) && !isOrgFeatureNumberKey(key)) return { ok: false, key };
    if (value === null) {
      delete next[key];
      continue;
    }
    if (!isValidOrgFeatureValue(key, value)) return { ok: false, key };
    next[key] = value;
  }
  return { ok: true, next: next as OrgFeatureDefaults };
}

/**
 * 指定ユーザーの組織設定を考慮した boolean フラグの実効値（`resolveOrgFeatureDefaults` + `decideOrgFlag`）。
 * `envValue` は呼び出し側が既存の `is*Enabled(process.env.X)` で解決して渡す。
 */
export async function resolveOrgFlag(userId: string, key: OrgFeatureBooleanKey, envValue: boolean): Promise<boolean> {
  return decideOrgFlag((await resolveOrgFeatureDefaults(userId))[key], envValue);
}

/**
 * 指定ユーザーが所属する組織の機能設定を解決する（1 クエリ）。
 * 組織未所属・キルスイッチ OFF は `{}`。読み取り失敗（DB マイグレーション未適用等）も
 * `{}` にフォールバックし、環境変数のみの従来挙動を保つ。
 */
export async function resolveOrgFeatureDefaults(userId: string): Promise<OrgFeatureDefaults> {
  if (!isOrgFeatureControlEnabled(process.env.DEVRELAY_ORG_FEATURE_DEFAULTS)) return {};
  try {
    const membership = await prisma.organizationMember.findUnique({
      where: { userId },
      select: { organization: { select: { featureDefaults: true } } },
    });
    return parseOrgFeatureDefaults(membership?.organization.featureDefaults);
  } catch (err) {
    console.warn('⚠️ org feature defaults unavailable (falling back to env):', (err as Error).message);
    return {};
  }
}
