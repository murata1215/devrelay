// プロジェクト AI 選択サイクル 追補（2026-12-07）: `a!` の後に `a <number>`（短縮形）を使うと
// scope が無いまま lastListType='ai:thread' に引きずられ、スレッド限定の切り替えになって
// しまい、プロジェクトの既定（Project.defaultAi）が変わらないバグを修正した回帰テスト。
//
// 修正の芯: `a <number>`/`a! <number>` はコマンド自身が scope を明示するようにし（parseCommand）、
// `handleSelect()` 側はコマンドの scope を lastListType より常に優先する（command-handler.ts）。
// 裸の番号（scope 省略）のときだけ lastListType にフォールバックする。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseCommand } from '../dist/services/command-parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..');

const baseContext = {
  userId: 'u1',
  platform: 'web',
  chatId: 'c1',
};

describe('parseCommand: `a <number>`/`a! <number>` が scope を明示する', () => {
  test('a 1 は scope:\'project\' を持つ（直前の a! に引きずられないための明示）', () => {
    const result = parseCommand('a 1', baseContext);
    assert.deepEqual(result, { type: 'select', number: 1, scope: 'project' });
  });

  test('a! 1 は従来どおり scope:\'thread\' を持つ', () => {
    const result = parseCommand('a! 1', baseContext);
    assert.deepEqual(result, { type: 'select', number: 1, scope: 'thread' });
  });

  test('a codex / a! codex は ai:switch 側で scope を持つ（既存仕様、回帰確認のみ）', () => {
    assert.deepEqual(parseCommand('a codex', baseContext), { type: 'ai:switch', tool: 'codex' });
    assert.deepEqual(parseCommand('a! codex', baseContext), { type: 'ai:switch', tool: 'codex', scope: 'thread' });
  });
});

describe('command-handler.ts: handleSelect のスコープ優先順位がコマンド scope > lastListType になっている', () => {
  const source = readFileSync(path.join(serverRoot, 'src/services/command-handler.ts'), 'utf8');

  test('effectiveScope の算出で scope===\'thread\' が最優先', () => {
    const idx = source.indexOf('async function handleSelect(');
    assert.ok(idx > 0, 'handleSelect not found');
    const body = source.slice(idx, idx + 2000);
    const effIdx = body.indexOf('const effectiveScope');
    assert.ok(effIdx > 0, 'effectiveScope computation not found in handleSelect');
    const effBody = body.slice(effIdx, effIdx + 300);
    // 条件分岐の最初の枝が scope === 'thread' であること（優先順位の固定）
    assert.match(effBody, /scope\s*===\s*'thread'\s*\?\s*'thread'/);
    // scope === 'project' の枝は lastListType を見ずに undefined にする（プロジェクトの既定も
    // 変える＝スレッド限定ではない、という意味を明示的に表す）
    assert.match(effBody, /scope\s*===\s*'project'\s*\?\s*undefined/);
  });
});
