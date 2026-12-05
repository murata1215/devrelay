// 高辻ナレッジ サイクル3（WebUI）: ソース静的ガード（node:fs で実ソースを読み、コンパイル成果物には
// 依存しない。lite-source-guards.test.mjs と同じ手口）。
//
// これが無いと、将来のリファクタで以下が黙って外れても気づけない:
// - 新規純ロジック 2 本（knowledge-search-rules.ts / clearance-rules.ts）に import が混入する
// - `tsconfig.test.json` の include 漏れで本サイクルのテストが静かに no-op になる
// - KnowledgePage / components/knowledge/* が ChatPage.tsx / LitePage.tsx / components/lite/* を
//   import してしまう（D2: 他人のスレッドを混ぜる危険、0 行変更の制約違反）
// - `setSearchParams` が KnowledgePage.tsx 以外から呼ばれる、または検索 fetch のコールバックから
//   URL を書く（LitePage で文書化済みの再検索ループの再発）
// - `maxLevel=`/`limit=` の手組みクエリ文字列が復活する（罠の再発）
// - ChatPage.tsx / LitePage.tsx が本サイクルの作業中に意図せず変更される（0 行変更の制約）
//
// 高辻ナレッジ サイクル4（ナレッジ回答/RAG）での承認済みの緩和（ユーザー承認の最終決定。全面撤廃ではなく
// 対象を絞った例外として明示する）:
// - `hooks/useWebSocket` の import 禁止は `KnowledgePage.tsx` に限り解除する（D4: 回答のストリーミング
//   配信専用。`components/knowledge/*` には引き続き適用し、ソケットは Page が一元管理する）。
//   KnowledgePage.tsx は `${getTabId()}:knowledge` という専用 tabId を使うこと（ChatPage と chatId が
//   衝突すると、ChatPage の未送信キューが接続時に無条件 flush される実害がある。below のテストで固定）。
// - markdown 描画禁止（§4）は `AnswerMarkdown.tsx` / `KnowledgeAnswerPanel.tsx` に限り対象外とする
//   （D11: 回答パネルのみ最小安全レンダラを使う。`dangerouslySetInnerHTML` は依然ゼロ＝生 HTML は
//   テキストとしてしか出ない。カード/ビューアは本サイクルでも変更なし＝引き続きプレーン表示）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { stripComments } from '../dist-test/components/lite/lite-shell-rules.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');

function readSource(relPath) {
  return readFileSync(path.join(webRoot, relPath), 'utf8');
}

function countLines(relPath) {
  return readSource(relPath).split('\n').length;
}

const PURE_LOGIC_MODULES = ['src/lib/knowledge-search-rules.ts', 'src/lib/clearance-rules.ts', 'src/lib/knowledge-answer-rules.ts'];

/** D11 の例外: 回答パネルのみ markdown 描画を許可する（§4 参照）。 */
const ANSWER_PANEL_FILES = ['src/components/knowledge/KnowledgeAnswerPanel.tsx', 'src/components/knowledge/AnswerMarkdown.tsx'];

const KNOWLEDGE_COMPONENT_DIR = 'src/components/knowledge';
const KNOWLEDGE_COMPONENT_FILES = readdirSync(path.join(webRoot, KNOWLEDGE_COMPONENT_DIR))
  .filter((f) => f.endsWith('.tsx'))
  .map((f) => `${KNOWLEDGE_COMPONENT_DIR}/${f}`);

const KNOWLEDGE_PAGE_FILE = 'src/pages/KnowledgePage.tsx';
const KNOWLEDGE_SOURCE_FILES = [KNOWLEDGE_PAGE_FILE, ...KNOWLEDGE_COMPONENT_FILES];

// ---- 1) 純モジュールは import ゼロ、DOM/React 非依存 ----

describe('純ロジックモジュールは外部 import ゼロ（node:test から dist-test/ を直接 import する流儀）', () => {
  for (const relPath of PURE_LOGIC_MODULES) {
    test(`${relPath}: import 文が無い`, () => {
      const source = readSource(relPath);
      const importLines = source.match(/^import\s/gm) ?? [];
      assert.equal(importLines.length, 0, `${relPath} に import 文がある: ${importLines.join(', ')}`);
    });

    test(`${relPath}: DOM/React 参照が無い（tsconfig.test.json の lib:["ES2022"] には DOM が無い）`, () => {
      // コメント中で「"maxLevel=''" が…」のように罠を説明する地の文が誤検知しないよう、
      // コメント除去後のコード本体だけを対象にする（CJK 検査と同じ考え方）。
      const source = stripComments(readSource(relPath));
      for (const forbidden of ['URLSearchParams', 'window.', 'document.', 'useState', 'useEffect', "from 'react'"]) {
        assert.equal(source.includes(forbidden), false, `${relPath} に禁止参照 "${forbidden}" がある`);
      }
    });
  }
});

// ---- 2) tsconfig.test.json の include 漏れ防止 ----

describe('tsconfig.test.json: 新規純ロジック 2 本が include されている（漏れるとテストが静かに no-op になる）', () => {
  const tsconfig = JSON.parse(readSource('tsconfig.test.json'));
  for (const relPath of PURE_LOGIC_MODULES) {
    test(`include に ${relPath} が含まれる`, () => {
      assert.ok(tsconfig.include.includes(relPath), `tsconfig.test.json の include に ${relPath} が無い`);
    });
  }
});

// ---- 3) 分離: ChatPage / LitePage / components/lite / useWebSocket を import しない ----
//
// サイクル4 の承認済み例外（ファイル先頭コメント参照）: `KnowledgePage.tsx` のみ `hooks/useWebSocket`
// の import を許可する（他の禁止参照は変わらず禁止）。`components/knowledge/*` は従来どおり全面禁止。

describe('KnowledgePage / components/knowledge/*: ChatPage・LitePage・Lite シェルから分離されている（useWebSocket は KnowledgePage.tsx のみ例外）', () => {
  const FULL_FORBIDDEN_PATTERN = /ChatPage|LitePage|components\/lite|hooks\/useWebSocket/;
  const PAGE_FORBIDDEN_PATTERN = /ChatPage|LitePage|components\/lite/;

  test(`${KNOWLEDGE_PAGE_FILE}: ChatPage/LitePage/components-lite を import していない（useWebSocket は D4 により許可）`, () => {
    const source = readSource(KNOWLEDGE_PAGE_FILE);
    const importLines = source.match(/^import[^;]+;/gm) ?? [];
    for (const line of importLines) {
      assert.equal(PAGE_FORBIDDEN_PATTERN.test(line), false, `${KNOWLEDGE_PAGE_FILE} に禁止 import がある: ${line}`);
    }
  });

  test(`${KNOWLEDGE_PAGE_FILE}: useWebSocket 接続は専用 tabId（\`\${getTabId()}:knowledge\`）を使っている（ChatPage との chatId 衝突防止）`, () => {
    const source = readSource(KNOWLEDGE_PAGE_FILE);
    assert.match(source, /`\$\{getTabId\(\)\}:knowledge`/);
  });

  for (const relPath of KNOWLEDGE_COMPONENT_FILES) {
    test(`${relPath}: 禁止参照（ChatPage/LitePage/components/lite/useWebSocket）を import していない`, () => {
      const source = readSource(relPath);
      const importLines = source.match(/^import[^;]+;/gm) ?? [];
      for (const line of importLines) {
        assert.equal(FULL_FORBIDDEN_PATTERN.test(line), false, `${relPath} に禁止 import がある: ${line}`);
      }
    });
  }
});

// ---- 4) markdown 非描画・プレーン表示 ----

describe('ナレッジ画面は markdown を描画しない（ChatPage の renderMarkdown は切り出さない方針）', () => {
  for (const relPath of KNOWLEDGE_SOURCE_FILES) {
    test(`${relPath}: dangerouslySetInnerHTML / renderMarkdown を含まない`, () => {
      // 「ChatPage の renderMarkdown は切り出さない」という方針を説明する地の文（コメント）での
      // 言及は許容し、実コードでの使用だけを禁止する。
      const source = stripComments(readSource(relPath));
      assert.equal(source.includes('dangerouslySetInnerHTML'), false);
      assert.equal(source.includes('renderMarkdown'), false);
    });
  }

  test('KnowledgeResultCard.tsx は whitespace-pre-wrap でプレーン表示する', () => {
    assert.ok(readSource('src/components/knowledge/KnowledgeResultCard.tsx').includes('whitespace-pre-wrap'));
  });

  // サイクル4 の承認済み例外: markdown 装飾を描画してよいのは ANSWER_PANEL_FILES の 2 ファイルのみ
  // （`dangerouslySetInnerHTML` は上のループで引き続き全ファイル禁止のまま＝生 HTML は出さない）。
  // `AnswerMarkdown.tsx` がトークナイザ本体を import し、`KnowledgeAnswerPanel.tsx` がその
  // `AnswerMarkdown` コンポーネントを使う（直接 import するわけではない）という 2 段構成のため、
  // 「どちらかの経由で markdown 描画に触れているか」を 1 つの判定にまとめる。
  test('markdown 描画（tokenizeAnswerMarkdown 直接 or AnswerMarkdown 経由）に触れているのは ANSWER_PANEL_FILES のみ', () => {
    for (const relPath of KNOWLEDGE_SOURCE_FILES) {
      const source = readSource(relPath);
      const touchesMarkdownRendering = source.includes('tokenizeAnswerMarkdown') || /\bAnswerMarkdown\b/.test(source);
      assert.equal(
        touchesMarkdownRendering,
        ANSWER_PANEL_FILES.includes(relPath),
        `${relPath} の markdown 描画への関与が想定外（想定: ${ANSWER_PANEL_FILES.includes(relPath)}）`
      );
    }
  });

  test('KnowledgePage.tsx は KnowledgeAnswerPanel を使うが tokenizeAnswerMarkdown / AnswerMarkdown を直接 import しない（Panel に委譲）', () => {
    const source = readSource(KNOWLEDGE_PAGE_FILE);
    assert.match(source, /KnowledgeAnswerPanel/);
    assert.equal(source.includes('tokenizeAnswerMarkdown'), false);
  });

  test('KnowledgeThreadViewer.tsx は whitespace-pre-wrap でプレーン表示する', () => {
    assert.ok(readSource('src/components/knowledge/KnowledgeThreadViewer.tsx').includes('whitespace-pre-wrap'));
  });
});

// ---- 5) URL 書き込みの一意性（再検索ループ防止） ----

describe('setSearchParams はKnowledgePage.tsx の apply() にのみ存在する（再検索ループ防止）', () => {
  test('KnowledgePage.tsx 内の setSearchParams(呼び出しは 1 回だけ', () => {
    const source = readSource(KNOWLEDGE_PAGE_FILE);
    const matches = source.match(/\bsetSearchParams\s*\(/g) ?? [];
    assert.equal(matches.length, 1, `setSearchParams( の出現数が想定外: ${matches.length}`);
  });

  for (const relPath of KNOWLEDGE_COMPONENT_FILES) {
    test(`${relPath}: setSearchParams を呼んでいない`, () => {
      const source = readSource(relPath);
      assert.equal(/\bsetSearchParams\s*\(/.test(source), false, `${relPath} が setSearchParams を呼んでいる`);
    });
  }

  test('検索 fetch の useEffect 本体（searchQueryKey に依存するブロック）は setSearchParams を呼ばない', () => {
    const source = readSource(KNOWLEDGE_PAGE_FILE);
    const match = source.match(/useEffect\(\(\) => \{[\s\S]*?knowledgeApi\s*\n?\s*\.search[\s\S]*?\}, \[searchQueryKey\]\);/);
    assert.ok(match, '検索 useEffect ブロックが見つからない（refactor で形が変わった可能性）');
    assert.equal(match[0].includes('setSearchParams'), false, '検索 useEffect 内で setSearchParams を呼んでいる（再検索ループの危険）');
  });

  test('サイクル4: 回答生成の useEffect 本体（knowledgeApi.answer を呼ぶブロック）も setSearchParams を呼ばない', () => {
    const source = readSource(KNOWLEDGE_PAGE_FILE);
    const match = source.match(/useEffect\(\(\) => \{[\s\S]*?knowledgeApi\s*\n?\s*\.answer[\s\S]*?\}, \[searchQueryKey, answerEnabled, answerFeatureDisabled, knowledgeTabId\]\);/);
    assert.ok(match, '回答生成 useEffect ブロックが見つからない（refactor で形が変わった可能性）');
    assert.equal(match[0].includes('setSearchParams'), false, '回答生成 useEffect 内で setSearchParams を呼んでいる（再検索ループの危険）');
  });
});

// ---- 6) ポーリング禁止 ----

describe('ナレッジ画面はポーリングしない（スレッドのページングはユーザー操作起点のみ）', () => {
  for (const relPath of KNOWLEDGE_SOURCE_FILES) {
    test(`${relPath}: setInterval を使っていない`, () => {
      const source = readSource(relPath);
      assert.equal((source.match(/\bsetInterval\s*\(/g) ?? []).length, 0);
    });
  }
});

// ---- 7) クエリ文字列の手組み禁止（maxLevel/limit の罠は純関数経由のみ） ----

describe('検索クエリの組み立ては純関数（buildKnowledgeSearchQuery）経由のみ（罠の再発防止）', () => {
  test('KnowledgePage.tsx は buildKnowledgeSearchQuery を使っている', () => {
    assert.ok(readSource(KNOWLEDGE_PAGE_FILE).includes('buildKnowledgeSearchQuery('));
  });

  for (const relPath of KNOWLEDGE_SOURCE_FILES) {
    test(`${relPath}: "maxLevel=" / "limit=" を手組みしていない`, () => {
      // コメント中で罠（`maxLevel=''` 等）を説明する地の文はコード断片の引用であって手組みではない
      // ため、コメント除去後のコード本体だけを対象にする。
      const source = stripComments(readSource(relPath));
      assert.equal(source.includes("'maxLevel='"), false);
      assert.equal(source.includes('`maxLevel='), false);
      assert.equal(source.includes("'limit='"), false);
      assert.equal(source.includes('`limit='), false);
    });
  }
});

// ---- 8) ハードコード CJK 禁止（i18n 必須） ----

describe('ナレッジ画面の新規文字列はハードコード日本語ゼロ（i18n/messages.ts の t() 経由）', () => {
  for (const relPath of KNOWLEDGE_SOURCE_FILES) {
    test(`${relPath}: コメント除去後に日本語（CJK）を含まない`, () => {
      const stripped = stripComments(readSource(relPath));
      const match = stripped.match(/[぀-ヿ一-鿿]+/);
      assert.equal(match, null, `${relPath} にハードコード CJK がある: ${match?.[0]}`);
    });
  }
});

// ---- 9) ChatPage.tsx / LitePage.tsx 無変更トリップワイヤ ----
//
// サイクル3.5 で ChatPage / Lite シェルへの機密度表示に着手する際は、このブロックの期待値
// （行数・renderMarkdown 出現数）を実測して更新すること（sha256 ではなく行数＋出現数にしているのは、
// 失敗時に「何が変わったか」をメッセージで名指しできるようにするため。等行数の改変に対する弱さは
// 既存 lite-source-guards.test.mjs の出現数ピン（setSearchParams=4 等）と合わせて補完する）。
//
// 会話履歴レール サイクルで ChatPage.tsx に右レール第3タブ（Servers/Agents の隣の「会話」タブ）を
// 追加したため、ChatPage.tsx の行数ピンのみ実測値（3818 → 3927）に更新した
// （renderMarkdown 出現数・LitePage.tsx の行数は本サイクルで無変更のため据え置き）。
//
// 会話履歴レール 見た目改修サイクル（2026-10-22）で、行1行目を「エージェント名/プロジェクト名」に
// するため ConversationRail への `resolveProjectLabel` 配線を ChatPage.tsx に追加したため、
// 行数ピンのみ実測値（3927 → 3942）に再更新した（renderMarkdown 出現数は無変更のため据え置き）。
//
// チャット Markdown 表示強化サイクル（2026-10-25）で、チャット本文の簡易レンダリング関数
// `renderContent()`（テーブル・見出し・リスト未対応）を `components/MarkdownBody.tsx`
// （`lib/markdown-rules.ts` ベース）に差し替えたため、ChatPage.tsx の行数ピンを実測値
// （3942 → 3911）に更新した。LitePage.tsx は本サイクルでも無変更（`LitePage.tsx` 自体ではなく
// `components/lite/LiteMessageList.tsx` のみ変更）のため行数ピン（682）は据え置き。
// renderMarkdown 出現数（DocPanel 専用、チャット本文とは別経路）・components/lite/* のファイル数も
// いずれも本サイクルで無変更のため据え置き。
//
// クロスユーザー Team Phase C（購読/借用プロジェクトを Agents ツリーに出し質問専用タブとして
// 開く機能、2026-11-10）で ChatPage.tsx に大きく手を入れたため、行数ピンを実測値
// （3911 → 4190）に更新した。LitePage.tsx・renderMarkdown 出現数・components/lite/* は
// 本サイクルでも無変更のため据え置き。
//
// クロスタブ会話の区切り可視化サイクル（2026-11-16）で、クロス ask の記憶状態バナー・
// 「新しい会話を始める」ボタン・世代の区切り線を ChatPage.tsx に追加したため、行数ピンを
// 実測値（4190 → 4262。`countLines()` は split('\n').length なので末尾改行込みで wc -l + 1）
// に更新した。LitePage.tsx・renderMarkdown 出現数・components/lite/* は本サイクルでも
// 無変更のため据え置き。
//
// alt+tab 復帰時のスクロール位置保持サイクル（2026-11-17）で、`apps/web/src/lib/chat-scroll-rules.ts`
// を新設し、`loadHistory`/`handleReconnect`/visibilitychange ハンドラ/`handleScroll` を
// ChatPage.tsx 側で配線したため、行数ピンを実測値（4262 → 4365）に更新した。
// LitePage.tsx・renderMarkdown 出現数・components/lite/* は本サイクルでも無変更のため据え置き。
//
// Usage 案件必須サイクル（2026-11-19）で、ChatPage.tsx / LitePage.tsx の入力欄の上に案件欄（CaseTagBar）と
// 「案件が空なら AI プロンプトを止める」判定を追加したため、両方の行数ピンを実測値に更新した
// （ChatPage 3911 → 3938、LitePage 682 → 713。renderMarkdown 出現数は無変更のため据え置き）。
//
// メッセージ時刻の日付表示サイクル（2026-11-19）で、ChatPage.tsx のメッセージ横の時刻を
// `formatMessageTime()`（今日以外は日付付き）に差し替えたため、ChatPage の行数ピンのみ実測値（3938 → 3941）に更新した。
//
// 本家（origin）とのマージ（2026-11-21）で、本家側（4365 行）と会社側の追加（案件欄・日付表示 +30 行）が
// 合わさり、さらにクロスタブでは案件欄を出さない分岐を足したため、ChatPage の行数ピンを実測値（4396）に更新した。
//
// ★（ピン止め）タブが並べ替えできない既存バグ根治サイクル（2026-11-18、本家側で作業・2026-11-21 に
// 本家からの会社リポ pull に合わせてリベース）で、`TabBar` の描画をピン優先再ソートから `tabs` 配列
// そのもの（保存済み tab_order）に変更し、D&D の受け渡しを index ベースから projectId ベース
// （`apps/web/src/lib/tab-order-rules.ts` 新設）に変更。同日の第2弾（青い棒の位置とドロップ先がずれる
// 既存バグ根治）でドロップ位置の判定を方向からの推測から「カーソルが対象タブの左半分/右半分のどちらに
// あるか」（`resolveDropSide`）による明示判定に変更。第3弾（第2弾の自動スクロール/effectAllowed/
// dropEffect/絶対配置の棒がD&D自体を壊していた退行の根治）でそれらを撤去し、ハイライトを border 方式
// （左右に常時2px確保し色だけ切替、DOM増減なし）に戻した（resolveDropSide による側判定は維持）。
// 以上を会社側マージ後の 4396 行に適用した結果、ChatPage の行数ピンを実測値（4411）に更新した。
// LitePage.tsx・renderMarkdown 出現数・components/lite/* は本サイクルでも無変更のため据え置き。
//
// Enter 送信ロック（2026-11-21）で、ChatPage の handleKeyDown を `decideEnterAction()`（lib/enter-send-rules.ts）に
// 差し替え、送信ボタンの左に `EnterLockToggle` を置いたため、ChatPage の行数ピンを実測値（4411 → 4422）に更新した。
// LitePage.tsx・renderMarkdown 出現数・components/lite/* のファイル数は無変更のため据え置き。
//
// スレッドタイトル自動命名（0033、2026-11-21）で、AI 応答受信の 8 秒後にスレッド一覧を取り直す
// `handleWsMessage` を追加したため、ChatPage の行数ピンを実測値（4422 → 4439）に更新した。
//
// Backlog 課題一覧の担当プルダウン・チャット左上の「# ホスト名/プロジェクト名」表示（2026-11-21、
// commit 96a1f47）で ChatPage.tsx が変更されたが、このピンの更新が漏れていた（機能側は無関係・
// 本家 pull 後の `pnpm test` で発覚）。実測値（4439 → 4454）に更新した。
// LitePage.tsx・renderMarkdown 出現数・components/lite/* は無変更のため据え置き。
//
// Pulse（会話履歴レール）タブ増殖バグの根治サイクル（2026-11-22）で、プロジェクトタブバーの
// 多段折り返し化（flex-wrap）・VS Code 方式のプレビュータブ（tab-preview-rules.ts 新設）・
// タブの一括クローズ（tab-close-rules.ts 新設・右クリックメニュー）・出力ファイル表示の
// basename 化・動画/音声インライン再生（.devrelay-output サブフォルダ収集サイクル由来）を
// ChatPage.tsx に追加したため、行数ピンを実測値（4454 → 4675）に更新した（前回のピン更新
// 4654 はこのサイクルのコミット前に既に古くなっていた＝更新漏れ）。
// LitePage.tsx・renderMarkdown 出現数・components/lite/* は本サイクルでも無変更のため据え置き。

// AI 回答契約サイクル（2026-11-23 第3版）: 当初 `MessageRow` に `message.shareUrl` 用の専用リンクを
// 追加した（4675 → 4689）が、本文に markdown 形式でリンクを埋め込む方式に変更したため撤去し、
// 実測値（4689 → 4677）に更新した。LitePage.tsx は REST 履歴の `normalized` マッピングに
// `shareUrl` を1行追加したままのため 714 で据え置き。renderMarkdown 出現数・components/lite/* の
// ファイル数は無変更のため据え置き（LiteMessageList.tsx も専用リンクを撤去したが対象外）。

// サイクルSB-1b（画面の Sandbox スイッチ）: 「端末」トグルの隣に「Sandbox」トグル（Project 単位、
// sandboxStateMap/handleToggleSandbox/decideSandboxToggle）を追加したため、行数ピンを実測値
// （4677 → 4727）に更新した。LitePage.tsx・renderMarkdown 出現数・components/lite/* は
// 本サイクルでも無変更のため据え置き（Sandbox スイッチは classic のみ、Lite には置かない）。

// MCP スレッド分離（2026-11-26）: MCP の分類はプロジェクト内のスレッド欄で扱い、Pulse は
// リアルタイムの会話・稼働状態を追うため従来どおり維持する。
//
// 再起動耐性サイクル（2026-11-25）: サーバー再起動予告バナー（`web:server:restarting` 受信時の
// `serverRestarting` state・ヘッダー直下のバナー表示）を追加したため、行数ピンを実測値
// （countLines は split('\n').length＝末尾改行込みで wc -l + 1。4728 → 4683）に更新した。
// LitePage.tsx・renderMarkdown 出現数・components/lite/* は本サイクルでも無変更のため据え置き
// （予告バナーは classic のみ、Lite には置かない）。

// 要約スイッチサイクル（2026-11-28）: 「Sandbox」トグルの隣に「要約」トグル（Project 単位、
// replySummaryStateMap/handleToggleReplySummary/decideReplySummaryToggle）を追加したため、
// 行数ピンを実測値（4683 → 4733）に更新した。LitePage.tsx・renderMarkdown 出現数・
// components/lite/* は本サイクルでも無変更のため据え置き（要約トグルは classic のみ、
// Lite には置かない。Sandbox スイッチと同じ扱い）。

// 入力下書きのスレッド単位化サイクル（2026-11-30）: 添付ファイルのグローバル state
// `pendingFiles` を Tab 単位（composer-draft-rules.ts の parkAndRestoreDraft 経由）へ移し、
// スレッド切替時に下書き（テキスト＋添付）を退避・復元するようにしたため、
// 行数ピンを実測値（4733 → 4830）に更新した。LitePage.tsx・renderMarkdown 出現数・
// components/lite/* は本サイクルでも無変更のため据え置き（Lite は今回スコープ外）。

// スレッド宛先バグ根治サイクル（2026-11-30）: 左のハイライトとチャット窓の中身・実際の送信先
// スレッドが食い違う既存バグの根治（doc/devlog/2026-11-30_thread_target.md）。
// `//connect` 5 箇所の生 sendCommand を `planAndExecuteProjectSwitch`/`executeProjectSwitchPlan`
// へ一本化（project-connect-rules.ts）、`handleSend`/`handleCancelClick` に宛先 fail-closed 判定
// （send-target-rules.ts）、`handleSessionInfo` に窓とハイライトの再同期判定（session-info-rules.ts）
// を追加したため、行数ピンを実測値（4830 → 4959）に更新した。LitePage.tsx・renderMarkdown 出現数・
// components/lite/* は本サイクルでも無変更のため据え置き（Lite は `switchThread` を送信前に必ず
// 呼ぶ既存の規律で同じ問題を回避済みのため今回スコープ外）。

// Pulse 覗き見タブバー広がりバグ根治サイクル（2026-12-02）: アクティブサーバー絞り込みの
// 追従判定を `server-filter-rules.ts`（新規）へ切り出し、`followActiveServerForProject` に
// `intent` 引数を追加・`visibleTabs` を `selectVisibleTabs` 経由に変更・プレビュー昇格4箇所
// （promoteTab/★/リネーム/D&D）に追従呼び出しを追加したため、行数ピンを実測値
// （4959 → 4999、countLines は split('\n').length のため末尾改行込みで wc -l + 1）に更新した。
// LitePage.tsx・renderMarkdown 出現数・components/lite/* は本サイクルでも無変更のため据え置き
// （絞り込み自体は classic 専用の概念で Lite に無いため）。

// ゴースト進捗ボックス根治サイクル（2026-12-03）: 「処理中...」が消えないバグの根治で
// `updateProgressOnTab`/`clearProgressOnTab` の書き換え・`handleTurnEnded`/自己修復ウォッチドッグの
// 新設・`handleSessionInfo` への古い進捗リセット追加・`isProgressHealFlagEnabled` 等を
// ChatPage.tsx に追加したため、行数ピンを実測値（4999 → 5098）に更新した。
// LitePage.tsx・renderMarkdown 出現数・components/lite/* は本サイクルでも無変更のため据え置き。

// プロジェクト設定サイクル（2026-12-05）: チャットヘッダーに常時表示していた「端末/Sandbox/要約」
// トグル3本（sandboxStateMap/replySummaryStateMap/terminalModeMap と対応する useEffect・
// handleToggleTerminalMode/handleToggleSandbox/handleToggleReplySummary）を撤去し、
// Agent Settings モーダル（MachinesPage.tsx）の「プロジェクト設定」セクションへ移設した。
// 代わりにヘッダー右側へ ⚙ ボタン（/machines?settings=<machineId> への遷移）を1つ追加したため、
// 行数ピンを実測値（5098 → 4976）に更新した。自動承認/Ask無効（Machine 単位）は変更していない。
// LitePage.tsx・renderMarkdown 出現数・components/lite/* は本サイクルでも無変更のため据え置き
// （端末/Sandbox/要約トグルは元々 classic 専用で Lite には無かったため、Lite 側の変更は発生しない）。
//
// 本家マージ（2026-12-05）: 別セッションで並行していたスマホ対応（ヘッダートグルを
// renderHeaderToggles() にまとめ PC 横並び／スマホ「⋯」メニュー化、スレッド一覧のスマホ用
// ドロワー、タブバーへの data-tab-id 付与・選択中タブへの自動スクロール等）を本家 main と
// マージ。プロジェクト設定サイクルで renderHeaderToggles() から撤去済みだった「端末」トグル
// 項目は本サイクルの対象外のため削除し、⚙ ボタンは両レイアウトで常時表示のまま維持した。
// 行数ピンを実測値（4976 → 5171）に更新した。LitePage.tsx・renderMarkdown 出現数・
// components/lite/* は本サイクルでも無変更のため据え置き。

describe('ChatPage.tsx / LitePage.tsx の構造ガード', () => {
  test('ChatPage.tsx の行数が変わっていない', () => {
    assert.equal(countLines('src/pages/ChatPage.tsx'), 5171, 'ChatPage.tsx の行数が変わっている。構造ガードを更新してください');
  });

  test('LitePage.tsx の行数が変わっていない', () => {
    assert.equal(countLines('src/pages/LitePage.tsx'), 714, 'LitePage.tsx の行数が変わっている。本サイクルは 0 行変更の制約');
  });

  test('ChatPage.tsx 内の renderMarkdown 出現数が変わっていない', () => {
    const source = readSource('src/pages/ChatPage.tsx');
    const matches = source.match(/renderMarkdown/g) ?? [];
    assert.equal(matches.length, 3, 'ChatPage.tsx の renderMarkdown 出現数が変わっている');
  });

  test('components/lite/* は本サイクルで新規追加されていない（既存 5 ファイルのまま）', () => {
    const files = readdirSync(path.join(webRoot, 'src/components/lite')).filter((f) => f.endsWith('.tsx') || f.endsWith('.ts'));
    assert.equal(files.length, 5, `components/lite/ 配下のファイル数が想定外: ${files.join(', ')}`);
  });
});
