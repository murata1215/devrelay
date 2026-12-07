// 再起動案内の cwd 事故根治サイクル（2026-12-07）: 「No projects matched the filters」のまま
// exit 0 で素通りし再起動したつもりになる事故の再発防止ガード。
//
// 背景: 旧案内 `pnpm --filter @devrelay/server restart:when-idle` を、リポジトリ外（別の pnpm
// workspace になっているホームディレクトリ等）で打つと、`--filter` のマッチ 0 件が既定では
// エラーにならず、何も実行されずに終了する。これを「ルート直下の専用スクリプト」に変えることで、
// `package.json` が無い場所で打てば pnpm 自身が非ゼロ終了でエラーにする構造に変えた。
// 本テストは、その構造と案内文の両方が後退していないことを機械的に固定する
// （`tracked-imports.test.mjs`・`help-text.test.mjs` と同じ「ドキュメントと実装の食い違いを
// 機械で検知する」流儀）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

function readRepoFile(relPath) {
  return readFileSync(path.join(repoRoot, relPath), 'utf8');
}

describe('ルート package.json: restart:server 系スクリプトが apps/server/dist を直接指している', () => {
  const pkg = JSON.parse(readRepoFile('package.json'));

  test('restart:server / restart:server:status / restart:server:force の3本がある', () => {
    assert.ok(pkg.scripts['restart:server'], 'restart:server が無い');
    assert.ok(pkg.scripts['restart:server:status'], 'restart:server:status が無い');
    assert.ok(pkg.scripts['restart:server:force'], 'restart:server:force が無い');
  });

  test('いずれも apps/server/dist/scripts/restart-when-idle.js を指している（--filter を経由しない）', () => {
    for (const key of ['restart:server', 'restart:server:status', 'restart:server:force']) {
      assert.match(pkg.scripts[key], /apps\/server\/dist\/scripts\/restart-when-idle\.js/, `${key} の指す先がずれている`);
      assert.doesNotMatch(pkg.scripts[key], /--filter/, `${key} が --filter を経由している（マッチ失敗で素通りする構造に戻ってしまう）`);
    }
  });

  test('--status/--force はスクリプト自身の引数として埋め込まれている（pnpm 自身のフラグと衝突させない）', () => {
    assert.match(pkg.scripts['restart:server:status'], /restart-when-idle\.js --status$/);
    assert.match(pkg.scripts['restart:server:force'], /restart-when-idle\.js --force$/);
  });
});

describe('CLAUDE.md: 再起動案内が `cd ` から始まる', () => {
  const source = readRepoFile('CLAUDE.md');

  test('ビルド&デプロイ節の案内行に `cd /opt/devrelay && pnpm restart:server` がある', () => {
    assert.match(source, /cd \/opt\/devrelay && pnpm restart:server/);
  });

  test('`cd` 無しの裸の `pnpm --filter @devrelay/server restart:when-idle` 案内が復活していない', () => {
    // env 変数の説明文中の一般名詞としての "restart-when-idle" 言及は許容するが、
    // 実行コマンドとして `pnpm --filter @devrelay/server restart:when-idle` を再掲していないこと
    assert.doesNotMatch(source, /pnpm --filter @devrelay\/server restart:when-idle/);
  });
});

describe('rules/project.md: 再起動案内テンプレが新形式で、devrelay-agent を含まない', () => {
  const source = readRepoFile('rules/project.md');

  test('案内例が `cd <path> && pnpm restart:server` 形式になっている', () => {
    assert.match(source, /cd \/opt\/devrelay && pnpm restart:server/);
  });

  test('`pm2 restart devrelay-server devrelay-agent`（Agent を pm2 登録しない方針と矛盾する旧案内）が案内例の実コードとして残っていない', () => {
    const idx = source.indexOf('案内例');
    assert.ok(idx > 0, '案内例セクションが見つからない');
    // 直後の最初の ``` フェンスブロック（= 実際にコピペされる案内コマンド本体）だけを見る。
    // 説明文の地の文（経緯の言及等）に "devrelay-agent" という単語が出るのは問題無いため対象外にする。
    const fenceStart = source.indexOf('```', idx);
    const fenceEnd = source.indexOf('```', fenceStart + 3);
    assert.ok(fenceStart > 0 && fenceEnd > fenceStart, '案内例のコードフェンスが見つからない');
    const codeBlock = source.slice(fenceStart, fenceEnd);
    assert.doesNotMatch(codeBlock, /devrelay-agent/);
  });
});

describe('apps/server/src/scripts/restart-when-idle.ts: cwd 非依存の .env 読み込みになっている', () => {
  const source = readRepoFile('apps/server/src/scripts/restart-when-idle.ts');

  test('`import \'dotenv/config\'`（cwd の .env を暗黙に読む形）を実コードとして使っていない', () => {
    // コメント中で経緯を説明するための言及（バッククォート付き・文中）は許容し、
    // 実際の import 文（行全体がこれだけ）だけを検出する
    const hasLiteralImportLine = source
      .split('\n')
      .some((line) => line.trim() === "import 'dotenv/config';");
    assert.equal(hasLiteralImportLine, false, '`import \'dotenv/config\';` が実コードの行として残っている');
  });

  test('__dirname（import.meta.url）基準で apps/server/.env を明示的に読んでいる', () => {
    assert.match(source, /fileURLToPath\(import\.meta\.url\)/);
    assert.match(source, /loadDotenv\(\{\s*path:\s*SERVER_ENV_PATH\s*\}\)/);
  });
});
