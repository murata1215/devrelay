// 保存名の分離が崩れないことのソースガード。
// 公開パスごとに分ける保存値は、必ず storageKey() を通す。
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const srcRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const sources = readdirSync(srcRoot, { recursive: true })
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => ({ file: f, text: readFileSync(path.join(srcRoot, f), 'utf8') }));

/** パターンに一致するソースのファイル名一覧 */
const filesMatching = (re) => sources.filter((s) => re.test(s.text)).map((s) => s.file);

describe('storage-key-source-guards', () => {
  test("localStorage に 'token' を直接指定した参照が無い", () => {
    assert.deepEqual(filesMatching(/localStorage\s*\.\s*\w+\(\s*['"`]token['"`]/), []);
  });

  for (const name of [
    'devrelay-pinned-tabs',
    'devrelay-tab-names',
    'devrelay-chat-display',
    'devrelay-push-dismissed',
    'devrelay-push-subscribed',
  ]) {
    test(`${name} は storageKey() を通る`, () => {
      const literal = new RegExp(`(?<!storageKey\\()['"\`]${name}['"\`]`);
      assert.deepEqual(filesMatching(literal), []);
    });
  }

  test('ポータル既読の定数はそのまま localStorage に渡さない', () => {
    assert.deepEqual(filesMatching(/localStorage\s*\.\s*\w+\(\s*PORTAL_NEWS_SEEN_KEY/), []);
  });
});
