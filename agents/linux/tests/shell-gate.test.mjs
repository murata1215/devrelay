// プランモード・自動承認の Bash 判定と、その配線のテスト。`pnpm build` 後の dist を読む。
// ここに書くコマンドは判定関数に文字列として渡すだけで、実行しない。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  decideBashCommand,
  isBacklogSkillInvocation,
  isBashAutoApprovedByRules,
  tokenizeSegment,
} from '../dist/services/plan-permission.js';
import {
  ALLOWED, READONLY, WRITE, DENY_SYNTAX, DENY_ARGUMENTS, ALLOW,
} from '../../../packages/shared/tests/fixtures/shell-command-cases.mjs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const plan = (command, extra = {}) => decideBashCommand({
  command, allowedTools: ALLOWED, readonlyBashCommands: READONLY, writeBashCommands: WRITE, ...extra,
}).behavior;

describe('プランモード', () => {
  test('構文で拒否する入力', () => {
    for (const command of DENY_SYNTAX) assert.equal(plan(command), 'deny', JSON.stringify(command));
  });

  test('引数で拒否する入力', () => {
    for (const command of DENY_ARGUMENTS) assert.equal(plan(command), 'deny', JSON.stringify(command));
  });

  test('許可し続ける入力', () => {
    for (const command of ALLOW) assert.equal(plan(command), 'allow', JSON.stringify(command));
  });
});

describe('「常に許可」の自動承認', () => {
  const approved = (command) => isBashAutoApprovedByRules(['Bash(git *)', 'Bash(ls *)'], command);

  test('全コマンドがルールに一致すれば承認する', () => {
    for (const command of ['git status', 'git log && ls -la', 'git status 2>&1', 'git log >/dev/null']) assert.equal(approved(command), true, command);
  });

  test('一致しないコマンドや書き込みがあれば人に確認する', () => {
    for (const command of [
      'git status; touch x', 'git log | tee x', 'git status & touch x', 'git log > f', 'LANG=C git log', 'git log $(touch x)', 'git "a', '',
    ]) assert.equal(approved(command), false, JSON.stringify(command));
  });
});

describe('Backlog スキル', () => {
  const script = '.claude/skills/devrelay-backlog/scripts/backlog.sh';
  const invoke = (path, homeDir) => isBacklogSkillInvocation(tokenizeSegment(`bash "${path}" list`), homeDir);

  test('指定したホーム直下のスキルだけを認める', () => {
    assert.equal(invoke(`/home/u/${script}`, '/home/u'), true);
    assert.equal(isBacklogSkillInvocation(tokenizeSegment(`bash ~/${script} list`), '/home/u'), true);
    assert.equal(invoke(`/home/other/${script}`, '/home/u'), false);
    assert.equal(invoke(`/tmp/x/${script}`, '/home/u'), false);
  });

  test('Windows のホームは WSL・Git bash の表記も認める', () => {
    const home = 'C:\\Users\\U';
    for (const path of [`C:/Users/U/${script}`, `/mnt/c/Users/U/${script}`, `/c/users/u/${script}`]) assert.equal(invoke(path, home), true, path);
    assert.equal(invoke(`/c/Users/other/${script}`, home), false);
  });
});

describe('配線', () => {
  const runner = read('../src/services/ai-runner.ts');

  test('プランモードの判定 2 か所にホームディレクトリを渡す', () => {
    assert.equal((runner.match(/homeDir: os\.homedir\(\),/g) ?? []).length, 2);
  });

  test('共用調査は Backlog の例外を使わず、パスを確認する', () => {
    const start = runner.indexOf('const isCrossAskBashCommandAllowed');
    const body = runner.slice(start, start + 1500);
    assert.match(body, /allowBacklogSkill: false,/);
    assert.match(body, /isShellCommandWithinProject\(command, isDeniedProjectRelativePath\)/);
  });

  test('「常に許可」の Bash は全コマンドの一致で判定する', () => {
    const start = runner.indexOf('function isToolSessionApproved(');
    assert.match(runner.slice(start, start + 800), /isBashAutoApprovedByRules\(\[\.\.\.sessionApprovedTools\], input\.command\)/);
  });
});

describe('Agent 間のずれ防止', () => {
  test('linux と macos の判定ファイルは同一', () => {
    for (const file of ['plan-permission.ts']) {
      assert.equal(read(`../../linux/src/services/${file}`), read(`../../macos/src/services/${file}`), file);
    }
  });

  test('Electron 版は Bash を判定できないため、関係する capability を申告しない', () => {
    const connection = read('../../windows/src/services/connection.ts');
    for (const capability of ['plan-gate-hook', 'cross-ask-shared-investigation', 'cross-ask-shared-investigation-strict']) {
      assert.ok(connection.includes(`c !== '${capability}'`), capability);
    }
  });

  test('サーバーは共用調査の Bash を新しい capability がある場合だけ許可する', () => {
    for (const file of ['services/cross-ask-runner.ts', 'routes/document-api.ts', 'routes/api.ts']) {
      const source = read(`../../../apps/server/src/${file}`);
      assert.match(source, /'cross-ask-shared-investigation-strict'\)/, file);
      assert.doesNotMatch(source, /'cross-ask-shared-investigation'\)/, file);
    }
  });
});
