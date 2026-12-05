import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * スレッド宛先バグ根治サイクル（2026-11-30）: `web.ts` の処理順（宛先検証 → hint フォールバック →
 * //connect）が将来のリファクタで逆転しないことを、ソースの行番号比較で固定する。
 * ここが逆転すると「無言で別スレッドへフォールバック」が再発する（事象A/B）。
 */
const __dirname = dirname(fileURLToPath(import.meta.url));
const webTsSource = readFileSync(join(__dirname, '../src/platforms/web.ts'), 'utf-8');

function firstIndexOf(source, needle) {
  const idx = source.indexOf(needle);
  assert.notEqual(idx, -1, `ソース中に "${needle}" が見つかりません`);
  return idx;
}

describe('web.ts の宛先検証・配線', () => {
  test('planWebCommandTarget の呼び出しが handleProjectConnect（hint フォールバック）より前にある', () => {
    const planIdx = firstIndexOf(webTsSource, 'planWebCommandTarget(');
    const hintConnectIdx = firstIndexOf(webTsSource, 'await handleProjectConnect(hintProjectId, context)');
    assert.ok(planIdx < hintConnectIdx, 'planWebCommandTarget は hint フォールバックより前に呼ぶこと');
  });

  test('shouldApplyProjectHint が hint フォールバックの条件に使われている', () => {
    assert.match(webTsSource, /shouldApplyProjectHint\(targetFinalAction\)/);
  });

  test('decideConnectExplicit が //connect 分岐内で使われている', () => {
    const connectBranchIdx = firstIndexOf(webTsSource, "text?.startsWith('//connect ')");
    const decideConnectIdx = firstIndexOf(webTsSource, 'decideConnectExplicit(');
    assert.ok(connectBranchIdx < decideConnectIdx, 'decideConnectExplicit は //connect 分岐の中で呼ぶこと');
  });

  test('reject 判定は web:error を返して break する（別スレッドへ実行を続けない）', () => {
    // "reject" の分岐直後に web:error の送信と break がセットで現れることを確認する
    const rejectSections = webTsSource.split("action === 'reject'").slice(1);
    assert.ok(rejectSections.length >= 2, '宛先検証・//connect 検証の両方に reject 分岐があること');
    for (const section of rejectSections) {
      const nextBreakIdx = section.indexOf('break;');
      const nextErrorIdx = section.indexOf("type: 'web:error'");
      assert.ok(nextErrorIdx !== -1 && nextErrorIdx < nextBreakIdx, 'reject 分岐は web:error → break の順であること');
    }
  });

  test('emitSessionInfoIfChanged が isSessionInfoSelfOnlyEnabled を使っている', () => {
    assert.match(webTsSource, /isSessionInfoSelfOnlyEnabled\(process\.env\.DEVRELAY_SESSION_INFO_SELF_ONLY\)/);
  });
});
