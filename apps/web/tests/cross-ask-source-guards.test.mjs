// クロスユーザー Team Phase C: `//connect` 送信箇所のソース静的ガード（node:fs で実ソースを
// 読み、コンパイル成果物には依存しない。lite-source-guards.test.mjs と同じ手口）。
//
// これが無いと、将来のリファクタで ChatPage.tsx に新しい `sendCommand('//connect ...')` 呼び出しが
// 追加されたときに `shouldSendConnect()` ガードを経由させ忘れても気づけない。2026-11-09 の
// 「クロスユーザー Team のメンバー行には既に他人の projectId が入っているため、ツリーに
// 他人の projectId を並べるとクリック 1 回で踏める」という設計レビューで発見した既知の穴
// （#370 由来の汎用ハンドラ群が `//connect` を無条件に送る）を機械的に固定する。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');

function readSource(relPath) {
  return readFileSync(path.join(webRoot, relPath), 'utf8');
}

describe('ChatPage.tsx: `//connect` 送出は planAndExecuteProjectSwitch() 経由に一本化されている（スレッド宛先バグ根治サイクル 2026-11-30）', () => {
  const source = readSource('src/pages/ChatPage.tsx');

  // 旧実装（5 箇所の生 sendCommand('//connect ...')、各々 shouldSendConnect() で個別ガード）は
  // decideProjectSwitchPlan()（project-connect-rules.ts、cross-tab ガードを内包）を介した
  // planAndExecuteProjectSwitch() 1 本に統合された。生の //connect 呼び出しが復活していないか、
  // 呼び出し元が全て新しい一本化経路を通っているかを固定する。
  const rawConnectCallRegex = /send(?:Command|CommandRef\.current|ConnectFn)\(`\/\/connect \$\{[^}]+\}`\)/g;
  const rawMatches = [...source.matchAll(rawConnectCallRegex)];
  const planCallRegex = /planAndExecuteProjectSwitch\(/g;
  const planMatches = [...source.matchAll(planCallRegex)];

  test('生の //connect 呼び出しは executeProjectSwitchPlan 内の2箇所（ws-connect 本流・404 フォールバック）のみ', () => {
    assert.equal(rawMatches.length, 2, `expected 2 raw //connect call sites (inside executeProjectSwitchPlan), found ${rawMatches.length}`);
  });

  test('生の //connect 呼び出しは両方とも executeProjectSwitchPlan の定義より後ろにある（定義元の一本化を維持）', () => {
    const defIdx = source.indexOf('const executeProjectSwitchPlan = useCallback');
    assert.ok(defIdx > 0, 'executeProjectSwitchPlan not found');
    for (const m of rawMatches) {
      assert.ok((m.index ?? 0) > defIdx, 'raw //connect call must be inside executeProjectSwitchPlan');
    }
  });

  test('旧5箇所（タブ選択・クローズ後・サーバー選択・マウント復元・再接続）が全て planAndExecuteProjectSwitch( を呼ぶ（ちょうど5件）', () => {
    assert.equal(planMatches.length, 5, `expected 5 planAndExecuteProjectSwitch( call sites, found ${planMatches.length}`);
  });

  test('planAndExecuteProjectSwitch 内で decideProjectSwitchPlan の呼び出しが executeProjectSwitchPlan の呼び出しより前にある（cross-tab ガードが生 //connect 送出より先に効く）', () => {
    const idx = source.indexOf('const planAndExecuteProjectSwitch = useCallback');
    assert.ok(idx > 0, 'planAndExecuteProjectSwitch not found');
    const body = source.slice(idx, idx + 800);
    const decideIdx = body.indexOf('decideProjectSwitchPlan(');
    const execIdx = body.indexOf('executeProjectSwitchPlan(');
    assert.ok(decideIdx > 0 && execIdx > 0 && decideIdx < execIdx);
  });
});

describe('ChatPage.tsx: クロスユーザー Team Phase C の配線', () => {
  const source = readSource('src/pages/ChatPage.tsx');

  test('handleSelectProject は既存のクロスタブ再選択時に //connect を送らない（shouldSendConnect(existingTab) の早期 return）', () => {
    const idx = source.indexOf('const handleSelectProject = useCallback');
    assert.ok(idx > 0, 'handleSelectProject not found');
    const body = source.slice(idx, idx + 3500);
    assert.match(body, /shouldSendConnect\(existingTab\)/);
  });

  test('handleSend はクロスタブのとき sendCrossAsk を使う（web:cross:ask 経路）', () => {
    const idx = source.indexOf('const handleSend = ()');
    assert.ok(idx > 0, 'handleSend not found');
    // 本家マージ（2026-11-21）: 会社側の案件必須ガード（decideCaseGuard）が handleSend の先頭に入り
    // sendCrossAsk の呼び出し位置が後ろにずれたため、検査範囲を 1500 → 2500 文字に広げた。
    // スレッド宛先バグ根治サイクル（2026-11-30）: handleSend に decideSendTarget() による
    // fail-closed 判定が追加され、さらに後ろにずれたため 2500 → 3000 文字に広げた。
    const body = source.slice(idx, idx + 3000);
    assert.match(body, /sendCrossAsk\(/);
  });

  test('handleCancelClick はクロスタブで早期 return する（decideComposerCapabilities(...).allowCancel）', () => {
    const idx = source.indexOf('const handleCancelClick = ()');
    assert.ok(idx > 0, 'handleCancelClick not found');
    const body = source.slice(idx, idx + 600);
    assert.match(body, /decideComposerCapabilities\(activeTab\)\.allowCancel/);
  });

  test('addFiles はクロスタブで早期 return する（decideComposerCapabilities(...).allowFiles）', () => {
    const idx = source.indexOf('const addFiles = async');
    assert.ok(idx > 0, 'addFiles not found');
    const body = source.slice(idx, idx + 300);
    assert.match(body, /decideComposerCapabilities\(activeTab\)\.allowFiles/);
  });

  test('ThreadPane/ThreadList はクロスタブで非表示にする（!isCrossTab(activeTab) ガード）', () => {
    const idx = source.indexOf('<ThreadPane');
    assert.ok(idx > 0, 'ThreadPane usage not found');
    const before = source.slice(Math.max(0, idx - 300), idx);
    assert.match(before, /!isCrossTab\(activeTab\)/);
  });
});
