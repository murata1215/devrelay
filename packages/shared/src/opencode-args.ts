/**
 * opencode CLI 統合サイクル（2026-12-02）: `opencode run --format json` の argv 決定・
 * 権限 env 決定・NDJSON（1行1イベント）パース・usage 加算・異常系分類を行う純粋関数群。
 *
 * `gemini-args.ts` と同じ方針（Node API に依存しない純粋関数として切り出し、3 エージェント
 * （linux/macos/windows）でのコピペ実装を解消し、`node --test` でテスト可能にする）。
 *
 * 【実機確認済みの事実（opencode v1.19.6、2026-12-02 実機検証2回分）】
 * - `opencode run` は非対話。stdin が非 TTY なら全文をプロンプトとして読む（argv には埋め込まない）
 * - `--format json` は NDJSON（1行1イベント）。真のストリーミング（一括ダンプではない）を実機確認済み
 * - トップレベル `type` はアンダースコア表記（`step_start`/`text`/`tool_use`/`step_finish`/`error`）、
 *   `part.type` はハイフン表記（`step-start`等）で**表記が違う**
 * - `sessionID` は全イベント行に載る（新規 ID の外部指定は不可。既存 ID の `--session` 指定専用）
 * - 1 ターンで `step_start`/`step_finish` が**複数回**出ることを実機確認済み（ツール呼び出しを
 *   挟むターンでは「ツール実行ステップ」と「最終テキストステップ」で各々 step_finish が出る）
 *   → usage/cost は加算が必要（上書きでは最後のステップ分しか残らず過小評価になる）
 * - `step_finish.part.cost` は USD 実額（単価テーブルとの一致を検算済み）。
 *   `tokens.reasoning` は `output` とは別フィールドだが**課金上は output と合算される**
 *   （`cost = input*単価in + (output+reasoning)*単価out + cache.read*単価cacheR + cache.write*単価cacheW`
 *   の式が実測コストと完全一致することを検算済み）
 * - `tool_use` の `part` キー: `part.tool`（文字列）/`part.callID`/`part.state.status`/
 *   `part.state.input`/`part.state.output`/`part.state.metadata`/`part.time.{start,end}`
 * - `error` の構造: `error.name`/`error.data.message`/`error.data.ref`
 * - `--format json` でも非 JSON 行が来うる（セッション未検出は ANSI 色付きプレーンテキストの stderr）
 * - プラン相当の `--agent plan` は `edit` のみ権限レベルで deny し `bash` は allow のまま
 *   （read-only を保証するには `OPENCODE_PERMISSION` で `bash`/`edit`/`webfetch`/`patch` を
 *   明示 deny する必要がある。`write` という名前のキーは存在するが実質無効、`edit` を使うこと）
 */

/** `opencode run --format json` の 1 イベント行（`step_finish.part.tokens`） */
export interface OpencodeTokens {
  total?: number;
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
}

/** `parseOpencodeEventLine()` の戻り値（イベント種別で判別可能なユニオン） */
export type OpencodeParsedEvent =
  | { kind: 'text'; sessionId?: string; text: string }
  | { kind: 'toolUse'; sessionId?: string; tool?: string; part: unknown }
  | { kind: 'stepFinish'; sessionId?: string; tokens?: OpencodeTokens; costUsd?: number }
  | { kind: 'error'; sessionId?: string; message: string; rawLine: string }
  | { kind: 'other'; sessionId?: string; type?: string }
  /** JSON.parse に失敗した行（`--format json` でも非 JSON が来うる。実機確認済み） */
  | { kind: 'nonJson'; text: string }
  /** 空行 */
  | { kind: 'empty' };

/** エラー行をログに残すときの上限文字数 */
const OPENCODE_ERROR_RAW_LIMIT = 2000;
/** 理由が取れずエラー内容そのものを表示するときの上限文字数 */
const OPENCODE_ERROR_MESSAGE_LIMIT = 200;

/**
 * `type:"error"` イベントから理由の文言を取り出す。形はプロバイダーや opencode の版で揺れるため
 * 複数の置き場所を順に見る。どこにも無ければ決まり文句にせず、エラー内容そのものを短く切って返す
 * （2026-12-08: 決まり文句「opencode run failed」では原因が追えなかった反省）。
 */
function describeOpencodeError(obj: Record<string, unknown>): string {
  const asRecord = (v: unknown): Record<string, unknown> | undefined =>
    (v && typeof v === 'object') ? (v as Record<string, unknown>) : undefined;
  const error = asRecord(obj.error);
  const candidates = [
    asRecord(error?.data)?.message,
    error?.message,
    obj.message,
    asRecord(obj.data)?.message,
    obj.error,
    error?.name,
  ];
  const found = candidates.find((v): v is string => typeof v === 'string' && v.trim().length > 0);
  if (found) return found;

  const { type: _type, timestamp: _timestamp, sessionID: _sessionID, ...rest } = obj;
  if (Object.keys(rest).length === 0) return 'opencode run failed';
  const dumped = JSON.stringify(rest);
  return dumped.length > OPENCODE_ERROR_MESSAGE_LIMIT ? `${dumped.slice(0, OPENCODE_ERROR_MESSAGE_LIMIT)}…` : dumped;
}

/**
 * エラーイベントを受けたターンの扱いを決める。
 * - `none`: エラーなし
 * - `warn`: 本文は届いている → 正常終了として扱い、末尾に警告を1行添える
 * - `fail`: 本文が無い → 起動失敗として知らせる
 * @param input.errorMessage 受信した error イベントの理由（無ければ空文字）
 * @param input.hasText このターンで空でない text イベントを1件でも受けたか
 */
export function decideOpencodeErrorOutcome(input: { errorMessage: string; hasText: boolean }): 'none' | 'warn' | 'fail' {
  if (!input.errorMessage) return 'none';
  return input.hasText ? 'warn' : 'fail';
}

/**
 * `opencode run --format json` の 1 行を解析する。
 * JSON.parse に失敗した行は `{kind:'nonJson', text}` を返す（呼び出し側は行全体をエラーテキストとして
 * 扱うフォールバックを必ず実装すること。セッション未検出等で `--format json` でも非 JSON の行が来る）。
 * @param line 標準出力の1行（改行除去済みでなくても可。内部で trim する）
 */
export function parseOpencodeEventLine(line: string): OpencodeParsedEvent {
  const trimmed = line.trim();
  if (!trimmed) return { kind: 'empty' };

  let json: unknown;
  try {
    json = JSON.parse(trimmed);
  } catch {
    return { kind: 'nonJson', text: trimmed };
  }
  if (!json || typeof json !== 'object') return { kind: 'nonJson', text: trimmed };

  const obj = json as Record<string, unknown>;
  const sessionId = typeof obj.sessionID === 'string' ? obj.sessionID : undefined;
  const type = typeof obj.type === 'string' ? obj.type : undefined;
  const part = (obj.part && typeof obj.part === 'object') ? (obj.part as Record<string, unknown>) : undefined;

  switch (type) {
    case 'text': {
      const text = typeof part?.text === 'string' ? part.text : '';
      return { kind: 'text', sessionId, text };
    }
    case 'step_finish': {
      const tokens = (part?.tokens && typeof part.tokens === 'object') ? (part.tokens as OpencodeTokens) : undefined;
      const costUsd = typeof part?.cost === 'number' ? part.cost : undefined;
      return { kind: 'stepFinish', sessionId, tokens, costUsd };
    }
    case 'error': {
      return { kind: 'error', sessionId, message: describeOpencodeError(obj), rawLine: trimmed.slice(0, OPENCODE_ERROR_RAW_LIMIT) };
    }
    case 'tool_use': {
      const tool = typeof part?.tool === 'string' ? part.tool : undefined;
      return { kind: 'toolUse', sessionId, tool, part };
    }
    default:
      return { kind: 'other', sessionId, type };
  }
}

/**
 * `tool_use` イベントの `part` から進捗表示用の短い要約を作る。ベストエフォート（未知の形状でも
 * 例外を投げず `tool` 名のみ返す。`tool` 自体が無ければ null＝呼び出し側は表示しない）。
 * 【実機確認済み】`part.state.input.command`（bash）/`part.state.input.filePath`（read/write/edit）
 * @param part `OpencodeParsedEvent`（kind: 'toolUse'）の `part`
 */
export function summarizeOpencodeToolUse(part: unknown): string | null {
  if (!part || typeof part !== 'object') return null;
  const p = part as Record<string, unknown>;
  const tool = typeof p.tool === 'string' ? p.tool : undefined;
  if (!tool) return null;
  const state = (p.state && typeof p.state === 'object') ? (p.state as Record<string, unknown>) : undefined;
  const input = (state?.input && typeof state.input === 'object') ? (state.input as Record<string, unknown>) : undefined;
  if (tool === 'bash' && typeof input?.command === 'string') {
    const cmd = input.command.length > 80 ? `${input.command.slice(0, 80)}…` : input.command;
    return `bash: ${cmd}`;
  }
  if ((tool === 'read' || tool === 'write' || tool === 'edit' || tool === 'patch') && typeof input?.filePath === 'string') {
    return `${tool}: ${input.filePath}`;
  }
  return tool;
}

/** `accumulateOpencodeUsage()` の累計値 */
export interface OpencodeUsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

/** 累計値の初期値（0 埋め） */
export const OPENCODE_USAGE_ZERO: OpencodeUsageTotals = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0,
};

/**
 * `step_finish` イベントのトークン/コストを累計に加算する（1ターンで複数回出ることを実機確認済みのため
 * 上書きではなく加算が必須）。`reasoning` は `output` とは別フィールドだが課金上は output と合算される
 * ことを実測で検算済みのため、ここで合算してから `outputTokens` に積む。
 */
export function accumulateOpencodeUsage(
  acc: OpencodeUsageTotals,
  tokens: OpencodeTokens | undefined,
  costUsd: number | undefined,
): OpencodeUsageTotals {
  return {
    inputTokens: acc.inputTokens + (tokens?.input ?? 0),
    outputTokens: acc.outputTokens + (tokens?.output ?? 0) + (tokens?.reasoning ?? 0),
    cacheReadTokens: acc.cacheReadTokens + (tokens?.cache?.read ?? 0),
    cacheWriteTokens: acc.cacheWriteTokens + (tokens?.cache?.write ?? 0),
    costUsd: acc.costUsd + (costUsd ?? 0),
  };
}

/**
 * 累計値を `AiUsageData`（`packages/shared/src/types.ts`）互換の形に変換する。
 * `modelUsage[model].costUSD` に実額を乗せることで、`resolveMessageCost()`（`model-pricing.ts`）が
 * 無改造で `source:'sdk'` として USD 実額を解決できる（Devin のような単価推定テーブルは不要）。
 * @param model `-m` に渡した `provider/model` 文字列（未指定時は `'opencode'`）
 */
export function buildOpencodeUsageData(model: string, totals: OpencodeUsageTotals): {
  usage: Record<string, number>;
  modelUsage: Record<string, { costUSD: number }>;
  model: string;
  tool: 'opencode';
} {
  return {
    model,
    tool: 'opencode',
    usage: {
      input_tokens: totals.inputTokens,
      output_tokens: totals.outputTokens,
      cache_read_input_tokens: totals.cacheReadTokens,
      cache_creation_input_tokens: totals.cacheWriteTokens,
    },
    modelUsage: {
      [model]: { costUSD: totals.costUsd },
    },
  };
}

/**
 * plan/exec ターンから `opencode run` の argv を決定する。
 * プロンプト自体は argv に埋めない（stdin 経由。Windows cmd.exe の 8191 文字上限対策、gemini/codex と同じ理由）。
 * @param opts.usePlanMode true なら `--agent plan`（read-only は env 側の `buildOpencodePermissionEnv()` で強制）、
 *   false なら `--agent build --auto`
 * @param opts.model `-m` に渡す `provider/model`（未指定なら省略、呼び出し側で `safeModelArg()` を通した値を渡すこと）
 * @param opts.resumeSessionId 継続する既存セッション ID（`--session`。新規 ID の外部指定は不可なので
 *   「前回保存した ID があれば渡す」専用。無ければ新規セッションになる）
 */
export function buildOpencodeArgs(opts: {
  usePlanMode: boolean;
  model?: string;
  resumeSessionId?: string;
}): string[] {
  const args: string[] = ['run'];
  if (opts.model) {
    args.push('-m', opts.model);
  }
  args.push('--agent', opts.usePlanMode ? 'plan' : 'build');
  if (!opts.usePlanMode) {
    // 実機確認では build は既定 allow-all のため --auto は事実上 no-op だが、将来の既定変更に対する
    // 保険として付与を継続する（#325「静かなフォールバック禁止」の逆＝安全側の明示指定）。
    args.push('--auto');
  }
  if (opts.resumeSessionId) {
    args.push('--session', opts.resumeSessionId);
  }
  args.push('--format', 'json');
  return args;
}

/**
 * プランターンの read-only 強制に使う `OPENCODE_PERMISSION` 環境変数を決定する。
 * 【実機確認済み】`--agent plan` は `edit` のみ権限レベルで deny し `bash` は allow のまま
 * （モデルが自発的に bash へ切り替えてファイルを書く迂回を実機で確認済み）。
 * `edit`/`bash`/`webfetch`/`patch` を明示 deny することで構造的に read-only を強制できる
 * （`write` という名前のキーは存在するが単独では効かない。`edit` を使うこと）。
 * exec ターンでは何も上書きしない（`build` エージェントの既定 allow-all に委ねる）。
 * @returns `usePlanMode` が false なら空オブジェクト（env に何も追加しない）
 */
export function buildOpencodePermissionEnv(usePlanMode: boolean): Record<string, string> {
  if (!usePlanMode) return {};
  return {
    OPENCODE_PERMISSION: JSON.stringify({ bash: 'deny', edit: 'deny', webfetch: 'deny', patch: 'deny' }),
  };
}

/** `classifyOpencodeFailure()` の分類結果 */
export type OpencodeFailureKind =
  /** resume 先セッションが見つからなかった（壊れた/古い ID 等）。新規セッションへフォールバックすべき */
  | 'sessionNotFound'
  /** 上記以外（通常の ai.cliFailed 等の汎用経路に任せる） */
  | 'none';

/**
 * opencode CLI が「セッションが見つからない」エラーで終了したかどうかを stderr から分類する。
 * 【実機確認済み】`--format json` でもこのエラーは JSON 化されず、ANSI 色付きのプレーンテキストが
 * stderr に出て exit 1 になる（`probe-opencode.sh` 実測文言: `Error: Session not found`）。
 * @param input.exitCode 子プロセスの終了コード（シグナル終了時は null）
 * @param input.stderr 子プロセスの stderr 全文
 */
export function classifyOpencodeFailure(input: { exitCode: number | null; stderr: string }): OpencodeFailureKind {
  if (input.exitCode === 0 || input.exitCode === null) return 'none';
  const stderr = input.stderr ?? '';
  if (/Session not found/i.test(stderr)) return 'sessionNotFound';
  return 'none';
}
