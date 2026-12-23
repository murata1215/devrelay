// 使用モデル誤判定根治サイクル（2026-12-03）: used-model-rules.ts の単体テスト
// （コンパイル済み dist を直接 import、node:test。model-pricing.test.mjs と同じ流儀）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { pickMainModelFromUsage, resolveDisplayModel } from '../dist/used-model-rules.js';

// --- pickMainModelFromUsage ---

test('pickMainModelFromUsage: Haiku が先頭キーでも本体モデル（出力トークン最大）を選ぶ（SDK 形式）', () => {
  // 実機 DB 実測（2026-12-02）の縮小版: セッションタイトル生成の Haiku が先に列挙され、
  // 出力 15 トークンしかないのに対し本体 claude-opus-5 は 80,572 トークン出力していた。
  const modelUsage = {
    'claude-haiku-4-5-20251001': { outputTokens: 15, costUSD: 0.002144 },
    'claude-opus-5': { outputTokens: 80572, costUSD: 10.32779925 },
  };
  assert.equal(pickMainModelFromUsage(modelUsage), 'claude-opus-5');
});

test('pickMainModelFromUsage: terminal モード形式（キー名 output）にも対応する', () => {
  const modelUsage = {
    'claude-haiku-4-5-20251001': { output: 20 },
    'claude-sonnet-5': { output: 5000 },
  };
  assert.equal(pickMainModelFromUsage(modelUsage), 'claude-sonnet-5');
});

test('pickMainModelFromUsage: 単一キーならそのキーを返す（Devin/codex/opencode 経路）', () => {
  assert.equal(pickMainModelFromUsage({ 'gpt-5.6-terra': { outputTokens: 500 } }), 'gpt-5.6-terra');
});

test('pickMainModelFromUsage: 空オブジェクト/undefined/null は undefined', () => {
  assert.equal(pickMainModelFromUsage({}), undefined);
  assert.equal(pickMainModelFromUsage(undefined), undefined);
  assert.equal(pickMainModelFromUsage(null), undefined);
});

test('pickMainModelFromUsage: 全エントリ 0 トークンなら先頭キーにフォールバック（従来挙動）', () => {
  const modelUsage = {
    'claude-haiku-4-5-20251001': { outputTokens: 0 },
    'claude-opus-5': { outputTokens: 0 },
  };
  assert.equal(pickMainModelFromUsage(modelUsage), 'claude-haiku-4-5-20251001');
});

test('pickMainModelFromUsage: ユーザーが本当に Haiku 単独で会話した場合は Haiku を返す', () => {
  const modelUsage = { 'claude-haiku-4-5-20251001': { outputTokens: 1200 } };
  assert.equal(pickMainModelFromUsage(modelUsage), 'claude-haiku-4-5-20251001');
});

// --- resolveDisplayModel ---

test('resolveDisplayModel: 先頭キー方式で誤判定された既存 DB 行を本体モデルへ補正する', () => {
  const usageData = {
    model: 'claude-haiku-4-5-20251001',
    modelUsage: {
      'claude-haiku-4-5-20251001': { outputTokens: 15, costUSD: 0.002144 },
      'claude-opus-5': { outputTokens: 80572, costUSD: 10.32779925 },
    },
  };
  assert.equal(resolveDisplayModel(usageData), 'claude-opus-5');
});

test('resolveDisplayModel: 既に正しい行はそのまま（無駄な差し替えをしない）', () => {
  const usageData = {
    model: 'claude-opus-5',
    modelUsage: {
      'claude-haiku-4-5-20251001': { outputTokens: 15 },
      'claude-opus-5': { outputTokens: 80572 },
    },
  };
  assert.equal(resolveDisplayModel(usageData), 'claude-opus-5');
});

test('resolveDisplayModel: modelUsage が無ければ model をそのまま返す（Devin/codex/opencode 経路）', () => {
  assert.equal(resolveDisplayModel({ model: 'gpt-5.6-terra' }), 'gpt-5.6-terra');
  assert.equal(resolveDisplayModel({ model: 'devin', modelUsage: {} }), 'devin');
});

test('resolveDisplayModel: usageData が null/undefined なら null', () => {
  assert.equal(resolveDisplayModel(null), null);
  assert.equal(resolveDisplayModel(undefined), null);
});

test('resolveDisplayModel: model が無く modelUsage のみある場合は本体モデルを導出する', () => {
  const usageData = {
    modelUsage: {
      'claude-haiku-4-5-20251001': { outputTokens: 20 },
      'claude-sonnet-5': { outputTokens: 9000 },
    },
  };
  assert.equal(resolveDisplayModel(usageData), 'claude-sonnet-5');
});

test('resolveDisplayModel: storedModel が modelUsage に存在しないキーなら本体モデルへ差し替える', () => {
  const usageData = {
    model: 'unknown-alias',
    modelUsage: {
      'claude-haiku-4-5-20251001': { outputTokens: 10 },
      'claude-opus-5': { outputTokens: 5000 },
    },
  };
  assert.equal(resolveDisplayModel(usageData), 'claude-opus-5');
});

// --- 2026-12-23: modelUsage はセッション累計（モデル切替直後の誤表示） ---

const PREVIOUS = {
  model: 'claude-sonnet-5-5',
  modelUsage: { 'claude-sonnet-5-5': { outputTokens: 9583 }, 'claude-haiku-5-5': { outputTokens: 5472 } },
};

test('resolveDisplayModel: 累計が少なくても記録されたモデルを表示する', () => {
  const usageData = {
    model: 'claude-opus-5-6',
    modelUsage: { ...PREVIOUS.modelUsage, 'claude-opus-5-6': { outputTokens: 216 } },
  };
  assert.equal(resolveDisplayModel(usageData, PREVIOUS), 'claude-opus-5-6');
  assert.equal(resolveDisplayModel(usageData), 'claude-opus-5-6');
});

test('resolveDisplayModel: 接尾辞付きキー（[1m]）でも記録値を信じる', () => {
  const usageData = {
    model: 'claude-opus-5-6',
    modelUsage: { 'claude-opus-5-6[1m]': { outputTokens: 10 }, 'claude-sonnet-5-5': { outputTokens: 9000 } },
  };
  assert.equal(resolveDisplayModel(usageData), 'claude-opus-5-6');
});

test('resolveDisplayModel: Haiku の記録は前ターンとの差分で補正する', () => {
  const usageData = {
    model: 'claude-haiku-5-5',
    modelUsage: {
      'claude-sonnet-5-5': { outputTokens: 9583 },
      'claude-haiku-5-5': { outputTokens: 5492 },
      'claude-opus-5-6': { outputTokens: 3000 },
    },
  };
  assert.equal(resolveDisplayModel(usageData, PREVIOUS), 'claude-opus-5-6');
});

test('resolveDisplayModel: 本当に Haiku を使ったターンは Haiku のまま', () => {
  const usageData = {
    model: 'claude-haiku-5-5',
    modelUsage: { 'claude-sonnet-5-5': { outputTokens: 9583 }, 'claude-haiku-5-5': { outputTokens: 6000 } },
  };
  assert.equal(resolveDisplayModel(usageData, PREVIOUS), 'claude-haiku-5-5');
});
