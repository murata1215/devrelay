// Pulse 実行中可視性サイクル（2026-12-07）: rail-running-first.ts の単体テスト。
// 外部 import ゼロの純粋関数をコンパイル済み dist から直接 import する
// （thread-activity.test.mjs と同じ流儀）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mergeRunningFirst, isRailRunningFirstEnabled } from '../dist/services/rail-running-first.js';

describe('isRailRunningFirstEnabled: 既定 ON（"0" のときだけ無効）', () => {
  test('未設定・"1"・その他の値は有効', () => {
    assert.equal(isRailRunningFirstEnabled(undefined), true);
    assert.equal(isRailRunningFirstEnabled('1'), true);
    assert.equal(isRailRunningFirstEnabled('x'), true);
  });
  test('"0" のみ無効', () => {
    assert.equal(isRailRunningFirstEnabled('0'), false);
  });
});

describe('mergeRunningFirst', () => {
  const getId = (row) => row.id;

  test('runningRows が空ならpageRowsをそのまま返す', () => {
    const pageRows = [{ id: 'a' }, { id: 'b' }];
    const result = mergeRunningFirst({ pageRows, runningRows: [], limit: 10, getId });
    assert.deepEqual(result, pageRows);
  });

  test('pageRows に既に含まれる行は runningRows から除外され重複しない', () => {
    const pageRows = [{ id: 'a' }, { id: 'b' }];
    const runningRows = [{ id: 'b' }]; // 既にページにある
    const result = mergeRunningFirst({ pageRows, runningRows, limit: 10, getId });
    assert.deepEqual(result.map(getId), ['a', 'b']);
  });

  test('ページに無い実行中の行は先頭に追加される', () => {
    const pageRows = [{ id: 'a' }, { id: 'b' }];
    const runningRows = [{ id: 'running1' }];
    const result = mergeRunningFirst({ pageRows, runningRows, limit: 10, getId });
    assert.deepEqual(result.map(getId), ['running1', 'a', 'b']);
  });

  test('追加した分で limit を超えたら、ページ末尾（最も古い）から切り捨てられる', () => {
    const pageRows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const runningRows = [{ id: 'running1' }, { id: 'running2' }];
    const result = mergeRunningFirst({ pageRows, runningRows, limit: 3, getId });
    // running1, running2 が先頭に入り、limit=3 なので a のみ残り b,c は落ちる
    assert.deepEqual(result.map(getId), ['running1', 'running2', 'a']);
  });

  test('runningRows が複数件のとき、渡された順序のまま先頭に積まれる', () => {
    const pageRows = [{ id: 'a' }];
    const runningRows = [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }];
    const result = mergeRunningFirst({ pageRows, runningRows, limit: 10, getId });
    assert.deepEqual(result.map(getId), ['r1', 'r2', 'r3', 'a']);
  });

  test('limit が pageRows.length より小さい場合も正しく切り詰める（runningRows 無し）', () => {
    const pageRows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const result = mergeRunningFirst({ pageRows, runningRows: [], limit: 2, getId });
    assert.deepEqual(result.map(getId), ['a', 'b']);
  });

  test('limit=0 は空配列', () => {
    const pageRows = [{ id: 'a' }];
    const result = mergeRunningFirst({ pageRows, runningRows: [{ id: 'r1' }], limit: 0, getId });
    assert.deepEqual(result, []);
  });
});
