/**
 * 機能設定の組織単位化（2026-12-08）: 組織タブの「機能設定」カード（admin のみ表示）。
 * クロスユーザー系・公開共有リンク系を、`.env` を触らずに組織単位で切り替える。
 * 「サーバー既定に従う」はサーバーの環境変数どおりという意味。周囲の組織タブに合わせて日本語固定。
 */

import { useEffect, useState } from 'react';
import { org as orgApi, type OrgFeatureKey, type OrgFeaturesResponse } from '../lib/api';

const BOOLEAN_ITEMS: { key: OrgFeatureKey; label: string; desc: string }[] = [
  { key: 'crossTeam', label: '他のメンバーとのチーム（招待・質問）', desc: '同じ組織のメンバーのプロジェクトをチームに招待して質問できます' },
  { key: 'crossTeamPublish', label: 'チームの組織公開と購読', desc: '上が有効のときのみ。チームを組織に公開し、他のメンバーが購読して質問できます' },
  { key: 'crossAskResume', label: '質問の会話を引き継ぐ', desc: '他メンバーからの質問で、相手の AI が前のやり取りを覚えた状態になります' },
  { key: 'sharedInvestigation', label: '共用調査モード', desc: 'プロジェクト側で許可したコマンドに限り、購読した人の質問で実行できます' },
  { key: 'responseShare', label: '回答の公開共有リンク', desc: '要約した回答の全文をログイン不要のリンクで開けます。無効にすると発行済みリンクも開けなくなります' },
];

const NUMBER_ITEMS: { key: OrgFeatureKey; label: string; unit: string; desc: string }[] = [
  { key: 'crossAskResumeTtlDays', label: '会話の記憶を作り直すまでの日数', unit: '日', desc: '1〜365（0 で期限なし）' },
  { key: 'crossAskResumeMaxTurns', label: '会話の記憶を作り直すまでの往復数', unit: '往復', desc: '2〜500（0 で上限なし）' },
  { key: 'shareTtlDays', label: '共有リンクの保存期間', unit: '日', desc: '1〜365。指定すると各自の設定より優先されます' },
];

export default function OrgFeatureSettings() {
  const [data, setData] = useState<OrgFeaturesResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => {
    orgApi.getFeatures().then(setData).catch(() => { /* ignore */ });
  }, []);

  if (!data) return null;

  /** 1 キーだけ更新する（null で「サーバー既定に従う」に戻す） */
  const save = async (key: OrgFeatureKey, value: boolean | number | null) => {
    setBusy(true);
    setMessage(null);
    try {
      setData(await orgApi.setFeatures({ [key]: value }));
      setMessage({ text: '機能設定を更新しました', error: false });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : '保存に失敗しました', error: true });
    } finally {
      setBusy(false);
    }
  };

  const selectCls = 'bg-[var(--bg-base)] border border-[var(--border-color)] rounded px-2 py-1 text-sm text-[var(--text-primary)]';

  return (
    <div>
      <label className="block text-sm font-medium text-[var(--text-secondary)] mb-2">機能設定</label>
      <p className="text-xs text-[var(--text-faint)] mb-3">
        指定すると、この組織のメンバーにはサーバーの設定より優先して適用されます。
        {!data.controlEnabled && <span className="text-[var(--text-danger)]">（現在このサーバーでは組織単位の指定が無効化されています）</span>}
      </p>
      <div className="space-y-3">
        {BOOLEAN_ITEMS.map((item) => {
          const current = data.orgValues[item.key] as boolean | undefined;
          return (
            <div key={item.key} className="flex items-start justify-between gap-3">
              <div>
                <div className="text-sm text-[var(--text-primary)]">{item.label}</div>
                <div className="text-xs text-[var(--text-faint)]">{item.desc}</div>
              </div>
              <div className="shrink-0 text-right">
                <select
                  aria-label={item.label}
                  className={selectCls}
                  disabled={busy}
                  value={current === undefined ? '' : current ? 'on' : 'off'}
                  onChange={(e) => save(item.key, e.target.value === '' ? null : e.target.value === 'on')}
                >
                  <option value="">サーバー既定に従う</option>
                  <option value="on">有効</option>
                  <option value="off">無効</option>
                </select>
                <div className="text-xs text-[var(--text-faint)] mt-1">現在: {data.effective[item.key] ? '有効' : '無効'}</div>
              </div>
            </div>
          );
        })}
        {NUMBER_ITEMS.map((item) => {
          const current = data.orgValues[item.key] as number | undefined;
          return (
            <div key={item.key} className="flex items-start justify-between gap-3">
              <div>
                <div className="text-sm text-[var(--text-primary)]">{item.label}</div>
                <div className="text-xs text-[var(--text-faint)]">{item.desc}</div>
              </div>
              <div className="shrink-0 text-right">
                <input
                  // 保存後・失敗後に表示を保存値へ戻すため、値が変わったら作り直す
                  key={`${item.key}:${current ?? ''}:${message?.error ?? false}`}
                  type="number"
                  aria-label={item.label}
                  placeholder="既定"
                  defaultValue={current ?? ''}
                  disabled={busy}
                  className={`${selectCls} w-24`}
                  onBlur={(e) => {
                    const raw = e.target.value.trim();
                    const next = raw === '' ? null : Number(raw);
                    if (next === (current ?? null)) return;
                    save(item.key, next);
                  }}
                />
                <div className="text-xs text-[var(--text-faint)] mt-1">現在: {data.effective[item.key] as number}{item.unit}</div>
              </div>
            </div>
          );
        })}
      </div>
      {message && (
        <p className={`text-xs mt-2 ${message.error ? 'text-[var(--text-danger)]' : 'text-[var(--text-muted)]'}`}>{message.text}</p>
      )}
    </div>
  );
}
