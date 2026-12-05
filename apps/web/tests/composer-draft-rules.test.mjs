// チャット入力欄の下書き（テキスト＋添付）をスレッド単位で覚える機能（2026-11-30）の回帰防止テスト。
// composer-draft-rules.ts（純関数・dist-test/ 経由で import）を対象にする。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDraftKey,
  estimateDraftBytes,
  appendDraftFiles,
  removeDraftFile,
  pruneDrafts,
  parkAndRestoreDraft,
  DEFAULT_DRAFT_LIMITS,
} from '../dist-test/lib/composer-draft-rules.js';

/** テスト用の添付ファイルを作るヘルパ */
function file(filename, size = 100) {
  return { filename, content: 'x'.repeat(Math.ceil(size * 4 / 3)), mimeType: 'image/png', size };
}

describe('buildDraftKey', () => {
  test('null / undefined / "" は同一キー "" に正規化される', () => {
    assert.equal(buildDraftKey(null), '');
    assert.equal(buildDraftKey(undefined), '');
    assert.equal(buildDraftKey(''), '');
  });

  test('実 sessionId はそのまま', () => {
    assert.equal(buildDraftKey('session-abc'), 'session-abc');
  });
});

describe('estimateDraftBytes', () => {
  test('size の合計を返す', () => {
    assert.equal(estimateDraftBytes([file('a', 100), file('b', 200)]), 300);
  });

  test('0件で0', () => {
    assert.equal(estimateDraftBytes([]), 0);
  });

  test('size 欠落時は base64 長から概算する', () => {
    const f = { filename: 'a', content: 'x'.repeat(100), mimeType: 'image/png' };
    assert.equal(estimateDraftBytes([f]), Math.ceil(100 * 3 / 4));
  });
});

describe('appendDraftFiles', () => {
  test('件数上限ちょうどまで受理する', () => {
    const limits = { ...DEFAULT_DRAFT_LIMITS, maxFilesPerDraft: 2 };
    const result = appendDraftFiles([], [file('a'), file('b')], limits);
    assert.equal(result.files.length, 2);
    assert.equal(result.rejected.length, 0);
  });

  test('件数上限+1は reason:"count" で拒否される', () => {
    const limits = { ...DEFAULT_DRAFT_LIMITS, maxFilesPerDraft: 2 };
    const result = appendDraftFiles([file('existing')], [file('a'), file('b')], limits);
    assert.equal(result.files.length, 2);
    assert.equal(result.rejected.length, 1);
    assert.equal(result.reason, 'count');
  });

  test('バイト上限超過は reason:"bytes" で拒否され、既存 files は壊さない', () => {
    const limits = { ...DEFAULT_DRAFT_LIMITS, maxBytesPerDraft: 150 };
    const result = appendDraftFiles([file('existing', 100)], [file('big', 100)], limits);
    assert.equal(result.files.length, 1);
    assert.equal(result.files[0].filename, 'existing');
    assert.equal(result.rejected.length, 1);
    assert.equal(result.reason, 'bytes');
  });

  test('空配列 incoming は no-op（既存と同内容を返す）', () => {
    const current = [file('a')];
    const result = appendDraftFiles(current, []);
    assert.deepEqual(result.files, current);
    assert.deepEqual(result.rejected, []);
  });
});

describe('removeDraftFile', () => {
  test('範囲内 index で1件だけ消える', () => {
    const files = [file('a'), file('b'), file('c')];
    const result = removeDraftFile(files, 1);
    assert.deepEqual(result.map(f => f.filename), ['a', 'c']);
  });

  test('範囲外・負値は変化なし', () => {
    const files = [file('a')];
    assert.deepEqual(removeDraftFile(files, 5), files);
    assert.deepEqual(removeDraftFile(files, -1), files);
  });
});

describe('pruneDrafts', () => {
  test('text 空 + files 0 のエントリを削除する', () => {
    const drafts = { s1: { text: '', files: [], updatedAt: 1 }, s2: { text: 'hi', files: [], updatedAt: 2 } };
    const { drafts: result } = pruneDrafts(drafts);
    assert.deepEqual(Object.keys(result), ['s2']);
  });

  test('バイト超過時は古い順に files だけ剥がして text は残す', () => {
    const drafts = {
      old: { text: 'old text', files: [file('a', 100)], updatedAt: 1 },
      new: { text: 'new text', files: [file('b', 100)], updatedAt: 2 },
    };
    const limits = { ...DEFAULT_DRAFT_LIMITS, maxParkedBytes: 150, maxParkedDrafts: 10 };
    const { drafts: result, strippedKeys } = pruneDrafts(drafts, limits);
    assert.deepEqual(strippedKeys, ['old']);
    assert.equal(result.old.text, 'old text');
    assert.deepEqual(result.old.files, []);
    assert.equal(result.new.files.length, 1);
  });

  test('件数超過時は古い順にエントリごと削除する', () => {
    const drafts = {
      s1: { text: 'a', files: [], updatedAt: 1 },
      s2: { text: 'b', files: [], updatedAt: 2 },
      s3: { text: 'c', files: [], updatedAt: 3 },
    };
    const limits = { ...DEFAULT_DRAFT_LIMITS, maxParkedDrafts: 2 };
    const { drafts: result, evictedKeys } = pruneDrafts(drafts, limits);
    assert.deepEqual(evictedKeys, ['s1']);
    assert.deepEqual(Object.keys(result).sort(), ['s2', 's3']);
  });

  test('上限内なら何も変えない', () => {
    const drafts = { s1: { text: 'a', files: [], updatedAt: 1 } };
    const { drafts: result, evictedKeys, strippedKeys } = pruneDrafts(drafts);
    assert.deepEqual(result, drafts);
    assert.deepEqual(evictedKeys, []);
    assert.deepEqual(strippedKeys, []);
  });
});

describe('parkAndRestoreDraft（本体）', () => {
  test('別スレッドへ切替: 現在の下書きが退避され、切替先の下書きが復元される', () => {
    const result = parkAndRestoreDraft({
      drafts: { s2: { text: 'restored', files: [], updatedAt: 1 } },
      draftSessionId: 's1',
      nextSessionId: 's2',
      currentText: 'current draft',
      currentFiles: [file('img')],
      nowMs: 1000,
    });
    assert.equal(result.text, 'restored');
    assert.deepEqual(result.files, []);
    assert.equal(result.drafts.s1.text, 'current draft');
    assert.equal(result.drafts.s1.files.length, 1);
  });

  test('切替先に下書きが無ければ空を返す', () => {
    const result = parkAndRestoreDraft({
      drafts: {},
      draftSessionId: 's1',
      nextSessionId: 's2',
      currentText: 'draft',
      currentFiles: [],
      nowMs: 1000,
    });
    assert.equal(result.text, '');
    assert.deepEqual(result.files, []);
    assert.equal(result.drafts.s1.text, 'draft');
  });

  test('draftSessionId === nextSessionId（同一キー）なら恒等（二重適用・到着順レース耐性）', () => {
    const args = {
      drafts: { s1: { text: 'parked', files: [], updatedAt: 1 } },
      draftSessionId: 's1',
      nextSessionId: 's1',
      currentText: 'current',
      currentFiles: [file('a')],
      nowMs: 1000,
    };
    const result = parkAndRestoreDraft(args);
    assert.equal(result.text, 'current');
    assert.deepEqual(result.files, args.currentFiles);
    assert.deepEqual(result.drafts, args.drafts);
  });

  test('同じ引数で2回適用しても1回と同じ結果になる（React 19 の updater 多重呼び出し耐性）', () => {
    const args = {
      drafts: { s2: { text: 'restored', files: [], updatedAt: 1 } },
      draftSessionId: 's1',
      nextSessionId: 's2',
      currentText: 'draft',
      currentFiles: [],
      nowMs: 1000,
    };
    const once = parkAndRestoreDraft(args);
    const twice = parkAndRestoreDraft(args);
    assert.deepEqual(once, twice);
  });

  test('未確定（null）→ 実スレッドへの切替: "" キーに退避され、実スレッドの下書きが復元される', () => {
    const result = parkAndRestoreDraft({
      drafts: {},
      draftSessionId: null,
      nextSessionId: 'session-1',
      currentText: 'typed before connect',
      currentFiles: [],
      nowMs: 1000,
    });
    assert.equal(result.drafts[''].text, 'typed before connect');
    assert.equal(result.text, '');
  });

  test('現在の下書きが両方空なら空エントリを drafts に残さない', () => {
    const result = parkAndRestoreDraft({
      drafts: {},
      draftSessionId: 's1',
      nextSessionId: 's2',
      currentText: '',
      currentFiles: [],
      nowMs: 1000,
    });
    assert.equal(result.drafts.s1, undefined);
  });

  test('入力の drafts オブジェクトを破壊的変更しない', () => {
    const inputDrafts = { s2: { text: 'restored', files: [], updatedAt: 1 } };
    const frozen = Object.freeze({ ...inputDrafts });
    assert.doesNotThrow(() => parkAndRestoreDraft({
      drafts: frozen,
      draftSessionId: 's1',
      nextSessionId: 's2',
      currentText: 'draft',
      currentFiles: [],
      nowMs: 1000,
    }));
  });

  test('nowMs を渡した分だけ updatedAt が決まる（内部で Date.now() を呼ばない）', () => {
    const result = parkAndRestoreDraft({
      drafts: {},
      draftSessionId: 's1',
      nextSessionId: 's2',
      currentText: 'draft',
      currentFiles: [],
      nowMs: 12345,
    });
    assert.equal(result.drafts.s1.updatedAt, 12345);
  });
});
