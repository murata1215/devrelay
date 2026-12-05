/**
 * チャット入力欄の下書き（テキスト＋貼り付け画像）をスレッド単位で覚えるための純関数群。
 * 外部 import ゼロ・DOM 非依存（`tab-preview-rules.ts` / `thread-switch-rules.ts` と同じ流儀。
 * node:test から dist-test/ を直接 import する）。
 *
 * 背景（2026-11-30 既存バグ）: 入力テキストは `Tab.inputText`（タブ=projectId 単位）、
 * 添付ファイルは ChatPage 全体で1つのグローバル state `pendingFiles` に置かれており、
 * どちらもスレッド単位ではなかった。そのため別スレッド（同一プロジェクト内の別会話）へ
 * 切り替えても、打ちかけのテキストと貼り付けた画像が消えずについてきた。
 *
 * 設計の要（ここを外すと「たまに直らない」バグになる）:
 * スレッド切替時に「今の下書きを退避 → 切替先の下書きを復元」するには、退避先のキー＝
 * 直前に開いていたスレッド ID が必要になる。ところが `Tab.sessionId` はサーバー主導で
 * 書き換わることがある:
 *   - `POST /api/sessions/:id/switch`（apps/server/src/routes/api.ts）は
 *     `pushSessionInfoToChat()`（WS push）を `reply.send()` より先に実行する。つまり
 *     ブラウザは REST の応答を受けて切替処理を呼ぶより前に `web:session_info` を受け取り、
 *     `Tab.sessionId` が切替先へ書き換わっていることがある。
 *   - `emitSessionInfoIfChanged`（apps/server/src/platforms/web.ts）は同一セッションを
 *     開いている他ブラウザタブにもファンアウトする（自分が何もしなくても変わる）。
 *   - `//connect`（タブ切替・再接続のたび）でも飛ぶ。
 * `sessionId` を退避キーに使うと、上記の到着順次第で「切替先の下書きを切替先に戻すだけの
 * 空振り」になり、下書きがスレッドについてきたままになる（到着順依存の間欠バグ）。
 *
 * そのため `Tab` に `draftSessionId`（いま画面に見えている下書きが、どのスレッドのものか）を
 * 別途持ち、`sessionId` とは独立に動かす。退避キーは常に `draftSessionId` から作り、
 * サーバー主導の `sessionId` 変更（`handleSessionInfo`）では下書きを一切動かさない。
 * ユーザー操作によるスレッド切替（`switchTabToThread`）だけが退避・復元を行う。
 */

/** 下書きに含まれる添付ファイルの最小限の形（ChatPage.tsx の FileAttachment と構造互換）。 */
export interface DraftFileLike {
  filename: string;
  content: string;
  mimeType: string;
  size: number;
}

/** 1スレッド分の下書き。 */
export interface ComposerDraft {
  text: string;
  files: DraftFileLike[];
  updatedAt: number;
}

/** 下書きの上限（メモリ暴走の歯止め）。退避中（表示されていない）下書きだけが対象。 */
export interface DraftLimits {
  /** 1下書きあたりの添付ファイル数上限 */
  maxFilesPerDraft: number;
  /** 1下書きあたりの添付ファイル合計バイト数上限（生バイト） */
  maxBytesPerDraft: number;
  /** 1タブあたり退避できる下書き数上限（古い順に削除） */
  maxParkedDrafts: number;
  /** 1タブあたり退避下書きの合計バイト数上限（超過分は古い順に files だけ剥がす） */
  maxParkedBytes: number;
}

/** 既定の上限値。 */
export const DEFAULT_DRAFT_LIMITS: DraftLimits = {
  maxFilesPerDraft: 10,
  maxBytesPerDraft: 20 * 1024 * 1024,
  maxParkedDrafts: 5,
  maxParkedBytes: 8 * 1024 * 1024,
};

/**
 * 退避キーを作る。`null` / `undefined` / `''` は同一キー（`''`）に正規化する
 * （マウント時のタブ復元では `sessionId` が `undefined` になり得るため）。
 */
export function buildDraftKey(sessionId: string | null | undefined): string {
  return sessionId ?? '';
}

/** 添付ファイル群の合計バイト数（`size` を正とし、欠落時のみ base64 長から概算する）。 */
export function estimateDraftBytes(files: readonly DraftFileLike[]): number {
  let total = 0;
  for (const f of files) {
    if (typeof f.size === 'number' && Number.isFinite(f.size)) {
      total += f.size;
    } else {
      total += Math.ceil((f.content?.length ?? 0) * 3 / 4);
    }
  }
  return total;
}

/**
 * 添付ファイルを追加する（上限超過分は拒否して呼び出し側に案内できるようにする）。
 * 既存 `current` を壊さない（拒否された分だけ `incoming` から除外する）。
 */
export function appendDraftFiles(
  current: readonly DraftFileLike[],
  incoming: readonly DraftFileLike[],
  limits: DraftLimits = DEFAULT_DRAFT_LIMITS,
): { files: DraftFileLike[]; rejected: DraftFileLike[]; reason?: 'count' | 'bytes' } {
  if (incoming.length === 0) {
    return { files: [...current], rejected: [] };
  }
  const accepted: DraftFileLike[] = [];
  const rejected: DraftFileLike[] = [];
  let reason: 'count' | 'bytes' | undefined;
  let count = current.length;
  let bytes = estimateDraftBytes(current);
  for (const file of incoming) {
    const fileBytes = typeof file.size === 'number' && Number.isFinite(file.size)
      ? file.size
      : Math.ceil((file.content?.length ?? 0) * 3 / 4);
    if (count + 1 > limits.maxFilesPerDraft) {
      rejected.push(file);
      reason = reason ?? 'count';
      continue;
    }
    if (bytes + fileBytes > limits.maxBytesPerDraft) {
      rejected.push(file);
      reason = reason ?? 'bytes';
      continue;
    }
    accepted.push(file);
    count += 1;
    bytes += fileBytes;
  }
  return { files: [...current, ...accepted], rejected, reason };
}

/** 添付ファイルを1件削除する（範囲外・負値は変化なし）。 */
export function removeDraftFile(files: readonly DraftFileLike[], index: number): DraftFileLike[] {
  if (index < 0 || index >= files.length) return [...files];
  const next = [...files];
  next.splice(index, 1);
  return next;
}

/**
 * 退避済み下書きマップを整理する。
 * 1. テキストも添付も空のエントリを削除
 * 2. 合計バイト数が上限超過なら、古い順に files だけ剥がす（text は残す。テキスト喪失の方が
 *    体感被害が大きく、テキストはほぼ無コストのため）
 * 3. 件数が上限超過なら、古い順にエントリごと削除
 */
export function pruneDrafts(
  drafts: Readonly<Record<string, ComposerDraft>>,
  limits: DraftLimits = DEFAULT_DRAFT_LIMITS,
): { drafts: Record<string, ComposerDraft>; evictedKeys: string[]; strippedKeys: string[] } {
  const strippedKeys: string[] = [];
  const evictedKeys: string[] = [];

  // 1. 空エントリの削除
  let entries = Object.entries(drafts).filter(([, d]) => {
    const keep = d.text.trim() !== '' || d.files.length > 0;
    return keep;
  });

  // 2. バイト上限（古い順に files を剥がす）
  entries.sort((a, b) => a[1].updatedAt - b[1].updatedAt);
  let totalBytes = entries.reduce((sum, [, d]) => sum + estimateDraftBytes(d.files), 0);
  const nextEntries: [string, ComposerDraft][] = [];
  for (const [key, draft] of entries) {
    if (totalBytes > limits.maxParkedBytes && draft.files.length > 0) {
      const stripped = estimateDraftBytes(draft.files);
      totalBytes -= stripped;
      strippedKeys.push(key);
      nextEntries.push([key, { ...draft, files: [] }]);
    } else {
      nextEntries.push([key, draft]);
    }
  }

  // 3. 件数上限（古い順にエントリ削除）
  let finalEntries = nextEntries;
  if (finalEntries.length > limits.maxParkedDrafts) {
    const overflow = finalEntries.length - limits.maxParkedDrafts;
    for (let i = 0; i < overflow; i++) evictedKeys.push(finalEntries[i][0]);
    finalEntries = finalEntries.slice(overflow);
  }

  return { drafts: Object.fromEntries(finalEntries), evictedKeys, strippedKeys };
}

/**
 * スレッド切替時に呼ぶ本体。現在の下書き（`currentText`/`currentFiles`）を `draftSessionId`
 * のキーへ退避し、`nextSessionId` の下書きを取り出す。`draftSessionId === nextSessionId`
 * （同一キー）なら恒等を返す（二重適用・到着順レースに耐える）。
 */
export function parkAndRestoreDraft(args: {
  drafts: Readonly<Record<string, ComposerDraft>>;
  draftSessionId: string | null | undefined;
  nextSessionId: string | null | undefined;
  currentText: string;
  currentFiles: readonly DraftFileLike[];
  nowMs: number;
  limits?: DraftLimits;
}): { drafts: Record<string, ComposerDraft>; text: string; files: DraftFileLike[]; evictedKeys: string[] } {
  const fromKey = buildDraftKey(args.draftSessionId);
  const toKey = buildDraftKey(args.nextSessionId);
  const limits = args.limits ?? DEFAULT_DRAFT_LIMITS;

  if (fromKey === toKey) {
    // 同一スレッドへの切替（到着順レースで既に退避・復元済みの場合を含む）: 何もしない
    return { drafts: { ...args.drafts }, text: args.currentText, files: [...args.currentFiles], evictedKeys: [] };
  }

  const parked: Record<string, ComposerDraft> = { ...args.drafts };
  const hasCurrentDraft = args.currentText.trim() !== '' || args.currentFiles.length > 0;
  if (hasCurrentDraft) {
    parked[fromKey] = { text: args.currentText, files: [...args.currentFiles], updatedAt: args.nowMs };
  } else {
    delete parked[fromKey];
  }

  const restored = parked[toKey];
  const remaining = { ...parked };
  delete remaining[toKey];

  const { drafts: pruned, evictedKeys } = pruneDrafts(remaining, limits);
  // 復元先は常に残す（上限で削るのは「見えていない」退避分のみ）
  const finalDrafts = restored ? { ...pruned, [toKey]: restored } : pruned;

  return {
    drafts: finalDrafts,
    text: restored?.text ?? '',
    files: restored ? [...restored.files] : [],
    evictedKeys,
  };
}
