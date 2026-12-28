// 機能一覧（services/feature-catalog.ts）の載せ忘れ検査と、判断保存の純関数テスト。
// 画面・コマンド・MCP ツール・スキル・環境変数を追加して一覧に載せていないと失敗する。
// `pnpm build` 後の dist を import する。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  FEATURE_CATALOG,
  applyFeatureDecision,
  parseFeatureDecisions,
} from '../dist/services/feature-catalog.js';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(serverRoot, '../..');
const read = (rel) => readFileSync(path.join(repoRoot, rel), 'utf8');

/** カタログの配列項目を 1 つの集合にする */
const listed = (field) => new Set(FEATURE_CATALOG.flatMap((f) => f[field] ?? []));

/** found のうち set に無いものを返す */
const missing = (found, set) => [...new Set(found)].filter((v) => !set.has(v));

const matches = (source, pattern) => [...source.matchAll(pattern)].map((m) => m[1]);

function tsFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? tsFiles(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('機能一覧の載せ忘れ', () => {
  test('ID は重複しない', () => {
    const ids = FEATURE_CATALOG.map((f) => f.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  test('WebUI の画面（App.tsx の Route）', () => {
    const ignore = new Set(['/login', '/register', '/auth/callback', '/*']);
    const routes = matches(read('apps/web/src/App.tsx'), /path="([^"]+)"/g).filter((r) => !ignore.has(r));
    assert.deepEqual(missing(routes, listed('screens')), []);
  });

  test('チャットコマンド', () => {
    const types = matches(read('apps/server/src/services/command-parser.ts'), /type: '([a-z]+(?::[a-z]+)?)'/g);
    assert.deepEqual(missing(types, listed('commandTypes')), []);
  });

  test('MCP ツール', () => {
    const source = tsFiles(path.join(serverRoot, 'src/mcp')).map((f) => readFileSync(f, 'utf8')).join('\n');
    const tools = matches(source, /server\.tool\(\s*'([a-z_]+)'/g);
    assert.ok(tools.length > 10);
    assert.deepEqual(missing(tools, listed('mcpTools')), []);
  });

  test('配布スキル', () => {
    const skills = matches(read('agents/linux/src/services/skill-manager.ts'), /\{ name: '(devrelay-[a-z-]+)', script:/g);
    assert.ok(skills.length > 3);
    assert.deepEqual(missing(skills, listed('skills')), []);
  });

  test('サーバーの環境変数（DEVRELAY_*）', () => {
    // DEVRELAY_PROJECT / _TOKEN_WARN_SLOW_ はコメントにだけ現れる名前（Agent 側の変数と接頭辞表記）。
    // _AGENT_REPO_TOKEN は秘密情報で、agent-repo-rules.ts 以外に名前を書かないガードがある。
    const ignore = new Set(['DEVRELAY_PROJECT', 'DEVRELAY_TOKEN_WARN_SLOW_', 'DEVRELAY_AGENT_REPO_TOKEN']);
    const names = tsFiles(path.join(serverRoot, 'src'))
      .filter((f) => !f.endsWith('feature-catalog.ts'))
      .flatMap((f) => readFileSync(f, 'utf8').match(/DEVRELAY_[A-Z0-9_]+/g) ?? [])
      .filter((n) => !ignore.has(n));
    assert.deepEqual(missing(names, listed('env')), []);
  });

  test('利用状況の指標は実在する機能 ID を指す', () => {
    const source = read('apps/server/src/services/feature-inventory.ts');
    const block = source.slice(source.indexOf('const USAGE_METRICS'), source.indexOf('const onOff'));
    const keys = matches(block, /^ {2}'([a-z-]+)':/gm);
    assert.ok(keys.length > 30);
    assert.deepEqual(missing(keys, new Set(FEATURE_CATALOG.map((f) => f.id))), []);
  });
});

describe('要否判断の保存', () => {
  const now = new Date('2026-12-26T00:00:00Z');

  test('判断とメモは別々に更新でき、両方空なら消える', () => {
    let r = applyFeatureDecision({}, 'line', { decision: 'drop' }, now);
    r = applyFeatureDecision(r.next, 'line', { memo: ' 不要 ' }, now);
    assert.deepEqual(r.next.line, { decision: 'drop', memo: '不要', updatedAt: now.toISOString() });
    r = applyFeatureDecision(r.next, 'line', { decision: null, memo: '' }, now);
    assert.deepEqual(r.next, {});
  });

  test('不明な機能・不正な値は拒否する', () => {
    assert.equal(applyFeatureDecision({}, 'nope', { decision: 'keep' }, now).ok, false);
    assert.equal(applyFeatureDecision({}, 'line', { decision: 'x' }, now).ok, false);
    assert.equal(applyFeatureDecision({}, 'line', { memo: 'a'.repeat(501) }, now).ok, false);
  });

  test('壊れた保存値は空扱い', () => {
    assert.deepEqual(parseFeatureDecisions('{oops'), {});
    assert.deepEqual(parseFeatureDecisions('[1]'), {});
    assert.deepEqual(parseFeatureDecisions(null), {});
  });
});
