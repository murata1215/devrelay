// terminal-parser.ts の parseSessionJsonlUsage() 単体テスト。
// 使用モデル誤判定根治サイクル（2026-12-03）: JSONL トランスクリプトの最後の assistant 行が
// たまたまサブエージェント（Task、isSidechain:true）だった場合に、そのモデル名を
// usageData.model として採用してしまう回帰を防ぐためのテスト。
//
// parseSessionJsonlUsage() は `os.homedir()/.claude/projects/<hash>/<sessionId>.jsonl` を
// 直接読むため、`HOME` 環境変数を一時的にテスト専用の tmp ディレクトリへ差し替えて検証する
// （実際のホームディレクトリには一切書き込まない）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// dist はモジュールロード時に import.meta や os.homedir() をキャッシュしないため、
// テストごとに HOME を差し替えてから動的 import すれば安全に分離できる。
// ただし本関数は呼び出しのたびに os.homedir() を評価するので、通常の静的 import で問題ない。
import { parseSessionJsonlUsage } from '../dist/services/terminal-parser.js';

function withTempHome(fn) {
  const originalHome = process.env.HOME;
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devrelay-terminal-parser-test-'));
  process.env.HOME = tmpHome;
  try {
    return fn(tmpHome);
  } finally {
    process.env.HOME = originalHome;
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
}

function projectPathToHash(projectPath) {
  let normalized = projectPath.replace(/:/g, '').replace(/[\\/]/g, '-');
  if (!normalized.startsWith('-')) normalized = '-' + normalized;
  return normalized.replace(/-+$/, '');
}

function writeSessionJsonl(tmpHome, projectPath, sessionId, lines) {
  const hash = projectPathToHash(projectPath);
  const dir = path.join(tmpHome, '.claude', 'projects', hash);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${sessionId}.jsonl`);
  fs.writeFileSync(filePath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return filePath;
}

test('parseSessionJsonlUsage: 最後の assistant 行がサブエージェント（isSidechain:true）でも本体モデルを採用する', () => {
  withTempHome((tmpHome) => {
    const projectPath = '/tmp/fake-project';
    const sessionId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    writeSessionJsonl(tmpHome, projectPath, sessionId, [
      {
        type: 'assistant',
        isSidechain: false,
        message: { model: 'claude-opus-5', usage: { input_tokens: 100, output_tokens: 5000 } },
      },
      // 最後の行がサブエージェント（Task）の応答。これが無条件に lastModel を上書きしていた
      // （根治前）ため、ここを isSidechain:true で記録し除外されることを確認する。
      {
        type: 'assistant',
        isSidechain: true,
        message: { model: 'claude-haiku-4-5-20251001', usage: { input_tokens: 50, output_tokens: 20 } },
      },
    ]);

    const result = parseSessionJsonlUsage(projectPath, sessionId);
    assert.ok(result, 'usageData が取得できなかった');
    assert.equal(result.model, 'claude-opus-5', 'サブエージェント行に lastModel が上書きされてはいけない');
    // サブエージェントのトークンは modelUsage / usage 合算にも含まれない
    assert.equal(result.usage.input_tokens, 100);
    assert.equal(result.usage.output_tokens, 5000);
    assert.ok(!('claude-haiku-4-5-20251001' in (result.modelUsage ?? {})), 'サブエージェントのモデルが modelUsage に混入している');
  });
});

test('parseSessionJsonlUsage: サブエージェント行が無ければ従来どおり最後の assistant 行を採用する', () => {
  withTempHome((tmpHome) => {
    const projectPath = '/tmp/fake-project-2';
    const sessionId = 'ffffffff-1111-2222-3333-444444444444';
    writeSessionJsonl(tmpHome, projectPath, sessionId, [
      {
        type: 'assistant',
        isSidechain: false,
        message: { model: 'claude-sonnet-5', usage: { input_tokens: 10, output_tokens: 20 } },
      },
      {
        type: 'assistant',
        isSidechain: false,
        message: { model: 'claude-opus-5', usage: { input_tokens: 30, output_tokens: 40 } },
      },
    ]);

    const result = parseSessionJsonlUsage(projectPath, sessionId);
    assert.ok(result);
    assert.equal(result.model, 'claude-opus-5');
  });
});

test('parseSessionJsonlUsage: JSONL が見つからなければ null', () => {
  withTempHome((tmpHome) => {
    const result = parseSessionJsonlUsage('/tmp/does-not-exist', 'no-such-session');
    assert.equal(result, null);
  });
});
