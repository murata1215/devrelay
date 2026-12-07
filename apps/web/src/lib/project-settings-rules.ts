/**
 * プロジェクト設定サイクル（2026-12-05）: チャットヘッダーに常時5個並んでいた「端末/Sandbox/要約」
 * トグル（自動承認・Ask無効は対象外、そのまま）を Agent Settings モーダルの「プロジェクト設定」
 * セクションへ移設するための純関数（外部 import ゼロ。`sandbox-toggle-rules.ts` と同じ流儀。
 * node:test から dist-test/ を直接 import する）。
 *
 * `GET /api/machines/:id/project-settings` のレスポンス（`MachineProjectSettings` 相当）を
 * そのまま渡し、表の1行分の表示用データ（押せるか・理由キー）に変換する。
 * 押せるか／理由の判定自体は既存の `decideSandboxToggle()` / `decideReplySummaryToggle()` を
 * そのまま再利用し、ここでは新しい判定ロジックを書かない。
 */

import { decideSandboxToggle } from './sandbox-toggle-rules.js';
import type { SandboxToggleReason, SandboxToggleDecision } from './sandbox-toggle-rules.js';
import { decideReplySummaryToggle } from './reply-summary-toggle-rules.js';
import type { ReplySummaryToggleDecision } from './reply-summary-toggle-rules.js';
import { decideSharedInvestigationToggle } from './shared-investigation-toggle-rules.js';
import type { SharedInvestigationToggleDecision } from './shared-investigation-toggle-rules.js';
import { decideProjectAiSelect } from './project-ai-select-rules.js';
import type { ProjectAiSelectDecision } from './project-ai-select-rules.js';

/** 入力: GET /api/machines/:id/project-settings のレスポンス形 */
export interface ProjectSettingsInput {
  sandboxSupported: boolean;
  sandboxReason: SandboxToggleReason;
  replySummaryKeyConfigured: boolean;
  /** 共用調査モードサイクル（2026-12-05） */
  sharedInvestigationSupported: boolean;
  /** プロジェクト AI 選択サイクル（2026-12-06）: マシン単位で選べる AI 一覧（Agent 未接続なら空配列） */
  availableAiTools: string[];
  /** 既知の全 AI ツール名（`AI_TOOL_NAMES` のキー等）。呼び出し側（MachinesPage.tsx）から渡す */
  knownAiTools: string[];
  /** プロジェクトモデル固定サイクル（2026-12-07）: AI ごとのモデル一覧（`AI_MODEL_CATALOG`）。呼び出し側から渡す */
  modelCatalog?: Record<string, ReadonlyArray<{ id: string; name: string }>>;
  projects: Array<{
    id: string;
    name: string;
    displayName?: string | null;
    terminalMode: boolean;
    sandboxEnabled: boolean;
    replySummaryEnabled: boolean;
    sharedInvestigation: boolean;
    sharedInvestigationTools: string;
    defaultAi: string;
    aiModel?: string | null;
  }>;
}

/** 端末トグルの title キー（Agent の対応状況を問わないため ON/OFF の2値のみ） */
export type TerminalToggleTitleKey = 'chat.terminalOn' | 'chat.terminalOff';

export interface ProjectSettingToggleCell<TitleKey extends string = string> {
  enabled: boolean;
  clickable: boolean;
  titleKey: TitleKey;
}

export interface ProjectSettingRow {
  projectId: string;
  label: string;
  terminal: ProjectSettingToggleCell<TerminalToggleTitleKey>;
  sandbox: ProjectSettingToggleCell<SandboxToggleDecision['titleKey']>;
  summary: ProjectSettingToggleCell<ReplySummaryToggleDecision['titleKey']>;
  sharedInvestigation: ProjectSettingToggleCell<SharedInvestigationToggleDecision['titleKey']>;
  /** トグルセルとは別枠（許可コマンドルールは textarea で編集するため） */
  sharedInvestigationTools: string;
  /** プロジェクト AI 選択サイクル（2026-12-06）: セレクトの現在値・選択肢・案内文キー */
  ai: { value: string } & ProjectAiSelectDecision;
  /** プロジェクトモデル固定: value='' は固定なし。options が空ならモデル指定に非対応の AI */
  model: { value: string; options: Array<{ id: string; name: string }> };
}

/** モデル欄の選択肢。一覧に無い固定値（`l <ID>` で指定した新モデル等）も選択肢に残す */
function buildModelSelect(value: string, catalog: ReadonlyArray<{ id: string; name: string }>): ProjectSettingRow['model'] {
  const options = catalog.map((m) => ({ id: m.id, name: m.name }));
  if (value && !options.some((o) => o.id === value)) options.push({ id: value, name: value });
  return { value, options };
}

/**
 * マシンのプロジェクト設定レスポンスを、表の行データに変換する。
 * - 端末（terminalMode）: Agent の対応状況を問わないため常に押せる
 * - Sandbox: 既存 `decideSandboxToggle()` をそのまま使う（マシン単位の sandboxSupported/sandboxReason を
 *   各行の `sandboxEnabled` と組み合わせて判定する。非対応になった後も ON なら押せる「行き止まりを
 *   作らない」仕様はそのまま引き継がれる）
 * - 要約: 既存 `decideReplySummaryToggle()` をそのまま使う（鍵未設定の案内もそのまま引き継がれる）
 */
export function buildProjectSettingRows(input: ProjectSettingsInput): ProjectSettingRow[] {
  return input.projects.map((project) => {
    const sandboxDecision = decideSandboxToggle({
      sandboxEnabled: project.sandboxEnabled,
      supported: input.sandboxSupported,
      reason: input.sandboxReason,
    });
    const summaryDecision = decideReplySummaryToggle({
      replySummaryEnabled: project.replySummaryEnabled,
      keyConfigured: input.replySummaryKeyConfigured,
    });
    const sharedInvestigationDecision = decideSharedInvestigationToggle({
      sharedInvestigation: project.sharedInvestigation,
      supported: input.sharedInvestigationSupported,
    });
    const aiDecision = decideProjectAiSelect({
      defaultAi: project.defaultAi,
      availableAiTools: input.availableAiTools,
      knownAiTools: input.knownAiTools,
    });

    return {
      projectId: project.id,
      label: project.displayName || project.name,
      terminal: {
        enabled: project.terminalMode,
        clickable: true,
        titleKey: project.terminalMode ? 'chat.terminalOn' : 'chat.terminalOff',
      },
      sandbox: {
        enabled: project.sandboxEnabled,
        clickable: sandboxDecision.clickable,
        titleKey: sandboxDecision.titleKey,
      },
      summary: {
        enabled: project.replySummaryEnabled,
        clickable: true,
        titleKey: summaryDecision.titleKey,
      },
      sharedInvestigation: {
        enabled: project.sharedInvestigation,
        clickable: true,
        titleKey: sharedInvestigationDecision.titleKey,
      },
      sharedInvestigationTools: project.sharedInvestigationTools,
      ai: { value: project.defaultAi, ...aiDecision },
      model: buildModelSelect(project.aiModel ?? '', input.modelCatalog?.[project.defaultAi] ?? []),
    };
  });
}
