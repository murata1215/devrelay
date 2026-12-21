// whoami（2026-12-21）: 配線のソース静的ガード（node:fs のみ、dist/ には依存しない）。
//
// 将来のリファクタで以下が黙って外れても気づけるようにする:
// - whoami ツールが DEVRELAY_WHOAMI キルスイッチの外に出る
// - REST whoami が ?token= クエリを読む（PAT が URL・ログに残る）
// - authenticateMcp が resolveBearerIdentity を経由しなくなり、判定ロジックが二重化する
// - /api/auth/me が whoami 対応のため書き換えられる（既存挙動を変えない約束）

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..');
const read = (rel) => readFileSync(path.join(serverRoot, rel), 'utf8');

describe('mcp/tools.ts: whoami ツール', () => {
  const source = read('src/mcp/tools.ts');
  const gate = source.indexOf('isWhoamiEnabled(process.env.DEVRELAY_WHOAMI)');
  const tool = source.indexOf("'whoami'");
  const listProjects = source.indexOf("'list_projects'");
  const writeSection = source.indexOf('書き込み系ツール');

  test('whoami はキルスイッチのブロック内にある', () => {
    assert.ok(gate > 0 && tool > gate, 'whoami が isWhoamiEnabled の内側に無い');
    assert.ok(tool < listProjects, 'whoami は list_projects より前（ゲート直後）');
  });

  test('whoami は参照系セクションにある（書き込み系より前）', () => {
    assert.ok(tool < writeSection);
  });

  test('返却は buildWhoamiPayload 経由（項目を固定）', () => {
    const body = source.slice(tool, listProjects);
    assert.ok(body.includes('buildWhoamiPayload('));
  });
});

describe('routes/auth.ts: GET /api/auth/whoami', () => {
  const source = read('src/routes/auth.ts');
  const start = source.indexOf("'/api/auth/whoami'");
  const end = source.indexOf('// Google OAuth');

  test('ルートが存在し、キルスイッチと resolveBearerIdentity を使う', () => {
    assert.ok(start > 0);
    const body = source.slice(start, end);
    assert.ok(body.includes('isWhoamiEnabled(process.env.DEVRELAY_WHOAMI)'));
    assert.ok(body.includes('resolveBearerIdentity(request)'));
    assert.ok(body.includes('buildWhoamiPayload('));
  });

  test('?token= クエリを読まない（PAT を URL に載せさせない）', () => {
    const body = source.slice(start, end);
    assert.ok(!body.includes('request.query'));
    assert.ok(!body.includes('query.token'));
  });

  test('/api/auth/me は従来どおり authenticate + formatUser のまま', () => {
    assert.ok(
      source.includes("app.get('/api/auth/me', { preHandler: authenticate }, async (request) => {") &&
      source.includes('return { user: formatUser(user) };'),
    );
  });
});

describe('mcp/auth.ts: 判定の一本化', () => {
  const source = read('src/mcp/auth.ts');
  test('authenticateMcp は resolveBearerIdentity のラッパー', () => {
    const i = source.indexOf('export async function authenticateMcp');
    const body = source.slice(i, source.indexOf('}', source.indexOf('return result.ok', i)));
    assert.ok(body.includes('resolveBearerIdentity(request)'));
  });
  test('PAT の選択結果に token / tokenHash を返さない（id/userId/name のみ）', () => {
    assert.ok(source.includes('return { id: pat.id, userId: pat.userId, name: pat.name };'));
  });
});
