// opencode CLI 統合サイクル（2026-12-02）: `parseCommand()` の `ai:<tool>` / `a <tool>` / `l <tool>` の
// 許可リストが全ての AiTool を網羅していることを固定する回帰テスト。
//
// #308 の devlog（command-parser.ts）で「`ai:`/`a` コマンド許可リストに devin が漏れていた」バグが
// 一度発生しており、5箇所（ai:switch 判定・a 判定・MODEL_TOOL_NAMES・toolMode 正規表現・toolBoth 正規表現）
// に分散しているため1箇所だけ更新して他を取り残す事故が構造的に起きやすい。本テストはその再発を検知する。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from '../dist/services/command-parser.js';

const baseContext = {
  userId: 'u1',
  platform: 'web',
  chatId: 'c1',
};

test('ai:opencode は ai:switch として解釈される（devin 漏れと同型のバグの回帰防止）', () => {
  const result = parseCommand('ai:opencode', baseContext);
  assert.equal(result.type, 'ai:switch');
  assert.equal(result.tool, 'opencode');
});

test('a opencode は ai:switch として解釈される', () => {
  const result = parseCommand('a opencode', baseContext);
  assert.equal(result.type, 'ai:switch');
  assert.equal(result.tool, 'opencode');
});

test('l opencode は opencode の model:list として解釈される', () => {
  const result = parseCommand('l opencode', baseContext);
  assert.equal(result.type, 'model:list');
  assert.equal(result.tool, 'opencode');
});

test('l opencode:plan:opencode-go/glm-5.3-flash は opencode の plan モデル設定として解釈される', () => {
  const result = parseCommand('l opencode:plan:opencode-go/glm-5.3-flash', baseContext);
  assert.equal(result.type, 'model:set');
  assert.equal(result.tool, 'opencode');
  assert.equal(result.target, 'plan');
  assert.equal(result.model, 'opencode-go/glm-5.3-flash');
});

test('l opencode:opencode-go/glm-5.3-flash は opencode の plan/exec 両方のモデル設定として解釈される', () => {
  const result = parseCommand('l opencode:opencode-go/glm-5.3-flash', baseContext);
  assert.equal(result.type, 'model:set');
  assert.equal(result.tool, 'opencode');
  assert.equal(result.target, 'both');
  assert.equal(result.model, 'opencode-go/glm-5.3-flash');
});

// 既存の4ツール（devin含む）が壊れていないことも併せて固定する
test('既存の claude/gemini/codex/aider/devin は引き続き ai:switch として解釈される', () => {
  for (const tool of ['claude', 'gemini', 'codex', 'aider', 'devin']) {
    const result = parseCommand(`ai:${tool}`, baseContext);
    assert.equal(result.type, 'ai:switch', `ai:${tool} が ai:switch にならない`);
    assert.equal(result.tool, tool);
  }
});
