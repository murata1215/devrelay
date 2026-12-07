// `opencode-args.ts` の単体テスト。
//
// opencode CLI 統合サイクル（2026-12-02）: 実機検証（opencode v1.19.6、`opencode` メンバーによる
// 2 回の実機採取）で確認した事実をそのまま fixture として固定する。
// - NDJSON のトップレベル type はアンダースコア（step_start/text/tool_use/step_finish/error）
// - tool_use の part は tool/callID/state.{status,input,output,metadata}/time.{start,end}
// - error は error.name/error.data.{message,ref}
// - step_finish は 1 ターンで複数回出うる（usage は加算が必要）
// - --format json でも非 JSON 行が来る（セッション未検出は stderr にプレーンテキスト）

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  decideOpencodeErrorOutcome,
  parseOpencodeEventLine,
  summarizeOpencodeToolUse,
  OPENCODE_USAGE_ZERO,
  accumulateOpencodeUsage,
  buildOpencodeUsageData,
  buildOpencodeArgs,
  buildOpencodePermissionEnv,
  classifyOpencodeFailure,
} from '../dist/opencode-args.js';

test('parseOpencodeEventLine: text イベント', () => {
  const line = '{"type":"text","timestamp":1796213219692,"sessionID":"ses_abc","part":{"id":"prt_1","messageID":"msg_1","sessionID":"ses_abc","type":"text","text":"2","time":{"start":1,"end":2}}}';
  const r = parseOpencodeEventLine(line);
  assert.equal(r.kind, 'text');
  assert.equal(r.sessionId, 'ses_abc');
  assert.equal(r.text, '2');
});

test('parseOpencodeEventLine: tool_use イベント（実機採取の生サンプル、bash）', () => {
  const line = '{"type":"tool_use","timestamp":1796219102859,"sessionID":"ses_abc","part":{"type":"tool","tool":"bash","callID":"chatcmpl-tool-852dbcfd4f8fa0ce","state":{"status":"completed","input":{"command":"date"},"output":"2026年 12月  2日 水曜日 22:45:02 JST\\n","metadata":{"exit":0,"truncated":false}},"id":"prt_x","sessionID":"ses_abc","messageID":"msg_x"}}';
  const r = parseOpencodeEventLine(line);
  assert.equal(r.kind, 'toolUse');
  assert.equal(r.tool, 'bash');
  assert.equal(summarizeOpencodeToolUse(r.part), 'bash: date');
});

test('parseOpencodeEventLine: tool_use イベント（実機採取の生サンプル、read）', () => {
  const line = '{"type":"tool_use","timestamp":1796219102816,"sessionID":"ses_abc","part":{"type":"tool","tool":"read","callID":"chatcmpl-tool-af5952b3a752d4cc","state":{"status":"completed","input":{"filePath":"/tmp/ocprobe/README.md"},"output":"<content>"},"id":"prt_y","sessionID":"ses_abc","messageID":"msg_y"}}';
  const r = parseOpencodeEventLine(line);
  assert.equal(r.kind, 'toolUse');
  assert.equal(r.tool, 'read');
  assert.equal(summarizeOpencodeToolUse(r.part), 'read: /tmp/ocprobe/README.md');
});

test('summarizeOpencodeToolUse: 未知の tool 形状でも tool 名だけ返す（例外を投げない）', () => {
  assert.equal(summarizeOpencodeToolUse({ tool: 'websearch', state: { input: {} } }), 'websearch');
  assert.equal(summarizeOpencodeToolUse({}), null);
  assert.equal(summarizeOpencodeToolUse(null), null);
  assert.equal(summarizeOpencodeToolUse('not-an-object'), null);
});

test('parseOpencodeEventLine: step_finish イベント（実機採取の生サンプル、cost・tokens を保持）', () => {
  const line = '{"type":"step_finish","timestamp":1796213219692,"sessionID":"ses_abc","part":{"reason":"stop","tokens":{"total":12102,"input":12099,"output":3,"reasoning":0,"cache":{"write":0,"read":0}},"cost":0.00181635}}';
  const r = parseOpencodeEventLine(line);
  assert.equal(r.kind, 'stepFinish');
  assert.equal(r.tokens.input, 12099);
  assert.equal(r.tokens.output, 3);
  assert.equal(r.costUsd, 0.00181635);
});

test('parseOpencodeEventLine: error イベント（実機採取の生サンプル、無効モデル指定）', () => {
  const line = '{"type":"error","timestamp":1796219114633,"sessionID":"ses_dc8ff6e03ffeNQaryUnh2h4EA0","error":{"name":"UnknownError","data":{"message":"Unexpected server error. Check server logs for details.","ref":"err_d7037028"}}}';
  const r = parseOpencodeEventLine(line);
  assert.equal(r.kind, 'error');
  assert.equal(r.message, 'Unexpected server error. Check server logs for details.');
});

test('parseOpencodeEventLine: error.data.message が無ければ error.name にフォールバック', () => {
  const line = '{"type":"error","sessionID":"ses_x","error":{"name":"UnknownError"}}';
  const r = parseOpencodeEventLine(line);
  assert.equal(r.kind, 'error');
  assert.equal(r.message, 'UnknownError');
});

test('parseOpencodeEventLine: --format json でも非 JSON 行が来うる（JSON.parse 失敗はテキストとして扱う）', () => {
  const r = parseOpencodeEventLine('Error: Session not found');
  assert.equal(r.kind, 'nonJson');
  assert.equal(r.text, 'Error: Session not found');
});

test('parseOpencodeEventLine: 空行', () => {
  assert.equal(parseOpencodeEventLine('').kind, 'empty');
  assert.equal(parseOpencodeEventLine('   ').kind, 'empty');
});

test('parseOpencodeEventLine: 未知の type は other として素通りする（Agent を落とさない）', () => {
  const r = parseOpencodeEventLine('{"type":"step_start","sessionID":"ses_x"}');
  assert.equal(r.kind, 'other');
  assert.equal(r.type, 'step_start');
  assert.equal(r.sessionId, 'ses_x');
});

test('accumulateOpencodeUsage: 1ターンで複数回の step_finish を加算する（実機確認済みの実測値で検算）', () => {
  // 実機採取: 1ターン目の step_finish（ツール実行ステップ）
  let totals = accumulateOpencodeUsage(
    OPENCODE_USAGE_ZERO,
    { total: 11932, input: 11885, output: 26, reasoning: 21, cache: { write: 0, read: 0 } },
    0.00180625,
  );
  // 同じターンの2つ目の step_finish（最終テキストステップ）
  totals = accumulateOpencodeUsage(
    totals,
    { total: 12117, input: 1160, output: 77, reasoning: 0, cache: { write: 0, read: 10880 } },
    0.0005389,
  );
  // reasoning は output に合算される
  assert.equal(totals.inputTokens, 11885 + 1160);
  assert.equal(totals.outputTokens, (26 + 21) + (77 + 0));
  assert.equal(totals.cacheReadTokens, 10880);
  assert.equal(totals.cacheWriteTokens, 0);
  // 浮動小数の誤差を許容
  assert.ok(Math.abs(totals.costUsd - (0.00180625 + 0.0005389)) < 1e-9);
});

test('accumulateOpencodeUsage: tokens/costUsd が undefined でも落ちない', () => {
  const totals = accumulateOpencodeUsage(OPENCODE_USAGE_ZERO, undefined, undefined);
  assert.deepEqual(totals, OPENCODE_USAGE_ZERO);
});

test('buildOpencodeUsageData: resolveMessageCost() が参照する modelUsage[model].costUSD 形に変換する', () => {
  const totals = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 10, cacheWriteTokens: 0, costUsd: 0.0012 };
  const usageData = buildOpencodeUsageData('opencode-go/glm-5.3-flash', totals);
  assert.equal(usageData.model, 'opencode-go/glm-5.3-flash');
  assert.equal(usageData.tool, 'opencode');
  assert.equal(usageData.modelUsage['opencode-go/glm-5.3-flash'].costUSD, 0.0012);
  assert.equal(usageData.usage.input_tokens, 100);
  assert.equal(usageData.usage.output_tokens, 50);
  assert.equal(usageData.usage.cache_read_input_tokens, 10);
});

test('buildOpencodeArgs: plan ターン（モデル・resume なし）', () => {
  const args = buildOpencodeArgs({ usePlanMode: true });
  assert.deepEqual(args, ['run', '--agent', 'plan', '--format', 'json']);
});

test('buildOpencodeArgs: exec ターン（モデル・resume あり）は --auto を含む', () => {
  const args = buildOpencodeArgs({ usePlanMode: false, model: 'opencode-go/glm-5.3-flash', resumeSessionId: 'ses_abc' });
  assert.deepEqual(args, ['run', '-m', 'opencode-go/glm-5.3-flash', '--agent', 'build', '--auto', '--session', 'ses_abc', '--format', 'json']);
});

test('buildOpencodeArgs: plan ターンは --auto を含まない', () => {
  const args = buildOpencodeArgs({ usePlanMode: true, model: 'opencode-go/glm-5.3-flash' });
  assert.ok(!args.includes('--auto'));
});

test('buildOpencodePermissionEnv: plan ターンは bash/edit/webfetch/patch を deny（実機確認済みの対策）', () => {
  const env = buildOpencodePermissionEnv(true);
  const parsed = JSON.parse(env.OPENCODE_PERMISSION);
  assert.equal(parsed.bash, 'deny');
  assert.equal(parsed.edit, 'deny');
  assert.equal(parsed.webfetch, 'deny');
  assert.equal(parsed.patch, 'deny');
});

test('buildOpencodePermissionEnv: exec ターンは何も上書きしない', () => {
  assert.deepEqual(buildOpencodePermissionEnv(false), {});
});

test('classifyOpencodeFailure: Session not found（実機確認済みの文言）を検出する', () => {
  const kind = classifyOpencodeFailure({ exitCode: 1, stderr: '\x1b[31mError: Session not found\x1b[0m' });
  assert.equal(kind, 'sessionNotFound');
});

test('classifyOpencodeFailure: exit 0 やそれ以外の失敗は none', () => {
  assert.equal(classifyOpencodeFailure({ exitCode: 0, stderr: '' }), 'none');
  assert.equal(classifyOpencodeFailure({ exitCode: 1, stderr: 'some other error' }), 'none');
  assert.equal(classifyOpencodeFailure({ exitCode: null, stderr: '' }), 'none');
});

test('parseOpencodeEventLine: error の理由が別の置き場所でも拾える', () => {
  for (const [error, expected] of [
    [{ name: 'APIError', message: 'rate limited' }, 'rate limited'],
    ['stream closed', 'stream closed'],
  ]) {
    const r = parseOpencodeEventLine(JSON.stringify({ type: 'error', sessionID: 'ses_x', error }));
    assert.equal(r.message, expected);
  }
  assert.equal(parseOpencodeEventLine('{"type":"error","message":"top level"}').message, 'top level');
});

test('parseOpencodeEventLine: 理由が無ければエラー内容を短く切って返し、生の行も残す', () => {
  const line = JSON.stringify({ type: 'error', sessionID: 'ses_x', error: { code: 'E_X', detail: 'x'.repeat(500) } });
  const r = parseOpencodeEventLine(line);
  assert.match(r.message, /E_X/);
  assert.ok(r.message.length <= 201);
  assert.equal(r.rawLine, line);
  assert.equal(parseOpencodeEventLine('{"type":"error","sessionID":"s"}').message, 'opencode run failed');
});

test('decideOpencodeErrorOutcome: 本文の有無で扱いが分かれる', () => {
  assert.equal(decideOpencodeErrorOutcome({ errorMessage: '', hasText: false }), 'none');
  assert.equal(decideOpencodeErrorOutcome({ errorMessage: 'boom', hasText: true }), 'warn');
  assert.equal(decideOpencodeErrorOutcome({ errorMessage: 'boom', hasText: false }), 'fail');
});
