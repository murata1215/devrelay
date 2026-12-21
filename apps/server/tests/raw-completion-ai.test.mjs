// raw-completion Phase 2（Codex 経路の追加）の `ai` 選択に関する単体テスト。
// 外部 import ゼロの純粋関数（apps/server/src/services/raw-completion-ai.ts）を
// コンパイル済み dist から直接 import する（raw-completion-guard.test.mjs と同じ流儀）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RAW_AI_DEFAULT,
  isRawAi,
  resolveRawAi,
  decideRawAiGate,
  validateRawCodexModel,
  resolveRawEffort,
  decideRawEffortGate,
} from '../dist/services/raw-completion-ai.js';
import { AI_MODEL_CATALOG, RAW_EFFORTS } from '@devrelay/shared';

// ---- isRawAi ----

test('isRawAi: claude/codex は true', () => {
  assert.equal(isRawAi('claude'), true);
  assert.equal(isRawAi('codex'), true);
});

test('isRawAi: それ以外は false', () => {
  assert.equal(isRawAi('gemini'), false);
  assert.equal(isRawAi('devin'), false);
  assert.equal(isRawAi(''), false);
  assert.equal(isRawAi(undefined), false);
  assert.equal(isRawAi(null), false);
  assert.equal(isRawAi(123), false);
});

// ---- resolveRawAi ----

test('resolveRawAi: 未指定は既定値 claude', () => {
  const result = resolveRawAi(undefined);
  assert.deepEqual(result, { ok: true, ai: 'claude' });
  assert.equal(RAW_AI_DEFAULT, 'claude');
});

test('resolveRawAi: null / 空文字も既定値 claude', () => {
  assert.deepEqual(resolveRawAi(null), { ok: true, ai: 'claude' });
  assert.deepEqual(resolveRawAi(''), { ok: true, ai: 'claude' });
});

test('resolveRawAi: claude を明示指定できる', () => {
  assert.deepEqual(resolveRawAi('claude'), { ok: true, ai: 'claude' });
});

test('resolveRawAi: codex を指定できる', () => {
  assert.deepEqual(resolveRawAi('codex'), { ok: true, ai: 'codex' });
});

test('resolveRawAi: 不正値は ok:false でエラーメッセージを返す', () => {
  const result = resolveRawAi('gemini');
  assert.equal(result.ok, false);
  assert.match(result.error, /Invalid ai/);
});

test('resolveRawAi: 数値・オブジェクト等の非文字列も不正値扱い', () => {
  assert.equal(resolveRawAi(123).ok, false);
  assert.equal(resolveRawAi({}).ok, false);
  assert.equal(resolveRawAi(['codex']).ok, false);
});

// ---- decideRawAiGate ----

test('decideRawAiGate: ai=claude は availableAiTools/capability を一切見ずに常に ok', () => {
  const result = decideRawAiGate({ ai: 'claude', availableAiTools: [], hasCodexCapability: false });
  assert.deepEqual(result, { ok: true });
});

test('decideRawAiGate: ai=codex は availableAiTools に codex が無ければ NG', () => {
  const result = decideRawAiGate({ ai: 'codex', availableAiTools: ['claude'], hasCodexCapability: true });
  assert.equal(result.ok, false);
  assert.match(result.error, /Codex CLI/);
});

test('decideRawAiGate: ai=codex は capability 未申告なら NG（インストール済みでも）', () => {
  const result = decideRawAiGate({ ai: 'codex', availableAiTools: ['claude', 'codex'], hasCodexCapability: false });
  assert.equal(result.ok, false);
  assert.match(result.error, /raw-completion-codex 未対応|does not support raw-completion|'u'/);
});

test('decideRawAiGate: ai=codex は availableAiTools に codex を含み capability 申告済みなら ok', () => {
  const result = decideRawAiGate({ ai: 'codex', availableAiTools: ['claude', 'codex'], hasCodexCapability: true });
  assert.deepEqual(result, { ok: true });
});

test('decideRawAiGate: 旧 Agent が capability 未申告のまま ai=codex を無言実行しないよう必ず弾く', () => {
  // 「自動フォールバック禁止」の回帰テスト: availableAiTools に codex があっても capability が無ければ拒否する
  const result = decideRawAiGate({ ai: 'codex', availableAiTools: ['codex'], hasCodexCapability: false });
  assert.equal(result.ok, false);
});

// ---- validateRawCodexModel ----

const CATALOG_IDS = ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5', 'gpt-5.4', 'gpt-5.4-mini'];

test('validateRawCodexModel: 未指定は ok（CLI 既定モデルへフォールバック）', () => {
  assert.deepEqual(validateRawCodexModel(undefined, CATALOG_IDS), { ok: true });
  assert.deepEqual(validateRawCodexModel('', CATALOG_IDS), { ok: true });
});

test('validateRawCodexModel: terra/sol はカタログ内なので ok', () => {
  assert.deepEqual(validateRawCodexModel('gpt-5.6-terra', CATALOG_IDS), { ok: true });
  assert.deepEqual(validateRawCodexModel('gpt-5.6-sol', CATALOG_IDS), { ok: true });
});

// Phase 2.1: 軽量席（gpt-5.6-luna / claude-haiku-4-5）追加の動機で調査した結果、
// gpt-5.6-luna は Phase 2 時点のカタログに既に含まれていたと判明。この事実を回帰防止として固定する。
test('validateRawCodexModel: luna（軽量席）もカタログ内なので ok（Phase 2.1）', () => {
  assert.deepEqual(validateRawCodexModel('gpt-5.6-luna', CATALOG_IDS), { ok: true });
});

test('validateRawCodexModel: 実カタログ（packages/shared の AI_MODEL_CATALOG.codex）で sol/terra/luna が ok', () => {
  // テスト内の手書き CATALOG_IDS と実カタログの乖離を検出する（呼び出し元 raw-completion-api.ts は
  // 手書きリストではなく AI_MODEL_CATALOG.codex.map(m => m.id) を渡すため、実カタログでの検証が本番挙動に忠実）。
  const realCatalogIds = AI_MODEL_CATALOG.codex.map((m) => m.id);
  for (const model of ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna']) {
    assert.deepEqual(
      validateRawCodexModel(model, realCatalogIds),
      { ok: true },
      `${model} が実カタログで ok にならない: ${JSON.stringify(realCatalogIds)}`
    );
  }
});

// 2026-10-23: Codex モデル許可リストに GPT-6 世代3件（astra/sol/luna）を追加。
test('validateRawCodexModel: 実カタログ（AI_MODEL_CATALOG.codex）で GPT-6 世代3件が ok', () => {
  const realCatalogIds = AI_MODEL_CATALOG.codex.map((m) => m.id);
  for (const model of ['gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna']) {
    assert.deepEqual(
      validateRawCodexModel(model, realCatalogIds),
      { ok: true },
      `${model} が実カタログで ok にならない: ${JSON.stringify(realCatalogIds)}`
    );
  }
});

// 2026-12-21: GPT-6.3 Astra / 6.2 / 6.1 世代5件を追加（旧: gpt-6.1-sol は未追加で NG と固定していたテストを置換）。
test('validateRawCodexModel: 実カタログで GPT-6.3/6.2/6.1 世代5件が ok', () => {
  const realCatalogIds = AI_MODEL_CATALOG.codex.map((m) => m.id);
  for (const model of ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6.1-sol']) {
    assert.deepEqual(
      validateRawCodexModel(model, realCatalogIds),
      { ok: true },
      `${model} が実カタログで ok にならない: ${JSON.stringify(realCatalogIds)}`
    );
  }
});

test('validateRawCodexModel: 実カタログに無いモデル名（gpt-6.9-unknown）は NG', () => {
  const realCatalogIds = AI_MODEL_CATALOG.codex.map((m) => m.id);
  const result = validateRawCodexModel('gpt-6.9-unknown', realCatalogIds);
  assert.equal(result.ok, false);
  assert.match(result.error, /Unknown Codex model/);
});

test('validateRawCodexModel: カタログ外のモデル ID は NG', () => {
  const result = validateRawCodexModel('gpt-9.9-unknown', CATALOG_IDS);
  assert.equal(result.ok, false);
  assert.match(result.error, /Unknown Codex model/);
});

test('validateRawCodexModel: 危険文字を含む値は NG（catalog 一致チェックより先に弾く）', () => {
  for (const dangerous of ['gpt-5.6-terra"; rm -rf /', "gpt-5.6-terra'", 'gpt-5.6-terra\n', 'gpt-5.6 terra', 'gpt-5.6-terra$(x)']) {
    const result = validateRawCodexModel(dangerous, CATALOG_IDS);
    assert.equal(result.ok, false, `expected NG for ${JSON.stringify(dangerous)}`);
    assert.match(result.error, /unsafe characters/);
  }
});

test('validateRawCodexModel: Claude 側の許可リストには一切影響しない（関数自体が catalogIds を引数で受け取るだけ）', () => {
  // claude-opus-5 等の Claude モデル ID を codex カタログに対して検証すると NG になる
  // （catalogIds を呼び出し元が変えれば Claude 用にも使い回せるが、本関数は Codex 専用として呼ばれる想定）
  const result = validateRawCodexModel('claude-opus-5', CATALOG_IDS);
  assert.equal(result.ok, false);
});

// ---- resolveRawEffort（09-25 サイクル: effort 指定）----

test('resolveRawEffort: 未指定・null・空文字は ok:true, effort:undefined（後方互換）', () => {
  assert.deepEqual(resolveRawEffort(undefined, RAW_EFFORTS), { ok: true, effort: undefined });
  assert.deepEqual(resolveRawEffort(null, RAW_EFFORTS), { ok: true, effort: undefined });
  assert.deepEqual(resolveRawEffort('', RAW_EFFORTS), { ok: true, effort: undefined });
});

test('resolveRawEffort: 許可された5値はすべて ok', () => {
  for (const value of RAW_EFFORTS) {
    assert.deepEqual(resolveRawEffort(value, RAW_EFFORTS), { ok: true, effort: value });
  }
  assert.deepEqual(RAW_EFFORTS, ['low', 'medium', 'high', 'xhigh', 'max']);
});

test('resolveRawEffort: 許可リスト外の値は ok:false（Codex API が非対応と確認済みの none/minimal/ultra 含む）', () => {
  for (const invalid of ['none', 'minimal', 'ultra', 'LOW', 'Low', 'bogus']) {
    const result = resolveRawEffort(invalid, RAW_EFFORTS);
    assert.equal(result.ok, false, `expected NG for ${JSON.stringify(invalid)}`);
    assert.match(result.error, /Invalid effort/);
  }
});

test('resolveRawEffort: 数値・オブジェクト等の非文字列も不正値扱い', () => {
  assert.equal(resolveRawEffort(123, RAW_EFFORTS).ok, false);
  assert.equal(resolveRawEffort({}, RAW_EFFORTS).ok, false);
  assert.equal(resolveRawEffort(['low'], RAW_EFFORTS).ok, false);
});

// ---- decideRawEffortGate ----

test('decideRawEffortGate: effort 未指定なら capability 不問で常に ok', () => {
  assert.deepEqual(decideRawEffortGate({ effort: undefined, hasEffortCapability: false }), { ok: true });
  assert.deepEqual(decideRawEffortGate({ effort: undefined, hasEffortCapability: true }), { ok: true });
});

test('decideRawEffortGate: effort 指定 + capability 申告済みなら ok', () => {
  const result = decideRawEffortGate({ effort: 'low', hasEffortCapability: true });
  assert.deepEqual(result, { ok: true });
});

test('decideRawEffortGate: effort 指定 + capability 未申告なら NG（自動フォールバック禁止）', () => {
  const result = decideRawEffortGate({ effort: 'low', hasEffortCapability: false });
  assert.equal(result.ok, false);
  assert.match(result.error, /raw-completion effort|'u'/);
});
