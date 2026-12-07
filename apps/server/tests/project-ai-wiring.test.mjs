// プロジェクト AI 選択サイクル（2026-12-06）の配線（wiring）ソース静的ガード
// （node:fs のみ、dist/ には依存しない。cross-ask-isolation-wiring.test.mjs と同じ手口）。
//
// これが無いと、将来のリファクタで以下が黙って外れても気づけない:
// - handleProjectConnect() の新規スレッド作成が decideNewThreadAi() を経由しなくなり、
//   `//connect`/`p` 経由の新スレッドだけ再び「直近スレッドの aiTool」優先に戻ってしまう
// - handleSessionAiTool() が decideAiToolSubstitutionWrite() を経由しなくなり、
//   Agent の無断差し替え報告で再び Project.defaultAi が書き換わってしまう
// - `a!` が scope:'thread' を command-handler.ts の両方の分岐（switch 文 / handleSelect）に
//   渡さなくなり、"プロジェクトの既定は変えない" という前提が崩れる

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..');

function readServerSource(relPath) {
  return readFileSync(path.join(serverRoot, relPath), 'utf8');
}

describe('command-handler.ts: 新規スレッドの AI 決定が decideNewThreadAi() を経由する', () => {
  const source = readServerSource('src/services/command-handler.ts');

  // `decideNewThreadAi({` （開き波括弧つき）で実際の呼び出しを探す。コメント中の
  // `decideNewThreadAi()`（空括弧の言及）と区別するため。
  test('decideNewThreadAi({ の呼び出しが createSession( より前にある', () => {
    const decideIdx = source.indexOf('decideNewThreadAi({');
    const createIdx = source.indexOf('sessionId = await createSession(');
    assert.ok(decideIdx > 0, 'decideNewThreadAi( call not found');
    assert.ok(createIdx > decideIdx, 'decideNewThreadAi must precede createSession');
  });

  test('isProjectAiEnabled(process.env.DEVRELAY_PROJECT_AI) が渡っている', () => {
    const idx = source.indexOf('decideNewThreadAi({');
    const body = source.slice(idx, idx + 300);
    assert.match(body, /isProjectAiEnabled\(process\.env\.DEVRELAY_PROJECT_AI\)/);
  });
});

describe('agent-manager.ts: handleSessionAiTool が decideAiToolSubstitutionWrite() でゲートされている', () => {
  const source = readServerSource('src/services/agent-manager.ts');

  // `decideAiToolSubstitutionWrite({` （開き波括弧つき）で実際の呼び出しを探す。コメント中の
  // `decideAiToolSubstitutionWrite()`（空括弧の言及）と区別するため。
  test('decideAiToolSubstitutionWrite({ の呼び出しが prisma.project.update( より前にある', () => {
    const fnIdx = source.indexOf('async function handleSessionAiTool');
    assert.ok(fnIdx > 0, 'handleSessionAiTool not found');
    const body = source.slice(fnIdx, fnIdx + 2000);
    const decideIdx = body.indexOf('decideAiToolSubstitutionWrite({');
    const updateIdx = body.indexOf('prisma.project.update(');
    assert.ok(decideIdx > 0, 'decideAiToolSubstitutionWrite( call not found in handleSessionAiTool');
    assert.ok(updateIdx > decideIdx, 'decideAiToolSubstitutionWrite must precede prisma.project.update');
  });

  test('isProjectAiEnabled(process.env.DEVRELAY_PROJECT_AI) が渡っている', () => {
    const idx = source.indexOf('decideAiToolSubstitutionWrite({');
    const body = source.slice(idx, idx + 200);
    assert.match(body, /isProjectAiEnabled\(process\.env\.DEVRELAY_PROJECT_AI\)/);
  });
});

describe('command-handler.ts: `a!`（scope:thread）が switch 文と handleSelect の両方に伝わっている', () => {
  const source = readServerSource('src/services/command-handler.ts');

  test("case 'ai:list' が command.scope を handleAiList に渡す", () => {
    const idx = source.indexOf("case 'ai:list':");
    assert.ok(idx > 0, "case 'ai:list' not found");
    const body = source.slice(idx, idx + 100);
    assert.match(body, /handleAiList\(context,\s*command\.scope\)/);
  });

  test("case 'ai:switch' が command.scope を handleAiSwitch に渡す", () => {
    const idx = source.indexOf("case 'ai:switch':");
    assert.ok(idx > 0, "case 'ai:switch' not found");
    const body = source.slice(idx, idx + 100);
    assert.match(body, /handleAiSwitch\(context,\s*command\.tool,\s*command\.scope\)/);
  });

  test("case 'select' が command.scope を handleSelect に渡す", () => {
    const idx = source.indexOf("case 'select':");
    assert.ok(idx > 0, "case 'select' not found");
    const body = source.slice(idx, idx + 100);
    assert.match(body, /handleSelect\(command\.number,\s*context,\s*command\.scope\)/);
  });

  test('handleAiSwitch が decideAiSwitchScope( を経由して Project.defaultAi 書き込みを分岐している', () => {
    const idx = source.indexOf('async function handleAiSwitch(');
    assert.ok(idx > 0, 'handleAiSwitch not found');
    const body = source.slice(idx, idx + 1600);
    assert.match(body, /decideAiSwitchScope\(\{\s*scope\s*\}\)/);
    assert.match(body, /if\s*\(writeProjectDefault\)/);
  });
});

describe('packages/shared/src/constants.ts: `a!` ショートカットが登録されている', () => {
  const source = readFileSync(path.resolve(serverRoot, '../../packages/shared/src/constants.ts'), 'utf8');

  test("SHORTCUTS['a!'] === 'ai:list'", () => {
    assert.match(source, /'a!':\s*'ai:list'/);
  });
});
