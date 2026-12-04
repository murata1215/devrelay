/**
 * チャットタブバー（`ChatPage.tsx`）の「アクティブサーバー（タブグループ）絞り込み」ルールを
 * 決定する純関数群。外部 import ゼロ（node:test から dist-test/ を直接 import する。
 * tab-order-rules.ts / tab-preview-rules.ts と同じ流儀）。
 *
 * 背景（Pulse から1件覗いただけでタブバーが2行→4行に広がる既存バグ、2026-12-02）:
 * タブバーは `activeServerId`（右レール「Servers」で選んだタブグループ）で `tabs` を絞り込んで
 * 表示している（`visibleTabs`）。一方 `followActiveServerForProject()` は、選んだプロジェクトが
 * 現在のアクティブサーバーに属さないとき、所属サーバーを探し、無ければ `activeServerId` を
 * `null`（＝「すべて」）へ黙って落として永続化していた（#371 由来。これ自体は「絞り込みから
 * 消えるタブがアクティブになる」事故を防ぐための正当な対策）。
 * Pulse（会話履歴レール）の行クリックは `handleSelectPreviewProject` 経由でこの関数を必ず通るため、
 * 「ただ覗いただけ」の操作がどのグループにも属さないプロジェクトだった場合、絞り込みが解除され、
 * `tab_order` に溜まっていた全タブ（過去のタブ増殖バグ時代の残骸を含む）が一斉に表示されてしまう。
 *
 * 本モジュールは「Pulse の覗き見（preview）」と「実際に使い始める操作（explicit）」を区別し、
 * preview では絞り込みに一切触れないようにする。あわせて、絞り込み中でも「プレビュータブ1枚」だけは
 * 例外的に見えるようにし（#369 の「他グループのタブが残る」退行は、プレビューが不変条件として
 * 最大1枚である限り構造的に再発しない）、覗いたタブ自体は見える状態を保つ。
 */

/** タブグループ（`ChatServer`）の絞り込み対象を表す最小限の形。 */
export interface FilterableServer {
  id: string;
  projectIds: string[];
}

/** プロジェクト選択の意図。'preview' は Pulse 等の覗き見（絞り込みを変えない）、
 *  'explicit' はサイドバー行クリック・タブクリック等の「使う」操作（従来どおり追従する）。 */
export type SelectIntent = 'preview' | 'explicit';

/** `decideServerFollow` の結果。'keep' は何もしない、'switch' はアクティブサーバーを変更する。 */
export type ServerFollowDecision =
  | { action: 'keep' }
  | { action: 'switch'; serverId: string | null };

/**
 * プロジェクト選択を受けて「アクティブサーバー（絞り込み）」を追従させるか決める。
 *
 * - `intent === 'preview'`: 常に `keep`（Pulse を覗いただけでタブバーの絞り込みが変わらない）。
 * - `intent === 'explicit'`:
 *   - アクティブサーバーが無い（既に「すべて」）、または空（絞り込み意図なし）なら `keep`
 *   - 選んだプロジェクトが既にアクティブサーバーに属していれば `keep`
 *   - 属していなければ、そのプロジェクトを含む別のサーバーへ `switch`（無ければ `null` ＝「すべて」）
 */
export function decideServerFollow(input: {
  activeServerId: string | null;
  servers: FilterableServer[];
  projectId: string;
  intent: SelectIntent;
}): ServerFollowDecision {
  if (input.intent === 'preview') return { action: 'keep' };

  const { activeServerId, servers, projectId } = input;
  if (!activeServerId) return { action: 'keep' };

  const current = servers.find(s => s.id === activeServerId);
  if (!current || current.projectIds.length === 0) return { action: 'keep' };
  if (current.projectIds.includes(projectId)) return { action: 'keep' };

  const owner = servers.find(s => s.projectIds.includes(projectId));
  return { action: 'switch', serverId: owner ? owner.id : null };
}

/** `selectVisibleTabs` が絞り込み判定に使う最小限のタブの形。 */
export interface FilterableTab {
  projectId: string;
  preview?: boolean;
}

/**
 * タブバーに実際に表示するタブを決める。
 *
 * - 絞り込みなし（`activeServerProjectIds` が null、または空配列＝絞り込み意図なしの空グループ）
 *   なら全タブをそのまま返す。
 * - 絞り込みありの場合、所属タブに加えて「現在のプレビュータブ（最大1枚）」も例外的に含める
 *   （Pulse で別グループのプロジェクトを覗いた直後も、そのタブ自体は見えている必要があるため）。
 *   プレビュータブが同時に複数存在することは `tab-preview-rules.ts` の不変条件により起きない。
 */
export function selectVisibleTabs<T extends FilterableTab>(input: {
  tabs: T[];
  activeServerProjectIds: string[] | null;
  activeTabId: string | null;
}): T[] {
  const { tabs, activeServerProjectIds } = input;
  if (!activeServerProjectIds || activeServerProjectIds.length === 0) return tabs;

  const owned = new Set(activeServerProjectIds);
  return tabs.filter(t => owned.has(t.projectId) || t.preview === true);
}
