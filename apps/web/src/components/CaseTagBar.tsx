import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { usage as usageApi, type UsageCaseMode } from '../lib/api';
import { BacklogIssueBadge, BacklogPickButton } from './BacklogIssuePicker';

/**
 * Usage 案件必須サイクル（2026-11-19）: チャット入力欄の上に出す「🏷 案件」欄。
 * スレッド（Session）の案件（`Session.usageCase`、コスト集計専用）をその場で表示・変更する。
 * ChatPage と Lite の両方で使う。
 *
 * 案件タグ組織設定サイクル（2026-12-05）: `mode` が 'hidden' の組織では欄自体を出さない
 * （`decideUsageCaseMode()` の結果。サーバー側で組織設定・環境変数の優先順位を解決済み）。
 */

export interface ThreadCaseState {
  /** 案件の状態を読み終えたか（sessionId 未確定・取得中は false） */
  loaded: boolean;
  caseName: string | null;
  options: string[];
  /** mode === 'required' のとき true（案件が空なら AI プロンプトを送らせない） */
  required: boolean;
  /** 案件タグの扱い（'hidden' / 'optional' / 'required'）。組織設定・環境変数から決まる */
  mode: UsageCaseMode;
  editable: boolean;
  /** Usage 機能が無効（API 404）など、案件欄を出さないとき true */
  unavailable: boolean;
}

const INITIAL: ThreadCaseState = { loaded: false, caseName: null, options: [], required: false, mode: 'optional', editable: false, unavailable: false };

/**
 * sessionId が変わるたびに案件を取り直す。save は保存して状態を更新する。
 *
 * `allowPending: true`（Lite の「最初の送信でスレッドを作る」経路）のときは、スレッドがまだ無くても
 * 入力でき、値は手元に持つだけ（`pendingCase`）。呼び出し側がスレッド作成直後に保存する。
 * `allowPending: false`（ChatPage）のときはスレッドが決まるまで読み込み中扱い（送信も止める）。
 */
export function useThreadCase(sessionId: string | null | undefined, opts: { allowPending?: boolean } = {}) {
  const [state, setState] = useState<ThreadCaseState>(INITIAL);
  const reqRef = useRef(0);
  // 保存と静かな取り直しの行き違い対策（2026-11-21）: ✕ の確認ダイアログを閉じると window の focus が発火し、
  // 取り直し（GET）が保存（PUT）と同時に走る。GET が保存前の値を読んで後から届くと、外した案件が画面に戻っていた。
  // 保存のたびに番号を進め、保存中は取り直さず、取り直し開始後に保存が始まっていたらその結果は捨てる。
  const saveSeqRef = useRef(0);
  const savingRef = useRef(0);
  const allowPending = !!opts.allowPending;

  useEffect(() => {
    const req = ++reqRef.current;
    if (!sessionId) {
      if (!allowPending) {
        setState((s) => ({ ...INITIAL, required: s.required, mode: s.mode, options: s.options }));
        return;
      }
      setState((s) => ({ ...s, loaded: false, caseName: null }));
      usageApi
        .getCaseSettings()
        .then((r) => {
          if (req !== reqRef.current) return;
          setState({ loaded: true, caseName: null, options: r.options, required: r.required, mode: r.mode, editable: true, unavailable: false });
        })
        .catch(() => {
          if (req !== reqRef.current) return;
          setState({ ...INITIAL, loaded: true, unavailable: true });
        });
      return;
    }
    setState((s) => ({ ...s, loaded: false }));
    usageApi
      .getCase(sessionId)
      .then((r) => {
        if (req !== reqRef.current) return;
        setState({ loaded: true, caseName: r.caseName, options: r.options, required: r.required, mode: r.mode, editable: r.editable, unavailable: false });
      })
      .catch(() => {
        if (req !== reqRef.current) return;
        // 取得できない（Usage 無効・権限なし・旧サーバー）ときは欄を出さず、送信も止めない
        setState({ ...INITIAL, loaded: true, unavailable: true });
      });
  }, [sessionId, allowPending]);

  // Backlog 連携: AI が課題に着手すると（スキルの move start）サーバー側で案件が課題キーに変わるため、
  // 画面に戻ったときと 20 秒ごと（表示中のみ）に静かに取り直す（読み込み中表示にはしない）
  useEffect(() => {
    if (!sessionId) return;
    const refresh = () => {
      if (savingRef.current > 0) return;
      const req = reqRef.current;
      const seq = saveSeqRef.current;
      usageApi
        .getCase(sessionId)
        .then((r) => {
          if (req !== reqRef.current) return;
          if (seq !== saveSeqRef.current || savingRef.current > 0) return;
          setState((s) => (s.loaded && !s.unavailable && s.caseName !== r.caseName ? { ...s, caseName: r.caseName } : s));
        })
        .catch(() => {});
    };
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, 20_000);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(t);
    };
  }, [sessionId]);

  const save = useCallback(
    async (next: string | null) => {
      if (!sessionId) {
        // スレッド未作成: 手元に持つだけ（作成直後に呼び出し側が保存する）
        if (allowPending) setState((s) => ({ ...s, caseName: next }));
        return;
      }
      saveSeqRef.current++;
      savingRef.current++;
      let r: Awaited<ReturnType<typeof usageApi.setCase>>;
      try {
        r = await usageApi.setCase(sessionId, next);
      } finally {
        savingRef.current--;
      }
      setState((s) => ({
        ...s,
        caseName: r.caseName,
        options: r.caseName && !s.options.includes(r.caseName) ? [...s.options, r.caseName].sort((a, b) => a.localeCompare(b, 'ja')) : s.options,
      }));
    },
    [sessionId, allowPending],
  );

  return { state, save };
}

export function CaseTagBar({
  state,
  onSave,
  highlight,
  inputRef,
  disabled,
}: {
  state: ThreadCaseState;
  onSave: (next: string | null) => Promise<void>;
  /** 送信を止めたとき赤枠で強調する */
  highlight: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
}) {
  const [text, setText] = useState(state.caseName ?? '');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);
  // 候補一覧（datalist の代わりに自前で描画。理由は下記 textarea 化のコメント参照）
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setText(state.caseName ?? '');
    setErr('');
  }, [state.caseName, state.loaded]);

  // 候補の外側をクリックしたら閉じる
  useEffect(() => {
    if (!suggestOpen) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setSuggestOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [suggestOpen]);

  if (state.unavailable || state.mode === 'hidden') return null;

  const commit = () => saveValue(text.replace(/[\s　]+/g, ' ').trim() || null);

  /** 入力欄の確定・候補選択・Backlog の課題選択・✕（案件から外す）で共通の保存処理 */
  async function saveValue(next: string | null) {
    setText(next ?? '');
    setSuggestOpen(false);
    setActiveIdx(-1);
    if (next === (state.caseName ?? null)) return;
    setSaving(true);
    setErr('');
    try {
      await onSave(next);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存に失敗しました');
      setText(state.caseName ?? '');
    } finally {
      setSaving(false);
    }
  }

  const filtered = state.options.filter((o) => !text.trim() || o.toLowerCase().includes(text.trim().toLowerCase())).slice(0, 8);

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'ArrowDown' && suggestOpen && filtered.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % filtered.length);
      return;
    }
    if (e.key === 'ArrowUp' && suggestOpen && filtered.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i <= 0 ? filtered.length - 1 : i - 1));
      return;
    }
    if (e.key === 'Enter') {
      // IME（日本語入力）の変換確定 Enter では保存・候補選択をしない
      if (e.nativeEvent.isComposing) return;
      e.preventDefault();
      if (suggestOpen && activeIdx >= 0 && activeIdx < filtered.length) {
        void saveValue(filtered[activeIdx]);
        return;
      }
      (e.target as HTMLTextAreaElement).blur();
    }
    if (e.key === 'Escape') {
      if (suggestOpen) {
        setSuggestOpen(false);
        return;
      }
      setText(state.caseName ?? '');
      (e.target as HTMLTextAreaElement).blur();
    }
  };

  const empty = !state.caseName;
  const placeholder = !state.loaded ? '読み込み中…' : state.required ? '案件名を入力（必須）' : '案件名（任意・コスト集計用）';

  return (
    <div className="flex flex-wrap items-center gap-1.5 md:gap-2 mb-1.5 md:mb-2 text-sm min-w-0">
      <span className="text-[var(--text-muted)] whitespace-nowrap" title="このスレッドの案件（Usage 画面のコスト集計に使います）">
        🏷 案件
      </span>
      <div ref={wrapRef} className="relative flex-1 min-w-0 max-w-56 md:flex-none md:w-56">
        {/*
          Chromium 系ブラウザ（Edge/Chrome）のパスワードマネージャーは <input> を見ると
          autoComplete="off" 等の指定を無視してログイン ID 欄と誤認し保存済みパスワードを出す（2026-11-26 判明）。
          <textarea> は自動入力の対象外になるため、1 行に固定して input の代わりに使う。
          datalist が使えなくなるので、案件候補のドロップダウンは自前で描画する（下の filtered 一覧）。
        */}
        <textarea
          ref={inputRef}
          value={text}
          rows={1}
          wrap="off"
          name="devrelay-usage-case-note"
          autoComplete="off"
          data-1p-ignore=""
          data-lpignore="true"
          data-bwignore=""
          maxLength={40}
          placeholder={placeholder}
          disabled={disabled || saving || !state.loaded || !state.editable}
          onChange={(e) => {
            setText(e.target.value.replace(/[\r\n]+/g, ''));
            setSuggestOpen(true);
            setActiveIdx(-1);
          }}
          onFocus={() => setSuggestOpen(true)}
          onBlur={commit}
          onKeyDown={onKey}
          title={state.editable ? 'Enter またはフォーカスを外すと保存（空欄で案件なしに戻す）' : '案件を変更できるのはスレッドの持ち主と管理者だけです'}
          // スマホ（md 未満）は固定幅をやめて残り幅に合わせ、文字を 16px にする
          // （iOS Safari は 16px 未満の入力欄にフォーカスすると画面を勝手に拡大するため）。PC は従来どおり w-56・text-sm
          className={`block w-full resize-none overflow-hidden whitespace-nowrap text-base md:text-sm leading-5 px-2 py-0.5 md:py-1 pr-6 rounded border bg-[var(--input-bg)] text-[var(--text-primary)] placeholder-[var(--text-faint)] focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60 ${
            highlight || (state.required && state.loaded && empty) ? 'border-red-500' : 'border-[var(--border-color)]'
          }`}
        />
        {state.options.length > 0 && !disabled && !saving && state.loaded && state.editable && (
          <button
            type="button"
            tabIndex={-1}
            title="案件の候補を表示"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSuggestOpen((v) => !v)}
            className="absolute right-0 top-0 bottom-0 px-1.5 text-[var(--text-faint)] hover:text-[var(--text-muted)]"
          >
            ▼
          </button>
        )}
        {suggestOpen && filtered.length > 0 && !disabled && (
          <ul className="absolute z-20 left-0 right-0 mt-0.5 max-h-48 overflow-y-auto rounded border border-[var(--border-color)] bg-[var(--input-bg)] shadow-lg text-sm">
            {filtered.map((o, i) => (
              <li
                key={o}
                onMouseDown={(e) => {
                  e.preventDefault();
                  void saveValue(o);
                }}
                className={`px-2 py-1 cursor-pointer truncate ${i === activeIdx ? 'bg-blue-500 text-white' : 'hover:bg-[var(--bg-hover)]'}`}
              >
                {o}
              </li>
            ))}
          </ul>
        )}
      </div>
      {state.editable && state.loaded && (
        <BacklogPickButton
          disabled={disabled || saving}
          onPick={(key) => void saveValue(key)}
        />
      )}
      <BacklogIssueBadge
        caseName={state.caseName}
        onClear={state.editable && !disabled && !saving ? () => void saveValue(null) : undefined}
      />
      {saved && <span className="text-xs text-green-600">保存しました</span>}
      {err && <span className="text-xs text-[var(--text-danger)]">{err}</span>}
      {highlight && !err && <span className="text-xs text-[var(--text-danger)]">案件を入力してから送信してください</span>}
    </div>
  );
}
