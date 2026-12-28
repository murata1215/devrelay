/**
 * タスク画面の表示に使う純関数（外部 import ゼロ）。
 */

export const TASK_OUTCOME_LABELS: Record<string, string> = {
  success: '成功',
  failed_ng: '失敗（NG）',
  failed_no_result: '失敗（結果行なし）',
  failed_error: '失敗（エラー）',
  failed_config: '失敗（実行先の設定）',
  failed_timeout: '失敗（時間切れ）',
  unknown: '結果不明（中断）',
  missed: '未実行',
  skipped: 'スキップ',
  cancelled: '取消',
};

export function taskOutcomeLabel(outcome: string | null): string {
  return outcome ? TASK_OUTCOME_LABELS[outcome] ?? outcome : 'まだ実行していません';
}

export const TASK_UNREVIEWED_LABEL = 'MCP から登録・未確認';

/** 実行の会話を開く画面のパス */
export function taskConversationPath(projectId: string, sessionId: string): string {
  return `/lite?project=${encodeURIComponent(projectId)}&session=${encodeURIComponent(sessionId)}`;
}

/** 要確認（失敗・結果不明・未実行・自動停止）を上にまとめる。各グループ内の順序は変えない */
export function splitTasksByAttention<T extends { needsAttention: boolean }>(items: T[]): { attention: T[]; normal: T[] } {
  return {
    attention: items.filter((t) => t.needsAttention),
    normal: items.filter((t) => !t.needsAttention),
  };
}
