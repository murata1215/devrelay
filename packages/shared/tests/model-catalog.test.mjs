// #353: packages/shared/src/constants.ts の AI_MODEL_CATALOG / UTILITY_MODEL_ANTHROPIC のテスト
// （コンパイル済み dist を直接 import、node:test）。
// Claude Fable 5.1 追加時の回帰防止 + 「ID 重複」「危険文字混入」「内部ユーティリティモデルの
// 意図しない書き換え」を仕組みで検出する。

import test from 'node:test';
import assert from 'node:assert/strict';
import { AI_MODEL_CATALOG, UTILITY_MODEL_ANTHROPIC, isUnsafeModelId, isModelSelectableAiTool } from '../dist/constants.js';

test('claude カタログに claude-fable-5-1 が存在する', () => {
  const ids = AI_MODEL_CATALOG.claude.map((m) => m.id);
  assert.ok(ids.includes('claude-fable-5-1'), `claude-fable-5-1 が見つからない: ${JSON.stringify(ids)}`);
});

test('claude カタログの先頭が claude-opus-5-6 で、Opus 5.5 も残っている（Opus 5.6 追加サイクル、2026-12-23）', () => {
  const ids = AI_MODEL_CATALOG.claude.map((m) => m.id);
  assert.ok(ids.includes('claude-opus-5-6'), `claude-opus-5-6 が見つからない: ${JSON.stringify(ids)}`);
  assert.ok(ids.includes('claude-opus-5-5'));
  assert.ok(ids.indexOf('claude-opus-5-6') < ids.indexOf('claude-opus-5-5'));
});

test('claude カタログに claude-sonnet-5-6 が Sonnet 5.5 より前にある（2026-12-23）', () => {
  const ids = AI_MODEL_CATALOG.claude.map((m) => m.id);
  assert.ok(ids.includes('claude-sonnet-5-6'));
  assert.ok(ids.indexOf('claude-sonnet-5-6') < ids.indexOf('claude-sonnet-5-5'));
});

test('gemini カタログに gemini-helium が存在する（2026-12-23 実測）', () => {
  assert.ok(AI_MODEL_CATALOG.gemini.some((m) => m.id === 'gemini-helium'));
});

test('claude カタログに claude-opus-5-5 が存在する（Opus 5.5 追加サイクル）', () => {
  const ids = AI_MODEL_CATALOG.claude.map((m) => m.id);
  assert.ok(ids.includes('claude-opus-5-5'), `claude-opus-5-5 が見つからない: ${JSON.stringify(ids)}`);
});

test('claude カタログに claude-sonnet-5-5 / claude-haiku-5-5 / claude-fable-5-2 が存在する（Sonnet 5.5 モデル名洗い替えサイクル、2026-11-26）', () => {
  const ids = AI_MODEL_CATALOG.claude.map((m) => m.id);
  for (const id of ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']) {
    assert.ok(ids.includes(id), `${id} が見つからない: ${JSON.stringify(ids)}`);
  }
});

test('claude カタログから既存モデルが削除されていない（#353/Opus 5.5 追加サイクル/Sonnet 5.5 洗い替えサイクル時点で削除対象は0件）', () => {
  const ids = AI_MODEL_CATALOG.claude.map((m) => m.id);
  const expectedRetained = [
    'claude-fable-5-2',
    'claude-opus-5-5',
    'claude-sonnet-5-5',
    'claude-haiku-5-5',
    'claude-fable-5-1',
    'claude-fable-5',
    'claude-opus-5',
    'claude-opus-4-8',
    'claude-sonnet-5',
    'claude-haiku-4-5',
    'opus',
    'sonnet',
    'haiku',
  ];
  for (const id of expectedRetained) {
    assert.ok(ids.includes(id), `既存モデル ${id} が削除されている`);
  }
});

test('全ツールの全モデル ID が isUnsafeModelId() を通過する（危険文字を含まない）', () => {
  const offenders = [];
  for (const [tool, models] of Object.entries(AI_MODEL_CATALOG)) {
    for (const m of models) {
      if (isUnsafeModelId(m.id)) {
        offenders.push(`${tool}:${m.id}`);
      }
    }
  }
  assert.deepEqual(offenders, [], `危険文字を含む ID: ${JSON.stringify(offenders)}`);
});

test('各ツール内でモデル ID が重複していない', () => {
  const dupes = [];
  for (const [tool, models] of Object.entries(AI_MODEL_CATALOG)) {
    const ids = models.map((m) => m.id);
    const seen = new Set();
    for (const id of ids) {
      if (seen.has(id)) dupes.push(`${tool}:${id}`);
      seen.add(id);
    }
  }
  assert.deepEqual(dupes, [], `重複 ID: ${JSON.stringify(dupes)}`);
});

test('UTILITY_MODEL_ANTHROPIC は #353 時点の値から変更されていない（値の意図しない変更を検出）', () => {
  // #353: 7箇所のハードコードをこの定数に集約したのみで、モデル自体の差し替えは別サイクル。
  // 値が変わった場合は、集約元7箇所すべてが temperature を渡している点を再確認すること
  // （temperature は Claude Opus 4.7 以降で 400 エラーになる）。
  assert.equal(UTILITY_MODEL_ANTHROPIC, 'claude-haiku-4-5-20251001');
});

test('UTILITY_MODEL_ANTHROPIC はユーザー選択可能な AI_MODEL_CATALOG.claude と独立している', () => {
  // ユーザー向けカタログに含まれていても含まれていなくても構わない（別軸の定数であることの確認）。
  assert.equal(typeof UTILITY_MODEL_ANTHROPIC, 'string');
  assert.ok(UTILITY_MODEL_ANTHROPIC.length > 0);
});

// raw-completion Phase 2.1（軽量席 gpt-5.6-luna / claude-haiku-4-5 追加の調査）: 両モデルとも
// この時点で既にカタログに含まれていたと判明。回帰防止として固定する。
test('codex カタログに gpt-5.6-luna が存在する（raw-completion Phase 2.1 の軽量席用）', () => {
  const ids = AI_MODEL_CATALOG.codex.map((m) => m.id);
  assert.ok(ids.includes('gpt-5.6-luna'), `gpt-5.6-luna が見つからない: ${JSON.stringify(ids)}`);
});

test('codex カタログに sol/terra/luna の3席が揃っている', () => {
  const ids = AI_MODEL_CATALOG.codex.map((m) => m.id);
  for (const id of ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna']) {
    assert.ok(ids.includes(id), `${id} が見つからない: ${JSON.stringify(ids)}`);
  }
});

// 2026-10-23: GPT-6 世代3件（astra/sol/luna）を追加。uso8m / 本機の codex-cli 実測で
// visibility==='list' を確認済み（詳細は AI_MODEL_CATALOG.codex 直上のコメント参照）。
test('codex カタログに GPT-6 世代3件（astra/sol/luna）が存在する', () => {
  const ids = AI_MODEL_CATALOG.codex.map((m) => m.id);
  for (const id of ['gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna']) {
    assert.ok(ids.includes(id), `${id} が見つからない: ${JSON.stringify(ids)}`);
  }
});

test('codex カタログに GPT-6 追加後も既存6件（GPT-5.6/5.5/5.4 世代）が残っている', () => {
  const ids = AI_MODEL_CATALOG.codex.map((m) => m.id);
  for (const id of ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5', 'gpt-5.4', 'gpt-5.4-mini']) {
    assert.ok(ids.includes(id), `${id} が見つからない（削除事故の回帰）: ${JSON.stringify(ids)}`);
  }
});

test('codex カタログは GPT-6 世代（6.3/6.2/6.1/6）が GPT-5.6 世代より前に並んでいる', () => {
  const ids = AI_MODEL_CATALOG.codex.map((m) => m.id);
  assert.deepEqual(
    ids.slice(0, 8),
    ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna'],
    `先頭8件の並びが想定と異なる: ${JSON.stringify(ids)}`,
  );
});

// 2026-12-12: FMVD52001 の codex（更新後）の models_cache.json で visibility==='list' を確認して追加。
test('codex カタログに GPT-6.3 Astra / 6.2 / 6.1 世代が存在する', () => {
  const ids = AI_MODEL_CATALOG.codex.map((m) => m.id);
  for (const id of ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6.1-sol']) {
    assert.ok(ids.includes(id), `${id} が見つからない: ${JSON.stringify(ids)}`);
  }
});

test('claude カタログに claude-haiku-4-5 が存在する（raw-completion Phase 2.1 の軽量席用）', () => {
  const ids = AI_MODEL_CATALOG.claude.map((m) => m.id);
  assert.ok(ids.includes('claude-haiku-4-5'), `claude-haiku-4-5 が見つからない: ${JSON.stringify(ids)}`);
});

// Devin モデルカタログ更新サイクル（2026-09-28）: devin 3000.6.14 実機で
// `devin models list --format json` を再実測し 13件→24件（削除0件）に更新。
// 値は slug か alias のみで family_uid は含めない方針のため、'_' を含む値がないことも併せて検査する。
// 2026-11-26 追記: Sonnet 5.5 モデル名洗い替えサイクルで Claude 系ファミリー3件を純増（24件→27件、削除0件）。
test('devin カタログは実測27件である', () => {
  assert.equal(AI_MODEL_CATALOG.devin.length, 27, `devin カタログの件数が想定と異なる: ${JSON.stringify(AI_MODEL_CATALOG.devin.map((m) => m.id))}`);
});

test('devin カタログに実測27件のIDがすべて含まれる', () => {
  const ids = AI_MODEL_CATALOG.devin.map((m) => m.id);
  const expected = [
    'adaptive',
    'opus',
    'claude-fable-5.2',
    'claude-opus-5.5',
    'claude-opus-5',
    'claude-fable-5.1',
    'sonnet',
    'claude-sonnet-5.5',
    'claude-sonnet-5',
    'haiku',
    'claude-haiku-5.5',
    'claude-haiku-4.5',
    'gpt',
    'gpt-6-sol',
    'gpt-6-astra',
    'gpt-6-luna',
    'gpt-5.6-terra',
    'gpt-5.6-luna',
    'codex',
    'gpt-5.3-codex',
    'gemini',
    'gemini-3.8-flash',
    'gemini-3.1-pro',
    'swe',
    'swe-2',
    'glm-5.3',
    'deepseek-v4.1-flash',
  ];
  assert.deepEqual(ids, expected, `devin カタログの内容が想定と異なる: ${JSON.stringify(ids)}`);
});

test('devin カタログから gpt-5.5（非 alias・削除対象）が削除されている', () => {
  const ids = AI_MODEL_CATALOG.devin.map((m) => m.id);
  assert.ok(!ids.includes('gpt-5.5'), `gpt-5.5 が削除されずに残っている: ${JSON.stringify(ids)}`);
});

test('devin カタログの ID は family_uid 形式（アンダースコア含む）を含まない', () => {
  const offenders = AI_MODEL_CATALOG.devin.map((m) => m.id).filter((id) => id.includes('_'));
  assert.deepEqual(offenders, [], `family_uid らしき ID が混入している: ${JSON.stringify(offenders)}`);
});

test('devin カタログに claude-opus-5.5 / gpt-6-sol が存在する（2026-09-28 実測サイクル）', () => {
  const ids = AI_MODEL_CATALOG.devin.map((m) => m.id);
  assert.ok(ids.includes('claude-opus-5.5'), `claude-opus-5.5 が見つからない: ${JSON.stringify(ids)}`);
  assert.ok(ids.includes('gpt-6-sol'), `gpt-6-sol が見つからない: ${JSON.stringify(ids)}`);
});

test('devin カタログに claude-sonnet-5.5 / claude-haiku-5.5 / claude-fable-5.2 が存在する（Sonnet 5.5 モデル名洗い替えサイクル、2026-11-26 実測）', () => {
  const ids = AI_MODEL_CATALOG.devin.map((m) => m.id);
  for (const id of ['claude-sonnet-5.5', 'claude-haiku-5.5', 'claude-fable-5.2']) {
    assert.ok(ids.includes(id), `${id} が見つからない: ${JSON.stringify(ids)}`);
  }
});

test('devin カタログは各エイリアスの現在の解決先 family slug も併記している', () => {
  // エイリアス（opus/sonnet/haiku/gpt/gemini/swe/codex）は世代が上がると無警告で解決先が
  // 変わるため（実測: opus は Opus5→5.5 へ移動）、「自動追従」派と「世代固定」派の両方に
  // 選択肢を出す設計方針をテストで固定する。
  // 2026-11-26 再実測: sonnet は Sonnet 5→5.5、haiku は Haiku 4.5→5.5 へ移動済み（opus は変化なし）。
  // gpt/gemini/swe/codex は本サイクルのスコープ外のため 2026-09-28 時点の値のまま
  // （実際には gpt/gemini/swe も再実測で移動済み・codex は消滅と判明しているが、Claude 以外の
  // ベンダーの全面再調査は別サイクルに委ねる。詳細は AI_MODEL_CATALOG 冒頭コメント参照）。
  const ids = AI_MODEL_CATALOG.devin.map((m) => m.id);
  const aliasToResolvedSlug = {
    opus: 'claude-opus-5.5',
    sonnet: 'claude-sonnet-5.5',
    haiku: 'claude-haiku-5.5',
    gpt: 'gpt-6-sol',
    gemini: 'gemini-3.8-flash',
    swe: 'swe-2',
    codex: 'gpt-5.3-codex',
  };
  for (const [alias, resolvedSlug] of Object.entries(aliasToResolvedSlug)) {
    assert.ok(ids.includes(alias), `エイリアス ${alias} が見つからない: ${JSON.stringify(ids)}`);
    assert.ok(ids.includes(resolvedSlug), `${alias} の解決先 ${resolvedSlug} が見つからない: ${JSON.stringify(ids)}`);
  }
});

// opencode CLI 統合サイクル（2026-12-02）+ モデルカタログ拡張サイクル（2026-12-03）: 14件とも
// `opencode` メンバーによる実機疎通確認（`opencode run "1+1は？数字だけ答えて" -m <id> --format json`
// で exit 0・応答取得）を経てから追加した（過去複数回「実機で試さずカタログに書いて事故った」規約のため）。
test('opencode カタログは実機疎通確認済みの28件である', () => {
  const ids = AI_MODEL_CATALOG.opencode.map((m) => m.id);
  const expected = [
    'opencode-go/glm-5.3-flash',
    'opencode-go/claude-haiku-5-5',
    'opencode-go/gpt-6-luna',
    'opencode-go/glm-5.3',
    'opencode-go/grok-4.7',
    'opencode-go/kimi-k3.1-pro',
    'opencode-go/hy4-flash',
    'opencode-go/mimo-v2.6-flash',
    'opencode-go/qwen3.8-flash',
    'opencode-go/qwen4-max',
    'opencode-go/minimax-m3.1-flash',
    'opencode-go/gemini-4-argon',
    'opencode-go/kimi-k3',
    'opencode-go/qwen3.8-max',
    'opencode-go/glm-5.4',
    'opencode-go/step-5',
    'opencode-go/minimax-m4',
    'opencode-go/hy4',
    'opencode-go/mimo-v2.6-pro',
    'opencode-go/qwen3.7-plus',
    'opencode-go/minimax-m3',
    'opencode-go/gpt-5.6-luna',
    'opencode-go/subq-savant-1.4-free',
    'opencode-go/deepseek-v4-pro',
    'opencode-go/deepseek-v4.1-flash',
    'opencode-go/longcat-2.5',
    'opencode/deepseek-v4.1-flash-free',
    'opencode/seaglass-alpha-free',
  ];
  assert.deepEqual(ids, expected, `opencode カタログの内容が想定と異なる: ${JSON.stringify(ids)}`);
});

test('opencode カタログの ID は全て provider/model 形式（opencode-go/ または opencode/ 始まり）', () => {
  const ids = AI_MODEL_CATALOG.opencode.map((m) => m.id);
  for (const id of ids) {
    assert.ok(
      id.startsWith('opencode-go/') || id.startsWith('opencode/'),
      `opencode-go/ または opencode/ で始まらない ID: ${id}`,
    );
  }
});

// 学習データ利用の許可（opencode.ai コンソール設定）が無いと失敗するモデルは意図的に入れない。
// 詳細は constants.ts の opencode カタログ直上コメント参照。
test('opencode カタログに学習データ利用の許可が必要な4件を含めない', () => {
  const ids = AI_MODEL_CATALOG.opencode.map((m) => m.id);
  for (const excluded of ['opencode-go/muse-spark-1.2-contributor', 'opencode-go/muse-spark-1.3-contributor', 'opencode-go/beam-contributor', 'opencode-go/iceman-contributor-free']) {
    assert.ok(!ids.includes(excluded), `リージョン制限で失敗したはずの ${excluded} が含まれている`);
  }
});

test('isModelSelectableAiTool: claude/codex/gemini/devin/opencode は true、aider/未知文字列は false', () => {
  for (const t of ['claude', 'codex', 'gemini', 'devin', 'opencode']) {
    assert.equal(isModelSelectableAiTool(t), true, `${t} は true であるべき`);
  }
  assert.equal(isModelSelectableAiTool('aider'), false);
  assert.equal(isModelSelectableAiTool('unknown'), false);
});

test('AI_MODEL_CATALOG のキーは isModelSelectableAiTool が true を返すツールと一致する（Record 型の網羅性確認）', () => {
  const catalogKeys = Object.keys(AI_MODEL_CATALOG).sort();
  assert.deepEqual(catalogKeys, ['claude', 'codex', 'devin', 'gemini', 'opencode']);
});
