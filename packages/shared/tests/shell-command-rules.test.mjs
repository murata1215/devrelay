// Bash コマンドの解析と引数判定（shell-command-rules.ts）の単体テスト。コンパイル済み dist を読む。
// ここに書くコマンドは文字列として渡すだけで、実行しない。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseShellCommand,
  hasFileWriteRedirect,
  isSafeEnvAssignment,
  checkCommandArguments,
  isShellCommandWithinProject,
} from '../dist/shell-command-rules.js';
import { DENY_ARGUMENTS } from './fixtures/shell-command-cases.mjs';

const parsed = (command) => {
  const result = parseShellCommand(command);
  assert.equal(result.ok, true, `${JSON.stringify(command)}: ${result.reason}`);
  return result.commands;
};
const values = (command) => parsed(command).map((c) => c.words.map((w) => w.value));

describe('解析', () => {
  test('区切りでコマンドに分ける', () => {
    assert.deepEqual(values('a 1; b && c || d | e |& f & g\nh'), [['a', '1'], ['b'], ['c'], ['d'], ['e'], ['f'], ['g'], ['h']]);
    assert.equal(parsed('a & b').length, 2);
    assert.equal(parseShellCommand('a & b').hasBackground, true);
    assert.equal(parseShellCommand('a && b 2>&1').hasBackground, false);
  });

  test('引用符の中の区切りは語の一部', () => {
    assert.deepEqual(values(`a 'x;y' "p & q" r\\;s`), [['a', 'x;y', 'p & q', 'r;s']]);
    assert.deepEqual(values(`a "1\\"2" '3\\' $'4\\t5'`), [['a', '1"2', '3\\', '4\t5']]);
  });

  test('リダイレクトは語に含めず、書き込みかどうかを持つ', () => {
    const [c] = parsed('a 2>&1 >/dev/null <in');
    assert.deepEqual(c.words.map((w) => w.value), ['a']);
    assert.equal(hasFileWriteRedirect(c), false);
    for (const command of ['a >f', 'a >>f', 'a &>f', 'a >&f', 'a 2>f', 'a <>/dev/null']) {
      assert.equal(hasFileWriteRedirect(parsed(command)[0]), true, command);
    }
  });

  test('展開を含む語に印を付ける', () => {
    const words = parsed('a $X "${Y}/z" *.ts {p,q} {} plain')[0].words;
    assert.deepEqual(words.map((w) => w.expands || w.glob || w.brace), [false, true, true, true, true, false, false]);
    assert.equal(words[1].leadingVar, 'X');
    assert.equal(words[2].leadingVar, 'Y');
  });

  test('解釈できない入力は失敗にする', () => {
    for (const command of ['a "b', "a 'b", 'a $(b)', 'a `b`', 'a (b)', 'a <<E', 'a \\\nb', 'a |', 'a &&', '&& a', 'a ;; b', 'a\rb', 'a >', 'a ${x:-y}', 'a # ;', 'a >&-x']) {
      assert.equal(parseShellCommand(command).ok, false, JSON.stringify(command));
    }
  });

  test('前置してよい環境変数は表示に関わるものだけ', () => {
    const word = (command) => parsed(command)[0].words[0];
    for (const ok of ['LANG=C a', 'LC_ALL=C a', 'TZ=UTC a', 'PAGER=cat a', 'GIT_PAGER= a']) assert.equal(isSafeEnvAssignment(word(ok)), true, ok);
    for (const ng of ['PATH=. a', 'HOME=/x a', 'PAGER=x a', 'NODE_OPTIONS=x a', 'a']) assert.equal(isSafeEnvAssignment(word(ng)), false, ng);
  });
});

describe('引数の判定', () => {
  const check = (command) => checkCommandArguments(parsed(command)[0].words);

  test('find -exec の中のコマンドは呼び出し側に返す', () => {
    const result = check('find . -name x -exec grep -l y {} \\; -exec cat {} +');
    assert.equal(result.ok, true);
    assert.deepEqual(result.nested.map((n) => n.map((w) => w.value)), [['grep', '-l', 'y', '{}'], ['cat', '{}']]);
  });

  test('コマンド名がパス指定でも同じ判定をする', () => {
    assert.equal(check('/usr/bin/find . -delete').ok, false);
  });

  test('共通の入力表の引数は、単体の判定か中のコマンドの判定で拒否する', () => {
    for (const command of DENY_ARGUMENTS) {
      const result = parseShellCommand(command);
      if (!result.ok) continue;
      const direct = checkCommandArguments(result.commands[0].words);
      // `find -exec` と git の経路変更フラグは Agent 側で判定する
      if (direct.ok && (direct.nested.length > 0 || /^git (-|--git)/.test(command))) continue;
      assert.equal(direct.ok, false, command);
    }
  });
});

describe('共用調査のパス確認', () => {
  const inside = (command) => isShellCommandWithinProject(command, (p) => p.startsWith('secret'));

  test('プロジェクト内の相対パスは通す', () => {
    for (const command of ['a src/x', 'a -n 10 src', 'a --file=src/x', 'a b 2>/dev/null', 'a src/*']) assert.equal(inside(command), true, command);
  });

  test('外や貸さないパスは通さない', () => {
    for (const command of [
      'a /etc/x', 'a ~/x', 'a ../x', 'a secret/x', 'a --file=/etc/x', 'a -f/etc/x', 'a {/etc/x,}', 'a $HOME/x',
      'a .*', 'a src/.*', 'a < /etc/x', 'a "C:\\\\x"', 'a |',
    ]) assert.equal(inside(command), false, command);
  });
});
