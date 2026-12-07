import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  isListProjectsRecentEnabled,
  normalizeListProjectsOptions,
  resolveProjectActivityAt,
  sortProjectsByRecency,
  normalizeSummaryText,
  LIST_PROJECTS_RECENT_DEFAULT_LIMIT,
  LIST_PROJECTS_RECENT_MAX_LIMIT,
} from '../dist/services/project-recency.js';

/**
 * MCP list_projects 最近使った順サイクル（2026-12-06）: `project-recency.ts` の純粋な単体テスト。
 */

describe('isListProjectsRecentEnabled', () => {
  test('既定 ON（undefined は有効）', () => {
    assert.equal(isListProjectsRecentEnabled(undefined), true);
  });
  test("'0' のみ無効", () => {
    assert.equal(isListProjectsRecentEnabled('0'), false);
  });
  test("'1' やその他の値は無効化しない", () => {
    assert.equal(isListProjectsRecentEnabled('1'), true);
    assert.equal(isListProjectsRecentEnabled('yes'), true);
  });
});

describe('normalizeListProjectsOptions', () => {
  test('引数なし → 従来挙動（name / limit null）', () => {
    const result = normalizeListProjectsOptions({ enabled: true });
    assert.deepEqual(result, { sortBy: 'name', limit: null });
  });

  test("sortBy 省略・enabled=true で limit だけ渡すと name モードで limit がクランプされる", () => {
    assert.deepEqual(normalizeListProjectsOptions({ limit: 5, enabled: true }), { sortBy: 'name', limit: 5 });
    assert.deepEqual(normalizeListProjectsOptions({ limit: 0, enabled: true }), { sortBy: 'name', limit: 1 });
    assert.deepEqual(normalizeListProjectsOptions({ limit: -1, enabled: true }), { sortBy: 'name', limit: 1 });
    assert.deepEqual(normalizeListProjectsOptions({ limit: 999, enabled: true }), { sortBy: 'name', limit: LIST_PROJECTS_RECENT_MAX_LIMIT });
  });

  test("sortBy:'recent' + enabled=true、limit 省略 → 既定件数", () => {
    const result = normalizeListProjectsOptions({ sortBy: 'recent', enabled: true });
    assert.deepEqual(result, { sortBy: 'recent', limit: LIST_PROJECTS_RECENT_DEFAULT_LIMIT });
  });

  test("sortBy:'recent' の limit は 1〜100 にクランプされる", () => {
    assert.deepEqual(normalizeListProjectsOptions({ sortBy: 'recent', limit: 0, enabled: true }), { sortBy: 'recent', limit: 1 });
    assert.deepEqual(normalizeListProjectsOptions({ sortBy: 'recent', limit: -5, enabled: true }), { sortBy: 'recent', limit: 1 });
    assert.deepEqual(normalizeListProjectsOptions({ sortBy: 'recent', limit: 999, enabled: true }), { sortBy: 'recent', limit: LIST_PROJECTS_RECENT_MAX_LIMIT });
    assert.deepEqual(normalizeListProjectsOptions({ sortBy: 'recent', limit: 5, enabled: true }), { sortBy: 'recent', limit: 5 });
  });

  test('enabled=false のときは recent を要求しても name に落ちる（limit も無視され null）', () => {
    const result = normalizeListProjectsOptions({ sortBy: 'recent', limit: 5, enabled: false });
    assert.deepEqual(result, { sortBy: 'name', limit: null });
  });

  test('不正な sortBy 文字列は name として扱う', () => {
    const result = normalizeListProjectsOptions({ sortBy: 'bogus', enabled: true });
    assert.equal(result.sortBy, 'name');
  });

  test('非数値・NaN の limit は無視され既定にフォールバックする', () => {
    assert.deepEqual(
      normalizeListProjectsOptions({ sortBy: 'recent', limit: NaN, enabled: true }),
      { sortBy: 'recent', limit: LIST_PROJECTS_RECENT_DEFAULT_LIMIT }
    );
  });
});

describe('resolveProjectActivityAt', () => {
  test('両方 null → null', () => {
    assert.equal(resolveProjectActivityAt({ maxLastActiveAtMs: null, maxStartedAtMs: null }), null);
  });
  test('lastActiveAt のみ', () => {
    assert.equal(resolveProjectActivityAt({ maxLastActiveAtMs: 100, maxStartedAtMs: null }), 100);
  });
  test('startedAt のみ', () => {
    assert.equal(resolveProjectActivityAt({ maxLastActiveAtMs: null, maxStartedAtMs: 100 }), 100);
  });
  test('lastActiveAt が新しい方なら lastActiveAt を返す', () => {
    assert.equal(resolveProjectActivityAt({ maxLastActiveAtMs: 500, maxStartedAtMs: 100 }), 500);
  });
  test('startedAt が新しい方なら startedAt を返す（lastActiveAt が無いセッションが新規作成された場合）', () => {
    assert.equal(resolveProjectActivityAt({ maxLastActiveAtMs: 100, maxStartedAtMs: 500 }), 500);
  });
});

describe('sortProjectsByRecency', () => {
  test('新しい順に並ぶ', () => {
    const rows = [
      { name: 'a', activityAtMs: 100 },
      { name: 'b', activityAtMs: 300 },
      { name: 'c', activityAtMs: 200 },
    ];
    const sorted = sortProjectsByRecency(rows);
    assert.deepEqual(sorted.map(r => r.name), ['b', 'c', 'a']);
  });

  test('activityAtMs が null のものは末尾に落ちる', () => {
    const rows = [
      { name: 'a', activityAtMs: null },
      { name: 'b', activityAtMs: 100 },
    ];
    const sorted = sortProjectsByRecency(rows);
    assert.deepEqual(sorted.map(r => r.name), ['b', 'a']);
  });

  test('同時刻は name 昇順で安定する', () => {
    const rows = [
      { name: 'zebra', activityAtMs: 100 },
      { name: 'alpha', activityAtMs: 100 },
    ];
    const sorted = sortProjectsByRecency(rows);
    assert.deepEqual(sorted.map(r => r.name), ['alpha', 'zebra']);
  });

  test('全て null の場合も name 昇順で安定する', () => {
    const rows = [
      { name: 'zebra', activityAtMs: null },
      { name: 'alpha', activityAtMs: null },
    ];
    const sorted = sortProjectsByRecency(rows);
    assert.deepEqual(sorted.map(r => r.name), ['alpha', 'zebra']);
  });

  test('元配列を破壊しない', () => {
    const rows = [
      { name: 'a', activityAtMs: 100 },
      { name: 'b', activityAtMs: 300 },
    ];
    const original = [...rows];
    sortProjectsByRecency(rows);
    assert.deepEqual(rows, original);
  });
});

describe('normalizeSummaryText', () => {
  test('null/undefined/非文字列は null', () => {
    assert.equal(normalizeSummaryText(null, 160), null);
    assert.equal(normalizeSummaryText(undefined, 160), null);
  });

  test('空文字列・空白のみは null', () => {
    assert.equal(normalizeSummaryText('', 160), null);
    assert.equal(normalizeSummaryText('   \n\t  ', 160), null);
  });

  test('改行・連続空白を単一スペースに畳み込む', () => {
    assert.equal(normalizeSummaryText('foo\n\nbar   baz', 160), 'foo bar baz');
  });

  test('前後の空白を trim する', () => {
    assert.equal(normalizeSummaryText('  foo bar  ', 160), 'foo bar');
  });

  test('maxLength 以下ならそのまま返す', () => {
    assert.equal(normalizeSummaryText('short', 160), 'short');
  });

  test('maxLength を超えると切り詰めて … を付ける', () => {
    const result = normalizeSummaryText('a'.repeat(200), 160);
    assert.equal(result.length, 161);
    assert.equal(result, `${'a'.repeat(160)}…`);
  });
});
