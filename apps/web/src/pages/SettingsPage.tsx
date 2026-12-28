import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { settings, platforms, services, agreementTemplate, allowedTools, tokens as tokensApi, org as orgApi, type LinkedPlatform, type ServiceStatus, type AgreementTemplateResponse, type AllowedToolsResponse, type OrgMember, type OrgActivity, type OrgRole, type OrgAuditLogEntry, type OrgAiModelDefaults, type PersonalAccessTokenInfo, type UsageCaseMode } from '../lib/api';
// #310: vite.config.ts の resolve.alias で @devrelay/shared を
// packages/shared/src/index.ts（TS ソース）に直接向けているため、
// 通常の named import で問題ない（CJS interop が発生しないため）。
import { AI_MODEL_CATALOG, AI_TOOL_NAMES, type ModelSelectableAiTool } from '@devrelay/shared';
import { storageKey } from '../lib/base';
import { useAuth } from '../contexts/AuthContext';
import { useOrganization } from '../contexts/OrganizationContext';
import { isNotificationSoundEnabled, setNotificationSoundEnabled, playNotificationSound } from '../utils/notification-sound';
import { getDocPanelSettings, setDocPanelSettings, type DocPanelSettings } from '../utils/doc-panel-settings';
import { useLanguage } from '../contexts/LanguageContext';
import { ClearanceAdminSection } from '../components/knowledge/ClearanceAdminSection';
import { PushDevicesSection } from '../components/settings/PushDevicesSection';
import { BacklogSettingsSection } from '../components/BacklogSettingsSection';
import OrgFeatureSettings from '../components/OrgFeatureSettings';

type SettingsTab = 'general' | 'ai' | 'agent' | 'integrations' | 'organization' | 'system';

const SETTINGS_TABS: { id: SettingsTab; labelKey: 'settings.tabs.general' | 'settings.tabs.ai' | 'settings.tabs.agent' | 'settings.tabs.integrations' | 'settings.tabs.organization' | 'settings.tabs.system'; icon: string }[] = [
  { id: 'general', labelKey: 'settings.tabs.general', icon: '⚙️' },
  { id: 'ai', labelKey: 'settings.tabs.ai', icon: '✨' },
  { id: 'agent', labelKey: 'settings.tabs.agent', icon: '🤖' },
  { id: 'integrations', labelKey: 'settings.tabs.integrations', icon: '🔗' },
  { id: 'organization', labelKey: 'settings.tabs.organization', icon: '🏢' },
  { id: 'system', labelKey: 'settings.tabs.system', icon: '🖥️' },
];

function isSettingsTab(value: string | null): value is SettingsTab {
  return SETTINGS_TABS.some((tab) => tab.id === value);
}

/** API キーフィールドの定義 */
interface ApiKeyFieldDef {
  key: string;
  label: string;
  placeholder: string;
  description: string;
  linkUrl: string;
  linkText: string;
}

/** AI プロバイダー選択の定義 */
interface ProviderSelectDef {
  key: string;
  label: string;
  description: string;
}

/** 3社分の API キー定義 */
const API_KEY_FIELDS: ApiKeyFieldDef[] = [
  {
    key: 'openai_api_key',
    label: 'OpenAI API Key',
    placeholder: 'sk-...',
    description: 'GPT-4o-mini for build summary and chat AI.',
    linkUrl: 'https://platform.openai.com/api-keys',
    linkText: 'OpenAI Platform',
  },
  {
    key: 'anthropic_api_key',
    label: 'Anthropic API Key',
    placeholder: 'sk-ant-...',
    description: 'Claude Haiku for build summary and chat AI.',
    linkUrl: 'https://console.anthropic.com/settings/keys',
    linkText: 'Anthropic Console',
  },
  {
    key: 'gemini_api_key',
    label: 'Gemini API Key',
    placeholder: 'AIza...',
    description: 'Gemini 2.0 Flash for build summary and chat AI.',
    linkUrl: 'https://aistudio.google.com/apikey',
    linkText: 'Google AI Studio',
  },
];

/** プロバイダー選択ドロップダウンの選択肢 */
const PROVIDER_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'openai', label: 'OpenAI (gpt-4o-mini)' },
  { value: 'anthropic', label: 'Anthropic (Claude Haiku)' },
  { value: 'gemini', label: 'Gemini (2.0 Flash)' },
];

/** プロバイダー選択フィールドの定義 */
const PROVIDER_SELECTS: ProviderSelectDef[] = [
  {
    key: 'build_summary_provider',
    label: 'Build Summary',
    description: 'exec 完了時のビルドログ要約に使用',
  },
  {
    key: 'chat_ai_provider',
    label: 'Chat AI',
    description: '自然言語コマンドパースに使用',
  },
  {
    key: 'dev_report_provider',
    label: 'Dev Report',
    description: '開発レポートのセクション分割・要約に使用',
  },
  {
    key: 'terminal_ai_provider',
    label: 'Terminal AI',
    description: '端末モードの画面解析・応答要約に使用',
  },
  {
    key: 'voice_assist_provider',
    label: '会話モード (Voice Assist)',
    description: '音声指示の組み立て会話に使用',
  },
  {
    key: 'org_summary_provider',
    label: 'Org Summary（統制）',
    description: '配下メンバーの活動要約に使用（未設定時は Build Summary の設定を流用）',
  },
  {
    key: 'reply_summary_provider',
    label: '返事の要約',
    description: 'AI の返事を人間向けに要約し、詳細をリンクに分ける（未設定時は Build Summary の設定を流用）',
  },
];

/**
 * AI モデル選択の対象ツール一覧（#309: claude 専用から拡張）。
 * aider は generic シェル起動のみでモデル指定 CLI 引数を持たないため対象外（server 側と同じ扱い）。
 */
const MODEL_SELECTABLE_AI_TOOLS: ModelSelectableAiTool[] = ['claude', 'codex', 'gemini', 'devin', 'opencode'];

/** ツール + モード（plan/exec）から UserSettings キーを生成（server の modelSettingKey と同じ規則） */
const modelSettingKey = (tool: ModelSelectableAiTool, mode: 'plan' | 'exec'): string => `${tool}_model_${mode}`;

/** カタログ由来の select 用「カスタム値を入力」を表す特殊値 */
const CUSTOM_MODEL_VALUE = '__custom__';

/** #296: Agent 自動更新のグローバル kill switch（UserSettings キー。'false' のときだけ無効） */
const SETTING_AUTO_UPDATE = 'auto_update_enabled';

/** チャット表示設定（localStorage 管理） */
const CHAT_DISPLAY_KEY = storageKey('devrelay-chat-display');
const DEFAULT_USER_COLOR = '#5865f2';
const DEFAULT_AI_COLOR = '#57f287';

interface ChatDisplaySettings {
  userName: string;
  userColor: string;
  userAvatar?: string;
  aiName: string;
  aiColor: string;
  aiAvatar?: string;
}

/**
 * エンタープライズモード（組織）セクション。
 * - 未所属: 「組織を作成」/「組織に参加」タブ
 * - admin: 組織ID表示・パスワード変更・ロゴ管理・メンバー管理・アクティビティ監視
 * - member: 組織名表示 + 脱退
 */
function EnterpriseSection({ userEmail }: { userEmail: string | null }) {
  const { organization, refresh } = useOrganization();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');

  // 未所属時のタブ・入力
  const [tab, setTab] = useState<'create' | 'join'>('create');
  const [createName, setCreateName] = useState('');
  const [createPw, setCreatePw] = useState('');
  const [createPw2, setCreatePw2] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [joinPw, setJoinPw] = useState('');
  // 作成直後に発行された組織IDを大きく表示するための一時状態
  const [issuedCode, setIssuedCode] = useState('');

  // admin: パスワード変更
  const [newPw, setNewPw] = useState('');
  // admin: メンバー / アクティビティ
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [activity, setActivity] = useState<OrgActivity[]>([]);
  // admin: 監査ログ（統制 v3 #270）
  const [auditLogs, setAuditLogs] = useState<OrgAuditLogEntry[]>([]);
  const [auditOpen, setAuditOpen] = useState(false);
  // admin: 担当マネージャー割当編集（対象 member の userId / 選択中の managerUserId 群）
  const [editingManagersFor, setEditingManagersFor] = useState<string | null>(null);
  const [editingManagerIds, setEditingManagerIds] = useState<string[]>([]);
  // admin: IP アクセス制限（#285）
  const [ipRanges, setIpRanges] = useState<string[]>([]);
  const [currentIp, setCurrentIp] = useState('');
  const [newIpRange, setNewIpRange] = useState('');
  // 案件タグ組織設定（2026-12-05）: orgMode は組織の明示設定（null=サーバー既定に従う）、
  // effectiveMode は実際に適用される値（組織設定 → 環境変数 → 既定 optional）
  const [usageCaseOrgMode, setUsageCaseOrgMode] = useState<UsageCaseMode | null>(null);
  const [usageCaseEffectiveMode, setUsageCaseEffectiveMode] = useState<UsageCaseMode>('optional');
  // ロゴプレビュー用のキャッシュバスター
  const [logoBust, setLogoBust] = useState(Date.now());

  const isAdmin = organization?.role === 'admin';

  // admin のときメンバー・アクティビティを読み込む
  useEffect(() => {
    if (!isAdmin) return;
    orgApi.listMembers().then((r) => setMembers(r.members)).catch(() => { /* ignore */ });
    orgApi.activity().then((r) => setActivity(r.activity)).catch(() => { /* ignore */ });
    orgApi.auditLog().then((r) => setAuditLogs(r.logs)).catch(() => { /* ignore */ });
    orgApi.getIpRanges().then((r) => { setIpRanges(r.allowedIpRanges); setCurrentIp(r.currentIp); }).catch(() => { /* ignore */ });
    orgApi.getUsageCase().then((r) => { setUsageCaseOrgMode(r.orgMode); setUsageCaseEffectiveMode(r.mode); }).catch(() => { /* ignore */ });
  }, [isAdmin, organization?.orgCode]);

  const flash = (message: string, isError = false) => {
    if (isError) { setErr(message); setOk(''); } else { setOk(message); setErr(''); }
    setTimeout(() => { setErr(''); setOk(''); }, 4000);
  };

  /** 組織を作成する */
  const handleCreate = async () => {
    if (!createName.trim()) return flash('会社名を入力してください', true);
    if (createPw.length < 4) return flash('参加パスワードは4文字以上で設定してください', true);
    if (createPw !== createPw2) return flash('参加パスワードが一致しません', true);
    setBusy(true);
    try {
      const { organization: created } = await orgApi.create(createName.trim(), createPw);
      setIssuedCode(created.orgCode || '');
      setCreateName(''); setCreatePw(''); setCreatePw2('');
      await refresh();
      flash('組織を作成しました');
    } catch (e) {
      flash(e instanceof Error ? e.message : '作成に失敗しました', true);
    } finally { setBusy(false); }
  };

  /** 組織に参加する */
  const handleJoin = async () => {
    if (!joinCode.trim() || !joinPw) return flash('組織IDと参加パスワードを入力してください', true);
    setBusy(true);
    try {
      await orgApi.join(joinCode.trim(), joinPw);
      setJoinCode(''); setJoinPw('');
      await refresh();
      flash('組織に参加しました');
    } catch (e) {
      flash(e instanceof Error ? e.message : '参加に失敗しました', true);
    } finally { setBusy(false); }
  };

  /** 組織から脱退する */
  const handleLeave = async () => {
    if (!confirm('この組織から脱退しますか？')) return;
    setBusy(true);
    try {
      await orgApi.leave();
      await refresh();
      flash('組織から脱退しました');
    } catch (e) {
      flash(e instanceof Error ? e.message : '脱退に失敗しました', true);
    } finally { setBusy(false); }
  };

  /** 参加パスワードを変更する */
  const handleChangePw = async () => {
    if (newPw.length < 4) return flash('参加パスワードは4文字以上で設定してください', true);
    setBusy(true);
    try {
      await orgApi.changePassword(newPw);
      setNewPw('');
      flash('参加パスワードを変更しました');
    } catch (e) {
      flash(e instanceof Error ? e.message : '変更に失敗しました', true);
    } finally { setBusy(false); }
  };

  /** ロゴ画像をアップロードする（FileReader で base64 data URL 化） */
  const handleLogoUpload = (file: File) => {
    if (file.size > 512 * 1024) return flash('ロゴ画像は512KB以下にしてください', true);
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result as string;
      setBusy(true);
      try {
        await orgApi.uploadLogo(dataUrl);
        await refresh();
        setLogoBust(Date.now());
        flash('ロゴを登録しました');
      } catch (e) {
        flash(e instanceof Error ? e.message : 'ロゴ登録に失敗しました', true);
      } finally { setBusy(false); }
    };
    reader.readAsDataURL(file);
  };

  /** ロゴを削除する */
  const handleLogoRemove = async () => {
    setBusy(true);
    try {
      await orgApi.removeLogo();
      await refresh();
      setLogoBust(Date.now());
      flash('ロゴを削除しました');
    } catch (e) {
      flash(e instanceof Error ? e.message : 'ロゴ削除に失敗しました', true);
    } finally { setBusy(false); }
  };

  /** メンバーを削除する */
  const handleRemoveMember = async (m: OrgMember) => {
    if (!confirm(`${m.email || m.name || m.userId} を組織から削除しますか？`)) return;
    setBusy(true);
    try {
      await orgApi.removeMember(m.userId);
      const r = await orgApi.listMembers();
      setMembers(r.members);
      flash('メンバーを削除しました');
    } catch (e) {
      flash(e instanceof Error ? e.message : '削除に失敗しました', true);
    } finally { setBusy(false); }
  };

  /** メンバーの role を変更する（admin / manager / member） */
  const handleChangeRole = async (m: OrgMember, next: OrgRole) => {
    if (next === m.role) return;
    setBusy(true);
    try {
      await orgApi.updateRole(m.userId, next);
      const [mr, ar] = await Promise.all([orgApi.listMembers(), orgApi.activity().catch(() => ({ activity }))]);
      setMembers(mr.members);
      setActivity(ar.activity);
      flash('権限を変更しました');
    } catch (e) {
      flash(e instanceof Error ? e.message : '変更に失敗しました', true);
    } finally { setBusy(false); }
  };

  /** メンバーの「AI設定の個別許可」（組織デフォルトのロック解除）を切り替える（#372） */
  const handleToggleAiOverride = async (m: OrgMember, allowed: boolean) => {
    setBusy(true);
    try {
      await orgApi.updateMemberAiOverride(m.userId, allowed);
      const r = await orgApi.listMembers();
      setMembers(r.members);
      flash(allowed ? 'AI設定の個別許可を有効にしました' : 'AI設定の個別許可を無効にしました');
    } catch (e) {
      flash(e instanceof Error ? e.message : '変更に失敗しました', true);
    } finally { setBusy(false); }
  };

  /** 担当マネージャー割当の編集を開始する（現在の割当を読み込む） */
  const handleEditManagers = async (m: OrgMember) => {
    setBusy(true);
    try {
      const { managerUserIds } = await orgApi.getManagers(m.userId);
      setEditingManagerIds(managerUserIds);
      setEditingManagersFor(m.userId);
    } catch (e) {
      flash(e instanceof Error ? e.message : '担当マネージャーの取得に失敗しました', true);
    } finally { setBusy(false); }
  };

  /** 割当編集のチェックボックス切り替え */
  const toggleManagerId = (managerUserId: string) => {
    setEditingManagerIds((prev) =>
      prev.includes(managerUserId) ? prev.filter((id) => id !== managerUserId) : [...prev, managerUserId]
    );
  };

  /** 担当マネージャー割当を保存する */
  const handleSaveManagers = async (memberUserId: string) => {
    setBusy(true);
    try {
      await orgApi.setManagers(memberUserId, editingManagerIds);
      const r = await orgApi.listMembers();
      setMembers(r.members);
      setEditingManagersFor(null);
      setEditingManagerIds([]);
      flash('担当マネージャーを更新しました');
    } catch (e) {
      flash(e instanceof Error ? e.message : '割当の保存に失敗しました', true);
    } finally { setBusy(false); }
  };

  /** 許可 IP レンジを保存する（#285）。締め出し警告時は確認して強制保存 */
  const persistIpRanges = async (ranges: string[]) => {
    setBusy(true);
    try {
      const r = await orgApi.setIpRanges(ranges, false);
      setIpRanges(r.allowedIpRanges);
      setCurrentIp(r.currentIp);
      flash('IP アクセス制限を更新しました');
    } catch (e) {
      // サーバーは締め出し警告時に error='lockout_warning' を返す
      if (e instanceof Error && e.message === 'lockout_warning') {
        if (confirm(`現在の接続元 IP (${currentIp}) が許可レンジに含まれていません。\nこのまま保存するとあなた自身がアクセスできなくなる可能性があります。\n本当に保存しますか？`)) {
          try {
            const r2 = await orgApi.setIpRanges(ranges, true);
            setIpRanges(r2.allowedIpRanges);
            setCurrentIp(r2.currentIp);
            flash('IP アクセス制限を更新しました（締め出し警告を無視）');
          } catch (e2) {
            flash(e2 instanceof Error ? e2.message : '保存に失敗しました', true);
          }
        }
      } else {
        flash(e instanceof Error ? e.message : '保存に失敗しました', true);
      }
    } finally { setBusy(false); }
  };

  /** IP レンジを追加する */
  const handleAddIpRange = () => {
    const v = newIpRange.trim();
    if (!v) return;
    if (ipRanges.includes(v)) { setNewIpRange(''); return; }
    persistIpRanges([...ipRanges, v]);
    setNewIpRange('');
  };

  /** IP レンジを削除する */
  const handleRemoveIpRange = (range: string) => {
    persistIpRanges(ipRanges.filter((r) => r !== range));
  };

  /** 案件タグの組織設定を変更する（2026-12-05）。null で「サーバー既定に従う」に戻す */
  const handleSetUsageCaseMode = async (mode: UsageCaseMode | null) => {
    setBusy(true);
    try {
      const r = await orgApi.setUsageCase(mode);
      setUsageCaseOrgMode(r.orgMode);
      setUsageCaseEffectiveMode(r.mode);
      flash('案件タグの設定を更新しました');
    } catch (e) {
      flash(e instanceof Error ? e.message : '保存に失敗しました', true);
    } finally { setBusy(false); }
  };

  const inputCls = 'w-full px-3 py-2 bg-[var(--bg-base)] border border-[var(--border-color)] rounded text-[var(--text-primary)] text-sm';
  const btnPrimary = 'px-4 py-2 bg-[var(--accent-blue)] text-white rounded text-sm font-medium disabled:opacity-50';

  return (
    <div className="bg-[var(--bg-secondary)] rounded-lg p-6">
      <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-4">Enterprise（組織）</h2>

      {err && <div className="mb-4 bg-[var(--bg-danger)] border border-[var(--border-danger)] text-[var(--text-danger)] px-3 py-2 rounded text-sm">{err}</div>}
      {ok && <div className="mb-4 bg-green-500/20 border border-green-500 text-[var(--text-success)] px-3 py-2 rounded text-sm">{ok}</div>}

      {/* 未所属 */}
      {!organization && (
        <div>
          {issuedCode ? (
            <div className="mb-4 p-4 rounded border border-[var(--accent-blue)] bg-[var(--bg-base)]">
              <p className="text-sm text-[var(--text-secondary)] mb-2">組織を作成しました。以下の<strong>組織ID</strong>と参加パスワードをメンバーに伝えてください。</p>
              <div className="flex items-center gap-2">
                <code className="text-xl font-bold text-[var(--text-primary)]">{issuedCode}</code>
                <button onClick={() => navigator.clipboard?.writeText(issuedCode)} className="px-2 py-1 text-xs border border-[var(--border-color)] rounded text-[var(--text-secondary)]">コピー</button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex gap-2 mb-4">
                <button onClick={() => setTab('create')} className={`px-3 py-1.5 rounded text-sm ${tab === 'create' ? 'bg-[var(--accent-blue)] text-white' : 'bg-[var(--bg-base)] text-[var(--text-secondary)]'}`}>組織を作成</button>
                <button onClick={() => setTab('join')} className={`px-3 py-1.5 rounded text-sm ${tab === 'join' ? 'bg-[var(--accent-blue)] text-white' : 'bg-[var(--bg-base)] text-[var(--text-secondary)]'}`}>組織に参加</button>
              </div>

              {tab === 'create' ? (
                <div className="space-y-3">
                  <input className={inputCls} placeholder="会社名" value={createName} onChange={(e) => setCreateName(e.target.value)} />
                  <input className={inputCls} type="password" placeholder="参加パスワード（4文字以上）" value={createPw} onChange={(e) => setCreatePw(e.target.value)} />
                  <input className={inputCls} type="password" placeholder="参加パスワード（確認）" value={createPw2} onChange={(e) => setCreatePw2(e.target.value)} />
                  <label className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
                    <input type="checkbox" checked readOnly /> 現在のアカウント（{userEmail || 'あなた'}）を管理者にする
                  </label>
                  <button onClick={handleCreate} disabled={busy} className={btnPrimary}>組織を作成</button>
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-xs text-[var(--text-faint)]">管理者から共有された組織IDと参加パスワードを入力してください。</p>
                  <div className="text-xs text-[var(--text-secondary)] bg-[var(--bg-base)] border border-[var(--border-color)] rounded p-3">
                    ⚠️ 組織に参加すると、組織の<strong>管理者・担当マネージャー</strong>があなたの会話履歴を閲覧・要約できるようになります。
                    これは業務利用状況の統制のための機能です。同意のうえ参加してください。
                  </div>
                  <input className={inputCls} placeholder="組織ID（例: ORG-XXXXXX）" value={joinCode} onChange={(e) => setJoinCode(e.target.value)} />
                  <input className={inputCls} type="password" placeholder="参加パスワード" value={joinPw} onChange={(e) => setJoinPw(e.target.value)} />
                  <button onClick={handleJoin} disabled={busy} className={btnPrimary}>参加</button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* member */}
      {organization && !isAdmin && (
        <div className="space-y-3">
          <p className="text-sm text-[var(--text-secondary)]">
            所属組織: <strong className="text-[var(--text-primary)]">{organization.name}</strong>
          </p>
          <p className="text-xs text-[var(--text-faint)]">この組織の統制下にあります。</p>
          {/* 透明性表示（統制 v3 #270）: 被監視者への明示 */}
          <div className="text-xs text-[var(--text-secondary)] bg-[var(--bg-base)] border border-[var(--border-color)] rounded p-3">
            🔎 この組織では、<strong>管理者・担当マネージャー</strong>があなたの会話履歴を閲覧できます。
            また、会話は業務状況の把握のため AI により要約されることがあります。
          </div>
          <button onClick={handleLeave} disabled={busy} className="px-4 py-2 border border-[var(--border-danger)] text-[var(--text-danger)] rounded text-sm">脱退する</button>
        </div>
      )}

      {/* admin */}
      {organization && isAdmin && (
        <div className="space-y-6">
          {/* 組織ID */}
          <div>
            <label className="block text-sm font-medium text-[var(--text-secondary)] mb-2">組織ID（メンバーに共有）</label>
            <div className="flex items-center gap-2">
              <code className="text-lg font-bold text-[var(--text-primary)]">{organization.orgCode}</code>
              <button onClick={() => organization.orgCode && navigator.clipboard?.writeText(organization.orgCode)} className="px-2 py-1 text-xs border border-[var(--border-color)] rounded text-[var(--text-secondary)]">コピー</button>
            </div>
          </div>

          {/* 参加パスワード変更 */}
          <div>
            <label className="block text-sm font-medium text-[var(--text-secondary)] mb-2">参加パスワードの変更</label>
            <div className="flex gap-2">
              <input className={inputCls} type="password" placeholder="新しい参加パスワード" value={newPw} onChange={(e) => setNewPw(e.target.value)} />
              <button onClick={handleChangePw} disabled={busy} className={btnPrimary}>変更</button>
            </div>
          </div>

          {/* IP アクセス制限（#285） */}
          <div>
            <label className="block text-sm font-medium text-[var(--text-secondary)] mb-2">IP アクセス制限</label>
            <p className="text-xs text-[var(--text-faint)] mb-2">
              許可する IP レンジ（CIDR 表記、例 <code>203.0.113.0/24</code> や単一 IP <code>198.51.100.5</code>）を登録すると、
              この組織のメンバーは登録レンジ内からのみ接続できます。<br />
              リストが空の場合は制限なし（どこからでも接続可）。<br />
              対象経路: WebUI / モバイルアプリ / MCP / Agent 接続。<br />
              <span className="text-[var(--text-danger)]">Discord / Telegram は IP を判定できないため、IP 制限が有効な間はコマンド発行がブロックされます。</span>
            </p>
            <p className="text-xs text-[var(--text-faint)] mb-2">現在のあなたの接続元 IP: <code className="text-[var(--text-secondary)]">{currentIp || '取得中...'}</code></p>
            {ipRanges.length === 0 ? (
              <p className="text-xs text-[var(--text-faint)] mb-2">（現在 制限なし）</p>
            ) : (
              <ul className="mb-2 space-y-1">
                {ipRanges.map((r) => (
                  <li key={r} className="flex items-center justify-between bg-[var(--bg-base)] border border-[var(--border-color)] rounded px-3 py-1.5">
                    <code className="text-sm text-[var(--text-primary)]">{r}</code>
                    <button onClick={() => handleRemoveIpRange(r)} disabled={busy} className="text-xs text-[var(--text-danger)]">削除</button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex gap-2">
              <input
                className={inputCls}
                type="text"
                placeholder="例: 203.0.113.0/24"
                value={newIpRange}
                onChange={(e) => setNewIpRange(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddIpRange(); } }}
              />
              <button onClick={handleAddIpRange} disabled={busy || !newIpRange.trim()} className={btnPrimary}>追加</button>
            </div>
          </div>

          {/* 案件タグ（2026-12-05）: チャット入力欄の上の「🏷 案件」欄の扱いを組織単位で選ぶ */}
          <div>
            <label className="block text-sm font-medium text-[var(--text-secondary)] mb-2">案件タグ</label>
            <p className="text-xs text-[var(--text-faint)] mb-2">
              チャット入力欄の上の「🏷 案件」欄（コスト集計用のタグ）を、この組織でどう扱うか選べます。<br />
              現在の実際の適用値: <strong className="text-[var(--text-secondary)]">
                {usageCaseEffectiveMode === 'hidden' ? '使わない' : usageCaseEffectiveMode === 'required' ? '必須' : '任意'}
              </strong>
              {usageCaseOrgMode === null && <span>（サーバー既定に従っています）</span>}
            </p>
            <div className="space-y-1.5">
              {([
                { value: null, label: 'サーバー既定に従う', desc: '組織での指定なし。サーバーの環境変数設定（未設定なら「任意」）に従います' },
                { value: 'hidden' as const, label: '使わない', desc: '「🏷 案件」欄自体を表示しません' },
                { value: 'optional' as const, label: '任意', desc: '欄を表示しますが、空のままでも送信できます' },
                { value: 'required' as const, label: '必須', desc: '欄を表示し、案件が空のスレッドでは AI への送信を止めます（コマンドは止めません）' },
              ]).map((opt) => (
                <label key={opt.label} className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="usage-case-mode"
                    className="mt-1"
                    checked={usageCaseOrgMode === opt.value}
                    disabled={busy}
                    onChange={() => handleSetUsageCaseMode(opt.value)}
                  />
                  <span>
                    <span className="text-sm text-[var(--text-primary)]">{opt.label}</span>
                    <span className="block text-xs text-[var(--text-faint)]">{opt.desc}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          {/* 機能設定の組織単位化（2026-12-08） */}
          <OrgFeatureSettings />

          {/* ロゴ */}
          <div>
            <label className="block text-sm font-medium text-[var(--text-secondary)] mb-2">会社ロゴ（左上に表示）</label>
            <div className="flex items-center gap-4">
              {organization.hasLogo && (
                <img src={`${orgApi.getLogoUrl()}&_=${logoBust}`} alt="logo" className="h-10 w-auto max-w-[160px] object-contain rounded border border-[var(--border-color)]" />
              )}
              <label className="px-3 py-2 bg-[var(--bg-base)] border border-[var(--border-color)] rounded text-sm text-[var(--text-secondary)] cursor-pointer">
                画像を選択
                <input type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleLogoUpload(f); e.target.value = ''; }} />
              </label>
              {organization.hasLogo && (
                <button onClick={handleLogoRemove} disabled={busy} className="text-sm text-[var(--text-danger)]">削除</button>
              )}
            </div>
            <p className="text-xs text-[var(--text-faint)] mt-1">PNG/JPG、512KB以下</p>
          </div>

          {/* メンバー管理 */}
          <div>
            <label className="block text-sm font-medium text-[var(--text-secondary)] mb-2">メンバー（{members.length}名）</label>
            <p className="text-xs text-[var(--text-faint)] mb-2">メンバーは組織ID + 参加パスワードで自己参加します。<br />一般ユーザー（member）は担当マネージャーが1人以上いないとコマンドを発行できません。</p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[var(--text-faint)] border-b border-[var(--border-color)]">
                    <th className="py-2 pr-4">メンバー</th>
                    <th className="py-2 pr-4">権限</th>
                    <th className="py-2 pr-4">担当マネージャー</th>
                    <th className="py-2 pr-4">AI設定の個別許可</th>
                    <th className="py-2 pr-4">参加日</th>
                    <th className="py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => {
                    // 割当候補: 自分以外の manager / admin
                    const managerCandidates = members.filter((c) => c.userId !== m.userId && (c.role === 'manager' || c.role === 'admin'));
                    const isEditing = editingManagersFor === m.userId;
                    return (
                    <tr key={m.userId} className="border-b border-[var(--border-color)] align-top">
                      <td className="py-2 pr-4 text-[var(--text-primary)]">{m.email || m.name || m.userId}{m.isSelf && <span className="text-[var(--text-faint)]">（あなた）</span>}</td>
                      <td className="py-2 pr-4 text-[var(--text-secondary)]">
                        {m.isSelf ? (
                          <span>{m.role}</span>
                        ) : (
                          <select
                            value={m.role}
                            disabled={busy}
                            onChange={(e) => handleChangeRole(m, e.target.value as OrgRole)}
                            className="px-2 py-1 bg-[var(--bg-base)] border border-[var(--border-color)] rounded text-[var(--text-primary)] text-xs"
                          >
                            <option value="admin">admin</option>
                            <option value="manager">manager</option>
                            <option value="member">member</option>
                          </select>
                        )}
                      </td>
                      <td className="py-2 pr-4 text-[var(--text-secondary)]">
                        {m.role !== 'member' ? (
                          <span className="text-[var(--text-faint)]">—</span>
                        ) : isEditing ? (
                          <div className="min-w-[180px]">
                            {managerCandidates.length === 0 ? (
                              <p className="text-xs text-[var(--text-faint)]">先に manager/admin を作成してください</p>
                            ) : (
                              managerCandidates.map((c) => (
                                <label key={c.userId} className="flex items-center gap-2 text-xs py-0.5 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={editingManagerIds.includes(c.userId)}
                                    onChange={() => toggleManagerId(c.userId)}
                                  />
                                  <span>{c.email || c.name || c.userId}<span className="text-[var(--text-faint)]"> ({c.role})</span></span>
                                </label>
                              ))
                            )}
                            <div className="mt-1 whitespace-nowrap">
                              <button onClick={() => handleSaveManagers(m.userId)} disabled={busy} className="text-xs text-[var(--text-link)] mr-3">保存</button>
                              <button onClick={() => { setEditingManagersFor(null); setEditingManagerIds([]); }} disabled={busy} className="text-xs text-[var(--text-faint)]">キャンセル</button>
                            </div>
                          </div>
                        ) : (
                          <span className="whitespace-nowrap">
                            {(m.managerCount ?? 0) === 0 ? (
                              <span className="text-[var(--text-danger)]" title="担当マネージャーが未割当のためコマンド発行不可">⚠️ 未割当</span>
                            ) : (
                              <span>{m.managerCount}人</span>
                            )}
                            <button onClick={() => handleEditManagers(m)} disabled={busy} className="text-xs text-[var(--text-link)] ml-2">編集</button>
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-4 text-[var(--text-secondary)]">
                        {m.role === 'admin' ? (
                          <span className="text-[var(--text-faint)]" title="admin は常に自分で変更できます">— (admin)</span>
                        ) : (
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={m.canOverrideAiSettings}
                              disabled={busy}
                              onChange={(e) => handleToggleAiOverride(m, e.target.checked)}
                            />
                            <span className="text-xs">{m.canOverrideAiSettings ? '許可済み' : 'ロック中'}</span>
                          </label>
                        )}
                      </td>
                      <td className="py-2 pr-4 text-[var(--text-faint)]">{new Date(m.createdAt).toLocaleDateString()}</td>
                      <td className="py-2 text-right whitespace-nowrap">
                        {!m.isSelf && (
                          <button onClick={() => handleRemoveMember(m)} disabled={busy} className="text-xs text-[var(--text-danger)]">削除</button>
                        )}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* アクティビティ監視 */}
          <div>
            <label className="block text-sm font-medium text-[var(--text-secondary)] mb-2">Member Activity（監視）</label>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[var(--text-faint)] border-b border-[var(--border-color)]">
                    <th className="py-2 pr-4">メンバー</th>
                    <th className="py-2 pr-4">最終利用</th>
                    <th className="py-2 pr-4">セッション</th>
                    <th className="py-2 pr-4">ビルド</th>
                    <th className="py-2">オンライン</th>
                  </tr>
                </thead>
                <tbody>
                  {activity.map((a) => (
                    <tr
                      key={a.userId}
                      className="border-b border-[var(--border-color)] cursor-pointer hover:bg-[var(--bg-secondary)]"
                      role="button"
                      tabIndex={0}
                      onClick={() => navigate(`/activity?userId=${a.userId}`)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          navigate(`/activity?userId=${a.userId}`);
                        }
                      }}
                    >
                      <td className="py-2 pr-4 text-[var(--text-primary)]">{a.email || a.name || a.userId}</td>
                      <td className="py-2 pr-4 text-[var(--text-faint)]">{a.lastActiveAt ? new Date(a.lastActiveAt).toLocaleString() : '—'}</td>
                      <td className="py-2 pr-4 text-[var(--text-secondary)]">{a.sessionCount}</td>
                      <td className="py-2 pr-4 text-[var(--text-secondary)]">{a.buildCount}</td>
                      <td className="py-2 text-[var(--text-secondary)]">{a.onlineMachines > 0 ? `🟢 ${a.onlineMachines}` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* 監査ログ（統制 v3 #270、誰がいつ誰の会話を閲覧・要約したか） */}
          <div>
            <button
              type="button"
              onClick={() => setAuditOpen((v) => !v)}
              className="flex items-center gap-2 text-sm font-medium text-[var(--text-secondary)] mb-2"
            >
              <span>{auditOpen ? '▼' : '▶'}</span>
              <span>Supervision Audit Log（閲覧監査ログ）</span>
              <span className="text-xs text-[var(--text-faint)]">{auditLogs.length}件</span>
            </button>
            {auditOpen && (
              <div className="overflow-x-auto">
                {auditLogs.length === 0 ? (
                  <p className="text-xs text-[var(--text-faint)]">まだ閲覧記録はありません。</p>
                ) : (
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-[var(--text-faint)] border-b border-[var(--border-color)]">
                        <th className="py-2 pr-4">日時</th>
                        <th className="py-2 pr-4">閲覧者</th>
                        <th className="py-2 pr-4">対象</th>
                        <th className="py-2">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditLogs.map((log) => (
                        <tr key={log.id} className="border-b border-[var(--border-color)]">
                          <td className="py-2 pr-4 text-[var(--text-faint)] whitespace-nowrap">{new Date(log.createdAt).toLocaleString()}</td>
                          <td className="py-2 pr-4 text-[var(--text-primary)]">{log.viewer.email || log.viewer.name || log.viewer.email || '—'}</td>
                          <td className="py-2 pr-4 text-[var(--text-secondary)]">{log.target.email || log.target.name || '—'}</td>
                          <td className="py-2 text-[var(--text-secondary)]">
                            {log.action === 'view_sessions' ? (
                              <button
                                type="button"
                                onClick={() => navigate(`/activity?userId=${log.targetUserId}`)}
                                className="text-[var(--accent-color,#3b82f6)] hover:underline"
                              >
                                会話一覧を閲覧
                              </button>
                            ) : log.action === 'view_messages' ? '会話全文を閲覧'
                              : log.action === 'summarize' ? 'AI 要約を生成'
                              : log.action}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 高辻ナレッジ サイクル3: ナレッジ権限（admin/manager のみ。member・組織なしは自己判定で非表示） */}
      {organization && (
        <div className="mt-6 pt-6 border-t border-[var(--border-color)]">
          <ClearanceAdminSection />
        </div>
      )}
    </div>
  );
}

export function SettingsPage() {
  const { user } = useAuth();
  const { language, setLanguage, t } = useLanguage();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabRefs = useRef<Partial<Record<SettingsTab, HTMLButtonElement>>>({});

  // システム管理者（このホストの運用者）のみ System タブを表示する（#367）。
  // 組織ロールとは別軸のため user.isSystemAdmin（サーバーの allowlist 判定）のみを見る。
  const isSystemAdmin = user?.isSystemAdmin === true;
  const visibleTabs = useMemo(
    () => SETTINGS_TABS.filter((tab) => tab.id !== 'system' || isSystemAdmin),
    [isSystemAdmin]
  );

  const requestedTab = searchParams.get('tab');
  const activeTab: SettingsTab =
    isSettingsTab(requestedTab) && visibleTabs.some((tab) => tab.id === requestedTab)
      ? requestedTab
      : 'general';

  // 組織が共有リンクの保存期間を指定しているか（指定中は個人欄を無効化する）。
  // 組織タブで変更した直後にも反映されるよう、一般タブを開くたびに読み直す。
  const [orgShareTtlDays, setOrgShareTtlDays] = useState<number | null>(null);
  useEffect(() => {
    if (activeTab !== 'general') return;
    orgApi.getFeatures()
      .then((r) => setOrgShareTtlDays(r.controlEnabled && typeof r.orgValues.shareTtlDays === 'number' ? r.orgValues.shareTtlDays : null))
      .catch(() => setOrgShareTtlDays(null));
  }, [activeTab]);

  const selectTab = (tab: SettingsTab) => {
    const next = new URLSearchParams(searchParams);
    if (tab === 'general') next.delete('tab');
    else next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % visibleTabs.length;
    if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + visibleTabs.length) % visibleTabs.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = visibleTabs.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = visibleTabs[nextIndex].id;
    selectTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };
  const [data, setData] = useState<Record<string, string>>({});
  const [linkedPlatforms, setLinkedPlatforms] = useState<LinkedPlatform[]>([]);
  const [serviceStatus, setServiceStatus] = useState<ServiceStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [savingLanguage, setSavingLanguage] = useState(false);

  const handleLanguageChange = async (value: 'en' | 'ja') => {
    setSavingLanguage(true);
    setError('');
    try {
      await setLanguage(value);
    } catch {
      setError(t('settings.language.saveFailed'));
    } finally {
      setSavingLanguage(false);
    }
  };

  // API キー入力用のステート（キー名 → 入力値）
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({});

  // AI モデル設定のカスタム入力ドラフト（キー名 → 未保存の入力値）。#309
  // select で「カスタム…」を選んだ、またはカタログ外の値が既に保存されている場合にテキスト入力を表示する
  const [modelCustomDrafts, setModelCustomDrafts] = useState<Record<string, string>>({});

  // #372: 組織AIデフォルト（右カラム）。組織未所属なら null のまま
  const { organization: orgInfo } = useOrganization();
  const [orgAiDefaults, setOrgAiDefaults] = useState<OrgAiModelDefaults>({});
  const [orgAiCanOverride, setOrgAiCanOverride] = useState(true);
  const [orgAiLoaded, setOrgAiLoaded] = useState(false);
  // 組織プロバイダー強制サイクル: キルスイッチ（DEVRELAY_ORG_PROVIDER_DEFAULTS）の状態。
  // false のときはプロバイダー側のロック表示（🔒 組織既定・disabled）を一切出してはいけない
  // （実際には効いていないロックを画面が表示する嘘を防ぐ）。モデル側には影響しない。
  const [orgProviderControlEnabled, setOrgProviderControlEnabled] = useState(true);
  // 組織デフォルト編集（admin のみ）のカスタム入力ドラフト
  const [orgModelCustomDrafts, setOrgModelCustomDrafts] = useState<Record<string, string>>({});

  const loadOrgAiDefaults = async () => {
    try {
      const r = await orgApi.getAiDefaults();
      setOrgAiDefaults(r.aiModelDefaults);
      setOrgAiCanOverride(r.canOverrideAiSettings);
      setOrgProviderControlEnabled(r.providerControlEnabled);
    } catch {
      // 組織未所属（404）等はロック無しとして扱う
      setOrgAiDefaults({});
      setOrgAiCanOverride(true);
      setOrgProviderControlEnabled(true);
    } finally {
      setOrgAiLoaded(true);
    }
  };

  /** 指定キーが組織AIデフォルトでロックされているか（#372） */
  const isModelKeyLocked = (key: string): boolean => !orgAiCanOverride && !!orgAiDefaults[key];

  /** 表示・編集に使う実効値（ロック中は組織既定を優先表示） */
  const effectiveModelValue = (key: string): string => (isModelKeyLocked(key) ? orgAiDefaults[key] : (data[key] || ''));

  /** 指定の AI プロバイダー設定キーが組織AIデフォルトでロックされているか（組織プロバイダー強制サイクル）。
   * キルスイッチが OFF のときは常に false（モデル側の isModelKeyLocked とは別に判定する）。 */
  const isProviderKeyLocked = (key: string): boolean => orgProviderControlEnabled && isModelKeyLocked(key);

  /** プロバイダー選択の表示・編集に使う実効値（ロック中は組織既定を優先表示、PROVIDER_OPTIONS に
   * 無い値にならないよう常に 'none' にフォールバックする） */
  const effectiveProviderValue = (key: string): string =>
    (isProviderKeyLocked(key) ? orgAiDefaults[key] : data[key]) || 'none';

  // Bot Token 入力
  const [discordToken, setDiscordToken] = useState('');
  const [telegramToken, setTelegramToken] = useState('');
  const [linkCode, setLinkCode] = useState('');
  const [linking, setLinking] = useState(false);
  const [unlinking, setUnlinking] = useState<string | null>(null);

  // Personal Access Token（#271）
  const [patList, setPatList] = useState<PersonalAccessTokenInfo[]>([]);
  const [patName, setPatName] = useState('');
  const [patCreating, setPatCreating] = useState(false);
  const [patRevoking, setPatRevoking] = useState<string | null>(null);
  /** 発行直後の平文トークン（1回のみ表示、画面離脱で消失） */
  const [patNewToken, setPatNewToken] = useState<string | null>(null);
  const [patCopied, setPatCopied] = useState(false);

  // 通知音設定
  const [soundEnabled, setSoundEnabled] = useState(() => isNotificationSoundEnabled());

  // チャット右パネル（DocPanel）のタブ表示設定
  const [docPanel, setDocPanel] = useState<DocPanelSettings>(getDocPanelSettings);
  /** DocPanel の指定タブの ON/OFF を切り替えて即保存 */
  const toggleDocPanel = (key: keyof DocPanelSettings) => {
    const next = { ...docPanel, [key]: !docPanel[key] };
    setDocPanel(next);
    setDocPanelSettings(next); // localStorage 保存 + ChatPage へイベント通知
  };

  // チャット表示設定（localStorage）
  const fallbackName = user?.name || user?.email || 'User';
  const [chatDisplay, setChatDisplay] = useState<ChatDisplaySettings>(() => {
    try {
      const raw = localStorage.getItem(CHAT_DISPLAY_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          userName: p.userName || fallbackName,
          userColor: p.userColor || DEFAULT_USER_COLOR,
          userAvatar: p.userAvatar || undefined,
          aiName: p.aiName || 'DevRelay',
          aiColor: p.aiColor || DEFAULT_AI_COLOR,
          aiAvatar: p.aiAvatar || undefined,
        };
      }
    } catch { /* ignore */ }
    return { userName: fallbackName, userColor: DEFAULT_USER_COLOR, aiName: 'DevRelay', aiColor: DEFAULT_AI_COLOR };
  });

  /** チャット表示設定を保存（localStorage + サーバー） */
  const saveChatDisplay = (updated: ChatDisplaySettings) => {
    setChatDisplay(updated);
    const json = JSON.stringify(updated);
    localStorage.setItem(CHAT_DISPLAY_KEY, json);
    // サーバーにも非同期で保存（fire-and-forget）
    settings.saveChatDisplay(json).catch(() => { /* ignore */ });
  };

  /** チャット表示設定をデフォルトにリセット */
  const resetChatDisplay = () => {
    const defaults: ChatDisplaySettings = { userName: fallbackName, userColor: DEFAULT_USER_COLOR, aiName: 'DevRelay', aiColor: DEFAULT_AI_COLOR };
    saveChatDisplay(defaults);
  };

  // Service restart state（Agent restart は #367 で廃止済み、システム管理者のみ利用可能）
  const [restartingServer, setRestartingServer] = useState(false);

  // Agreement テンプレート
  const [agreementData, setAgreementData] = useState<AgreementTemplateResponse | null>(null);
  const [agreementDraft, setAgreementDraft] = useState('');
  const [agreementSaving, setAgreementSaving] = useState(false);
  const [agreementDirty, setAgreementDirty] = useState(false);

  // Allowed Tools（プランモード許可ツール）
  const [atData, setAtData] = useState<AllowedToolsResponse | null>(null);
  const [atLinuxDraft, setAtLinuxDraft] = useState('');
  const [atWindowsDraft, setAtWindowsDraft] = useState('');
  const [atLinuxDirty, setAtLinuxDirty] = useState(false);
  const [atWindowsDirty, setAtWindowsDirty] = useState(false);
  const [atSaving, setAtSaving] = useState<'linux' | 'windows' | null>(null);

  const loadSettings = async () => {
    try {
      const [settingsResult, platformsResult, agreementResult, atResult, patResult] = await Promise.all([
        settings.get(),
        platforms.list(),
        agreementTemplate.get().catch(() => null),
        allowedTools.get().catch(() => null),
        tokensApi.list().catch(() => ({ tokens: [] })),
      ]);
      setData(settingsResult);
      // サーバーにチャット表示設定があれば localStorage を上書きして反映
      if (settingsResult['chat_display']) {
        try {
          const serverDisplay = JSON.parse(settingsResult['chat_display']);
          const merged: ChatDisplaySettings = {
            userName: serverDisplay.userName || fallbackName,
            userColor: serverDisplay.userColor || DEFAULT_USER_COLOR,
            userAvatar: serverDisplay.userAvatar || undefined,
            aiName: serverDisplay.aiName || 'DevRelay',
            aiColor: serverDisplay.aiColor || DEFAULT_AI_COLOR,
            aiAvatar: serverDisplay.aiAvatar || undefined,
          };
          setChatDisplay(merged);
          localStorage.setItem(CHAT_DISPLAY_KEY, JSON.stringify(merged));
        } catch { /* ignore parse error */ }
      }
      setLinkedPlatforms(platformsResult);
      if (agreementResult) {
        setAgreementData(agreementResult);
        setAgreementDraft(agreementResult.template);
      }
      if (atResult) {
        setAtData(atResult);
        // カスタム値があればそれを、なければデフォルトをテキストエリアに表示
        setAtLinuxDraft((atResult.linux.tools ?? atResult.linux.defaults).join('\n'));
        setAtWindowsDraft((atResult.windows.tools ?? atResult.windows.defaults).join('\n'));
      }
      setPatList(patResult.tokens);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load settings');
    } finally {
      setLoading(false);
    }
  };

  const handleRestartServer = async () => {
    if (!confirm('Are you sure you want to restart the server? This will temporarily disconnect all agents.')) {
      return;
    }

    setRestartingServer(true);
    setError('');
    setSuccess('');

    try {
      await services.restartServer();
      setSuccess('Server restart initiated. The page will reload shortly...');
      setTimeout(() => {
        window.location.reload();
      }, 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to restart server');
      setRestartingServer(false);
    }
  };

  useEffect(() => {
    loadSettings();
    loadOrgAiDefaults();
  }, []);

  // System タブはシステム管理者のみ表示されるため、サービス状態の取得も
  // isSystemAdmin のときだけ行う（非管理者が毎回 403 を踏まないため、#367）。
  useEffect(() => {
    if (!isSystemAdmin) return;
    services.status().then(setServiceStatus).catch(() => setServiceStatus(null));
  }, [isSystemAdmin]);

  /** API キー / Bot Token を保存 */
  const handleSaveApiKey = async (key: string, value: string, displayName: string) => {
    if (!value.trim()) {
      setError(`${displayName} cannot be empty`);
      return;
    }

    setSaving(key);
    setError('');
    setSuccess('');

    try {
      await settings.update(key, value);
      setSuccess(`${displayName} saved successfully`);
      // 入力をクリア
      setKeyInputs((prev) => ({ ...prev, [key]: '' }));
      if (key === 'discord_bot_token') setDiscordToken('');
      if (key === 'telegram_bot_token') setTelegramToken('');
      const result = await settings.get();
      setData(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save setting');
    } finally {
      setSaving(null);
    }
  };

  /** API キー / Bot Token を削除 */
  const handleDeleteApiKey = async (key: string, displayName: string) => {
    setSaving(key);
    setError('');
    setSuccess('');

    try {
      await settings.delete(key);
      setSuccess(`${displayName} removed`);
      const result = await settings.get();
      setData(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove setting');
    } finally {
      setSaving(null);
    }
  };

  /** プロバイダー選択を保存（select 変更時に即座保存） */
  const handleProviderChange = async (key: string, value: string) => {
    setError('');
    setSuccess('');

    try {
      await settings.update(key, value);
      setData((prev) => ({ ...prev, [key]: value }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save provider setting');
    }
  };

  /**
   * AI モデル設定を保存（select 変更時に即座保存）。#309: claude 専用から codex/gemini/devin にも拡張。
   * 空文字（default）選択時はキーを削除して CLI 標準に戻す。
   * `l` コマンドと同じ UserSettings キーを共有するため last-write-wins で整合する。
   */
  const handleModelChange = async (key: string, value: string) => {
    setError('');
    setSuccess('');

    try {
      if (value === '') {
        // (default) 選択 → キー削除で CLI 標準に戻す
        await settings.delete(key);
        setData((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      } else {
        await settings.update(key, value);
        setData((prev) => ({ ...prev, [key]: value }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save model setting');
    }
  };

  /** select で「カスタム…」を選んだ時の処理: 保存はせず、テキスト入力欄を表示するだけ */
  const handleModelSelectChange = (key: string, value: string) => {
    if (value === CUSTOM_MODEL_VALUE) {
      setModelCustomDrafts((prev) => ({ ...prev, [key]: data[key] || '' }));
      return;
    }
    setModelCustomDrafts((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    handleModelChange(key, value);
  };

  /** カスタム入力欄の値を確定保存する */
  const handleModelCustomSave = async (key: string) => {
    const value = (modelCustomDrafts[key] || '').trim();
    if (!value) return;
    await handleModelChange(key, value);
    setModelCustomDrafts((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  /** 組織AIデフォルトを1キー分更新して保存する（admin のみ、#372）。値が空文字ならそのキーをクリアする */
  const handleOrgAiDefaultChange = async (key: string, value: string) => {
    setError('');
    setSuccess('');
    const next = { ...orgAiDefaults, [key]: value };
    if (!value) delete next[key];
    try {
      const r = await orgApi.updateAiDefaults(next);
      setOrgAiDefaults(r.aiModelDefaults);
      setSuccess('組織AIデフォルトを更新しました');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save organization AI default');
    }
  };

  /** 組織AIデフォルトの select で「カスタム…」を選んだ時の処理 */
  const handleOrgModelSelectChange = (key: string, value: string) => {
    if (value === CUSTOM_MODEL_VALUE) {
      setOrgModelCustomDrafts((prev) => ({ ...prev, [key]: orgAiDefaults[key] || '' }));
      return;
    }
    setOrgModelCustomDrafts((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    handleOrgAiDefaultChange(key, value);
  };

  /** 組織AIデフォルトのカスタム入力欄を確定保存する */
  const handleOrgModelCustomSave = async (key: string) => {
    const value = (orgModelCustomDrafts[key] || '').trim();
    if (!value) return;
    await handleOrgAiDefaultChange(key, value);
    setOrgModelCustomDrafts((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleLinkPlatform = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkCode.trim()) return;

    setLinking(true);
    setError('');
    setSuccess('');

    try {
      const result = await platforms.link(linkCode.trim().toUpperCase());
      const platformName = result.platformName
        ? ` (${result.platformName})`
        : '';
      setSuccess(`${getPlatformDisplayName(result.platform)}${platformName} linked successfully!`);
      setLinkCode('');
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to link platform');
    } finally {
      setLinking(false);
    }
  };

  const handleUnlinkPlatform = async (platform: string) => {
    if (!confirm(`Are you sure you want to unlink ${getPlatformDisplayName(platform)}?`)) {
      return;
    }

    setUnlinking(platform);
    setError('');
    setSuccess('');

    try {
      await platforms.unlink(platform);
      setSuccess(`${getPlatformDisplayName(platform)} unlinked`);
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlink platform');
    } finally {
      setUnlinking(null);
    }
  };

  /** Agreement テンプレートを保存 */
  const handleSaveAgreement = async () => {
    if (!agreementDraft.trim()) {
      setError('Agreement template cannot be empty');
      return;
    }

    setAgreementSaving(true);
    setError('');
    setSuccess('');

    try {
      await agreementTemplate.update(agreementDraft);
      setSuccess('Agreement template saved successfully');
      setAgreementData(prev => prev ? { ...prev, template: agreementDraft, isCustom: true } : prev);
      setAgreementDirty(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save agreement template');
    } finally {
      setAgreementSaving(false);
    }
  };

  /** Agreement テンプレートをデフォルトにリセット */
  const handleResetAgreement = async () => {
    if (!confirm('Reset the Agreement template to default? Your customizations will be lost.')) {
      return;
    }

    setAgreementSaving(true);
    setError('');
    setSuccess('');

    try {
      const result = await agreementTemplate.reset();
      setAgreementDraft(result.template);
      setAgreementData(prev => prev ? { ...prev, template: result.template, isCustom: false } : prev);
      setAgreementDirty(false);
      setSuccess('Agreement template reset to default');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset agreement template');
    } finally {
      setAgreementSaving(false);
    }
  };

  /** Allowed Tools を保存（テキストエリアの内容を1行1コマンドでパースして配列化） */
  const handleSaveAllowedTools = async (os: 'linux' | 'windows') => {
    const draft = os === 'linux' ? atLinuxDraft : atWindowsDraft;
    const tools = draft.split('\n').map(l => l.trim()).filter(l => l.length > 0);

    setAtSaving(os);
    setError('');
    setSuccess('');

    try {
      await allowedTools.update(os, tools);
      setSuccess(`Allowed tools (${os}) saved successfully`);
      if (os === 'linux') {
        setAtLinuxDirty(false);
        setAtData(prev => prev ? { ...prev, linux: { ...prev.linux, tools } } : prev);
      } else {
        setAtWindowsDirty(false);
        setAtData(prev => prev ? { ...prev, windows: { ...prev.windows, tools } } : prev);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to save allowed tools (${os})`);
    } finally {
      setAtSaving(null);
    }
  };

  /** Allowed Tools をデフォルトにリセット */
  const handleResetAllowedTools = async (os: 'linux' | 'windows') => {
    if (!confirm(`Reset ${os} allowed tools to default?`)) return;

    setAtSaving(os);
    setError('');
    setSuccess('');

    try {
      await allowedTools.update(os, null);
      const defaults = os === 'linux' ? atData?.linux.defaults : atData?.windows.defaults;
      const defaultText = (defaults ?? []).join('\n');
      if (os === 'linux') {
        setAtLinuxDraft(defaultText);
        setAtLinuxDirty(false);
        setAtData(prev => prev ? { ...prev, linux: { ...prev.linux, tools: null } } : prev);
      } else {
        setAtWindowsDraft(defaultText);
        setAtWindowsDirty(false);
        setAtData(prev => prev ? { ...prev, windows: { ...prev.windows, tools: null } } : prev);
      }
      setSuccess(`Allowed tools (${os}) reset to default`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to reset allowed tools (${os})`);
    } finally {
      setAtSaving(null);
    }
  };

  const getPlatformDisplayName = (platform: string): string => {
    const names: Record<string, string> = {
      discord: 'Discord',
      telegram: 'Telegram',
      line: 'LINE',
      slack: 'Slack',
    };
    return names[platform] || platform;
  };

  const getPlatformIcon = (platform: string): string => {
    const icons: Record<string, string> = {
      discord: '🎮',
      telegram: '✈️',
      line: '💬',
      slack: '💼',
    };
    return icons[platform] || '🔗';
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-[var(--text-muted)]">Loading...</div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-[var(--text-primary)]">{t('settings.title')}</h1>

      {error && (
        <div className="bg-[var(--bg-danger)] border border-[var(--border-danger)] text-[var(--text-danger)] px-4 py-3 rounded">
          {error}
        </div>
      )}

      {success && (
        <div className="bg-green-500/20 border border-green-500 text-[var(--text-success)] px-4 py-3 rounded">
          {success}
        </div>
      )}

      <div
        role="tablist"
        aria-label={t('settings.title')}
        className="flex gap-1 overflow-x-auto rounded-lg border border-[var(--border-color)] bg-[var(--bg-secondary)] p-1"
      >
        {visibleTabs.map((tab, index) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(node) => { tabRefs.current[tab.id] = node ?? undefined; }}
              id={`settings-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`settings-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => selectTab(tab.id)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              className={`shrink-0 rounded-md px-3 py-2 text-sm font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)] ${
                selected
                  ? 'bg-[var(--bg-base)] text-[var(--text-primary)] shadow-sm'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-tertiary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span aria-hidden="true" className="mr-1.5">{tab.icon}</span>
              {t(tab.labelKey)}
            </button>
          );
        })}
      </div>

      <div id="settings-panel-general" role="tabpanel" aria-labelledby="settings-tab-general" hidden={activeTab !== 'general'} className="space-y-6">
      <div className="bg-[var(--bg-secondary)] rounded-lg p-6">
        <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-2">{t('settings.language.title')}</h2>
        <p className="text-[var(--text-muted)] text-sm mb-4">{t('settings.language.description')}</p>
        <select
          aria-label={t('settings.language.title')}
          value={language}
          disabled={savingLanguage}
          onChange={(event) => handleLanguageChange(event.target.value as 'en' | 'ja')}
          className="w-full max-w-xs bg-[var(--input-bg)] text-[var(--text-primary)] rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)] disabled:opacity-50"
        >
          <option value="en">{t('settings.language.english')}</option>
          <option value="ja">{t('settings.language.japanese')}</option>
        </select>
      </div>
      <div className="bg-[var(--bg-secondary)] rounded-lg p-6">
        <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-2">{t('settings.managerRedirect.title')}</h2>
        <p className="text-[var(--text-muted)] text-sm mb-4">{t('settings.managerRedirect.description')}</p>
        <label className="flex items-center gap-2 text-sm text-[var(--text-primary)]">
          <input
            type="checkbox"
            checked={data.managerRedirect === 'true'}
            disabled={saving === 'managerRedirect'}
            onChange={async (event) => {
              const newValue = event.target.checked ? 'true' : 'false';
              setSaving('managerRedirect');
              setError('');
              try {
                await settings.update('managerRedirect', newValue);
                setData((prev) => ({ ...prev, managerRedirect: newValue }));
                setSuccess(t('settings.managerRedirect.saved'));
              } catch {
                setError(t('settings.managerRedirect.saveFailed'));
              } finally {
                setSaving(null);
              }
            }}
            className="w-4 h-4"
          />
          {data.managerRedirect === 'true' ? t('common.enabled') : t('common.disabled')}
        </label>
      </div>
      <div className="bg-[var(--bg-secondary)] rounded-lg p-6">
        <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-2">{t('settings.shareTtl.title')}</h2>
        <p className="text-[var(--text-muted)] text-sm mb-4">{t('settings.shareTtl.description')}</p>
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={1}
            max={365}
            placeholder={t('settings.shareTtl.placeholder')}
            aria-label={t('settings.shareTtl.title')}
            defaultValue={data.response_share_ttl_days ?? ''}
            disabled={saving === 'response_share_ttl_days' || orgShareTtlDays !== null}
            onBlur={async (event) => {
              const raw = event.target.value.trim();
              setError('');
              setSuccess('');
              setSaving('response_share_ttl_days');
              try {
                if (!raw) {
                  await settings.delete('response_share_ttl_days');
                  setData((prev) => ({ ...prev, response_share_ttl_days: '' }));
                } else {
                  await settings.update('response_share_ttl_days', raw);
                  setData((prev) => ({ ...prev, response_share_ttl_days: raw }));
                }
                setSuccess(t('settings.shareTtl.saved'));
              } catch {
                setError(t('settings.shareTtl.saveFailed'));
              } finally {
                setSaving(null);
              }
            }}
            className="w-28 bg-[var(--input-bg)] text-[var(--text-primary)] rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)] disabled:opacity-50"
          />
          <span className="text-sm text-[var(--text-muted)]">{t('settings.shareTtl.unit')}</span>
        </div>
        {orgShareTtlDays !== null && (
          // 組織が指定している間は個人の値が使われないため、黙って効かない欄にしない
          <p className="text-xs text-[var(--text-faint)] mt-2">{t('settings.shareTtl.orgLocked').replace('{days}', String(orgShareTtlDays))}</p>
        )}
      </div>
      </div>

      {/* Enterprise（組織）Section */}
      <div id="settings-panel-organization" role="tabpanel" aria-labelledby="settings-tab-organization" hidden={activeTab !== 'organization'}>
        <EnterpriseSection userEmail={user?.email ?? null} />
      </div>

      {/* API Keys Section — 3 社分のキー入力 */}
      <div id="settings-panel-ai" role="tabpanel" aria-labelledby="settings-tab-ai" hidden={activeTab !== 'ai'} className="bg-[var(--bg-secondary)] rounded-lg p-6">
        <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-4">API Keys</h2>
        <p className="text-[var(--text-muted)] text-sm mb-6">
          Configure API keys for AI features. Keys are encrypted and stored securely.
        </p>

        <div className="space-y-6">
          {API_KEY_FIELDS.map((field) => (
            <div key={field.key}>
              <label className="block text-sm font-medium text-[var(--text-secondary)] mb-2">
                {field.label}
              </label>
              <p className="text-[var(--text-faint)] text-xs mb-2">
                {field.description}{' '}
                <a
                  href={field.linkUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[var(--text-link)] hover:opacity-80"
                >
                  {field.linkText}
                </a>
              </p>

              {data[field.key] ? (
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                  <code className="flex-1 bg-[var(--bg-tertiary)] px-3 py-2 rounded text-[var(--text-secondary)] text-sm break-all">
                    {data[field.key]}
                  </code>
                  <button
                    onClick={() => handleDeleteApiKey(field.key, field.label)}
                    disabled={saving === field.key}
                    className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded disabled:opacity-50 w-full sm:w-auto"
                  >
                    {saving === field.key ? 'Removing...' : 'Remove'}
                  </button>
                </div>
              ) : (
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                  <input
                    type="password"
                    value={keyInputs[field.key] || ''}
                    onChange={(e) => setKeyInputs((prev) => ({ ...prev, [field.key]: e.target.value }))}
                    placeholder={field.placeholder}
                    className="flex-1 px-3 py-2 bg-[var(--input-bg)] border border-[var(--border-color)] rounded text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)]"
                  />
                  <button
                    onClick={() => handleSaveApiKey(field.key, keyInputs[field.key] || '', field.label)}
                    disabled={saving === field.key || !keyInputs[field.key]}
                    className="px-4 py-2 bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] text-white rounded disabled:opacity-50 w-full sm:w-auto"
                  >
                    {saving === field.key ? 'Saving...' : 'Save'}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* API Tokens Section — Personal Access Token (#271) */}
      <div id="settings-panel-integrations" role="tabpanel" aria-labelledby="settings-tab-integrations" hidden={activeTab !== 'integrations'} className="bg-[var(--bg-secondary)] rounded-lg p-6">
        {/* Backlog 連携（2026-11-21）: 外部サービス連携なので「連携」タブの先頭に置く（接続・使うプロジェクト・段階と状態の対応） */}
        <BacklogSettingsSection />
        <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-4">API Tokens</h2>
        <p className="text-[var(--text-muted)] text-sm mb-4">
          Personal Access Tokens for MCP endpoints. Use these for scripts, CI/CD, or automation.
        </p>

        {/* 発行直後の平文トークン表示（1回のみ） */}
        {patNewToken && (
          <div className="mb-4 p-4 bg-[var(--bg-tertiary)] border border-[var(--accent-blue)] rounded">
            <p className="text-sm font-medium text-[var(--text-primary)] mb-2">
              Token created successfully
            </p>
            <code className="block bg-[var(--bg-base)] px-3 py-2 rounded text-sm text-[var(--text-primary)] break-all mb-2 select-all">
              {patNewToken}
            </code>
            <div className="flex items-center gap-3">
              <button
                onClick={() => { navigator.clipboard.writeText(patNewToken); setPatCopied(true); setTimeout(() => setPatCopied(false), 2000); }}
                className="px-3 py-1 bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] text-white rounded text-sm"
              >
                {patCopied ? 'Copied!' : 'Copy'}
              </button>
              <button
                onClick={() => { setPatNewToken(null); setPatCopied(false); }}
                className="px-3 py-1 text-[var(--text-faint)] hover:text-[var(--text-secondary)] text-sm"
              >
                Dismiss
              </button>
            </div>
            <p className="text-xs text-[var(--text-danger)] mt-2">
              This token will not be shown again. Copy it now.
            </p>
          </div>
        )}

        {/* 発行フォーム */}
        <div className="flex flex-col sm:flex-row sm:items-end gap-2 sm:gap-4 mb-4">
          <div className="flex-1">
            <label className="block text-sm font-medium text-[var(--text-secondary)] mb-1">Token name</label>
            <input
              type="text"
              value={patName}
              onChange={(e) => setPatName(e.target.value)}
              placeholder="e.g. CI/CD, automation script"
              className="w-full px-3 py-2 bg-[var(--input-bg)] border border-[var(--border-color)] rounded text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)]"
            />
          </div>
          <button
            onClick={async () => {
              if (!patName.trim()) return;
              setPatCreating(true);
              try {
                const result = await tokensApi.create(patName.trim());
                setPatNewToken(result.token);
                setPatName('');
                const updated = await tokensApi.list();
                setPatList(updated.tokens);
              } catch (e) {
                setError(e instanceof Error ? e.message : 'Failed to create token');
              } finally {
                setPatCreating(false);
              }
            }}
            disabled={patCreating || !patName.trim()}
            className="px-4 py-2 bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] text-white rounded disabled:opacity-50 w-full sm:w-auto"
          >
            {patCreating ? 'Creating...' : 'Create Token'}
          </button>
        </div>

        {/* トークン一覧 */}
        {patList.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[var(--text-faint)] border-b border-[var(--border-color)]">
                  <th className="py-2 pr-4">Name</th>
                  <th className="py-2 pr-4">Created</th>
                  <th className="py-2 pr-4">Last Used</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {patList.map((pat) => (
                  <tr key={pat.id} className={`border-b border-[var(--border-color)] ${pat.revokedAt ? 'opacity-50' : ''}`}>
                    <td className="py-2 pr-4 text-[var(--text-primary)]">{pat.name}</td>
                    <td className="py-2 pr-4 text-[var(--text-faint)] whitespace-nowrap">{new Date(pat.createdAt).toLocaleDateString()}</td>
                    <td className="py-2 pr-4 text-[var(--text-faint)] whitespace-nowrap">
                      {pat.lastUsedAt ? new Date(pat.lastUsedAt).toLocaleString() : '—'}
                    </td>
                    <td className="py-2 text-right whitespace-nowrap">
                      {pat.revokedAt ? (
                        <span className="text-xs text-[var(--text-faint)]">Revoked</span>
                      ) : (
                        <button
                          onClick={async () => {
                            if (!confirm(`Revoke token "${pat.name}"? This cannot be undone.`)) return;
                            setPatRevoking(pat.id);
                            try {
                              await tokensApi.revoke(pat.id);
                              const updated = await tokensApi.list();
                              setPatList(updated.tokens);
                            } catch (e) {
                              setError(e instanceof Error ? e.message : 'Failed to revoke token');
                            } finally {
                              setPatRevoking(null);
                            }
                          }}
                          disabled={patRevoking === pat.id}
                          className="text-xs text-[var(--text-danger)] hover:opacity-80 disabled:opacity-50"
                        >
                          {patRevoking === pat.id ? 'Revoking...' : 'Revoke'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* AI Provider Settings Section — 機能ごとのプロバイダー選択 + 組織デフォルト2カラム化（組織プロバイダー強制サイクル） */}
      <div hidden={activeTab !== 'ai'} className="bg-[var(--bg-secondary)] rounded-lg p-6">
        <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-4">AI Provider Settings</h2>
        <p className="text-[var(--text-muted)] text-sm mb-4">
          Select which AI provider to use for each feature. The corresponding API key must be configured above.
        </p>

        {orgProviderControlEnabled && orgAiLoaded && !!orgInfo && !orgAiCanOverride && (
          <div className="mb-6 px-3 py-2 rounded bg-[var(--bg-base)] border border-[var(--border-color)] text-xs text-[var(--text-muted)]">
            🔒 この組織では AI プロバイダー設定が管理者によりロックされています。組織デフォルトが設定されている項目は変更できません。個別に変更を許可するよう管理者に依頼してください。
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          {/* 左カラム: 個人設定 */}
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)] mb-4">個人設定</h3>
            <div className="space-y-6">
              {PROVIDER_SELECTS.map((field) => {
                const locked = isProviderKeyLocked(field.key);
                return (
                  <div key={field.key}>
                    <label className="block text-sm font-medium text-[var(--text-secondary)] mb-1">
                      {field.label}
                      {locked && <span className="ml-2 text-xs text-[var(--text-faint)]">🔒 組織既定</span>}
                    </label>
                    <p className="text-[var(--text-faint)] text-xs mb-2">{field.description}</p>
                    <select
                      value={effectiveProviderValue(field.key)}
                      disabled={locked}
                      onChange={(e) => handleProviderChange(field.key, e.target.value)}
                      className="w-full sm:w-64 px-3 py-2 bg-[var(--input-bg)] border border-[var(--border-color)] rounded text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)] disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      {PROVIDER_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 右カラム: 組織デフォルト（組織プロバイダー強制サイクル） */}
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)] mb-4">組織デフォルト</h3>
            {!orgInfo ? (
              <p className="text-sm text-[var(--text-faint)]">組織に所属していないため、組織デフォルトは適用されません。</p>
            ) : !orgProviderControlEnabled ? (
              <p className="text-sm text-[var(--text-faint)]">このサーバーでは AI プロバイダーの組織強制が無効化されています（管理者向け: `DEVRELAY_ORG_PROVIDER_DEFAULTS=0`）。</p>
            ) : orgInfo.role === 'admin' ? (
              <>
                <p className="text-[var(--text-faint)] text-xs mb-4">
                  ここで設定した値が、個別許可のないメンバーの既定値になります（未設定のメンバーにも適用されます）。メンバーごとの個別許可は Enterprise タブから設定できます。
                </p>
                <div className="space-y-6">
                  {PROVIDER_SELECTS.map((field) => (
                    <div key={field.key}>
                      <label className="block text-sm font-medium text-[var(--text-secondary)] mb-1">{field.label}</label>
                      <select
                        value={orgAiDefaults[field.key] || ''}
                        onChange={(e) => handleOrgAiDefaultChange(field.key, e.target.value)}
                        className="w-full sm:w-64 px-3 py-2 bg-[var(--input-bg)] border border-[var(--border-color)] rounded text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)]"
                      >
                        <option value="">(未設定) — 個人設定に従う</option>
                        {PROVIDER_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <>
                <p className="text-[var(--text-faint)] text-xs mb-4">
                  組織管理者が設定したデフォルトです。
                  {orgAiCanOverride ? '個別に上書きが許可されているため、左の個人設定が優先されます。' : '変更するには管理者に個別許可を依頼してください。'}
                </p>
                <div className="space-y-1 text-sm">
                  {PROVIDER_SELECTS.map((field) => {
                    const v = orgAiDefaults[field.key];
                    return (
                      <div key={field.key} className="flex items-center justify-between gap-4 text-[var(--text-secondary)]">
                        <span>{field.label}</span>
                        <span className="text-[var(--text-faint)] truncate">{v || '(未設定)'}</span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* AI Model Settings Section — ツール別・plan/exec 別のデフォルトモデル選択（#309）+ 組織AIデフォルト2カラム化（#372） */}
      <div hidden={activeTab !== 'ai'} className="bg-[var(--bg-secondary)] rounded-lg p-6">
        <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-4">AI Model Settings</h2>
        <p className="text-[var(--text-muted)] text-sm mb-4">
          Plan / Exec モードで使用する AI モデルのデフォルトを AI ツールごとに設定します。
          チャットの <code className="px-1 rounded bg-[var(--input-bg)]">l me:…</code> でも変更でき、同じ設定を共有します（後から変更した方が優先）。プロジェクトやスレッドでモデルを固定している場合は、そちらが優先されます。
          候補にないモデル ID は「カスタム…」から自由入力できます。
        </p>

        {orgAiLoaded && !!orgInfo && !orgAiCanOverride && (
          <div className="mb-6 px-3 py-2 rounded bg-[var(--bg-base)] border border-[var(--border-color)] text-xs text-[var(--text-muted)]">
            🔒 この組織では AI モデル設定が管理者によりロックされています。組織デフォルトが設定されている項目は変更できません。個別に変更を許可するよう管理者に依頼してください。
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          {/* 左カラム: 個人設定 */}
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)] mb-4">個人設定</h3>
            <div className="space-y-8">
              {MODEL_SELECTABLE_AI_TOOLS.map((tool) => (
                <div key={tool}>
                  <h4 className="text-sm font-semibold text-[var(--text-primary)] mb-3">{AI_TOOL_NAMES[tool] || tool}</h4>
                  <div className="space-y-4 sm:pl-2">
                    {(['plan', 'exec'] as const).map((mode) => {
                      const key = modelSettingKey(tool, mode);
                      const catalog = AI_MODEL_CATALOG[tool];
                      const locked = isModelKeyLocked(key);
                      const currentValue = effectiveModelValue(key);
                      const isCustomDraftOpen = key in modelCustomDrafts;
                      const isCatalogValue = currentValue === '' || catalog.some((m) => m.id === currentValue);
                      const selectValue = isCustomDraftOpen ? CUSTOM_MODEL_VALUE : (isCatalogValue ? currentValue : CUSTOM_MODEL_VALUE);

                      return (
                        <div key={key}>
                          <label className="block text-sm font-medium text-[var(--text-secondary)] mb-1">
                            {mode === 'plan' ? 'Plan モード' : 'Exec モード'}
                            {locked && <span className="ml-2 text-xs text-[var(--text-faint)]">🔒 組織既定</span>}
                          </label>
                          <p className="text-[var(--text-faint)] text-xs mb-2">
                            {mode === 'plan' ? 'プランモードで使用するモデル' : '実行モードで使用するモデル'}
                          </p>
                          <select
                            value={selectValue}
                            disabled={locked}
                            onChange={(e) => handleModelSelectChange(key, e.target.value)}
                            className="w-full sm:w-72 px-3 py-2 bg-[var(--input-bg)] border border-[var(--border-color)] rounded text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)] disabled:opacity-60 disabled:cursor-not-allowed"
                          >
                            <option value="">(default) — CLI 標準</option>
                            {catalog.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.name}（{opt.description}）
                              </option>
                            ))}
                            <option value={CUSTOM_MODEL_VALUE}>カスタム…</option>
                          </select>
                          {!locked && selectValue === CUSTOM_MODEL_VALUE && (
                            <div className="flex gap-2 mt-2 w-full sm:w-72">
                              <input
                                type="text"
                                value={modelCustomDrafts[key] ?? (isCatalogValue ? '' : currentValue)}
                                onChange={(e) => setModelCustomDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
                                onKeyDown={(e) => { if (e.key === 'Enter') handleModelCustomSave(key); }}
                                placeholder="モデル ID を入力"
                                className="flex-1 px-3 py-2 bg-[var(--input-bg)] border border-[var(--border-color)] rounded text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)]"
                              />
                              <button
                                type="button"
                                onClick={() => handleModelCustomSave(key)}
                                className="px-3 py-2 bg-[var(--accent-blue)] text-white rounded text-sm hover:opacity-90"
                              >
                                適用
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 右カラム: 組織デフォルト（#372） */}
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)] mb-4">組織デフォルト</h3>
            {!orgInfo ? (
              <p className="text-sm text-[var(--text-faint)]">組織に所属していないため、組織デフォルトは適用されません。</p>
            ) : orgInfo.role === 'admin' ? (
              <>
                <p className="text-[var(--text-faint)] text-xs mb-4">
                  ここで設定した値が、個別許可のないメンバーの既定値になります。メンバーごとの個別許可は Enterprise タブから設定できます。
                </p>
                <div className="space-y-8">
                  {MODEL_SELECTABLE_AI_TOOLS.map((tool) => (
                    <div key={tool}>
                      <h4 className="text-sm font-semibold text-[var(--text-primary)] mb-3">{AI_TOOL_NAMES[tool] || tool}</h4>
                      <div className="space-y-4 sm:pl-2">
                        {(['plan', 'exec'] as const).map((mode) => {
                          const key = modelSettingKey(tool, mode);
                          const catalog = AI_MODEL_CATALOG[tool];
                          const currentValue = orgAiDefaults[key] || '';
                          const isCustomDraftOpen = key in orgModelCustomDrafts;
                          const isCatalogValue = currentValue === '' || catalog.some((m) => m.id === currentValue);
                          const selectValue = isCustomDraftOpen ? CUSTOM_MODEL_VALUE : (isCatalogValue ? currentValue : CUSTOM_MODEL_VALUE);

                          return (
                            <div key={key}>
                              <label className="block text-sm font-medium text-[var(--text-secondary)] mb-1">
                                {mode === 'plan' ? 'Plan モード' : 'Exec モード'}
                              </label>
                              <select
                                value={selectValue}
                                onChange={(e) => handleOrgModelSelectChange(key, e.target.value)}
                                className="w-full sm:w-72 px-3 py-2 bg-[var(--input-bg)] border border-[var(--border-color)] rounded text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)]"
                              >
                                <option value="">(未設定) — 個人設定 / CLI 標準に従う</option>
                                {catalog.map((opt) => (
                                  <option key={opt.id} value={opt.id}>
                                    {opt.name}（{opt.description}）
                                  </option>
                                ))}
                                <option value={CUSTOM_MODEL_VALUE}>カスタム…</option>
                              </select>
                              {selectValue === CUSTOM_MODEL_VALUE && (
                                <div className="flex gap-2 mt-2 w-full sm:w-72">
                                  <input
                                    type="text"
                                    value={orgModelCustomDrafts[key] ?? (isCatalogValue ? '' : currentValue)}
                                    onChange={(e) => setOrgModelCustomDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
                                    onKeyDown={(e) => { if (e.key === 'Enter') handleOrgModelCustomSave(key); }}
                                    placeholder="モデル ID を入力"
                                    className="flex-1 px-3 py-2 bg-[var(--input-bg)] border border-[var(--border-color)] rounded text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)]"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handleOrgModelCustomSave(key)}
                                    className="px-3 py-2 bg-[var(--accent-blue)] text-white rounded text-sm hover:opacity-90"
                                  >
                                    適用
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <>
                <p className="text-[var(--text-faint)] text-xs mb-4">
                  組織管理者が設定したデフォルトです。
                  {orgAiCanOverride ? '個別に上書きが許可されているため、左の個人設定が優先されます。' : '変更するには管理者に個別許可を依頼してください。'}
                </p>
                <div className="space-y-6">
                  {MODEL_SELECTABLE_AI_TOOLS.map((tool) => (
                    <div key={tool}>
                      <h4 className="text-sm font-semibold text-[var(--text-primary)] mb-2">{AI_TOOL_NAMES[tool] || tool}</h4>
                      <div className="space-y-1 sm:pl-2 text-sm">
                        {(['plan', 'exec'] as const).map((mode) => {
                          const key = modelSettingKey(tool, mode);
                          const v = orgAiDefaults[key];
                          return (
                            <div key={key} className="flex items-center justify-between gap-4 text-[var(--text-secondary)]">
                              <span>{mode === 'plan' ? 'Plan' : 'Exec'}</span>
                              <span className="text-[var(--text-faint)] truncate">{v || '(未設定)'}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* #296: Agent 自動更新のグローバル kill switch */}
      <div id="settings-panel-agent" role="tabpanel" aria-labelledby="settings-tab-agent" hidden={activeTab !== 'agent'} className="bg-[var(--bg-secondary)] rounded-lg p-6">
        <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-4">Agent Auto Update</h2>
        <p className="text-[var(--text-muted)] text-sm mb-4">
          アイドル状態の Agent を自動で最新版に更新します（新しいコミットは 2 時間経過後に配布）。
          ここを OFF にすると<strong>全マシンの自動更新が止まります</strong>。マシンごとの ON/OFF は Agents ページの設定から行えます。
        </p>
        <label className="flex items-center gap-3 cursor-pointer">
          <div className="relative">
            <input
              type="checkbox"
              checked={data[SETTING_AUTO_UPDATE] !== 'false'}
              onChange={async (e) => {
                const newValue = e.target.checked ? 'true' : 'false';
                setSaving(SETTING_AUTO_UPDATE);
                try {
                  await settings.update(SETTING_AUTO_UPDATE, newValue);
                  setData((prev) => ({ ...prev, [SETTING_AUTO_UPDATE]: newValue }));
                  setSuccess(`Agent auto update ${newValue === 'true' ? 'enabled' : 'disabled'}`);
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Failed to save setting');
                } finally {
                  setSaving(null);
                }
              }}
              disabled={saving === SETTING_AUTO_UPDATE}
              className="sr-only peer"
            />
            <div className="w-11 h-6 bg-slate-300 dark:bg-slate-600 peer-focus:outline-none rounded-full peer peer-checked:bg-emerald-500 transition-colors"></div>
            <div className="absolute left-[2px] top-[2px] bg-white w-5 h-5 rounded-full transition-transform peer-checked:translate-x-5"></div>
          </div>
          <span className="text-sm font-medium text-[var(--text-primary)]">
            {data[SETTING_AUTO_UPDATE] !== 'false' ? '🔄 有効（全マシン）' : '⏸ 停止中（全マシン）'}
          </span>
        </label>
      </div>

      {/* Agreement Template Section */}
      <div hidden={activeTab !== 'agent'} className="bg-[var(--bg-secondary)] rounded-lg p-6">
        <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-2">Agreement Template</h2>
        <p className="text-[var(--text-muted)] text-sm mb-2">
          Customize the DevRelay Agreement rules applied via the <code className="bg-[var(--bg-tertiary)] px-1 rounded">ag</code> command.
        </p>
        {agreementData?.isCustom ? (
          <p className="text-yellow-400 text-xs mb-4">
            Using custom template. Click "Reset to Default" to revert.
          </p>
        ) : (
          <p className="text-[var(--text-faint)] text-xs mb-4">
            Using default template. Edit below to customize.
          </p>
        )}

        <textarea
          value={agreementDraft}
          onChange={(e) => {
            setAgreementDraft(e.target.value);
            setAgreementDirty(true);
          }}
          rows={20}
          className="w-full px-3 py-2 bg-[var(--bg-base)] border border-[var(--border-color)] rounded text-[var(--text-secondary)] text-sm font-mono leading-relaxed focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)] resize-y"
          placeholder="Agreement template..."
        />

        <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 mt-4">
          <button
            onClick={handleSaveAgreement}
            disabled={agreementSaving || !agreementDirty}
            className="px-4 py-2 bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] text-white rounded disabled:opacity-50 disabled:cursor-not-allowed w-full sm:w-auto"
          >
            {agreementSaving ? 'Saving...' : 'Save Template'}
          </button>
          {agreementData?.isCustom && (
            <button
              onClick={handleResetAgreement}
              disabled={agreementSaving}
              className="px-4 py-2 bg-[var(--bg-tertiary)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] rounded disabled:opacity-50 w-full sm:w-auto"
            >
              Reset to Default
            </button>
          )}
        </div>
      </div>

      {/* Allowed Tools Section — プランモード許可ツール（Linux / Windows 横並び） */}
      {atData && (
        <div hidden={activeTab !== 'agent'} className="bg-[var(--bg-secondary)] rounded-lg p-6">
          <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-2">Allowed Tools (Plan Mode)</h2>
          <p className="text-[var(--text-muted)] text-sm mb-4">
            Commands allowed in plan mode. One command per line (e.g. <code className="bg-[var(--bg-tertiary)] px-1 rounded">Bash(pm2 logs)</code>).
            Changes are pushed to online agents in real-time.
          </p>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Linux */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-sm font-medium text-[var(--text-secondary)]">Linux</label>
                {atData.linux.tools !== null ? (
                  <span className="text-yellow-400 text-xs">Custom</span>
                ) : (
                  <span className="text-[var(--text-faint)] text-xs">Default</span>
                )}
              </div>
              <textarea
                value={atLinuxDraft}
                onChange={(e) => {
                  setAtLinuxDraft(e.target.value);
                  setAtLinuxDirty(true);
                }}
                rows={16}
                className="w-full px-3 py-2 bg-[var(--bg-base)] border border-[var(--border-color)] rounded text-[var(--text-secondary)] text-sm font-mono leading-relaxed focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)] resize-y"
              />
              <div className="flex items-center gap-2 mt-2">
                <button
                  onClick={() => handleSaveAllowedTools('linux')}
                  disabled={atSaving === 'linux' || !atLinuxDirty}
                  className="px-3 py-1.5 text-sm bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] text-white rounded disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {atSaving === 'linux' ? 'Saving...' : 'Save'}
                </button>
                {atData.linux.tools !== null && (
                  <button
                    onClick={() => handleResetAllowedTools('linux')}
                    disabled={atSaving === 'linux'}
                    className="px-3 py-1.5 text-sm bg-[var(--bg-tertiary)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] rounded disabled:opacity-50"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>

            {/* Windows */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-sm font-medium text-[var(--text-secondary)]">Windows</label>
                {atData.windows.tools !== null ? (
                  <span className="text-yellow-400 text-xs">Custom</span>
                ) : (
                  <span className="text-[var(--text-faint)] text-xs">Default</span>
                )}
              </div>
              <textarea
                value={atWindowsDraft}
                onChange={(e) => {
                  setAtWindowsDraft(e.target.value);
                  setAtWindowsDirty(true);
                }}
                rows={16}
                className="w-full px-3 py-2 bg-[var(--bg-base)] border border-[var(--border-color)] rounded text-[var(--text-secondary)] text-sm font-mono leading-relaxed focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)] resize-y"
              />
              <div className="flex items-center gap-2 mt-2">
                <button
                  onClick={() => handleSaveAllowedTools('windows')}
                  disabled={atSaving === 'windows' || !atWindowsDirty}
                  className="px-3 py-1.5 text-sm bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] text-white rounded disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {atSaving === 'windows' ? 'Saving...' : 'Save'}
                </button>
                {atData.windows.tools !== null && (
                  <button
                    onClick={() => handleResetAllowedTools('windows')}
                    disabled={atSaving === 'windows'}
                    className="px-3 py-1.5 text-sm bg-[var(--bg-tertiary)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] rounded disabled:opacity-50"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bot Tokens Section */}
      <div hidden={activeTab !== 'integrations'} className="bg-[var(--bg-secondary)] rounded-lg p-6">
        <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-4">Bot Tokens</h2>
        <p className="text-[var(--text-muted)] text-sm mb-6">
          Configure bot tokens for Discord and Telegram.
          <span className="text-yellow-400 ml-1">Server restart required after changes.</span>
        </p>

        <div className="space-y-6">
          {/* Discord Bot Token */}
          <div>
            <label className="block text-sm font-medium text-[var(--text-secondary)] mb-2">
              Discord Bot Token
            </label>
            <p className="text-[var(--text-faint)] text-xs mb-2">
              Get from{' '}
              <a
                href="https://discord.com/developers/applications"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--text-link)] hover:opacity-80"
              >
                Discord Developer Portal
              </a>
            </p>

            {data.discord_bot_token ? (
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                <code className="flex-1 bg-[var(--bg-tertiary)] px-3 py-2 rounded text-[var(--text-secondary)] text-sm break-all">
                  {data.discord_bot_token}
                </code>
                <button
                  onClick={() => handleDeleteApiKey('discord_bot_token', 'Discord Bot Token')}
                  disabled={saving === 'discord_bot_token'}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded disabled:opacity-50 w-full sm:w-auto"
                >
                  {saving === 'discord_bot_token' ? 'Removing...' : 'Remove'}
                </button>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                <input
                  type="password"
                  value={discordToken}
                  onChange={(e) => setDiscordToken(e.target.value)}
                  placeholder="Bot token..."
                  className="flex-1 px-3 py-2 bg-[var(--input-bg)] border border-[var(--border-color)] rounded text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)]"
                />
                <button
                  onClick={() => handleSaveApiKey('discord_bot_token', discordToken, 'Discord Bot Token')}
                  disabled={saving === 'discord_bot_token' || !discordToken}
                  className="px-4 py-2 bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] text-white rounded disabled:opacity-50 w-full sm:w-auto"
                >
                  {saving === 'discord_bot_token' ? 'Saving...' : 'Save'}
                </button>
              </div>
            )}
          </div>

          {/* Telegram Bot Token */}
          <div>
            <label className="block text-sm font-medium text-[var(--text-secondary)] mb-2">
              Telegram Bot Token
            </label>
            <p className="text-[var(--text-faint)] text-xs mb-2">
              Get from{' '}
              <a
                href="https://t.me/BotFather"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--text-link)] hover:opacity-80"
              >
                @BotFather
              </a>
              {' '}on Telegram
            </p>

            {data.telegram_bot_token ? (
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                <code className="flex-1 bg-[var(--bg-tertiary)] px-3 py-2 rounded text-[var(--text-secondary)] text-sm break-all">
                  {data.telegram_bot_token}
                </code>
                <button
                  onClick={() => handleDeleteApiKey('telegram_bot_token', 'Telegram Bot Token')}
                  disabled={saving === 'telegram_bot_token'}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded disabled:opacity-50 w-full sm:w-auto"
                >
                  {saving === 'telegram_bot_token' ? 'Removing...' : 'Remove'}
                </button>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                <input
                  type="password"
                  value={telegramToken}
                  onChange={(e) => setTelegramToken(e.target.value)}
                  placeholder="123456789:ABC..."
                  className="flex-1 px-3 py-2 bg-[var(--input-bg)] border border-[var(--border-color)] rounded text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)]"
                />
                <button
                  onClick={() => handleSaveApiKey('telegram_bot_token', telegramToken, 'Telegram Bot Token')}
                  disabled={saving === 'telegram_bot_token' || !telegramToken}
                  className="px-4 py-2 bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] text-white rounded disabled:opacity-50 w-full sm:w-auto"
                >
                  {saving === 'telegram_bot_token' ? 'Saving...' : 'Save'}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Connected Platforms Section */}
      <div hidden={activeTab !== 'integrations'} className="bg-[var(--bg-secondary)] rounded-lg p-6">
        <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-4">Connected Platforms</h2>
        <p className="text-[var(--text-muted)] text-sm mb-6">
          Link your Discord or Telegram account to control your machines from those platforms.
        </p>

        {/* Link Code Input */}
        <div className="mb-6">
          <label className="block text-sm font-medium text-[var(--text-secondary)] mb-2">
            Enter Link Code
          </label>
          <p className="text-[var(--text-faint)] text-xs mb-2">
            Send <code className="bg-[var(--bg-tertiary)] px-1 rounded">link</code> to the DevRelay bot on Discord or Telegram to get a code.
          </p>
          <form onSubmit={handleLinkPlatform} className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
            <input
              type="text"
              value={linkCode}
              onChange={(e) => setLinkCode(e.target.value.toUpperCase())}
              placeholder="ABC123"
              maxLength={6}
              className="w-full sm:w-32 px-3 py-2 bg-[var(--input-bg)] border border-[var(--border-color)] rounded text-[var(--text-primary)] text-center text-lg font-mono tracking-widest placeholder-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)]"
            />
            <button
              type="submit"
              disabled={linking || linkCode.length !== 6}
              className="px-4 py-2 bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] text-white rounded disabled:opacity-50 disabled:cursor-not-allowed w-full sm:w-auto"
            >
              {linking ? 'Linking...' : 'Link'}
            </button>
          </form>
        </div>

        {/* Linked Platforms List */}
        {linkedPlatforms.length > 0 && (
          <div>
            <div className="text-sm font-medium text-[var(--text-secondary)] mb-3">Linked Accounts</div>
            <div className="space-y-2">
              {linkedPlatforms.map((platform) => (
                <div
                  key={platform.platform}
                  className="flex flex-col sm:flex-row sm:items-center sm:justify-between bg-[var(--bg-tertiary)] px-4 py-3 rounded gap-2"
                >
                  <div className="flex items-center space-x-3">
                    <span className="text-xl">{getPlatformIcon(platform.platform)}</span>
                    <div>
                      <div className="text-[var(--text-primary)] font-medium">
                        {getPlatformDisplayName(platform.platform)}
                        {platform.platformName && (
                          <span className="text-[var(--text-muted)] font-normal ml-2">
                            {platform.platformName}
                          </span>
                        )}
                      </div>
                      <div className="text-[var(--text-faint)] text-xs">
                        Linked {new Date(platform.linkedAt).toLocaleDateString()}
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => handleUnlinkPlatform(platform.platform)}
                    disabled={unlinking === platform.platform}
                    className="px-3 py-1 text-sm bg-red-600/20 hover:bg-red-600/40 text-[var(--text-danger)] rounded disabled:opacity-50 w-full sm:w-auto"
                  >
                    {unlinking === platform.platform ? 'Unlinking...' : 'Unlink'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {linkedPlatforms.length === 0 && (
          <div className="text-[var(--text-faint)] text-sm border border-dashed border-[var(--border-color)] rounded p-4 text-center">
            No platforms linked yet. Send <code className="bg-[var(--bg-tertiary)] px-1 rounded">link</code> to the bot to get started.
          </div>
        )}
      </div>

      {/* Service Management Section（システム管理者のみ、#367。DOM 自体から外すため hidden ではなく条件レンダリング） */}
      {isSystemAdmin && (
        <div id="settings-panel-system" role="tabpanel" aria-labelledby="settings-tab-system" hidden={activeTab !== 'system'} className="bg-[var(--bg-secondary)] rounded-lg p-6">
          <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-4">Service Management</h2>
          <p className="text-[var(--text-muted)] text-sm mb-6">
            Restart DevRelay services. Use with caution.
          </p>

          <div className="space-y-4">
            {/* Server */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between bg-[var(--bg-tertiary)] px-4 py-3 rounded gap-2">
              <div className="flex items-center space-x-3">
                <span className="text-xl">🖥️</span>
                <div>
                  <div className="text-[var(--text-primary)] font-medium">DevRelay Server</div>
                  <div className="text-[var(--text-faint)] text-xs">
                    Status:{' '}
                    <span className={serviceStatus?.server === 'active' ? 'text-[var(--text-success)]' : 'text-[var(--text-danger)]'}>
                      {serviceStatus?.server || 'unknown'}
                    </span>
                  </div>
                </div>
              </div>
              <button
                onClick={handleRestartServer}
                disabled={restartingServer}
                className="px-4 py-2 bg-orange-600 hover:bg-orange-700 text-white rounded disabled:opacity-50 disabled:cursor-not-allowed w-full sm:w-auto"
              >
                {restartingServer ? 'Restarting...' : 'Restart'}
              </button>
            </div>
          </div>

          <p className="text-[var(--text-faint)] text-xs mt-4">
            Note: Restarting the server will temporarily disconnect all agents. They will automatically reconnect.
          </p>
        </div>
      )}

      {/* Chat Display Section */}
      <div hidden={activeTab !== 'general'} className="bg-[var(--bg-secondary)] rounded-lg p-6">
        <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-4">Chat Display</h2>

        {/* ユーザー設定 */}
        <h3 className="text-sm font-semibold text-[var(--text-secondary)] mb-3">You</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">
          {/* ユーザー表示名 */}
          <div>
            <label className="block text-sm text-[var(--text-muted)] mb-1">Display Name</label>
            <input
              type="text"
              value={chatDisplay.userName}
              onChange={e => saveChatDisplay({ ...chatDisplay, userName: e.target.value })}
              placeholder={fallbackName}
              className="w-full bg-[var(--input-bg)] text-[var(--text-primary)] rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)]"
            />
          </div>

          {/* ユーザーカラー */}
          <div>
            <label className="block text-sm text-[var(--text-muted)] mb-1">Name Color</label>
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={chatDisplay.userColor}
                onChange={e => saveChatDisplay({ ...chatDisplay, userColor: e.target.value })}
                className="w-10 h-10 rounded cursor-pointer border border-[var(--border-color)] bg-transparent"
              />
              <span className="text-sm font-semibold" style={{ color: chatDisplay.userColor }}>
                {chatDisplay.userName || fallbackName}
              </span>
            </div>
          </div>

          {/* ユーザーアバター */}
          <div className="sm:col-span-2">
            <label className="block text-sm text-[var(--text-muted)] mb-1">Avatar</label>
            <div className="flex items-center gap-3">
              {chatDisplay.userAvatar ? (
                <img src={chatDisplay.userAvatar} alt="avatar" className="w-10 h-10 rounded-full object-cover" />
              ) : (
                <div
                  className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-semibold text-white"
                  style={{ backgroundColor: chatDisplay.userColor }}
                >
                  {(chatDisplay.userName || fallbackName).charAt(0).toUpperCase()}
                </div>
              )}
              <input
                type="file"
                accept="image/*"
                className="hidden"
                id="user-avatar-input"
                onChange={e => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = () => {
                    saveChatDisplay({ ...chatDisplay, userAvatar: reader.result as string });
                  };
                  reader.readAsDataURL(file);
                  e.target.value = '';
                }}
              />
              <button
                onClick={() => document.getElementById('user-avatar-input')?.click()}
                className="px-3 py-1.5 text-sm bg-[var(--bg-tertiary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded hover:bg-[var(--bg-hover)] transition-colors"
              >
                Upload
              </button>
              {chatDisplay.userAvatar && (
                <button
                  onClick={() => saveChatDisplay({ ...chatDisplay, userAvatar: undefined })}
                  className="px-3 py-1.5 text-sm text-[var(--text-danger)] hover:opacity-80 border border-red-400/30 hover:border-red-400/50 rounded transition-colors"
                >
                  Remove
                </button>
              )}
            </div>
          </div>
        </div>

        {/* AI 設定 */}
        <h3 className="text-sm font-semibold text-[var(--text-secondary)] mb-3">AI</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
          {/* AI 表示名 */}
          <div>
            <label className="block text-sm text-[var(--text-muted)] mb-1">Display Name</label>
            <input
              type="text"
              value={chatDisplay.aiName}
              onChange={e => saveChatDisplay({ ...chatDisplay, aiName: e.target.value })}
              placeholder="DevRelay"
              className="w-full bg-[var(--input-bg)] text-[var(--text-primary)] rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue)]"
            />
          </div>

          {/* AI カラー */}
          <div>
            <label className="block text-sm text-[var(--text-muted)] mb-1">Name Color</label>
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={chatDisplay.aiColor}
                onChange={e => saveChatDisplay({ ...chatDisplay, aiColor: e.target.value })}
                className="w-10 h-10 rounded cursor-pointer border border-[var(--border-color)] bg-transparent"
              />
              <span className="text-sm font-semibold" style={{ color: chatDisplay.aiColor }}>
                {chatDisplay.aiName || 'DevRelay'}
              </span>
            </div>
          </div>

          {/* AI アバター */}
          <div className="sm:col-span-2">
            <label className="block text-sm text-[var(--text-muted)] mb-1">Avatar</label>
            <div className="flex items-center gap-3">
              {chatDisplay.aiAvatar ? (
                <img src={chatDisplay.aiAvatar} alt="avatar" className="w-10 h-10 rounded-full object-cover" />
              ) : (
                <div
                  className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-semibold text-white"
                  style={{ backgroundColor: chatDisplay.aiColor }}
                >
                  {(chatDisplay.aiName || 'DevRelay').charAt(0).toUpperCase()}
                </div>
              )}
              <input
                type="file"
                accept="image/*"
                className="hidden"
                id="ai-avatar-input"
                onChange={e => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = () => {
                    saveChatDisplay({ ...chatDisplay, aiAvatar: reader.result as string });
                  };
                  reader.readAsDataURL(file);
                  e.target.value = '';
                }}
              />
              <button
                onClick={() => document.getElementById('ai-avatar-input')?.click()}
                className="px-3 py-1.5 text-sm bg-[var(--bg-tertiary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded hover:bg-[var(--bg-hover)] transition-colors"
              >
                Upload
              </button>
              {chatDisplay.aiAvatar && (
                <button
                  onClick={() => saveChatDisplay({ ...chatDisplay, aiAvatar: undefined })}
                  className="px-3 py-1.5 text-sm text-[var(--text-danger)] hover:opacity-80 border border-red-400/30 hover:border-red-400/50 rounded transition-colors"
                >
                  Remove
                </button>
              )}
            </div>
          </div>
        </div>

        {/* プレビュー */}
        <div className="mt-4 bg-[var(--bg-base)] rounded-lg p-3">
          <p className="text-xs text-[var(--text-faint)] mb-2">Preview</p>
          <div className="flex gap-3 py-1">
            {chatDisplay.userAvatar ? (
              <img src={chatDisplay.userAvatar} alt="avatar" className="w-8 h-8 rounded-full object-cover shrink-0" />
            ) : (
              <div
                className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-semibold text-white shrink-0"
                style={{ backgroundColor: chatDisplay.userColor }}
              >
                {(chatDisplay.userName || fallbackName).charAt(0).toUpperCase()}
              </div>
            )}
            <div>
              <div className="flex items-baseline gap-2">
                <span className="font-semibold text-sm" style={{ color: chatDisplay.userColor }}>
                  {chatDisplay.userName || fallbackName}
                </span>
                <span className="text-xs text-[var(--text-faint)]">14:30</span>
              </div>
              <p className="text-sm text-[var(--text-secondary)]">Hello!</p>
            </div>
          </div>
          <div className="flex gap-3 py-1">
            {chatDisplay.aiAvatar ? (
              <img src={chatDisplay.aiAvatar} alt="avatar" className="w-8 h-8 rounded-full object-cover shrink-0" />
            ) : (
              <div
                className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-semibold text-white shrink-0"
                style={{ backgroundColor: chatDisplay.aiColor }}
              >
                {(chatDisplay.aiName || 'DevRelay').charAt(0).toUpperCase()}
              </div>
            )}
            <div>
              <div className="flex items-baseline gap-2">
                <span className="font-semibold text-sm" style={{ color: chatDisplay.aiColor }}>
                  {chatDisplay.aiName || 'DevRelay'}
                </span>
                <span className="text-xs text-[var(--text-faint)]">14:31</span>
              </div>
              <p className="text-sm text-[var(--text-secondary)]">How can I help you?</p>
            </div>
          </div>
        </div>

        {/* 通知音 */}
        <h3 className="text-sm font-semibold text-[var(--text-secondary)] mt-6 mb-3">Notification</h3>
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm text-[var(--text-primary)]">Completion Sound</p>
            <p className="text-xs text-[var(--text-muted)]">AI の応答完了時に通知音を鳴らす</p>
          </div>
          <button
            onClick={() => {
              const next = !soundEnabled;
              setSoundEnabled(next);
              setNotificationSoundEnabled(next);
              if (next) playNotificationSound();
            }}
            className={`relative w-11 h-6 rounded-full transition-colors ${soundEnabled ? 'bg-[var(--accent-blue)]' : 'bg-[var(--bg-tertiary)]'}`}
          >
            <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${soundEnabled ? 'translate-x-5' : ''}`} />
          </button>
        </div>

        {/* モバイルプッシュ通知（FCM）の登録済み端末一覧 + テスト送信。2026-10-22 の無音故障の再発防止 */}
        <PushDevicesSection />

        {/* チャット右パネル（DocPanel）の表示設定 */}
        <h3 className="text-sm font-semibold text-[var(--text-secondary)] mt-6 mb-3">Chat Side Panel</h3>
        <p className="text-xs text-[var(--text-muted)] mb-3">
          ON にしたタブだけチャット画面右側のパネルに表示します。すべて OFF にするとパネル自体を非表示にします。
        </p>
        {([
          { key: 'approvals', label: 'Approvals', desc: 'ツール承認履歴' },
          { key: 'docs', label: 'Docs', desc: 'エージェントドキュメント' },
          { key: 'issues', label: 'Issues', desc: 'doc/issues.md' },
          { key: 'plan', label: 'Plan', desc: '最新プランファイル' },
        ] as { key: keyof DocPanelSettings; label: string; desc: string }[]).map((item) => (
          <div key={item.key} className="flex items-center justify-between py-1.5">
            <div>
              <p className="text-sm text-[var(--text-primary)]">{item.label}</p>
              <p className="text-xs text-[var(--text-muted)]">{item.desc}</p>
            </div>
            <button
              onClick={() => toggleDocPanel(item.key)}
              className={`relative w-11 h-6 rounded-full transition-colors ${docPanel[item.key] ? 'bg-[var(--accent-blue)]' : 'bg-[var(--bg-tertiary)]'}`}
            >
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${docPanel[item.key] ? 'translate-x-5' : ''}`} />
            </button>
          </div>
        ))}

        {/* リセットボタン */}
        <div className="mt-4 flex justify-end">
          <button
            onClick={resetChatDisplay}
            className="px-3 py-1.5 text-sm text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-[var(--border-color)] hover:border-[var(--text-faint)] rounded transition-colors"
          >
            Reset to defaults
          </button>
        </div>
      </div>
    </div>
  );
}
