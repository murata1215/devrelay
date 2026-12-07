import { apiUrl } from '../lib/base';
import { Fragment, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { machines, projects as projectsApi } from '../lib/api';
import type { Machine, MachineCreateResponse, MachineProjectSettings } from '../lib/api';
import { useLanguage } from '../contexts/LanguageContext';
import {
  capabilityConfigToFormState,
  validateCapabilityForm,
  formatPluginTag,
  normalizePluginIdInput,
  decideSyncStatusDisplay,
} from '../lib/capability-config-rules';
import type { CapabilitySyncStatusLike, CapabilityFormErrorCode } from '../lib/capability-config-rules';
import { normalizeManagementInfo, formatDateTimeSafe } from '../lib/machine-display-rules';
import { resolveSettingsOs, buildUninstallCommand, buildFullUninstallCommand } from '../lib/uninstall-command-rules';
import { buildInstallCommand, resolvePatHint } from '../lib/install-command-rules';
import { buildProjectSettingRows } from '../lib/project-settings-rules';
import type { ProjectSettingToggleCell } from '../lib/project-settings-rules';
import type { TranslationKey } from '../i18n/messages';
import { AI_TOOL_NAMES, AI_MODEL_CATALOG } from '@devrelay/shared';

// プロジェクト AI 選択サイクル（2026-12-06）: AI セレクトの選択肢プールに使う既知の全 AI ツール名
// （`AI_TOOL_NAMES` のキー一覧）。モジュールスコープで 1 回だけ計算する。
const KNOWN_AI_TOOLS = Object.keys(AI_TOOL_NAMES);

export function MachinesPage() {
  const { t } = useLanguage();
  const [data, setData] = useState<Machine[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // 新規マシン登録
  const [creating, setCreating] = useState(false);

  // トークン表示モーダル（Agent 作成直後）
  const [showTokenModal, setShowTokenModal] = useState(false);
  const [newMachine, setNewMachine] = useState<MachineCreateResponse | null>(null);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [installCopied, setInstallCopied] = useState(false);

  // OS タブ切り替え（Linux / macOS / Windows）
  const [installOs, setInstallOs] = useState<'linux' | 'macos' | 'windows'>('linux');

  // 会社 private リポジトリ clone 対応サイクル: サーバー env（DEVRELAY_AGENT_REPO_URL）が設定されている
  // ときだけ、インストール一行コマンドに --repo / $env:DEVRELAY_REPO_URL を付与する（未設定なら null で
  // 現行動作のまま）。GET /api/machines/:id/token の戻り値を使い、新規 route は増やさない。
  const [agentRepoUrl, setAgentRepoUrl] = useState<string | null>(null);
  // 読取PATのサーバー配布サイクル: サーバー側に PAT が設定済みか（値は含まれない）。
  // true のときは「PAT は自動取得されます」案内に切り替える（resolvePatHint() で出し分け）。
  const [agentRepoTokenConfigured, setAgentRepoTokenConfigured] = useState(false);

  // Agent 設定モーダル（既存 Agent の詳細表示）
  const [settingsTarget, setSettingsTarget] = useState<Machine | null>(null);
  const [settingsToken, setSettingsToken] = useState('');
  const [settingsTokenLoading, setSettingsTokenLoading] = useState(false);
  const [settingsTokenCopied, setSettingsTokenCopied] = useState(false);
  const [settingsInstallCopied, setSettingsInstallCopied] = useState(false);
  const [settingsUninstallCopied, setSettingsUninstallCopied] = useState(false);
  const [settingsFullUninstallCopied, setSettingsFullUninstallCopied] = useState(false);
  const [settingsOs, setSettingsOs] = useState<'linux' | 'macos' | 'windows'>('linux');
  const [mgmtCopiedIndex, setMgmtCopiedIndex] = useState<number | null>(null);

  // ホスト名エイリアス編集
  const [aliasHostname, setAliasHostname] = useState('');
  const [aliasValue, setAliasValue] = useState('');
  const [aliasSaving, setAliasSaving] = useState(false);

  // プロジェクト検索パス
  const [projectsDirs, setProjectsDirs] = useState<string[]>([]);
  const [projectsDirsLoading, setProjectsDirsLoading] = useState(false);
  const [projectsDirsSaving, setProjectsDirsSaving] = useState(false);
  const [newDirInput, setNewDirInput] = useState('');
  const [projectsDirsModified, setProjectsDirsModified] = useState(false);

  // サイクルP1: Capability 配布基盤（Claude Code Plugins）
  const [marketplaceName, setMarketplaceName] = useState('');
  const [marketplaceSource, setMarketplaceSource] = useState('');
  const [pluginIds, setPluginIds] = useState<string[]>([]);
  const [newPluginInput, setNewPluginInput] = useState('');
  // サイクルP3-B §5-9(a): plugin id 追加時の警告文言（empty/duplicate。保存エラーとは別枠でその場に出す）
  const [newPluginInputWarning, setNewPluginInputWarning] = useState<'empty' | 'duplicate' | null>(null);
  const [capabilityConfigModified, setCapabilityConfigModified] = useState(false);
  const [capabilityConfigLoading, setCapabilityConfigLoading] = useState(false);
  const [capabilityConfigSaving, setCapabilityConfigSaving] = useState(false);
  const [capabilitySyncStatus, setCapabilitySyncStatus] = useState<CapabilitySyncStatusLike | null>(null);
  const [capabilitySyncSupported, setCapabilitySyncSupported] = useState<boolean | null>(null);
  const [capabilitySyncing, setCapabilitySyncing] = useState(false);
  // P1.1: capabilityConfig が現在 DB に保存されているか（skipped 表示の「未保存」/「Agent 未反映」の区別に使う）
  const [savedConfigPresent, setSavedConfigPresent] = useState(false);
  // P1.1: フォーム検証エラー（保存前にインライン表示。API は呼ばない）
  const [capabilityFormError, setCapabilityFormError] = useState<CapabilityFormErrorCode | null>(null);

  // 全許可モード
  const [skipPermissions, setSkipPermissions] = useState(false);
  const [skipPermissionsLoading, setSkipPermissionsLoading] = useState(false);

  // #296: 自動更新（サーバー主導）
  const [autoUpdate, setAutoUpdate] = useState(true);
  const [autoUpdateLoading, setAutoUpdateLoading] = useState(false);
  const [autoUpdateInfo, setAutoUpdateInfo] = useState<{
    lastAutoUpdateAt?: string | null;
    lastAutoUpdateCommit?: string | null;
    lastAutoUpdateStatus?: string | null;
  }>({});

  // 削除確認モーダル
  const [deleteTarget, setDeleteTarget] = useState<Machine | null>(null);
  const [deleting, setDeleting] = useState(false);

  // プロジェクト設定サイクル（2026-12-05）: Agent Settings モーダルの「プロジェクト設定」セクション
  // （端末/Sandbox/要約。チャットヘッダーから移設。自動承認/Ask無効は対象外）
  const [projectSettings, setProjectSettings] = useState<MachineProjectSettings | null>(null);
  const [projectSettingsLoading, setProjectSettingsLoading] = useState(false);
  // 保存中のセルを `${projectId}:${field}` キーで管理（二重クリック防止・個別にグレーアウトするため）
  const [projectSettingSaving, setProjectSettingSaving] = useState<Set<string>>(new Set());
  // 共用調査モードサイクル（2026-12-05）: 許可コマンドルールの編集中プロジェクト（1件のみ同時編集可）
  const [sharedInvestigationEditingId, setSharedInvestigationEditingId] = useState<string | null>(null);
  const [sharedInvestigationDraft, setSharedInvestigationDraft] = useState('');
  const [sharedInvestigationSaving, setSharedInvestigationSaving] = useState(false);

  // チャットヘッダーの ⚙ から /machines?settings=<machineId> で遷移してきたとき、
  // 一覧ロード後に該当マシンの Agent Settings モーダルを自動で開く
  const [searchParams, setSearchParams] = useSearchParams();

  const loadMachines = async (isPolling = false) => {
    try {
      const result = await machines.list();
      // 名前順でソート（ポーリングごとに順番が変わるのを防止）
      result.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      setData(result);
      // Clear error on successful load
      if (error) setError('');
    } catch (err) {
      // Only show error on initial load, not during polling
      if (!isPolling) {
        setError(err instanceof Error ? err.message : 'Failed to load machines');
      }
      // During polling, silently ignore errors (will retry on next interval)
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMachines(false);

    // Poll for status updates every 5 seconds
    const interval = setInterval(() => {
      loadMachines(true);
    }, 5000);

    return () => clearInterval(interval);
  }, []);

  // P1.1: 設定モーダルを開いている間、Capability の同期状況だけを 5 秒ごとにポーリングする。
  // フォーム入力値（marketplaceName/marketplaceSource/pluginIds）には一切触れない
  // ——編集途中の内容をポーリング結果で上書きしてしまうため。id 文字列に依存させることで
  // （オブジェクト参照ではなく）、将来 settingsTarget を再生成する変更が入っても
  // 5 秒ごとの effect 再構築ループにならないようにする。
  const settingsMachineId = settingsTarget?.id ?? null;
  useEffect(() => {
    if (!settingsMachineId) return;
    let cancelled = false;

    const pollCapabilityStatus = async () => {
      try {
        const result = await machines.getCapabilityConfig(settingsMachineId);
        // モーダルを閉じた/別マシンに切り替えた後に届いた遅延応答は捨てる
        if (cancelled) return;
        setCapabilitySyncStatus(result.capabilitySyncStatus ?? null);
        setCapabilitySyncSupported(result.capabilitySyncSupported ?? null);
        setSavedConfigPresent(result.capabilityConfig != null);
      } catch {
        // ポーリング失敗は無視して次の間隔で再試行する（loadMachines(true) と同じ方針）
      }
    };

    // 初回取得は handleOpenSettings 側の Promise.all で既に行っているため、
    // ここでは即時実行せず +5 秒後から開始する（応答のレースを避ける）
    const timer = setInterval(() => { void pollCapabilityStatus(); }, 5000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [settingsMachineId]);

  // P1.1: Sync now の活性判定・設定モーダル内の他表示は、モーダルを開いた時点の
  // settingsTarget スナップショットではなく、5 秒ポーリングで更新され続ける data から見た
  // 最新の Machine 状態に追従させる（そうしないと開いたまま online/offline が切り替わっても反映されない）
  const liveSettingsMachine = data.find(m => m.id === settingsMachineId) ?? settingsTarget;

  /** 「+ Add Agent」クリック時: 名前入力なしで即座にトークン生成・表示 */
  const handleAddAgent = async () => {
    setCreating(true);

    try {
      const result = await machines.create();
      setNewMachine(result);
      setShowTokenModal(true);
      loadMachines();
      // 新規作成直後のインストールコマンドにも --repo を乗せるため取得する（失敗しても
      // インストールコマンド自体は repo 指定なしで引き続き表示できるので無視してよい）
      machines.getToken(result.id).then((r) => {
        setAgentRepoUrl(r.agentRepoUrl ?? null);
        setAgentRepoTokenConfigured(r.agentRepoTokenConfigured ?? false);
      }).catch(() => {});
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to create agent');
    } finally {
      setCreating(false);
    }
  };

  /** Agent 名クリック時: トークンを取得して設定モーダルを表示 */
  const handleOpenSettings = async (machine: Machine) => {
    setSettingsTarget(machine);
    // OS タブの既定値を実際のマシン OS から初期化（従来は常に 'linux' 固定で、Windows 機を開いても
    // 最初に Linux 用アンインストールコマンドが表示される誤操作の温床だった）
    setSettingsOs(resolveSettingsOs(normalizeManagementInfo(machine.managementInfo)?.os ?? null));
    setSettingsTokenLoading(true);
    setSettingsToken('');

    // ホスト名エイリアスの初期値を設定
    const hostname = machine.name.includes('/') ? machine.name.split('/')[0] : machine.name;
    setAliasHostname(hostname);
    // displayName が設定されていればエイリアス部分を抽出
    const currentAlias = machine.displayName
      ? machine.displayName.split('/')[0]
      : '';
    setAliasValue(currentAlias !== hostname ? currentAlias : '');

    setCapabilityConfigLoading(true);
    setProjectSettingsLoading(true);

    try {
      const [tokenResult, dirsResult, skipResult, autoUpdateResult, capabilityResult, projectSettingsResult] = await Promise.all([
        machines.getToken(machine.id),
        machines.getProjectsDirs(machine.id),
        fetch(apiUrl(`/machines/${machine.id}/skip-permissions`), { headers: { 'Authorization': `Bearer ${localStorage.getItem('token')}` } }).then(r => r.json()).catch(() => ({ skipPermissions: false })),
        fetch(apiUrl(`/machines/${machine.id}/auto-update`), { headers: { 'Authorization': `Bearer ${localStorage.getItem('token')}` } }).then(r => r.json()).catch(() => ({ autoUpdate: true })),
        machines.getCapabilityConfig(machine.id).catch(() => ({ capabilityConfig: null, capabilitySyncStatus: null, capabilitySyncSupported: null })),
        machines.getProjectSettings(machine.id).catch(() => null),
      ]);
      setSettingsToken(tokenResult.token);
      setAgentRepoUrl(tokenResult.agentRepoUrl ?? null);
      setAgentRepoTokenConfigured(tokenResult.agentRepoTokenConfigured ?? false);
      // DB 設定があればそれを使用、なければ Agent ローカル設定をプリセット
      setProjectsDirs(dirsResult.projectsDirs ?? dirsResult.localProjectsDirs ?? []);
      setSkipPermissions(skipResult.skipPermissions ?? false);
      setAutoUpdate(autoUpdateResult.autoUpdate ?? true);
      setAutoUpdateInfo({
        lastAutoUpdateAt: autoUpdateResult.lastAutoUpdateAt,
        lastAutoUpdateCommit: autoUpdateResult.lastAutoUpdateCommit,
        lastAutoUpdateStatus: autoUpdateResult.lastAutoUpdateStatus,
      });
      // サイクルP1: Capability 配布設定（純関数でフォーム状態へ変換）
      const capabilityFormState = capabilityConfigToFormState(capabilityResult.capabilityConfig ?? null);
      setMarketplaceName(capabilityFormState.marketplaceName);
      setMarketplaceSource(capabilityFormState.marketplaceSource);
      setPluginIds(capabilityFormState.pluginIds);
      setCapabilitySyncStatus(capabilityResult.capabilitySyncStatus ?? null);
      setCapabilitySyncSupported(capabilityResult.capabilitySyncSupported ?? null);
      setSavedConfigPresent((capabilityResult.capabilityConfig ?? null) != null);
      setProjectSettings(projectSettingsResult);
    } catch (err) {
      setSettingsToken('(Failed to load token)');
    } finally {
      setSettingsTokenLoading(false);
      setProjectsDirsLoading(false);
      setCapabilityConfigLoading(false);
      setProjectSettingsLoading(false);
    }
  };

  // プロジェクト設定サイクル（2026-12-05）: チャットヘッダーの ⚙ から /machines?settings=<machineId>
  // へ遷移してきたとき、一覧ロード後に該当マシンの Agent Settings モーダルを自動で開く。
  // settingsTarget が既にある（別マシンを手動で開いている最中）ときは上書きしない。
  useEffect(() => {
    const targetId = searchParams.get('settings');
    if (!targetId || settingsTarget || loading) return;
    const machine = data.find((m) => m.id === targetId);
    if (machine) {
      handleOpenSettings(machine);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, data, loading]);

  /** 設定モーダルを閉じる */
  const closeSettings = () => {
    setSettingsTarget(null);
    setSettingsToken('');
    setSettingsTokenCopied(false);
    setSettingsInstallCopied(false);
    setSettingsUninstallCopied(false);
    setSettingsFullUninstallCopied(false);
    setSettingsOs('linux');
    setMgmtCopiedIndex(null);
    setAliasHostname('');
    setAliasValue('');
    setProjectsDirs([]);
    setProjectsDirsLoading(false);
    setProjectsDirsSaving(false);
    setNewDirInput('');
    setProjectsDirsModified(false);
    // サイクルP1: Capability 配布基盤
    setMarketplaceName('');
    setMarketplaceSource('');
    setPluginIds([]);
    setNewPluginInput('');
    setNewPluginInputWarning(null);
    setCapabilityConfigModified(false);
    setCapabilityConfigLoading(false);
    setCapabilityConfigSaving(false);
    setCapabilitySyncStatus(null);
    setCapabilitySyncSupported(null);
    setCapabilitySyncing(false);
    setSavedConfigPresent(false);
    setCapabilityFormError(null);
    setProjectSettings(null);
    setProjectSettingsLoading(false);
    setProjectSettingSaving(new Set());
    // ⚙ 導線で開いたときに付いた ?settings= を消す（再読込やブラウザ戻るで勝手に開き直さないため）
    if (searchParams.has('settings')) {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('settings');
        return next;
      }, { replace: true });
    }
  };

  /**
   * プロジェクト設定サイクル（2026-12-05）: Agent Settings モーダル内の端末/Sandbox/要約トグル。
   * 楽観更新 → PUT → 失敗ならロールバック（ChatPage.tsx の handleToggleSandbox 等と同じ方針）。
   */
  const handleToggleProjectSetting = async (
    projectId: string,
    field: 'terminal' | 'sandbox' | 'summary' | 'sharedInvestigation',
    currentValue: boolean
  ) => {
    const savingKey = `${projectId}:${field}`;
    if (projectSettingSaving.has(savingKey)) return;

    const newValue = !currentValue;
    setProjectSettingSaving((prev) => new Set(prev).add(savingKey));
    setProjectSettings((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        projects: prev.projects.map((p) => {
          if (p.id !== projectId) return p;
          if (field === 'terminal') return { ...p, terminalMode: newValue };
          if (field === 'sandbox') return { ...p, sandboxEnabled: newValue };
          if (field === 'sharedInvestigation') return { ...p, sharedInvestigation: newValue };
          return { ...p, replySummaryEnabled: newValue };
        }),
      };
    });

    try {
      if (field === 'terminal') await projectsApi.setTerminalMode(projectId, newValue);
      else if (field === 'sandbox') await projectsApi.setSandboxEnabled(projectId, newValue);
      else if (field === 'sharedInvestigation') await projectsApi.setSharedInvestigation(projectId, newValue);
      else await projectsApi.setReplySummaryEnabled(projectId, newValue);
    } catch (err) {
      // 失敗時（Sandbox 非対応の 409 含む）はロールバック
      setProjectSettings((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          projects: prev.projects.map((p) => {
            if (p.id !== projectId) return p;
            if (field === 'terminal') return { ...p, terminalMode: currentValue };
            if (field === 'sandbox') return { ...p, sandboxEnabled: currentValue };
            if (field === 'sharedInvestigation') return { ...p, sharedInvestigation: currentValue };
            return { ...p, replySummaryEnabled: currentValue };
          }),
        };
      });
      console.error(`Failed to update project ${field}:`, err);
    } finally {
      setProjectSettingSaving((prev) => {
        const next = new Set(prev);
        next.delete(savingKey);
        return next;
      });
    }
  };

  /** プロジェクトモデル固定サイクル（2026-12-07）: 「モデル」セレクト。'' は固定なし（個人設定に従う） */
  const handleChangeAiModel = async (projectId: string, currentValue: string, newValue: string) => {
    if (newValue === currentValue) return;
    const savingKey = `${projectId}:model`;
    if (projectSettingSaving.has(savingKey)) return;
    const apply = (value: string) =>
      setProjectSettings((prev) => prev && {
        ...prev,
        projects: prev.projects.map((p) => (p.id === projectId ? { ...p, aiModel: value || null } : p)),
      });

    setProjectSettingSaving((prev) => new Set(prev).add(savingKey));
    apply(newValue);
    try {
      await projectsApi.setAiModel(projectId, newValue || null);
    } catch (err) {
      apply(currentValue);
      alert(err instanceof Error ? err.message : String(err));
    } finally {
      setProjectSettingSaving((prev) => {
        const next = new Set(prev);
        next.delete(savingKey);
        return next;
      });
    }
  };

  /**
   * プロジェクト AI 選択サイクル（2026-12-06）: Agent Settings モーダル「プロジェクト設定」の
   * 「AI」セレクト。`handleToggleProjectSetting` と同じ楽観更新 → PUT → 失敗時ロールバックの方針
   * だが、対象がブール値ではなく文字列のため別関数にする。
   */
  const handleChangeDefaultAi = async (projectId: string, currentValue: string, newValue: string) => {
    if (newValue === currentValue) return;
    // AI を変えるとモデル固定はサーバー側で外れる。失敗時に戻せるよう控えておく
    const previousModel = projectSettings?.projects.find((p) => p.id === projectId)?.aiModel ?? null;
    const savingKey = `${projectId}:ai`;
    if (projectSettingSaving.has(savingKey)) return;

    setProjectSettingSaving((prev) => new Set(prev).add(savingKey));
    setProjectSettings((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        projects: prev.projects.map((p) => (p.id === projectId ? { ...p, defaultAi: newValue, aiModel: null } : p)),
      };
    });

    try {
      await projectsApi.setDefaultAi(projectId, newValue);
    } catch (err) {
      setProjectSettings((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          projects: prev.projects.map((p) => (p.id === projectId ? { ...p, defaultAi: currentValue, aiModel: previousModel } : p)),
        };
      });
      console.error('Failed to update project defaultAi:', err);
    } finally {
      setProjectSettingSaving((prev) => {
        const next = new Set(prev);
        next.delete(savingKey);
        return next;
      });
    }
  };

  /**
   * 共用調査モードサイクル（2026-12-05）: 許可コマンドルール（textarea）の編集開始・保存・キャンセル。
   * トグルとは別枠（複数行テキストのため `handleToggleProjectSetting` の楽観更新方式ではなく、
   * 明示的な「編集 → 保存」の2段階にする）。
   */
  const handleStartEditSharedInvestigationTools = (projectId: string, currentTools: string) => {
    setSharedInvestigationEditingId(projectId);
    setSharedInvestigationDraft(currentTools);
  };

  const handleCancelEditSharedInvestigationTools = () => {
    setSharedInvestigationEditingId(null);
    setSharedInvestigationDraft('');
  };

  const handleSaveSharedInvestigationTools = async (projectId: string) => {
    if (sharedInvestigationSaving) return;
    setSharedInvestigationSaving(true);
    try {
      const result = await projectsApi.setSharedInvestigationTools(projectId, sharedInvestigationDraft);
      setProjectSettings((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          projects: prev.projects.map((p) =>
            p.id === projectId ? { ...p, sharedInvestigationTools: result.sharedInvestigationTools } : p
          ),
        };
      });
      setSharedInvestigationEditingId(null);
      setSharedInvestigationDraft('');
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to update allowed commands');
    } finally {
      setSharedInvestigationSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;

    setDeleting(true);
    try {
      await machines.delete(deleteTarget.id);
      setDeleteTarget(null);
      loadMachines();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to delete machine');
    } finally {
      setDeleting(false);
    }
  };

  /** ホスト名エイリアスを保存 */
  const handleSaveAlias = async () => {
    if (!aliasHostname) return;
    setAliasSaving(true);
    try {
      await machines.setHostnameAlias(aliasHostname, aliasValue);
      // 一覧を再読み込みして displayName を反映
      await loadMachines();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to save alias');
    } finally {
      setAliasSaving(false);
    }
  };

  // クリップボードにコピーする汎用関数
  const copyToClipboard = async (text: string, onSuccess: () => void) => {
    try {
      await navigator.clipboard.writeText(text);
      onSuccess();
    } catch {
      const textArea = document.createElement('textarea');
      textArea.value = text;
      document.body.appendChild(textArea);
      textArea.select();
      document.execCommand('copy');
      document.body.removeChild(textArea);
      onSuccess();
    }
  };

  const copyToken = () => {
    if (!newMachine) return;
    copyToClipboard(newMachine.token, () => {
      setTokenCopied(true);
      setTimeout(() => setTokenCopied(false), 2000);
    });
  };

  // ワンライナーインストールコマンドを生成（OS 別。実体は install-command-rules.ts の純関数。
  // agentRepoUrl が null（DEVRELAY_AGENT_REPO_URL 未設定）のときは従来の文字列と完全に同じになる）
  const getInstallCommand = (token: string, os: 'linux' | 'macos' | 'windows' = 'linux') =>
    buildInstallCommand({ os, token, repoUrl: agentRepoUrl });

  /** アンインストールコマンドを生成（OS 別、実体は uninstall-command-rules.ts の純関数） */
  const getUninstallCommand = (os: 'linux' | 'macos' | 'windows' = 'linux') => buildUninstallCommand(os);

  const copyInstallCommand = () => {
    if (!newMachine) return;
    copyToClipboard(getInstallCommand(newMachine.token, installOs), () => {
      setInstallCopied(true);
      setTimeout(() => setInstallCopied(false), 2000);
    });
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-[var(--text-muted)]">{t('common.loading')}</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-[var(--bg-danger)] border border-[var(--border-danger)] text-[var(--text-danger)] px-4 py-3 rounded">
        {error}
      </div>
    );
  }

  /** OS タブ切り替えボタンの共通コンポーネント */
  const OsTabButtons = ({
    currentOs,
    onSwitch,
  }: {
    currentOs: 'linux' | 'macos' | 'windows';
    onSwitch: (os: 'linux' | 'macos' | 'windows') => void;
  }) => (
    <div className="flex">
      <button
        onClick={() => onSwitch('linux')}
        className={`px-3 py-1 text-xs rounded-l transition-colors ${
          currentOs === 'linux'
            ? 'bg-[var(--accent-blue)] text-white'
            : 'bg-[var(--bg-tertiary)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]'
        }`}
      >
        Linux
      </button>
      <button
        onClick={() => onSwitch('macos')}
        className={`px-3 py-1 text-xs transition-colors ${
          currentOs === 'macos'
            ? 'bg-[var(--accent-blue)] text-white'
            : 'bg-[var(--bg-tertiary)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]'
        }`}
      >
        macOS
      </button>
      <button
        onClick={() => onSwitch('windows')}
        className={`px-3 py-1 text-xs rounded-r transition-colors ${
          currentOs === 'windows'
            ? 'bg-[var(--accent-blue)] text-white'
            : 'bg-[var(--bg-tertiary)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]'
        }`}
      >
        Windows
      </button>
    </div>
  );

  /** コマンド表示 + コピーボタンの共通コンポーネント */
  const CommandBlock = ({
    command,
    copied,
    onCopy,
  }: {
    command: string;
    copied: boolean;
    onCopy: () => void;
  }) => (
    <div className="flex items-start space-x-2">
      <code className="flex-1 bg-[var(--bg-base)] text-[var(--text-link)] px-4 py-2 rounded-lg text-xs break-all leading-relaxed">
        {command}
      </code>
      <button
        onClick={onCopy}
        className="bg-[var(--bg-tertiary)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] px-3 py-2 rounded-lg transition-colors shrink-0"
      >
        {copied ? 'Copied!' : 'Copy'}
      </button>
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <h1 className="text-2xl font-bold text-[var(--text-primary)]">{t('machines.title')}</h1>
        <button
          onClick={handleAddAgent}
          disabled={creating}
          className="bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] disabled:bg-[var(--bg-tertiary)] disabled:cursor-not-allowed text-white px-4 py-2 rounded-lg font-medium transition-colors w-full sm:w-auto"
        >
          {creating ? 'Creating...' : '+ Add Agent'}
        </button>
      </div>

      {data.length === 0 ? (
        <div className="bg-[var(--bg-secondary)] rounded-lg p-6 text-center">
          <p className="text-[var(--text-muted)]">No agents registered yet.</p>
          <p className="text-[var(--text-faint)] text-sm mt-2">
            Click "Add Agent" to generate a token, then run{' '}
            <code className="bg-[var(--bg-tertiary)] px-2 py-1 rounded">devrelay setup</code> on your machine.
          </p>
        </div>
      ) : (
        <>
          {/* デスクトップ: テーブル形式 */}
          <div className="hidden md:block bg-[var(--bg-secondary)] rounded-lg overflow-hidden">
            <table className="min-w-full divide-y divide-[var(--border-color)]">
              <thead className="bg-[var(--bg-tertiary)]/50">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider">
                    Name
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider">
                    Status
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider">
                    Projects
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider">
                    Version
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider">
                    Last Seen
                  </th>
                  <th className="px-6 py-3 w-10"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-color)]">
                {data.map((machine) => (
                  <tr key={machine.id} className="group hover:bg-[var(--bg-hover)]/30 transition-colors">
                    <td className="px-6 py-4 whitespace-nowrap">
                      {/* Agent 名クリックで設定モーダルを開く（displayName があればそちらを表示） */}
                      <button
                        onClick={() => handleOpenSettings(machine)}
                        className="text-[var(--text-primary)] font-medium hover:text-[var(--text-link)] transition-colors cursor-pointer"
                        title="Open agent settings"
                      >
                        {machine.displayName ?? machine.name}
                      </button>
                      {/* displayName が設定されている場合、元の名前を小さく表示 */}
                      {machine.displayName && (
                        <div className="text-[var(--text-faint)] text-xs">{machine.name}</div>
                      )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2 py-1 rounded text-xs font-medium ${
                          machine.status === 'online'
                            ? 'bg-green-500/20 text-[var(--text-success)]'
                            : 'bg-gray-500/20 text-[var(--text-muted)]'
                        }`}
                      >
                        {/* ステータスインジケーター（丸ドット） */}
                        <span
                          className={`w-1.5 h-1.5 rounded-full mr-1.5 ${
                            machine.status === 'online' ? 'bg-green-400' : 'bg-gray-400'
                          }`}
                        />
                        {machine.status}
                      </span>
                    </td>
                    <td className="px-6 py-4">
                      {/* プロジェクト一覧をカンマ区切りで表示（最大5件、超過分は +N more） */}
                      <span className="text-[var(--text-secondary)] text-sm">
                        {machine.projects.slice(0, 5).map((p) => p.name).join(', ')}
                        {machine.projects.length > 5 && (
                          <span className="text-[var(--text-faint)]"> +{machine.projects.length - 5} more</span>
                        )}
                        {machine.projects.length === 0 && (
                          <span className="text-[var(--text-faint)]">-</span>
                        )}
                      </span>
                    </td>
                    {/* #299: バージョン更新状態。最新=緑でリモート日時 / 古い=グレーで自分の日時 */}
                    <td className="px-6 py-4 whitespace-nowrap text-sm">
                      {machine.upToDate === true ? (
                        <span
                          className="text-[var(--text-success)]"
                          title={`最新\nローカル: ${machine.localCommit?.slice(0, 7)}\nリモート: ${machine.remoteCommit?.slice(0, 7)}`}
                        >
                          {formatDateTimeSafe(machine.remoteCommitDate)}
                        </span>
                      ) : machine.upToDate === false ? (
                        <span
                          className="text-[var(--text-muted)]"
                          title={`更新あり\nローカル: ${machine.localCommit?.slice(0, 7)} (${formatDateTimeSafe(machine.localCommitDate)})\nリモート: ${machine.remoteCommit?.slice(0, 7)} (${formatDateTimeSafe(machine.remoteCommitDate)})`}
                        >
                          {formatDateTimeSafe(machine.localCommitDate)}
                        </span>
                      ) : (
                        <span className="text-[var(--text-faint)]">—</span>
                      )}
                      {/* #302: 実行中コードの鮮度バッジ。stale=再ビルド漏れ（赤） / mtime無し=旧Agent判定不能（グレー） */}
                      {machine.runningCodeStale === true ? (
                        <span
                          className="ml-2 text-xs text-[var(--text-danger)]"
                          title={`⚠ 再ビルド漏れの可能性\n実行中コード: ${formatDateTimeSafe(machine.runningCodeMtime)}\nローカルコミット日時: ${formatDateTimeSafe(machine.localCommitDate)}`}
                        >
                          ⚠ 再ビルド漏れ
                        </span>
                      ) : machine.versionCheckedAt && !machine.runningCodeMtime ? (
                        <span
                          className="ml-2 text-xs text-[var(--text-faint)]"
                          title="この Agent はビルド鮮度（実行中コードの mtime）を報告していません。#256 以前の旧ビルドの可能性があります。Agent の再ビルド・再起動を推奨します。"
                        >
                          ⓘ ビルド状態不明（旧Agent）
                        </span>
                      ) : null}
                      {/* Claude ログイン切れ検知バッジ（Phase1）。ok=false のときのみ赤で表示、判定不能時は非表示 */}
                      {machine.claudeAuthOk === false ? (
                        <span
                          className="ml-2 text-xs text-[var(--text-danger)]"
                          title={`🔒 Claude のログインが切れています${machine.claudeAuthAccount ? `\nアカウント: ${machine.claudeAuthAccount}` : ''}\n確認時刻: ${formatDateTimeSafe(machine.claudeAuthCheckedAt)}`}
                        >
                          🔒 Claude ログイン切れ
                        </span>
                      ) : null}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-[var(--text-muted)] text-sm">
                      {formatDateTimeSafe(machine.lastSeenAt)}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="flex items-center space-x-2">
                        {/* 再起動ボタン（online 時のみ、ホバーで表示） */}
                        {machine.status === 'online' && (
                          <button
                            onClick={async () => {
                              if (!confirm(`${machine.displayName || machine.name} を再起動しますか？`)) return;
                              try {
                                await machines.restart(machine.id);
                              } catch (err) {
                                alert(err instanceof Error ? err.message : 'Failed to restart agent');
                              }
                            }}
                            className="text-[var(--text-faint)] hover:text-amber-400 opacity-0 group-hover:opacity-100 transition-opacity"
                            title="Restart agent"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                            </svg>
                          </button>
                        )}
                        {/* 削除ボタン（ホバー時に表示） */}
                        <button
                          onClick={() => setDeleteTarget(machine)}
                          className="text-[var(--text-faint)] hover:text-[var(--text-danger)] opacity-0 group-hover:opacity-100 transition-opacity"
                          title="Delete agent"
                        >
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                          </svg>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* モバイル: カード形式 */}
          <div className="md:hidden space-y-4">
            {data.map((machine) => (
              <div key={machine.id} className="bg-[var(--bg-secondary)] rounded-lg p-4 relative group">
                <div className="absolute top-3 right-3 flex items-center space-x-2">
                  {machine.status === 'online' && (
                    <button
                      onClick={async () => {
                        if (!confirm(`${machine.displayName || machine.name} を再起動しますか？`)) return;
                        try { await machines.restart(machine.id); } catch (err) { alert(err instanceof Error ? err.message : 'Failed'); }
                      }}
                      className="text-[var(--text-faint)] hover:text-amber-400 opacity-0 group-hover:opacity-100 transition-opacity"
                      title="Restart agent"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                      </svg>
                    </button>
                  )}
                  <button
                    onClick={() => setDeleteTarget(machine)}
                    className="text-[var(--text-faint)] hover:text-[var(--text-danger)] opacity-0 group-hover:opacity-100 transition-opacity"
                    title="Delete agent"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                </button>
                </div>
                <div className="flex items-center justify-between mb-2">
                  {/* モバイルでも Agent 名クリックで設定モーダルを開く（displayName 対応） */}
                  <div>
                    <button
                      onClick={() => handleOpenSettings(machine)}
                      className="text-[var(--text-primary)] font-medium hover:text-[var(--text-link)] transition-colors cursor-pointer"
                      title="Open agent settings"
                    >
                      {machine.displayName ?? machine.name}
                    </button>
                    {machine.displayName && (
                      <div className="text-[var(--text-faint)] text-xs">{machine.name}</div>
                    )}
                  </div>
                  <span
                    className={`px-2 py-1 rounded text-xs font-medium ${
                      machine.status === 'online'
                        ? 'bg-green-500/20 text-[var(--text-success)]'
                        : 'bg-gray-500/20 text-[var(--text-muted)]'
                    }`}
                  >
                    {machine.status}
                  </span>
                </div>
                {/* プロジェクト一覧 */}
                <div className="text-[var(--text-muted)] text-sm">
                  {machine.projects.slice(0, 5).map((p) => p.name).join(', ')}
                  {machine.projects.length > 5 && (
                    <span className="text-[var(--text-faint)]"> +{machine.projects.length - 5} more</span>
                  )}
                  {machine.projects.length === 0 && '-'}
                </div>
                {machine.lastSeenAt && (
                  <div className="text-[var(--text-faint)] text-xs mt-2">
                    Last seen: {formatDateTimeSafe(machine.lastSeenAt)}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      {/* トークン表示モーダル（Agent 作成直後） */}
      {showTokenModal && newMachine && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-[var(--bg-secondary)] rounded-lg p-6 w-full max-w-2xl mx-4">
            <h2 className="text-xl font-bold text-[var(--text-primary)] mb-4">Agent Created!</h2>
            <div className="bg-blue-500/20 border border-blue-500 text-[var(--text-link)] px-4 py-3 rounded mb-4">
              Run the install command below on your machine. The agent name will be set automatically from hostname.
            </div>
            <div className="mb-4">
              <label className="block text-[var(--text-muted)] text-sm mb-2">Token</label>
              <div className="flex items-center space-x-2">
                <code className="flex-1 bg-[var(--bg-base)] text-[var(--text-success)] px-4 py-2 rounded-lg text-sm break-all">
                  {newMachine.token}
                </code>
                <button
                  onClick={copyToken}
                  className="bg-[var(--bg-tertiary)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] px-3 py-2 rounded-lg transition-colors shrink-0"
                >
                  {tokenCopied ? 'Copied!' : 'Copy'}
                </button>
              </div>
            </div>
            <div className="mb-4">
              <div className="flex items-center space-x-2 mb-2">
                <label className="block text-[var(--text-muted)] text-sm">Quick Install</label>
                <OsTabButtons currentOs={installOs} onSwitch={setInstallOs} />
              </div>
              <CommandBlock
                command={getInstallCommand(newMachine.token, installOs)}
                copied={installCopied}
                onCopy={copyInstallCommand}
              />
              <div className="text-[var(--text-faint)] text-xs mt-2">
                {installOs === 'windows'
                  ? 'Run in PowerShell. Requires: Node.js 20+, git. Proxy: set $env:DEVRELAY_PROXY'
                  : installOs === 'macos'
                    ? 'Requires: Node.js 20+, git, Xcode CLT. Proxy support: add --proxy URL'
                    : 'Requires: Node.js 20+, git. Proxy support: add --proxy URL'}
              </div>
              {resolvePatHint({ repoUrl: agentRepoUrl, tokenConfigured: agentRepoTokenConfigured }) === 'server' && (
                <div className="text-[var(--text-faint)] text-xs mt-1">
                  Private リポジトリ用の PAT はサーバー側で設定済みです。手入力は不要です（インストール時に自動取得されます）。
                  {' '}詳細: doc/company-repo-sync.md
                </div>
              )}
              {resolvePatHint({ repoUrl: agentRepoUrl, tokenConfigured: agentRepoTokenConfigured }) === 'manual' && (
                <div className="text-[var(--text-faint)] text-xs mt-1">
                  {installOs === 'windows'
                    ? 'Private リポジトリ用の PAT が必要な場合、実行前に $env:DEVRELAY_REPO_TOKEN="<PAT>" を設定してください（サーバーには保存されません）。'
                    : 'Private リポジトリ用の PAT が必要な場合、実行前に export DEVRELAY_REPO_TOKEN=<PAT> を設定してください（サーバーには保存されません）。'}
                  {' '}詳細: doc/company-repo-sync.md
                </div>
              )}
            </div>
            <div className="flex justify-end">
              <button
                onClick={() => {
                  setShowTokenModal(false);
                  setNewMachine(null);
                  setTokenCopied(false);
                  setInstallCopied(false);
                  setInstallOs('linux');
                }}
                className="bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] text-white px-4 py-2 rounded-lg font-medium transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Agent 設定モーダル（既存 Agent の詳細表示） */}
      {settingsTarget && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-[var(--bg-secondary)] rounded-lg p-6 w-full max-w-2xl mx-4 max-h-[90vh] overflow-y-auto">
            <h2 className="text-xl font-bold text-[var(--text-primary)] mb-4">
              Agent Settings: {settingsTarget.displayName ?? settingsTarget.name}
            </h2>
            {settingsTarget.displayName && (
              <p className="text-[var(--text-faint)] text-xs -mt-3 mb-4">({settingsTarget.name})</p>
            )}

            {/* ホスト名エイリアス編集 */}
            <div className="mb-4">
              <label className="block text-[var(--text-muted)] text-sm mb-2">
                Hostname Alias
                <span className="text-[var(--text-faint)] ml-2 text-xs">
                  (applies to all agents with same hostname)
                </span>
              </label>
              <div className="flex items-center space-x-2">
                <input
                  type="text"
                  value={aliasValue}
                  onChange={(e) => setAliasValue(e.target.value)}
                  placeholder={aliasHostname}
                  className="flex-1 bg-[var(--bg-base)] text-[var(--text-primary)] px-4 py-2 rounded-lg text-sm border border-[var(--border-color)] focus:border-[var(--accent-blue)] focus:outline-none"
                />
                <button
                  onClick={handleSaveAlias}
                  disabled={aliasSaving}
                  className="bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] disabled:bg-[var(--bg-tertiary)] disabled:cursor-not-allowed text-white px-3 py-2 rounded-lg transition-colors shrink-0 text-sm"
                >
                  {aliasSaving ? 'Saving...' : 'Save'}
                </button>
              </div>
              <div className="text-[var(--text-faint)] text-xs mt-1">
                {aliasValue
                  ? `Display: ${aliasValue}/${settingsTarget.name.includes('/') ? settingsTarget.name.split('/').slice(1).join('/') : ''}`
                  : 'Leave empty to use original hostname'}
              </div>
            </div>

            {/* 全許可モード */}
            <div className="mb-4">
              <label className="flex items-center gap-3 cursor-pointer">
                <div className="relative">
                  <input
                    type="checkbox"
                    checked={skipPermissions}
                    onChange={async (e) => {
                      const newValue = e.target.checked;
                      setSkipPermissionsLoading(true);
                      try {
                        await fetch(apiUrl(`/machines/${settingsTarget!.id}/skip-permissions`), {
                          method: 'PUT',
                          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${localStorage.getItem('token')}` },
                          body: JSON.stringify({ skipPermissions: newValue }),
                        });
                        setSkipPermissions(newValue);
                      } catch (err) {
                        console.error('Failed to update skip-permissions:', err);
                      } finally {
                        setSkipPermissionsLoading(false);
                      }
                    }}
                    disabled={skipPermissionsLoading}
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-slate-300 dark:bg-slate-600 peer-focus:outline-none rounded-full peer peer-checked:bg-amber-500 transition-colors"></div>
                  <div className="absolute left-[2px] top-[2px] bg-white w-5 h-5 rounded-full transition-transform peer-checked:translate-x-5"></div>
                </div>
                <div>
                  <span className="text-sm font-medium text-[var(--text-primary)]">⚡ Skip Permissions</span>
                  <span className="block text-xs text-[var(--text-muted)]">
                    Exec モードで全ツールを自動許可（--dangerously-skip-permissions 相当）
                  </span>
                </div>
              </label>
            </div>

            {/* #296: 自動更新 */}
            <div className="mb-4">
              <label className="flex items-center gap-3 cursor-pointer">
                <div className="relative">
                  <input
                    type="checkbox"
                    checked={autoUpdate}
                    onChange={async (e) => {
                      const newValue = e.target.checked;
                      setAutoUpdateLoading(true);
                      try {
                        await fetch(apiUrl(`/machines/${settingsTarget!.id}/auto-update`), {
                          method: 'PUT',
                          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${localStorage.getItem('token')}` },
                          body: JSON.stringify({ autoUpdate: newValue }),
                        });
                        setAutoUpdate(newValue);
                        // 再有効化時はサーバー側で失敗ステータスがクリアされる
                        if (newValue) setAutoUpdateInfo(prev => ({ ...prev, lastAutoUpdateStatus: null }));
                      } catch (err) {
                        console.error('Failed to update auto-update:', err);
                      } finally {
                        setAutoUpdateLoading(false);
                      }
                    }}
                    disabled={autoUpdateLoading}
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-slate-300 dark:bg-slate-600 peer-focus:outline-none rounded-full peer peer-checked:bg-emerald-500 transition-colors"></div>
                  <div className="absolute left-[2px] top-[2px] bg-white w-5 h-5 rounded-full transition-transform peer-checked:translate-x-5"></div>
                </div>
                <div>
                  <span className="text-sm font-medium text-[var(--text-primary)]">🔄 Auto Update</span>
                  <span className="block text-xs text-[var(--text-muted)]">
                    アイドル時に自動で最新版へ更新（新しいコミットは 2 時間経過後に配布）
                  </span>
                  {autoUpdateInfo.lastAutoUpdateAt && (
                    <span className="block text-xs text-[var(--text-faint)] mt-1">
                      最終自動更新: {formatDateTimeSafe(autoUpdateInfo.lastAutoUpdateAt)}
                      {autoUpdateInfo.lastAutoUpdateCommit && ` / ${autoUpdateInfo.lastAutoUpdateCommit.slice(0, 7)}`}
                      {autoUpdateInfo.lastAutoUpdateStatus && ` / ${autoUpdateInfo.lastAutoUpdateStatus}`}
                    </span>
                  )}
                  {autoUpdateInfo.lastAutoUpdateStatus?.startsWith('failed') && (
                    <span className="block text-xs text-[var(--text-danger)] mt-1">
                      ⚠️ 更新が反映されなかったため自動停止しました。`u` で手動更新するかビルドを確認してください
                    </span>
                  )}
                </div>
              </label>
            </div>

            {/*
              プロジェクト設定サイクル（2026-12-05）: 端末/Sandbox/要約（いずれも Project 単位）を
              チャットヘッダーの常時表示トグルからこのモーダルへ移設。自動承認/Ask無効（Machine 単位）
              は対象外、上の2セクションのまま変更していない。
            */}
            <div className="mb-4">
              <label className="block text-[var(--text-muted)] text-sm mb-1">
                {t('agentSettings.projectSection')}
              </label>
              <p className="text-[var(--text-faint)] text-xs mb-2">{t('agentSettings.projectSectionHint')}</p>
              {projectSettingsLoading && (
                <div className="text-[var(--text-faint)] text-xs py-2">Loading...</div>
              )}
              {!projectSettingsLoading && projectSettings && (
                projectSettings.projects.length === 0 ? (
                  <div className="text-[var(--text-faint)] text-xs py-2">{t('agentSettings.noProjects')}</div>
                ) : (
                  <div className="max-h-64 overflow-y-auto border border-[var(--border-color)] rounded-lg">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-[var(--bg-base)]">
                        <tr className="text-left text-[var(--text-faint)] text-xs">
                          <th className="px-3 py-2 font-normal">{t('agentSettings.projectColumn')}</th>
                          <th className="px-3 py-2 font-normal text-center">{t('agentSettings.aiColumn')}</th>
                          {projectSettings.projectModelEnabled && (
                            <th className="px-3 py-2 font-normal text-center">{t('agentSettings.modelColumn')}</th>
                          )}
                          <th className="px-3 py-2 font-normal text-center">{t('chat.terminal')}</th>
                          <th className="px-3 py-2 font-normal text-center">{t('chat.sandbox')}</th>
                          <th className="px-3 py-2 font-normal text-center">{t('chat.replySummary')}</th>
                          <th className="px-3 py-2 font-normal text-center">{t('chat.sharedInvestigation')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {buildProjectSettingRows({ ...projectSettings, knownAiTools: KNOWN_AI_TOOLS, modelCatalog: AI_MODEL_CATALOG }).map((row) => {
                          /**
                           * トグル1セル分のレンダリング。Tailwind はビルド時に静的スキャンでクラス名を
                           * 抽出するため、`peer-checked:bg-...` を実行時の変数補間で組み立てると（例:
                           * `peer-checked:${color}`）本番ビルドに含まれず無色になる。色クラスは必ず
                           * 呼び出し側でリテラル文字列として渡す（ChatPage.tsx の既存トグルと同じ方針）。
                           */
                          const renderToggleLabel = <TitleKey extends TranslationKey>(
                            field: 'terminal' | 'sandbox' | 'summary' | 'sharedInvestigation',
                            cell: ProjectSettingToggleCell<TitleKey>,
                            trackClassName: string
                          ) => {
                            const savingKey = `${row.projectId}:${field}`;
                            const saving = projectSettingSaving.has(savingKey);
                            return (
                              <label
                                className={`inline-flex ${cell.clickable && !saving ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'}`}
                                title={t(cell.titleKey)}
                              >
                                <div className="relative">
                                  <input
                                    type="checkbox"
                                    checked={cell.enabled}
                                    disabled={!cell.clickable || saving}
                                    onChange={() => handleToggleProjectSetting(row.projectId, field, cell.enabled)}
                                    className="sr-only peer"
                                  />
                                  <div className={trackClassName}></div>
                                  <div className="absolute left-[2px] top-[2px] bg-white w-4 h-4 rounded-full transition-transform peer-checked:translate-x-4"></div>
                                </div>
                              </label>
                            );
                          };

                          const renderCell = <TitleKey extends TranslationKey>(
                            field: 'terminal' | 'sandbox' | 'summary' | 'sharedInvestigation',
                            cell: ProjectSettingToggleCell<TitleKey>,
                            trackClassName: string
                          ) => (
                            <td key={field} className="px-3 py-2 text-center">
                              {renderToggleLabel(field, cell, trackClassName)}
                            </td>
                          );

                          const isEditingTools = sharedInvestigationEditingId === row.projectId;

                          return (
                            <Fragment key={row.projectId}>
                              <tr className="border-t border-[var(--border-color)]">
                                <td className="px-3 py-2 text-[var(--text-primary)] truncate max-w-[12rem]" title={row.label}>
                                  {row.label}
                                </td>
                                <td className="px-3 py-2 text-center">
                                  <select
                                    value={row.ai.value}
                                    disabled={projectSettingSaving.has(`${row.projectId}:ai`)}
                                    onChange={(e) => handleChangeDefaultAi(row.projectId, row.ai.value, e.target.value)}
                                    title={t(row.ai.titleKey)}
                                    className="bg-[var(--bg-primary)] text-[var(--text-primary)] text-xs rounded border border-[var(--border-color)] px-1.5 py-0.5 disabled:opacity-50"
                                  >
                                    {row.ai.options.map((tool) => (
                                      <option key={tool} value={tool}>{AI_TOOL_NAMES[tool] || tool}</option>
                                    ))}
                                  </select>
                                </td>
                                {projectSettings.projectModelEnabled && (
                                  <td className="px-3 py-2 text-center">
                                    {row.model.options.length === 0 ? (
                                      <span className="text-[var(--text-muted)]">-</span>
                                    ) : (
                                      <select
                                        value={row.model.value}
                                        disabled={projectSettingSaving.has(`${row.projectId}:model`)}
                                        onChange={(e) => handleChangeAiModel(row.projectId, row.model.value, e.target.value)}
                                        className="max-w-[12rem] bg-[var(--bg-primary)] text-[var(--text-primary)] text-xs rounded border border-[var(--border-color)] px-1.5 py-0.5 disabled:opacity-50"
                                      >
                                        <option value="">{t('agentSettings.modelDefault')}</option>
                                        {row.model.options.map((o) => (
                                          <option key={o.id} value={o.id}>{o.name}</option>
                                        ))}
                                      </select>
                                    )}
                                  </td>
                                )}
                                {renderCell('terminal', row.terminal, 'w-9 h-5 bg-slate-300 dark:bg-slate-600 peer-focus:outline-none rounded-full peer peer-checked:bg-violet-500 transition-colors')}
                                {renderCell('sandbox', row.sandbox, 'w-9 h-5 bg-slate-300 dark:bg-slate-600 peer-focus:outline-none rounded-full peer peer-checked:bg-emerald-500 transition-colors')}
                                {renderCell('summary', row.summary, 'w-9 h-5 bg-slate-300 dark:bg-slate-600 peer-focus:outline-none rounded-full peer peer-checked:bg-blue-500 transition-colors')}
                                <td className="px-3 py-2 text-center">
                                  <div className="flex items-center justify-center gap-1.5">
                                    {renderToggleLabel('sharedInvestigation', row.sharedInvestigation, 'w-9 h-5 bg-slate-300 dark:bg-slate-600 peer-focus:outline-none rounded-full peer peer-checked:bg-amber-500 transition-colors')}
                                    <button
                                      type="button"
                                      onClick={() =>
                                        isEditingTools
                                          ? handleCancelEditSharedInvestigationTools()
                                          : handleStartEditSharedInvestigationTools(row.projectId, row.sharedInvestigationTools)
                                      }
                                      className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-tertiary)] hover:bg-[var(--bg-hover)] text-[var(--text-faint)] transition-colors whitespace-nowrap"
                                      title={t('agentSettings.sharedInvestigationToolsEdit')}
                                    >
                                      {t('agentSettings.sharedInvestigationToolsEdit')}
                                    </button>
                                  </div>
                                </td>
                              </tr>
                              {isEditingTools && (
                                <tr className="border-t border-[var(--border-color)] bg-[var(--bg-tertiary)]/30">
                                  <td colSpan={projectSettings.projectModelEnabled ? 7 : 6} className="px-3 py-2">
                                    <label className="block text-[10px] text-[var(--text-faint)] mb-1">
                                      {t('agentSettings.sharedInvestigationToolsLabel')}
                                    </label>
                                    <textarea
                                      value={sharedInvestigationDraft}
                                      onChange={(e) => setSharedInvestigationDraft(e.target.value)}
                                      rows={3}
                                      placeholder="Bash(node .tools/dbq/q.js *)"
                                      className="w-full px-2 py-1 rounded bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--text-primary)] text-xs font-mono placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--accent-blue)]"
                                      autoFocus
                                    />
                                    <p className="text-[10px] text-[var(--text-danger)] mt-1">
                                      {t('agentSettings.sharedInvestigationToolsWarning')}
                                    </p>
                                    <div className="flex items-center gap-2 mt-1.5">
                                      <button
                                        type="button"
                                        onClick={() => handleSaveSharedInvestigationTools(row.projectId)}
                                        disabled={sharedInvestigationSaving}
                                        className="text-xs px-2 py-1 rounded bg-[var(--accent-blue)] text-white hover:opacity-90 transition-opacity disabled:opacity-50"
                                      >
                                        {t('agentSettings.sharedInvestigationToolsSave')}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={handleCancelEditSharedInvestigationTools}
                                        disabled={sharedInvestigationSaving}
                                        className="text-xs px-2 py-1 rounded bg-[var(--bg-tertiary)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] transition-colors disabled:opacity-50"
                                      >
                                        {t('agentSettings.sharedInvestigationToolsCancel')}
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )
              )}
            </div>

            {/* サイクルP1〜P3-B: Capability 配布基盤（provider × kind の追加能力配布） */}
            <div className="mb-4">
              <label className="block text-[var(--text-muted)] text-sm mb-2">
                Capabilities
              </label>
              <div className="text-[var(--text-faint)] text-xs mb-2">
                配布先: Claude Code は plugin、Devin / Codex 等は Agent Skills 標準（<code>~/.agents/skills</code>）
              </div>
              <div className="bg-[var(--bg-base)] rounded-lg p-3 border border-[var(--border-color)]">
                <div className="text-sm font-medium text-[var(--text-primary)] mb-2">配布するプラグイン</div>
                {capabilityConfigLoading ? (
                  <div className="text-[var(--text-faint)] text-sm">Loading...</div>
                ) : (
                  <>
                    <div className="flex flex-col sm:flex-row gap-2 mb-2">
                      <input
                        type="text"
                        value={marketplaceName}
                        onChange={(e) => { setMarketplaceName(e.target.value); setCapabilityConfigModified(true); setCapabilityFormError(null); }}
                        placeholder="Marketplace name (例: devrelay)"
                        className="flex-1 bg-[var(--bg-primary)] text-[var(--text-primary)] px-3 py-2 rounded-lg text-sm border border-[var(--border-color)] focus:border-[var(--accent-blue)] focus:outline-none"
                      />
                      <input
                        type="text"
                        value={marketplaceSource}
                        onChange={(e) => { setMarketplaceSource(e.target.value); setCapabilityConfigModified(true); setCapabilityFormError(null); }}
                        placeholder="Marketplace source (例: murata1215/devrelay-plugins)"
                        className="flex-1 bg-[var(--bg-primary)] text-[var(--text-primary)] px-3 py-2 rounded-lg text-sm border border-[var(--border-color)] focus:border-[var(--accent-blue)] focus:outline-none"
                      />
                    </div>
                    <div className="text-[var(--text-faint)] text-xs mb-2">
                      Plugin を空のまま保存すると、marketplace 設定だけが保存されます（配布対象は 0 件）
                    </div>
                    {/* plugin id タグ入力（表示は marketplace 修飾子を補完） */}
                    {pluginIds.length > 0 && (
                      <div className="flex flex-wrap gap-2 mb-2">
                        {pluginIds.map((id, i) => (
                          <span key={i} className="inline-flex items-center bg-[var(--bg-tertiary)] text-[var(--text-secondary)] text-xs px-3 py-1.5 rounded-lg">
                            <code className="mr-2">{formatPluginTag(id, marketplaceName)}</code>
                            <button
                              onClick={() => {
                                setPluginIds(pluginIds.filter((_, idx) => idx !== i));
                                setCapabilityConfigModified(true);
                                setCapabilityFormError(null);
                              }}
                              className="text-[var(--text-faint)] hover:text-[var(--text-danger)] transition-colors"
                              title="Remove plugin"
                            >
                              &times;
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="flex items-center space-x-2">
                      <input
                        type="text"
                        value={newPluginInput}
                        onChange={(e) => { setNewPluginInput(e.target.value); setNewPluginInputWarning(null); }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            // サイクルP3-B §5-9(a): trim → @marketplaceName 剥がし → 空/重複 reject（多重防御の第1段）
                            const normalized = normalizePluginIdInput(newPluginInput, marketplaceName, pluginIds);
                            if (!normalized.ok) { setNewPluginInputWarning(normalized.reason); return; }
                            setPluginIds([...pluginIds, normalized.id]);
                            setNewPluginInput('');
                            setNewPluginInputWarning(null);
                            setCapabilityConfigModified(true);
                            setCapabilityFormError(null);
                          }
                        }}
                        placeholder="Plugin id (例: unity または unity@devrelay)"
                        className="flex-1 bg-[var(--bg-primary)] text-[var(--text-primary)] px-4 py-2 rounded-lg text-sm border border-[var(--border-color)] focus:border-[var(--accent-blue)] focus:outline-none"
                      />
                      <button
                        onClick={() => {
                          const normalized = normalizePluginIdInput(newPluginInput, marketplaceName, pluginIds);
                          if (!normalized.ok) { setNewPluginInputWarning(normalized.reason); return; }
                          setPluginIds([...pluginIds, normalized.id]);
                          setNewPluginInput('');
                          setNewPluginInputWarning(null);
                          setCapabilityConfigModified(true);
                          setCapabilityFormError(null);
                        }}
                        className="bg-[var(--bg-tertiary)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] px-3 py-2 rounded-lg transition-colors shrink-0 text-sm"
                      >
                        Add
                      </button>
                    </div>
                    {newPluginInputWarning === 'duplicate' && (
                      <div className="text-[var(--text-faint)] text-xs mt-1">既に追加済みの plugin id です</div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 mt-2">
                      {capabilityConfigModified && (
                        <>
                          <button
                            onClick={async () => {
                              if (!settingsTarget) return;
                              const validation = validateCapabilityForm({ marketplaceName, marketplaceSource, pluginIds });
                              if (!validation.ok) {
                                // P1.1: フォーム検証に失敗した場合は API を呼ばずインラインエラーだけ表示する
                                setCapabilityFormError(validation.error);
                                return;
                              }
                              setCapabilityFormError(null);
                              setCapabilityConfigSaving(true);
                              try {
                                await machines.setCapabilityConfig(settingsTarget.id, validation.config);
                                setCapabilityConfigModified(false);
                                setSavedConfigPresent(validation.config !== null);
                                // 保存直後は古い同期結果（skipped 等）を表示し続けない。次のポーリングで最新化される
                                setCapabilitySyncStatus(null);
                              } catch (err) {
                                alert(err instanceof Error ? err.message : 'Failed to save');
                              } finally {
                                setCapabilityConfigSaving(false);
                              }
                            }}
                            disabled={capabilityConfigSaving}
                            className="bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] disabled:bg-[var(--bg-tertiary)] disabled:cursor-not-allowed text-white px-3 py-1.5 rounded-lg transition-colors text-sm"
                          >
                            {capabilityConfigSaving ? 'Saving...' : 'Save & Apply'}
                          </button>
                          <span className="text-[var(--text-faint)] text-xs">
                            Applies to all agents with the same hostname
                          </span>
                        </>
                      )}
                      <button
                        onClick={async () => {
                          if (!settingsTarget) return;
                          setCapabilitySyncing(true);
                          try {
                            await machines.syncCapability(settingsTarget.id);
                          } catch (err) {
                            alert(err instanceof Error ? err.message : 'Failed to sync');
                          } finally {
                            setCapabilitySyncing(false);
                          }
                        }}
                        disabled={capabilitySyncing || liveSettingsMachine?.status !== 'online'}
                        className="bg-[var(--bg-tertiary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-[var(--text-primary)] px-3 py-1.5 rounded-lg transition-colors text-sm"
                      >
                        {capabilitySyncing ? 'Syncing...' : 'Sync now'}
                      </button>
                    </div>
                    {/* P1.1: フォーム検証エラー（capabilityConfigModified の内外どちらでも表示され続けるよう外側に置く） */}
                    {capabilityFormError && (
                      <div className="text-[var(--text-danger)] text-xs mt-2">
                        {capabilityFormError === 'marketplace-name-required' && 'Marketplace name を入力してください（source だけでは保存できません）'}
                        {capabilityFormError === 'marketplace-source-required' && 'Marketplace source を入力してください（name だけでは保存できません）'}
                        {capabilityFormError === 'marketplace-required-for-plugins' && 'Plugin が登録されています。Marketplace name / source を入力するか、Plugin をすべて削除してください'}
                      </div>
                    )}
                    {/* 最終同期ステータス（Auto Update の「最終自動更新」行と同じ書式。P1.1 で skipped/error/emptyTargets を区別） */}
                    {(() => {
                      const display = decideSyncStatusDisplay(capabilitySyncStatus, capabilitySyncSupported, savedConfigPresent);
                      if (display.kind === 'unsynced-unsupported') {
                        return (
                          <div className="text-[var(--text-danger)] text-xs mt-2">
                            未同期（Agent 更新が必要です。`u` で更新してください）
                          </div>
                        );
                      }
                      if (display.kind === 'unsynced') {
                        return <div className="text-[var(--text-faint)] text-xs mt-2">未同期</div>;
                      }
                      if (display.kind === 'skipped-no-config') {
                        return (
                          <div className="text-[var(--text-faint)] text-xs mt-2">
                            未同期（配布設定が保存されていません。Marketplace を入力して Save & Apply を押してください）
                          </div>
                        );
                      }
                      if (display.kind === 'skipped-agent-stale') {
                        return (
                          <div className="text-[var(--text-faint)] text-xs mt-2">
                            未同期（Agent にまだ設定が届いていません。Sync now を押すか Agent の再接続を待ってください）
                          </div>
                        );
                      }
                      {/* summary が無いのは 'unsynced'/'unsynced-unsupported'/'skipped-*' の
                          いずれかで上の return で既に抜けているはず。とはいえ将来この不変条件が
                          崩れた場合に備え non-null assertion ではなく明示ガードで fail-closed にする */}
                      if (!display.summary) return null;
                      const s = display.summary;
                      if (display.kind === 'error') {
                        const shownCount = display.failures?.length ?? 0;
                        const remaining = s.failedCount - shownCount;
                        return (
                          <div className="text-xs mt-2">
                            <div className="text-[var(--text-faint)]">
                              最終同期: {formatDateTimeSafe(s.receivedAt)} / installed {s.installedCount} / updated {s.updatedCount} / present {s.presentCount}{s.noSkillsCount > 0 ? ` / skillなし ${s.noSkillsCount}` : ''} / failed {s.failedCount}{s.notAllowedCount > 0 ? ` / notAllowed ${s.notAllowedCount}` : ''}{s.removedCount > 0 ? ` / removed ${s.removedCount}` : ''} / {s.trigger}
                            </div>
                            {display.failures?.map((f, i) => (
                              <div key={i} className="text-[var(--text-danger)]">⚠️ {f.id}: {f.reason}</div>
                            ))}
                            {remaining > 0 && <div className="text-[var(--text-faint)]">ほか {remaining} 件</div>}
                          </div>
                        );
                      }
                      return (
                        <div className="text-[var(--text-faint)] text-xs mt-2">
                          最終同期: {formatDateTimeSafe(s.receivedAt)} / installed {s.installedCount} / updated {s.updatedCount} / present {s.presentCount}{s.noSkillsCount > 0 ? ` / skillなし ${s.noSkillsCount}` : ''} / failed {s.failedCount}{s.notAllowedCount > 0 ? ` / notAllowed ${s.notAllowedCount}` : ''}{s.removedCount > 0 ? ` / removed ${s.removedCount}` : ''} / {s.trigger}
                          {display.emptyTargets && '（対象 0 件。有効な配布設定（Marketplace）が見つかりません。Marketplace name / source を入力して保存し直してください）'}
                          {/* サイクルP3-B §5-10: results が 1 件以上あれば常に provider 別の内訳を出す */}
                          {display.perProvider && (
                            <div className="mt-1 pl-2 border-l border-[var(--border-color)]">
                              {display.perProvider.map((p, i) => (
                                <div key={i}>
                                  <div>
                                    {p.provider}:{p.kind} — installed {p.installedCount} / updated {p.updatedCount} / present {p.presentCount}{p.noSkillsCount > 0 ? ` / skillなし ${p.noSkillsCount}` : ''} / failed {p.failedCount}{p.notAllowedCount > 0 ? ` / notAllowed ${p.notAllowedCount}` : ''}{p.removedCount > 0 ? ` / removed ${p.removedCount}` : ''}
                                  </div>
                                  {p.noSkillsIds && p.noSkillsIds.length > 0 && (
                                    <div className="text-[var(--text-faint)] opacity-70">
                                      skill なし: {p.noSkillsIds.join(', ')}（プラグインに skills/ がありません）
                                    </div>
                                  )}
                                  {p.runtimeDiagnostics && (
                                    <div className="text-[var(--text-faint)] opacity-70">
                                      {p.runtimeDiagnostics}（診断情報。配布判断には影響しません）
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </>
                )}
              </div>
            </div>

            {/* プロジェクト検索パス */}
            <div className="mb-4">
              <label className="block text-[var(--text-muted)] text-sm mb-2">
                Project Search Paths
                <span className="text-[var(--text-faint)] ml-2 text-xs">
                  (directories to scan for projects with CLAUDE.md)
                </span>
              </label>
              {projectsDirsLoading ? (
                <div className="bg-[var(--bg-base)] px-4 py-2 rounded-lg text-[var(--text-faint)] text-sm">Loading...</div>
              ) : (
                <>
                  {/* 既存パスの一覧（タグ形式） */}
                  {projectsDirs.length > 0 && (
                    <div className="flex flex-wrap gap-2 mb-2">
                      {projectsDirs.map((dir, i) => (
                        <span key={i} className="inline-flex items-center bg-[var(--bg-tertiary)] text-[var(--text-secondary)] text-xs px-3 py-1.5 rounded-lg">
                          <code className="mr-2">{dir}</code>
                          <button
                            onClick={() => {
                              setProjectsDirs(projectsDirs.filter((_, idx) => idx !== i));
                              setProjectsDirsModified(true);
                            }}
                            className="text-[var(--text-faint)] hover:text-[var(--text-danger)] transition-colors"
                            title="Remove path"
                          >
                            &times;
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  {/* 新規パス入力 */}
                  <div className="flex items-center space-x-2">
                    <input
                      type="text"
                      value={newDirInput}
                      onChange={(e) => setNewDirInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && newDirInput.trim()) {
                          setProjectsDirs([...projectsDirs, newDirInput.trim()]);
                          setNewDirInput('');
                          setProjectsDirsModified(true);
                        }
                      }}
                      placeholder="/home/user/projects"
                      className="flex-1 bg-[var(--bg-base)] text-[var(--text-primary)] px-4 py-2 rounded-lg text-sm border border-[var(--border-color)] focus:border-[var(--accent-blue)] focus:outline-none"
                    />
                    <button
                      onClick={() => {
                        if (newDirInput.trim()) {
                          setProjectsDirs([...projectsDirs, newDirInput.trim()]);
                          setNewDirInput('');
                          setProjectsDirsModified(true);
                        }
                      }}
                      className="bg-[var(--bg-tertiary)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] px-3 py-2 rounded-lg transition-colors shrink-0 text-sm"
                    >
                      Add
                    </button>
                  </div>
                  {/* Save & Apply ボタン（変更がある場合のみ表示） */}
                  {projectsDirsModified && (
                    <div className="flex items-center mt-2 space-x-2">
                      <button
                        onClick={async () => {
                          if (!settingsTarget) return;
                          setProjectsDirsSaving(true);
                          try {
                            const dirsToSave = projectsDirs.length > 0 ? projectsDirs : null;
                            await machines.setProjectsDirs(settingsTarget.id, dirsToSave);
                            setProjectsDirsModified(false);
                            loadMachines();
                          } catch (err) {
                            alert(err instanceof Error ? err.message : 'Failed to save');
                          } finally {
                            setProjectsDirsSaving(false);
                          }
                        }}
                        disabled={projectsDirsSaving}
                        className="bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] disabled:bg-[var(--bg-tertiary)] disabled:cursor-not-allowed text-white px-3 py-1.5 rounded-lg transition-colors text-sm"
                      >
                        {projectsDirsSaving ? 'Saving...' : 'Save & Apply'}
                      </button>
                      <span className="text-[var(--text-faint)] text-xs">
                        {settingsTarget?.status === 'online'
                          ? 'Agent will re-scan immediately'
                          : 'Agent will apply on next connection'}
                      </span>
                    </div>
                  )}
                  <div className="text-[var(--text-faint)] text-xs mt-1">
                    {projectsDirs.length === 0
                      ? 'Not set. Agent uses local config (~/.devrelay/config.yaml)'
                      : 'Overrides agent local config when set'}
                  </div>
                </>
              )}
            </div>

            {/* トークン表示 */}
            <div className="mb-4">
              <label className="block text-[var(--text-muted)] text-sm mb-2">Token</label>
              {settingsTokenLoading ? (
                <div className="bg-[var(--bg-base)] px-4 py-2 rounded-lg text-[var(--text-faint)] text-sm">Loading...</div>
              ) : (
                <div className="flex items-center space-x-2">
                  <code className="flex-1 bg-[var(--bg-base)] text-[var(--text-success)] px-4 py-2 rounded-lg text-sm break-all">
                    {settingsToken}
                  </code>
                  <button
                    onClick={() => {
                      copyToClipboard(settingsToken, () => {
                        setSettingsTokenCopied(true);
                        setTimeout(() => setSettingsTokenCopied(false), 2000);
                      });
                    }}
                    className="bg-[var(--bg-tertiary)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] px-3 py-2 rounded-lg transition-colors shrink-0"
                  >
                    {settingsTokenCopied ? 'Copied!' : 'Copy'}
                  </button>
                </div>
              )}
            </div>

            {/* インストールコマンド */}
            <div className="mb-4">
              <div className="flex items-center space-x-2 mb-2">
                <label className="block text-[var(--text-muted)] text-sm">Quick Install</label>
                <OsTabButtons currentOs={settingsOs} onSwitch={setSettingsOs} />
              </div>
              <CommandBlock
                command={getInstallCommand(settingsToken, settingsOs)}
                copied={settingsInstallCopied}
                onCopy={() => {
                  copyToClipboard(getInstallCommand(settingsToken, settingsOs), () => {
                    setSettingsInstallCopied(true);
                    setTimeout(() => setSettingsInstallCopied(false), 2000);
                  });
                }}
              />
              <div className="text-[var(--text-faint)] text-xs mt-2">
                {settingsOs === 'windows'
                  ? 'Run in PowerShell. Requires: Node.js 20+, git. Proxy: set $env:DEVRELAY_PROXY'
                  : settingsOs === 'macos'
                    ? 'Requires: Node.js 20+, git, Xcode CLT. Proxy support: add --proxy URL'
                    : 'Requires: Node.js 20+, git. Proxy support: add --proxy URL'}
              </div>
              {resolvePatHint({ repoUrl: agentRepoUrl, tokenConfigured: agentRepoTokenConfigured }) === 'server' && (
                <div className="text-[var(--text-faint)] text-xs mt-1">
                  Private リポジトリ用の PAT はサーバー側で設定済みです。手入力は不要です（インストール時に自動取得されます）。
                  {' '}詳細: doc/company-repo-sync.md
                </div>
              )}
              {resolvePatHint({ repoUrl: agentRepoUrl, tokenConfigured: agentRepoTokenConfigured }) === 'manual' && (
                <div className="text-[var(--text-faint)] text-xs mt-1">
                  {settingsOs === 'windows'
                    ? 'Private リポジトリ用の PAT が必要な場合、実行前に $env:DEVRELAY_REPO_TOKEN="<PAT>" を設定してください（サーバーには保存されません）。'
                    : 'Private リポジトリ用の PAT が必要な場合、実行前に export DEVRELAY_REPO_TOKEN=<PAT> を設定してください（サーバーには保存されません）。'}
                  {' '}詳細: doc/company-repo-sync.md
                </div>
              )}
            </div>

            {/* 管理コマンド（Agent 接続時に環境固有のコマンドを自動取得・保存）
                `managementInfo` は Agent が送ってきた JSON を Server が無検証で保存しているため、
                直接 .os/.commands を参照せず normalizeManagementInfo() で安全な形に正規化してから使う
                （実データで `{}` のようなケースがあり、旧コードはここで TypeError を投げていた） */}
            {(() => { const mgmt = normalizeManagementInfo(settingsTarget.managementInfo); return mgmt && mgmt.commands.length > 0 ? (
              <div className="mb-4">
                <div className="flex items-center justify-between mb-2">
                  <label className="text-[var(--text-muted)] text-sm">
                    Management Commands
                    <span className="text-[var(--text-faint)] ml-2 text-xs">
                      ({mgmt.os === 'win32' ? 'Windows' : mgmt.os === 'darwin' ? 'macOS' : 'Linux'} / {mgmt.installType})
                    </span>
                  </label>
                  {settingsTarget.status === 'online' && (
                    <button
                      onClick={async () => {
                        if (!confirm(`${settingsTarget.displayName || settingsTarget.name} を再起動しますか？`)) return;
                        try {
                          await machines.restart(settingsTarget.id);
                        } catch (err) {
                          alert(err instanceof Error ? err.message : 'Failed to restart agent');
                        }
                      }}
                      className="text-xs px-3 py-1 rounded bg-amber-600/20 text-amber-400 hover:bg-amber-600/40 transition-colors"
                    >
                      🔄 Restart
                    </button>
                  )}
                </div>
                <div className="space-y-2">
                  {mgmt.commands.map((cmd, i) => (
                    <div key={i} className="flex items-start space-x-2">
                      <span className="text-[var(--text-muted)] text-xs w-24 shrink-0 pt-2 text-right">{cmd.label}</span>
                      <code className="flex-1 bg-[var(--bg-base)] text-[var(--text-link)] px-3 py-2 rounded text-xs break-all leading-relaxed select-all">
                        {cmd.command}
                      </code>
                      <button
                        onClick={() => {
                          copyToClipboard(cmd.command, () => {
                            setMgmtCopiedIndex(i);
                            setTimeout(() => setMgmtCopiedIndex(null), 2000);
                          });
                        }}
                        className="bg-[var(--bg-tertiary)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] px-2 py-2 rounded transition-colors shrink-0 text-xs"
                      >
                        {mgmtCopiedIndex === i ? 'Copied!' : 'Copy'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="mb-4">
                <label className="block text-[var(--text-muted)] text-sm mb-2">Management Commands</label>
                <p className="text-[var(--text-faint)] text-xs">
                  Agent が接続すると管理コマンドが表示されます。
                </p>
              </div>
            ); })()}

            {/* アンインストールコマンド（折りたたみ） */}
            <details className="mb-4">
              <summary className="text-[var(--text-muted)] text-sm cursor-pointer hover:text-[var(--text-secondary)] transition-colors">
                Uninstall
              </summary>
              <div className="mt-2">
                <CommandBlock
                  command={getUninstallCommand(settingsOs)}
                  copied={settingsUninstallCopied}
                  onCopy={() => {
                    copyToClipboard(getUninstallCommand(settingsOs), () => {
                      setSettingsUninstallCopied(true);
                      setTimeout(() => setSettingsUninstallCopied(false), 2000);
                    });
                  }}
                />
                <div className="text-[var(--text-faint)] text-xs mt-2">
                  {settingsOs === 'windows'
                    ? 'Stops agent, removes auto-start, deletes %APPDATA%\\devrelay'
                    : settingsOs === 'macos'
                      ? 'Stops agent, removes LaunchAgent, deletes ~/.devrelay'
                      : 'Stops agent, removes systemd service/crontab, deletes ~/.devrelay'}
                </div>

                {/* 完全アンインストール（Windows のみ）: GUI 版（Electron）との共存や自動起動の
                    取りこぼしまで掃除するスクリプトを scripts/uninstall-agent.ps1 として提供。
                    既定はドライラン（何も消さず一覧表示のみ）で、実行前に確認できる。 */}
                {buildFullUninstallCommand(settingsOs) && (
                  <div className="mt-4">
                    <label className="block text-[var(--text-muted)] text-sm mb-2">
                      Full uninstall (recommended if a GUI Agent may also be installed)
                    </label>
                    <CommandBlock
                      command={buildFullUninstallCommand(settingsOs)}
                      copied={settingsFullUninstallCopied}
                      onCopy={() => {
                        copyToClipboard(buildFullUninstallCommand(settingsOs), () => {
                          setSettingsFullUninstallCopied(true);
                          setTimeout(() => setSettingsFullUninstallCopied(false), 2000);
                        });
                      }}
                    />
                    <div className="text-[var(--text-faint)] text-xs mt-2">
                      Dry-run by default (lists what would be removed, deletes nothing until confirmed).
                      Also removes the Electron GUI Agent, scheduled task, and Run-key auto-start if present.
                    </div>
                  </div>
                )}
              </div>
            </details>

            <div className="flex justify-end">
              <button
                onClick={closeSettings}
                className="bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] text-white px-4 py-2 rounded-lg font-medium transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 削除確認モーダル */}
      {deleteTarget && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-[var(--bg-secondary)] rounded-lg p-6 w-full max-w-md mx-4">
            <h2 className="text-xl font-bold text-[var(--text-primary)] mb-4">Delete Agent?</h2>
            <p className="text-[var(--text-muted)] mb-4">
              Are you sure you want to delete <strong className="text-[var(--text-primary)]">{deleteTarget.displayName ?? deleteTarget.name}</strong>?
              This will also delete all associated projects and sessions.
            </p>
            <div className="flex justify-end space-x-3">
              <button
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleDelete}
                disabled={deleting}
                className="bg-red-600 hover:bg-red-700 disabled:bg-[var(--bg-tertiary)] disabled:cursor-not-allowed text-white px-4 py-2 rounded-lg font-medium transition-colors"
              >
                {deleting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
