/**
 * Parser for Claude Code stream-json output
 * セッション ID、コンテキスト使用量、使用量データを抽出する
 */

import type { AiUsageData } from '@devrelay/shared';
import { pickMainModelFromUsage } from '@devrelay/shared';

export interface ContextUsage {
  used: number;
  total: number;
  percentage: number;
}

export interface ParsedResult {
  sessionId?: string;
  contextUsage?: ContextUsage;
  /** Claude Code の result メッセージから抽出した生の使用量データ */
  usageData?: AiUsageData;
}

/**
 * Parse a JSON line from Claude Code stream-json output
 * Returns extracted session ID and context usage if found
 */
export function parseStreamJsonLine(line: string): ParsedResult {
  const result: ParsedResult = {};

  try {
    const json = JSON.parse(line);

    // Extract session ID from result message
    // result type message contains session_id
    if (json.type === 'result' && json.session_id) {
      result.sessionId = json.session_id;
    }

    // Extract context usage from system message or result
    // Claude Code may report context usage in different places
    if (json.type === 'system' && json.message?.includes('context')) {
      const usage = extractContextFromSystemMessage(json.message);
      if (usage) {
        result.contextUsage = usage;
      }
    }

    // 2026-12-02 根治: 従来はここで `result` メッセージの `json.usage.cache_read_input_tokens` を
    // `modelUsage[model].contextWindow` で割り、現在のコンテキスト占有率として扱っていた。
    // しかし Claude Agent SDK のドキュメント上 `usage` は「MAIN AGENT LOOP ONLY、per-turn」＝
    // 1ターン内で agentic loop が行った全 API 呼び出しの合計であり、ウィンドウの現在占有量
    // ではない。ツール呼び出しを繰り返すターンでは 100% を大きく超える値になり
    // （実機で 1171% を観測）、壊れた指標を警告として表示してしまっていた。
    // Windows は claude を spawn（stream-json 経由）で実行するため、この汎用パーサが claude の
    // 出力にも実際に適用される唯一の環境（linux/macos は claude を SDK 経由で動かすため元々
    // 到達しない）。正しい値は SDK の `Query.getContextUsage()` 相当の手段が無いと得られず、
    // CLI の標準出力だけからは導出できないため、ここでは result.contextUsage を一切設定しない
    // （壊れた指標を出すよりは出さない方が安全という方針。#355 のループガード判定が
    // contextUsage.percentage を使わない方針にしているのと同じ考え方）。
    if (json.type === 'result') {
      // usage, modelUsage, duration_ms をそのまま保存用に抽出
      // 使用モデル誤判定根治サイクル（2026-12-03）: 以前は modelUsage の「最初のキー」を
      // 使用モデルと決め打ちしていたが、SDK が毎ターン付随的に行うセッションタイトル生成
      // （Haiku）等の内部呼び出しが先に列挙されると誤ったモデルを報告する事故があった
      // （raw-completion 経路で 2026-09-20 に一度発見・是正済み、doc/changelog.md 参照）。
      // `pickMainModelFromUsage()`（出力トークン数最大のキーを採用）に差し替える。
      result.usageData = {
        usage: json.usage,
        modelUsage: json.modelUsage,
        durationMs: json.duration_ms,
        model: pickMainModelFromUsage(json.modelUsage),
      };
    }

  } catch {
    // Not valid JSON, ignore
  }

  return result;
}

/**
 * Extract context usage from a system message
 * Example: "Context usage: 50,000 / 200,000 tokens (25%)"
 */
function extractContextFromSystemMessage(message: string): ContextUsage | null {
  // Try to match patterns like "X / Y tokens" or "X% context"
  const tokenMatch = message.match(/(\d[\d,]*)\s*\/\s*(\d[\d,]*)\s*tokens/i);
  if (tokenMatch) {
    const used = parseInt(tokenMatch[1].replace(/,/g, ''), 10);
    const total = parseInt(tokenMatch[2].replace(/,/g, ''), 10);
    return {
      used,
      total,
      percentage: Math.round((used / total) * 100)
    };
  }

  const percentMatch = message.match(/(\d+)%\s*context/i);
  if (percentMatch) {
    const percentage = parseInt(percentMatch[1], 10);
    // Estimate tokens based on 200K context window
    const total = 200000;
    const used = Math.round((percentage / 100) * total);
    return {
      used,
      total,
      percentage
    };
  }

  return null;
}

/**
 * Format context usage for display
 */
export function formatContextUsage(usage: ContextUsage): string {
  const usedK = Math.round(usage.used / 1000);
  const totalK = Math.round(usage.total / 1000);
  return `Context: ${usedK}K / ${totalK}K tokens (${usage.percentage}%)`;
}

/**
 * Check if context usage exceeds warning threshold
 */
export function isContextWarning(usage: ContextUsage, warningThreshold: number = 70): boolean {
  return usage.percentage >= warningThreshold;
}

/**
 * Generate warning message for high context usage
 */
export function getContextWarningMessage(usage: ContextUsage): string {
  return `Warning: Context usage is at ${usage.percentage}%.
Consider recording your work status in CLAUDE.md and clearing history with the \`x\` command.`;
}
