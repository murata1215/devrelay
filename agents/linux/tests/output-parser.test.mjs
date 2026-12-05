// output-parser.ts（CLI stream-json パーサ）の単体テスト。
// 使用モデル誤判定根治サイクル（2026-12-03）: `result` メッセージの `modelUsage` から
// 使用モデルを決める際に「先頭キー」決め打ちだったバグの回帰テスト
// （会話履歴の Model 列が Haiku 表示になっていた実機事故、doc/changelog.md 2026-09-20 参照）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStreamJsonLine } from '../dist/services/output-parser.js';

test('parseStreamJsonLine: result メッセージで Haiku が先頭キーでも本体モデルを model に採用する', () => {
  // 実機 DB 実測（2026-12-02）の縮小版: セッションタイトル生成の Haiku（15 トークン出力）が
  // 先に列挙され、本体 claude-opus-5（80,572 トークン出力）が後に列挙されるケース。
  const line = JSON.stringify({
    type: 'result',
    usage: { input_tokens: 10, output_tokens: 5 },
    modelUsage: {
      'claude-haiku-4-5-20251001': { outputTokens: 15, costUSD: 0.002144 },
      'claude-opus-5': { outputTokens: 80572, costUSD: 10.32779925 },
    },
    duration_ms: 1234,
  });

  const result = parseStreamJsonLine(line);
  assert.ok(result.usageData);
  assert.equal(result.usageData.model, 'claude-opus-5');
  assert.equal(result.usageData.durationMs, 1234);
});

test('parseStreamJsonLine: modelUsage が無ければ model は undefined', () => {
  const line = JSON.stringify({ type: 'result', usage: { input_tokens: 1, output_tokens: 1 }, duration_ms: 1 });
  const result = parseStreamJsonLine(line);
  assert.ok(result.usageData);
  assert.equal(result.usageData.model, undefined);
});

test('parseStreamJsonLine: 単一モデルのみならそのモデルを採用する（Devin/codex 等の経路）', () => {
  const line = JSON.stringify({
    type: 'result',
    usage: { input_tokens: 1, output_tokens: 1 },
    modelUsage: { 'gpt-5.6-terra': { outputTokens: 500 } },
    duration_ms: 1,
  });
  const result = parseStreamJsonLine(line);
  assert.equal(result.usageData.model, 'gpt-5.6-terra');
});

test('parseStreamJsonLine: 不正な JSON 行は例外を投げず空の結果を返す', () => {
  const result = parseStreamJsonLine('not valid json {{{');
  assert.deepEqual(result, {});
});

test('parseStreamJsonLine: result 以外のメッセージは usageData を設定しない', () => {
  const result = parseStreamJsonLine(JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5' } }));
  assert.equal(result.usageData, undefined);
});
