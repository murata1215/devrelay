// Devin 料金可視化サイクル: model-pricing.ts の単体テスト
// （コンパイル済み dist を直接 import、node:test。model-catalog.test.mjs と同じ流儀）。
//
// 二重管理防止テスト（AI_MODEL_CATALOG.devin の description ⇔ DEVIN_MODEL_PRICING の数値一致）
// + DB 実測15種のモデル ID 正規化 + Claude 実データによるコスト計算式の校正を含む。

import test from 'node:test';
import assert from 'node:assert/strict';
import { AI_MODEL_CATALOG } from '../dist/constants.js';
import {
  DEVIN_MODEL_PRICING,
  normalizeDevinModelId,
  resolveDevinModelPrice,
  estimateCostUsd,
  resolveMessageCost,
  resolveUsageModel,
  detectDevinModelMismatch,
  DEVIN_MODEL_TRACKING_ALIASES,
  devinUsageToTokenCounts,
  isBillableUsage,
} from '../dist/model-pricing.js';

// --- 二重管理防止: description の $a/$b/$c per MTok 表記と DEVIN_MODEL_PRICING の数値一致 ---

test('AI_MODEL_CATALOG.devin の description 内の単価表記が DEVIN_MODEL_PRICING と一致する', () => {
  const priced = AI_MODEL_CATALOG.devin.filter((m) => /\$[\d.]+\/\$[\d.]+\/\$[\d.]+\s*per MTok/.test(m.description));
  assert.ok(priced.length > 0, 'per MTok 表記のモデルが1件も見つからない（正規表現が壊れている可能性）');
  for (const m of priced) {
    const match = m.description.match(/\$([\d.]+)\/\$([\d.]+)\/\$([\d.]+)\s*per MTok/);
    const [, inStr, cacheReadStr, outStr] = match;
    const expected = { input: Number(inStr), cacheRead: Number(cacheReadStr), output: Number(outStr) };
    const actual = DEVIN_MODEL_PRICING[m.id];
    assert.ok(actual, `${m.id}: description に単価表記があるのに DEVIN_MODEL_PRICING に無い（追加漏れ）`);
    assert.equal(actual.input, expected.input, `${m.id}: input 単価が description と不一致`);
    assert.equal(actual.cacheRead, expected.cacheRead, `${m.id}: cacheRead 単価が description と不一致`);
    assert.equal(actual.output, expected.output, `${m.id}: output 単価が description と不一致`);
  }
});

test('「無料」を含む description のモデルは DEVIN_MODEL_PRICING で free:true かつ全額0', () => {
  const freeModels = AI_MODEL_CATALOG.devin.filter((m) => m.description.includes('無料'));
  assert.ok(freeModels.length > 0, '無料モデルが1件も見つからない（swe-2 が想定）');
  for (const m of freeModels) {
    const price = DEVIN_MODEL_PRICING[m.id];
    assert.ok(price, `${m.id}: 無料と明記されているのに DEVIN_MODEL_PRICING に無い`);
    assert.equal(price.free, true, `${m.id}: free フラグが立っていない`);
    assert.equal(price.input, 0);
    assert.equal(price.cacheRead, 0);
    assert.equal(price.output, 0);
  }
});

test('claude-opus-5.5 の -fast 版単価（description に併記）が別エントリとして存在する', () => {
  const fastPrice = DEVIN_MODEL_PRICING['claude-opus-5.5-fast'];
  assert.ok(fastPrice, 'claude-opus-5.5-fast が DEVIN_MODEL_PRICING に無い');
  assert.equal(fastPrice.input, 8);
  assert.equal(fastPrice.output, 40);
});

// Sonnet 5.5 モデル名洗い替えサイクル（2026-11-26）で追加
test('claude-fable-5.2 の -fast 版単価（description に併記）が別エントリとして存在する', () => {
  const fastPrice = DEVIN_MODEL_PRICING['claude-fable-5.2-fast'];
  assert.ok(fastPrice, 'claude-fable-5.2-fast が DEVIN_MODEL_PRICING に無い');
  assert.equal(fastPrice.input, 16);
  assert.equal(fastPrice.output, 80);
});

test('resolveDevinModelPrice: claude-sonnet-5.5 / claude-haiku-5.5 の単価が解決できる', () => {
  assert.deepEqual(resolveDevinModelPrice('claude-sonnet-5-5-medium'), { input: 2, cacheRead: 0.1, output: 10 });
  assert.deepEqual(resolveDevinModelPrice('claude-haiku-5-5-medium'), { input: 0.1, cacheRead: 0.01, output: 0.5 });
});

// --- normalizeDevinModelId: DB 実測15種の正規化 ---

test('normalizeDevinModelId: DB 実測キーを正しく正規化する', () => {
  const cases = [
    ['swe-1-7-medium', 'swe-1.7'],
    ['claude-sonnet-5-medium', 'claude-sonnet-5'],
    ['claude-opus-4-6[1m]', 'claude-opus-4.6'],
    ['claude-opus-5', 'claude-opus-5'],
    ['kimi-k2-7', 'kimi-k2.7'],
    ['claude-opus-5-medium', 'claude-opus-5'],
    ['swe-2-high', 'swe-2'],
    ['gpt-5-6-luna-medium', 'gpt-5.6-luna'],
    ['gpt-6-sol-medium', 'gpt-6-sol'],
    ['claude-opus-4-6', 'claude-opus-4.6'],
    ['gpt-5-6-sol-low', 'gpt-5.6-sol'],
    ['gpt-6-luna-high', 'gpt-6-luna'],
    ['swe-1-7-lightning', 'swe-1.7'],
    // 2026-10-08 修正: 小文字化を無条件で行うようにしたため、大文字を含む未知モデルも
    // 小文字化される（意図的な仕様変更。resolveDevinModelPrice が undefined を返すことに変わりはない）。
    ['MODEL_PRIVATE_11', 'model_private_11'],
  ];
  for (const [raw, expectedId] of cases) {
    const { id } = normalizeDevinModelId(raw);
    assert.equal(id, expectedId, `normalizeDevinModelId(${raw}) → ${id}、期待値 ${expectedId}`);
  }
});

test('normalizeDevinModelId: [1m] サフィックスで longContext フラグが立つ', () => {
  const { longContext } = normalizeDevinModelId('claude-opus-4-6[1m]');
  assert.equal(longContext, true);
});

test('normalizeDevinModelId: -fast サフィックスで fast フラグが立つ', () => {
  const { id, fast } = normalizeDevinModelId('claude-opus-5-5-fast');
  assert.equal(fast, true);
  assert.equal(id, 'claude-opus-5.5');
});

// --- resolveDevinModelPrice: 単価解決（未知モデルへの fallback 禁止） ---

test('resolveDevinModelPrice: カタログに無いモデルは undefined（fallback しない）', () => {
  assert.equal(resolveDevinModelPrice('kimi-k2-7'), undefined);
  assert.equal(resolveDevinModelPrice('swe-1-7-medium'), undefined);
  assert.equal(resolveDevinModelPrice('MODEL_PRIVATE_11'), undefined);
  assert.equal(resolveDevinModelPrice(null), undefined);
  assert.equal(resolveDevinModelPrice(undefined), undefined);
});

test('resolveDevinModelPrice: カタログに一致するモデルは単価を返す', () => {
  assert.deepEqual(resolveDevinModelPrice('claude-sonnet-5-medium'), { input: 2, cacheRead: 0.2, output: 10 });
  assert.equal(resolveDevinModelPrice('swe-2-high').free, true);
});

test('resolveDevinModelPrice: -fast は専用単価が無ければ非fast単価を流用しない', () => {
  // gpt-6-sol には -fast 専用単価が無いため undefined を返すべき（過小評価防止）
  assert.equal(resolveDevinModelPrice('gpt-6-sol-fast'), undefined);
  // claude-opus-5.5 は -fast 専用単価がある
  assert.deepEqual(resolveDevinModelPrice('claude-opus-5-5-fast'), { input: 8, cacheRead: 0.4, output: 40 });
});

// --- estimateCostUsd ---

test('estimateCostUsd: free モデルは常に0', () => {
  const usd = estimateCostUsd({ input: 999, cacheRead: 999, output: 999, free: true }, {
    inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheCreationTokens: 1_000_000,
  });
  assert.equal(usd, 0);
});

test('estimateCostUsd: トークン数×単価（cache-write は入力単価×1.25）', () => {
  const price = { input: 2, cacheRead: 0.2, output: 10 };
  const usd = estimateCostUsd(price, {
    inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheCreationTokens: 1_000_000,
  });
  // 2 + 10 + 0.2 + (2*1.25) = 14.7
  assert.ok(Math.abs(usd - 14.7) < 1e-9, `usd=${usd}`);
});

// --- Devin 請求照合（2026-11-09）: input_tokens はキャッシュ読み込みを内包する総入力 ---

test('devinUsageToTokenCounts: 新規入力（総入力−読み込み）を書き込み分として扱い二重計上しない', () => {
  const counts = devinUsageToTokenCounts({
    input_tokens: 30514, output_tokens: 114, cache_read_input_tokens: 17505, cache_creation_input_tokens: 0,
  });
  assert.deepEqual(counts, { inputTokens: 0, outputTokens: 114, cacheReadTokens: 17505, cacheCreationTokens: 13009 });
});

test('devinUsageToTokenCounts: 書き込み分が報告されたらそれを採用し残りを通常入力にする', () => {
  const counts = devinUsageToTokenCounts({
    input_tokens: 1000, output_tokens: 10, cache_read_input_tokens: 600, cache_creation_input_tokens: 300,
  });
  assert.deepEqual(counts, { inputTokens: 100, outputTokens: 10, cacheReadTokens: 600, cacheCreationTokens: 300 });
});

test('devinUsageToTokenCounts: 読み込みが総入力を超える異常値でも負にならない', () => {
  const counts = devinUsageToTokenCounts({ input_tokens: 10, cache_read_input_tokens: 50 });
  assert.equal(counts.cacheCreationTokens, 0);
  assert.equal(counts.inputTokens, 0);
});

const devinRow = ([i, c, o]) => ({
  model: 'claude-opus-5-5-medium',
  tool: 'devin',
  usage: { input_tokens: i, cache_read_input_tokens: c, output_tokens: o, cache_creation_input_tokens: 0 },
});

test('resolveMessageCost: Devin 実請求と一致する（sa-makino 2026-11-04 08:00 UTC〜 の 20 ターン = $9.58）', () => {
  // 実 DB から採取（[input, cacheRead, output]）。Devin 管理画面 CLI 請求 sa-makino $9.58 と照合済み。
  const rows = [
    [85999, 62482, 2034], [21210, 0, 816], [386544, 348445, 9796], [351525, 315636, 4777],
    [371292, 320855, 6730], [231685, 188782, 3967], [2682436, 2546378, 28301], [832565, 741727, 8452],
    [896759, 830520, 18656], [482493, 439263, 6685], [918432, 862738, 6750], [1904268, 1830916, 15453],
    [23372, 17505, 1906], [204953, 196227, 2750], [262448, 216182, 4796], [897836, 839765, 8394],
    [162269, 139160, 4194], [385510, 321355, 12815], [60894, 46971, 1264], [30514, 17505, 114],
  ];
  const total = rows.reduce((sum, r) => sum + resolveMessageCost(devinRow(r)).usd, 0);
  assert.equal(Math.round(total * 100) / 100, 9.58, `total=${total}`);
});

test('resolveMessageCost: Devin 実請求と一致する（300z0285 2026-11-03 PST の 1 ターン = $3.43）', () => {
  const usd = resolveMessageCost(devinRow([2859393, 2354561, 21721])).usd;
  assert.equal(Math.round(usd * 100) / 100, 3.43, `usd=${usd}`);
});

// --- resolveMessageCost: 優先順位（sdk > estimate > unknown） ---

test('resolveMessageCost: modelUsage[model].costUSD があれば source:sdk を最優先で返す', () => {
  // 実 DB から採取した Claude 実データ（料金可視化サイクル調査時の実測フィクスチャ）。
  // costUSD=1.5069985 は in/cacheRead/out の3項合計 $0.129 + cache-write $1.378
  // （220,462 トークン × $6.25/MTok ≒ 入力単価 $5 × 1.25）で説明できることを確認済み。
  const usageData = {
    model: 'claude-opus-4-6[1m]',
    usage: {
      input_tokens: 4, output_tokens: 152,
      cache_read_input_tokens: 250582, cache_creation_input_tokens: 220462,
    },
    modelUsage: {
      'claude-opus-4-6[1m]': { costUSD: 1.5069985, inputTokens: 4, outputTokens: 152 },
    },
  };
  const result = resolveMessageCost(usageData);
  assert.equal(result.source, 'sdk');
  assert.equal(result.usd, 1.5069985);
  assert.equal(result.model, 'claude-opus-4-6[1m]');
});

test('resolveMessageCost: usageData.tool==="devin" かつ単価判明なら source:estimate', () => {
  const usageData = {
    model: 'claude-sonnet-5-medium',
    tool: 'devin',
    usage: { input_tokens: 40820, output_tokens: 1097, cache_read_input_tokens: 24885, cache_creation_input_tokens: 0 },
  };
  const result = resolveMessageCost(usageData);
  assert.equal(result.source, 'estimate');
  assert.ok(result.usd > 0);
});

test('resolveMessageCost: usageData.tool が devin でも単価不明モデルなら unknown（$0にしない）', () => {
  const usageData = {
    model: 'kimi-k2-7',
    tool: 'devin',
    usage: { input_tokens: 40820, output_tokens: 1097, cache_read_input_tokens: 24885, cache_creation_input_tokens: 0 },
  };
  const result = resolveMessageCost(usageData);
  assert.equal(result.source, 'unknown');
  assert.equal(result.usd, null);
});

test('resolveMessageCost: usageData.tool が無い旧 Devin データは costUSD が無ければ unknown（Session.aiTool は信用しない）', () => {
  // 事実B対策の回帰テスト: Session.aiTool='devin' のセッションに Claude 時代の行が
  // 混入していても、usageData.tool が無ければ Devin 単価表を勝手に適用してはいけない。
  const usageData = {
    model: 'claude-sonnet-5', // tool フィールド無し（Agent 更新前の旧データを模す）
    usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  };
  const result = resolveMessageCost(usageData);
  assert.equal(result.source, 'unknown');
  assert.equal(result.usd, null);
});

test('resolveMessageCost: usageData が無ければ unknown', () => {
  assert.deepEqual(resolveMessageCost(null), { usd: null, source: 'unknown', model: null });
  assert.deepEqual(resolveMessageCost(undefined), { usd: null, source: 'unknown', model: null });
});

test('resolveMessageCost: durationMs のみ（usage 無し）の devin データは unknown', () => {
  const usageData = { tool: 'devin', durationMs: 1234 };
  const result = resolveMessageCost(usageData);
  assert.equal(result.source, 'unknown');
  assert.equal(result.usd, null);
});

// --- detectDevinModelMismatch（2026-10-02 実機事故対策）---

test('detectDevinModelMismatch: 完全一致 → false', () => {
  assert.equal(detectDevinModelMismatch('claude-opus-5.5', 'claude-opus-5.5'), false);
});

test('detectDevinModelMismatch: 推論量サフィックス違いのみ → false（正規化後は一致）', () => {
  assert.equal(detectDevinModelMismatch('claude-opus-5.5', 'claude-opus-5-5-high'), false);
});

test('detectDevinModelMismatch: 実機事故の再現ケース（opus5.5 要求 → swe-2 実測）→ true', () => {
  assert.equal(detectDevinModelMismatch('claude-opus-5.5', 'swe-2-high'), true);
});

test('detectDevinModelMismatch: -fast の有無が違う → true（単価が別のため不一致扱い）', () => {
  assert.equal(detectDevinModelMismatch('claude-opus-5.5', 'claude-opus-5-5-fast'), true);
});

test('detectDevinModelMismatch: 追従エイリアス（opus 等）を要求した場合は判定対象外 → false', () => {
  assert.equal(detectDevinModelMismatch('opus', 'claude-opus-5-5-high'), false);
  assert.equal(detectDevinModelMismatch('opus', 'swe-2-high'), false);
});

test('detectDevinModelMismatch: adaptive を要求した場合は判定対象外 → false', () => {
  assert.equal(detectDevinModelMismatch('adaptive', 'swe-2-high'), false);
});

test('detectDevinModelMismatch: 要求モデル未指定（undefined/null）→ 判定対象外 → false', () => {
  assert.equal(detectDevinModelMismatch(undefined, 'swe-2-high'), false);
  assert.equal(detectDevinModelMismatch(null, 'swe-2-high'), false);
});

test('detectDevinModelMismatch: 実モデル取得不可（undefined/null）→ 判定対象外 → false', () => {
  assert.equal(detectDevinModelMismatch('claude-opus-5.5', undefined), false);
  assert.equal(detectDevinModelMismatch('claude-opus-5.5', null), false);
});

// --- 2026-10-08 修正: ATIF が machine slug の代わりに人間可読の表示名（agent.model_name）
// しか返さないケース（古い Devin CLI の実機確認事例）。normalizeDevinModelId() の
// 小文字化 + 空白→ハイフン変換がカタログの非エイリアスモデル全件で正しく効くことを、
// マスタ（AI_MODEL_CATALOG.devin）を直接走査して固定する（手書きケースより強い保証：
// 将来 slug 化しない表示名を持つモデルが追加されたらこのテストがビルドで落ちる）。

test('normalizeDevinModelId: AI_MODEL_CATALOG.devin の非エイリアス全件で 表示名 → id の slug化が成立する', () => {
  for (const m of AI_MODEL_CATALOG.devin) {
    if (DEVIN_MODEL_TRACKING_ALIASES.has(m.id)) continue; // エイリアス系は日本語名のため対象外
    const { id } = normalizeDevinModelId(m.name);
    assert.equal(id, m.id, `normalizeDevinModelId(${JSON.stringify(m.name)}) → ${id}、期待値 ${m.id}`);
  }
});

test('detectDevinModelMismatch: 表示名 vs id（今回報告されたバグ）→ false', () => {
  // スクショで報告された実例: 「claude-opus-5.5 を要求したのに Claude Opus 5.5 で実行された」
  // という誤報が出ていた。正規化後は同一モデルのため false が正しい。
  assert.equal(detectDevinModelMismatch('claude-opus-5.5', 'Claude Opus 5.5'), false);
});

test('detectDevinModelMismatch: 空白を含まない表示名（SWE-2 / GPT-5.3-Codex）でも誤報しない → false', () => {
  // 「空白があるときだけ小文字化する」という実装だとこの2件だけ正規化漏れが残るため、
  // 無条件の小文字化が効いていることをこのケースで固定する。
  assert.equal(detectDevinModelMismatch('swe-2', 'SWE-2'), false);
  assert.equal(detectDevinModelMismatch('gpt-5.3-codex', 'GPT-5.3-Codex'), false);
});

test('detectDevinModelMismatch: 表示名同士でも本物の不一致は検知し続ける → true', () => {
  assert.equal(detectDevinModelMismatch('claude-opus-5.5', 'SWE-2'), true);
  assert.equal(detectDevinModelMismatch('claude-opus-5', 'Claude Opus 5.5'), true);
});

test('detectDevinModelMismatch: 既知の限界 — 表示名のみのターンは -fast の有無を判別できず誤検知する', () => {
  // ATIF が表示名しか返さないターンでは `-fast` の痕跡が消えるため、要求が -fast 版でも
  // 不一致として誤検知し続ける（許容する既知の限界。detectDevinModelMismatch() の JSDoc 参照）。
  assert.equal(detectDevinModelMismatch('claude-opus-5-5-fast', 'Claude Opus 5.5'), true);
});

test('resolveDevinModelPrice: 表示名からも単価解決できる（遡及回復: 既存 DB 行のコスト表示が直る）', () => {
  assert.deepEqual(resolveDevinModelPrice('Claude Opus 5.5'), { input: 4, cacheRead: 0.2, output: 20 });
  assert.equal(resolveDevinModelPrice('SWE-2').free, true);
});

test('resolveMessageCost: 表示名で保存された既存 Devin 行もコスト推定が遡及的に復活する', () => {
  const usageData = {
    model: 'Claude Opus 5.5',
    tool: 'devin',
    usage: { input_tokens: 40820, output_tokens: 1097, cache_read_input_tokens: 24885, cache_creation_input_tokens: 0 },
  };
  const result = resolveMessageCost(usageData);
  assert.equal(result.source, 'estimate');
  assert.ok(result.usd > 0);
});

// --- 2026-11-25: 旧 Agent が SDK 内部の Haiku（タイトル生成）を model に記録していた件 ---

const HAIKU_FIRST_USAGE = {
  model: 'claude-haiku-4-5-20251001',
  modelUsage: {
    'claude-haiku-4-5-20251001': { costUSD: 0.0012, inputTokens: 300, outputTokens: 20 },
    'claude-opus-5-5': { costUSD: 2.5, inputTokens: 10, outputTokens: 4000 },
  },
};

test('resolveMessageCost: modelUsage の全エントリの costUSD を合計する（Haiku 分だけにしない）', () => {
  const result = resolveMessageCost(HAIKU_FIRST_USAGE);
  assert.equal(result.source, 'sdk');
  assert.ok(Math.abs(result.usd - 2.5012) < 1e-9);
  assert.equal(result.model, 'claude-opus-5-5');
});

test('resolveUsageModel: 旧 Agent の先頭キー（Haiku）記録は outputTokens 最大のモデルに補正する', () => {
  assert.equal(resolveUsageModel(HAIKU_FIRST_USAGE), 'claude-opus-5-5');
});

test('resolveUsageModel: 新 Agent の記録（先頭キー以外）はそのまま信用する', () => {
  assert.equal(resolveUsageModel({ ...HAIKU_FIRST_USAGE, model: 'claude-opus-5-5' }), 'claude-opus-5-5');
});

test('resolveUsageModel: キー 1 つ・modelUsage 無し・null は記録値をそのまま返す', () => {
  assert.equal(resolveUsageModel({ model: 'swe-1-5', tool: 'devin', modelUsage: { 'swe-1-5': { output_tokens: 5 } } }), 'swe-1-5');
  assert.equal(resolveUsageModel({ model: 'gemini-2.5-pro' }), 'gemini-2.5-pro');
  assert.equal(resolveUsageModel(null), null);
});

test('resolveUsageModel: 先頭キー一致ではなく outputTokens 比較で補正する（jsonb のキー並び替え対策・回帰）', () => {
  // 2026-11-26 で見つかった実障害の再現: PostgreSQL jsonb は保存時にキーを「長さ→辞書順」で
  // 並べ替えるため、DB から読み戻すと短い 'claude-opus-5-5'（15文字）が
  // 'claude-haiku-4-5-20251001'（25文字）より必ず先頭に来る。旧実装は
  // `recorded === entries[0][0]`（先頭キー一致）を補正の必須条件にしていたため、
  // 先頭が opus・recorded が haiku のこのケースでは条件が成立せず補正されなかった。
  const usageData = {
    model: 'claude-haiku-4-5-20251001', // 旧 Agent の誤記録
    modelUsage: {
      // DB から読み戻した順（jsonb の並び替え後）を模す: 短いキーの opus が先
      'claude-opus-5-5': { costUSD: 2.5, outputTokens: 4000 },
      'claude-haiku-4-5-20251001': { costUSD: 0.0012, outputTokens: 20 },
    },
  };
  assert.equal(resolveUsageModel(usageData), 'claude-opus-5-5');
});

// --- 2026-11-26: modelUsage はセッション累計であり、1 ターンの実費は直前ターンとの差分 ---

test('resolveMessageCost: previousUsageData を渡すと「今回の累計 − 前回の累計」を返す（通常のチャット往復）', () => {
  // 実 DB から採取した実例を単純化したもの（通常ターン: 累計差分と usage.output_tokens が一致する）。
  const previous = { model: 'claude-opus-5-5', modelUsage: { 'claude-opus-5-5': { costUSD: 0.6911, outputTokens: 4086 } } };
  const current = { model: 'claude-opus-5-5', modelUsage: { 'claude-opus-5-5': { costUSD: 1.7395, outputTokens: 17007 } } };
  const result = resolveMessageCost(current, previous);
  assert.equal(result.source, 'sdk');
  assert.ok(Math.abs(result.usd - (1.7395 - 0.6911)) < 1e-9, `usd=${result.usd}`);
});

test('resolveMessageCost: previousUsageData 省略時はセッション最初のターンとして累計値をそのまま返す', () => {
  const usageData = { model: 'claude-opus-5-5', modelUsage: { 'claude-opus-5-5': { costUSD: 0.6911, outputTokens: 4086 } } };
  const result = resolveMessageCost(usageData);
  assert.equal(result.usd, 0.6911);
});

test('resolveMessageCost: 直前より累計が減っている（トランスクリプトのリセット等）場合は今回の累計値をそのまま使う', () => {
  const previous = { model: 'claude-opus-5-5', modelUsage: { 'claude-opus-5-5': { costUSD: 10, outputTokens: 100000 } } };
  const current = { model: 'claude-opus-5-5', modelUsage: { 'claude-opus-5-5': { costUSD: 0.05, outputTokens: 300 } } };
  const result = resolveMessageCost(current, previous);
  assert.equal(result.usd, 0.05);
});

test('resolveMessageCost: 複数モデルキーはキーごとに差分を取ってから合算する', () => {
  const previous = {
    modelUsage: {
      'claude-opus-5-5': { costUSD: 1.0 },
      'claude-haiku-4-5-20251001': { costUSD: 0.001 },
    },
  };
  const current = {
    model: 'claude-opus-5-5',
    modelUsage: {
      'claude-opus-5-5': { costUSD: 1.5 },
      'claude-haiku-4-5-20251001': { costUSD: 0.002 }, // タイトル生成が今回も1回分走った
    },
  };
  const result = resolveMessageCost(current, previous);
  assert.ok(Math.abs(result.usd - (0.5 + 0.001)) < 1e-9, `usd=${result.usd}`);
});

test('isBillableUsage: Devin は常に含む', () => {
  assert.equal(isBillableUsage({ tool: 'devin', usage: { input_tokens: 1, output_tokens: 1 } }), true);
});

test('isBillableUsage: Claude（サブスク・印なし）は除外する', () => {
  assert.equal(isBillableUsage({ modelUsage: { 'claude-opus-5-5': { costUSD: 1.23 } } }), false);
});

test('isBillableUsage: tool 未設定・usageData 無しは除外する', () => {
  assert.equal(isBillableUsage({}), false);
  assert.equal(isBillableUsage(null), false);
  assert.equal(isBillableUsage(undefined), false);
});
