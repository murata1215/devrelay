// =============================================================================
// DevRelay Shared Constants
// =============================================================================

// Shortcut commands (works without API key)
export const SHORTCUTS: Record<string, string> = {
  'm': 'machine:list',
  'p': 'project:list',
  // 's': 'status',  // 現在未使用
  'r': 'review',
  'recent': 'recent', // r はレビューに譲り、作業履歴は明示コマンドで維持する
  'c': 'continue',  // 前回の接続先に再接続
  'x': 'clear',     // 会話履歴をクリア
  'e': 'exec',      // プラン実行開始
  'exec': 'exec',   // プラン実行開始（フルコマンド）
  'w': 'wrap',       // ドキュメント更新＋コミットプッシュ（wrap up）
  'link': 'link',   // プラットフォームリンクコード生成
  'a': 'ai:list',   // AI ツール一覧・切り替え（プロジェクトの既定 AI も変更する）
  'a!': 'ai:list',  // プロジェクト AI 選択サイクル（2026-12-06）: このスレッドだけ AI を変更（プロジェクトの既定は変えない）
  'n': 'handover:list', // スレッド引継ぎ（next thread）: 引継ぎ元の一覧。`n 1` で引継ぐ
  'ag': 'agreement', // DevRelay Agreement を CLAUDE.md に追加
  'agreement': 'agreement',
  's': 'session',    // セッション情報を表示
  'session': 'session',
  'b': 'build',     // ビルドログ（exec 実行履歴）
  'build': 'build',
  'k': 'kill',     // AI プロセスを強制停止
  'kill': 'kill',
  'u': 'update',   // Agent バージョン確認・更新
  'update': 'update',
  'q': 'quit',
  'd': 'disconnect',  // 接続プロジェクト解除（Manager 用）
  'disconnect': 'disconnect',
  'h': 'help',
  'log': 'log',
  'sum': 'summary',
  'testflight': 'testflight',
};

// AI tool display names
export const AI_TOOL_NAMES: Record<string, string> = {
  'claude': 'Claude Code',
  'gemini': 'Gemini CLI',
  'codex': 'Codex CLI',
  'aider': 'Aider',
  'devin': 'Devin CLI',
  'opencode': 'opencode CLI',
};

// =============================================================================
// AI モデルカタログ（Plan/Exec モデル分離設定の選択肢定義）
// =============================================================================

/** モデル選択肢の 1 件（id は各 CLI にそのまま渡す値） */
export interface ModelOption {
  /** CLI にそのまま渡すモデル ID（例: 'sonnet', 'gpt-5.6-terra'） */
  id: string;
  /** UI 表示名 */
  name: string;
  /** 補足説明 */
  description: string;
}

/**
 * plan/exec モデル分離設定 (`l` コマンド・WebUI 設定ページ) が対象とする AI ツール。
 * aider は generic シェル起動のみでモデル指定 CLI 引数を持たないため対象外。
 */
export type ModelSelectableAiTool = 'claude' | 'codex' | 'gemini' | 'devin' | 'opencode';

/**
 * ツールごとのモデル選択肢カタログ。
 * server（command-handler.ts）・web（SettingsPage.tsx）の両方がここだけを参照する単一情報源。
 * ここに無い ID もチャット/WebUI から自由入力で指定可能（新モデル追従のため、カタログは随時更新する運用）。
 * 2026-09 時点のスナップショット（#353: Claude Fable 5.1 追加。Opus 5.5 追加サイクル: 公式では
 * Fable 5 / Opus 5 / Opus 4.8 が legacy 扱いに移ったが、いずれも Active で利用可能なため削除は0件）。
 * devin のみ 2026-09-28 に再実測（devin 3000.6.14、`devin models list --format json`、
 * `tisa-lenovo/lfuser` 実機。詳細は devin セクションのコメント参照）。
 *
 * 【2026-11-26 追記: Sonnet 5.5 モデル名洗い替えサイクル】公式ドキュメント（platform.claude.com
 * Models overview / Model deprecations）実測で `claude-sonnet-5-5`（2026-09-28 リリース、$2/$10 per
 * MTok、Fable 5.1 以降と同じく Sonnet 5 比で単価据え置き）・`claude-haiku-5-5`（2026-10-07 リリース、
 * $0.10/$0.50 per MTok、10万トークン超は $0.50/$2.50）・`claude-fable-5-2`（2026-11-09 リリース、
 * $8/$40 per MTok）が Active と判明したため追加。旧モデル（Fable 5.1/5・Opus 5・Opus 4.8・Sonnet 5・
 * Haiku 4.5）はいずれも deprecation table で Active のままのため削除は0件（#353/Opus 5.5 追加サイクルと
 * 同じ判断）。新モデルは実機で同梱 Claude Code 2.1.282（SDK 0.3.282）に対し
 * `query({options:{model:'claude-sonnet-5-5'}})` 相当を試したところ拒否はされず応答は返ったが、
 * `[claude-code:unrecognized_model]` 警告（モデルカタログ未知→コンテキスト窓 200k 前提で auto-compact）
 * が出ることを確認したため、SDK を 0.3.332（同梱 Claude Code 2.1.332）へバンプした
 * （Opus 5.5 追加サイクルのような hard 400 ではなく soft warning だった点が今回との違い）。
 * devin 側も同時に `devin models list --format json` で実測し、`claude-sonnet-5.5`/
 * `claude-haiku-5.5`/`claude-fable-5.2` の3ファミリーを追加（いずれも実在確認済み）。
 * 併せて `sonnet`/`haiku` エイリアスの解決先が無警告で移動していたことも判明
 * （`sonnet`→Sonnet 5.5、`haiku`→Haiku 5.5。`opus`→Opus 5.5 のまま変化なし）ので該当2件の
 * description のみ更新した。
 *
 * 【今回判明したが対応していない既存のズレ（別サイクルで対応）】同じ実測で devin の
 * `gpt`/`gemini`/`swe` エイリアスも無警告で移動済みと判明（`gpt`→GPT-6.2 Sol、`gemini`→Gemini 4
 * Neon、`swe`→SWE-2.1）。さらに `codex` エイリアスと `gpt-5.3-codex` ファミリー自体が devin の
 * カタログから消滅していた（Codex 系統が廃止された可能性）。これらは Claude 以外のベンダーの
 * 全面的な再調査（#310/2026-10-27 のような専用サイクル）が必要なスコープのため、本サイクルでは
 * 意図的に手を付けていない（`AI_MODEL_CATALOG.devin` の `gpt`/`gemini`/`swe`/`codex`/`gpt-5.3-codex`
 * は 2026-09-28 時点の値のまま残置）。
 *
 * 【2026-12-23 追記: Opus 5.6 追加サイクル】`claude-opus-5-6`（2026-12-21、$4/$20 per MTok、1M/128K）を追加。
 * 同梱 SDK 0.3.332 のまま `query({options:{model:'claude-opus-5-6'}})` が警告なしで応答することを実機で
 * 確認したため SDK は据え置き（npm 最新は 0.3.357）。同日の `claude-sonnet-5-6`（$2/$10、thinking 常時）も
 * 同じく実機確認して追加。Opus 5.5・Sonnet 5.5 は残置。gemini は `gemini-helium` を
 * gemini-cli 0.65.0 で実測して追加（推測 ID の `gemini-3.9-flash` は 404）。devin/opencode は
 * この機体に CLI が無く未検証のため据え置き（Devin の `opus` エイリアスの解決先は未再実測）。
 * codex は本機のキャッシュが 12/12 時点（codex-cli 0.163.0）で新顔を確認できず据え置き。
 *
 * 【新モデル追加時の注意】フル ID なら CLI/Node.js を更新せず使えるという設計判断（本ファイル末尾の
 * `isUnsafeModelId` 節参照）は、#353（Fable 5.1 / 同梱 Claude Code ≥2.1.251 必須）と Opus 5.5 追加
 * サイクル（≥2.1.280 必須）で**2度**破れている。カタログに ID を追加するだけでは Agent 側の同梱
 * Claude Code（`@anthropic-ai/claude-agent-sdk` の `claudeCodeVersion`）が対応していなければ実行時に
 * 400 で失敗する。新モデル追加時は必ず実機/実SDKで `query({options:{model:'<新ID>'}})` を試し、
 * 拒否されないか・要求バージョンが何かを確認してから追加すること（devin は素通しのためこの制約は無い）。
 */
export const AI_MODEL_CATALOG: Record<ModelSelectableAiTool, ModelOption[]> = {
  claude: [
    { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', description: '最高性能（最新、2026-11-09、$8/$40 per MTok、文脈1M/出力128K、adaptive thinking 常時、既定 effort=high）' },
    { id: 'claude-opus-5-6', name: 'Claude Opus 5.6', description: '高性能（推奨・最新、2026-12-21、$4/$20 per MTok、文脈1M/出力128K、adaptive thinking 常時）' },
    { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', description: '高性能（1つ前の世代、$4/$20 per MTok、文脈1M/出力128K、adaptive thinking 常時、既定 effort=medium）' },
    { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6', description: 'バランス型（最新、2026-12-21、$2/$10 per MTok、thinking 常時）' },
    { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', description: 'バランス型（1つ前の世代、2026-09-28、$2/$10 per MTok、文脈1M/出力128K、既定 effort=high）' },
    { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', description: '高速・低コスト（最新、2026-10-07、$0.10/$0.50 per MTok、10万トークン超は$0.50/$2.50、文脈1M/出力128K）' },
    { id: 'claude-fable-5-1', name: 'Claude Fable 5.1', description: '最高性能（旧世代、$10/$50 per MTok、文脈1M/出力128K、adaptive thinking 常時）' },
    { id: 'claude-fable-5', name: 'Claude Fable 5', description: '最高性能（旧世代・Mythos クラス、$10/$50 per MTok）' },
    { id: 'claude-opus-5', name: 'Claude Opus 5', description: '高性能（旧世代、$5/$25 per MTok）' },
    { id: 'claude-opus-4-8', name: 'Claude Opus 4.8', description: '高性能（旧世代）' },
    { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', description: 'バランス型（旧世代、$2/$10 per MTok）' },
    { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', description: '高速・低コスト（旧世代、$1/$5 per MTok、文脈200K/出力64K）' },
    { id: 'opus', name: 'Claude Opus（CLI版）', description: 'CLI デフォルト解決' },
    { id: 'sonnet', name: 'Claude Sonnet（CLI版）', description: 'CLI デフォルト解決' },
    { id: 'haiku', name: 'Claude Haiku（CLI版）', description: 'CLI デフォルト解決' },
  ],
  // #310 追記: 2026-08-18 に実機の `~/.codex/models_cache.json`（codex-cli 0.147.0）で
  // visibility==='list' なモデルを priority 昇順で確認して置き換え。
  // 旧カタログの gpt-5.3-codex/gpt-5.2-codex/gpt-5.1-codex-max/gpt-5.1-codex は
  // このバージョンには存在しない（#309 実装時に実機確認せず記載した誤り）。
  // 実際の CLI 既定モデルは gpt-5.5 ではなく gpt-5.6-sol（過去セッションログで実測確認済み）。
  // 2026-10-23 追記: GPT-6 世代3件（astra/sol/luna）を追加。uso8m の codex-cli 0.163.0 の
  // `~/.codex/models_cache.json` で visibility==='list' を実測し、`codex exec -m <slug>` で
  // 3件とも応答を確認済み。本機（x220-158-18-103、codex-cli 0.164.0）の同キャッシュでも存在を再確認した。
  // 同キャッシュには priority 最上位の `gpt-6.1-sol` も載っているが、今回は意図的に未追加
  // （次に世代を追うならここが候補）。`gpt-5.5`/`gpt-5.4`/`gpt-5.4-mini` は新バージョンの
  // キャッシュには存在しないが、旧 CLI を使う機のために残置する（削除しない）。
  // CLI 既定モデルの扱いは今回変更しない（`gpt-5.6-sol` の「（CLI 既定）」表記は据え置き）。
  // 2026-12-12 追記: GPT-6.3 Astra / 6.2 Sol / 6.2 Astra / 6.1 Terra / 6.1 Sol を追加。
  // 根拠は FMVD52001 の codex（更新後）の `models_cache.json`（visibility==='list'、priority 昇順で
  // gpt-6.3-astra が先頭）。ただし codex-cli 0.163.0 の機体（ubuntu 母艦）では 6.2 以降が
  // `model_not_found`（"not supported when using Codex with a ChatGPT account"）になるため、
  // 古い CLI の機体では codex を更新しないと選んでも動かない。
  codex: [
    { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', description: 'GPT-6.3 世代の最上位（最新）' },
    { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', description: 'GPT-6.2 世代のバランス型' },
    { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', description: 'GPT-6.2 世代の上位' },
    { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', description: 'GPT-6.1 世代の普段使い' },
    { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', description: 'GPT-6.1 世代のバランス型' },
    { id: 'gpt-6-astra', name: 'GPT-6 Astra', description: 'GPT-6 世代の最上位' },
    { id: 'gpt-6-sol', name: 'GPT-6 Sol', description: 'GPT-6 世代のバランス型' },
    { id: 'gpt-6-luna', name: 'GPT-6 Luna', description: 'GPT-6 世代の軽量・高速' },
    { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol', description: '最上位・難バグ/設計（CLI 既定）' },
    { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra', description: 'バランス型・普段使いの本命' },
    { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna', description: '軽量・高速・低コスト' },
    { id: 'gpt-5.5', name: 'GPT-5.5', description: '旧世代上位' },
    { id: 'gpt-5.4', name: 'GPT-5.4', description: '旧世代・日常コーディング' },
    { id: 'gpt-5.4-mini', name: 'GPT-5.4 Mini', description: '旧世代・小型高速' },
  ],
  // 2026-10-27: gemini-user 機体の 404 調査（`Unknown arguments: approval-mode` 根治サイクルの続き）で
  // 旧カタログ6件を母艦（gemini-cli 0.65.0、`gemini --skip-trust --approval-mode plan -m <id> -p "..."`
  // で API v1beta に対して実測）にかけたところ、2件が全ユーザー・全マシンで hard 404 と判明:
  //   - `gemini-3.1-pro`（旧カタログ先頭＝最も選ばれやすかった）→ 正しい ID は `gemini-3.1-pro-preview`
  //     （`-preview` サフィックス必須。pro 系はこのサフィックスが無いと存在しない）
  //   - `gemini-2.5-pro` → Google 側で提供終了済み（CLI バージョンに関係なく 404。#309 でも
  //     「残置する」慣習にしていた codex と異なり、サーバー側廃止は CLI を更新しても直らないため
  //     本件は例外として削除する）
  // 同時にカタログ外だった `gemini-3.8-flash`（現行世代）・`gemini-3.5-flash-lite` も有効と確認したため追加。
  // `gemini-3.1-pro` は #309 実装時に実機未検証のまま入った ID だった（`constants.ts` 冒頭 JSDoc が
  // 警告する「実機で試してから追加」の罠の3度目）。
  gemini: [
    { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro', description: '最新フラッグシップ（pro 系で唯一有効、-preview 必須）' },
    { id: 'gemini-helium', name: 'Gemini Helium', description: '中位モデル・大量処理/エージェント向け（2026-12-18、gemini-cli 0.65.0 で応答確認済み）' },
    { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', description: '高速（現行世代）' },
    { id: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash', description: '高速' },
    { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', description: '高速（旧世代）' },
    { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite', description: '軽量・低コスト' },
    { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash-Lite', description: '軽量・低コスト（旧世代）' },
    { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', description: '旧世代・高速' },
  ],
  // Devin モデルカタログ更新サイクル（2026-09-28）: devin 3000.6.14 実機で
  // `devin models list --format json`（52 ファミリー、実行時にサーバから最新取得）を実測し
  // 13 件 → 24 件へ純増（削除は0件、旧13件は全て今も Active）。
  //
  // 【重要】ローカルの `%LOCALAPPDATA%\devin\cli\model_configs_v5.*.bin` キャッシュは古くなるため
  // 根拠にしないこと（今回の実測時点で 9/7 のキャッシュには Opus 5.5 が含まれていなかった）。
  // 正は常に `devin models list --format json`（`aliases` フィールドでエイリアス解決先も分かる）。
  //
  // 【重要】opus/sonnet/haiku/gpt/gemini/swe/codex のようなエイリアスは、対応 family の世代が
  // 上がると**無警告で解決先が変わる**（実測: opus は Opus5→5.5、gpt は GPT-5.6 Sol→GPT-6 Sol、
  // gemini は→3.8 Flash へ移動していた）。そのため「最新に自動追従したい」エイリアスと
  // 「世代を固定したい」family slug を**対で**カタログに載せる方針にした（片方だけだと、
  // 自動追従派は気づかず単価が変わり、固定派は新モデルに永久に届かない）。
  // 値は slug か alias のみ（family_uid は書かない）。
  // effort サフィックス（-low/-medium/-high/-xhigh/-max）は実装を追加せず、対応 family の
  // description に書式を明記するだけで使えるようにしてある（判明7 で受理を実証済み）。
  devin: [
    { id: 'adaptive', name: 'Adaptive', description: '品質とコストを自動調整（既定候補）' },
    // -- Claude --
    { id: 'opus', name: 'Claude Opus（最新追従）', description: '最新 Opus に自動追従（2026-11-26 再実測時点: Claude Opus 5.5、変化なし）。-low/-medium/-high/-xhigh/-max で推論量指定可、例: opus-low' },
    { id: 'claude-fable-5.2', name: 'Claude Fable 5.2', description: '最高性能クラス・最新（$8/$0.2/$40 per MTok、1M ctx、-fast 版は $16/$80）' },
    { id: 'claude-opus-5.5', name: 'Claude Opus 5.5', description: '高性能・推奨（$4/$0.2/$20 per MTok、1M ctx）。推論量は claude-opus-5-5-{low,medium,high,xhigh,max}、-fast 版は $8/$40' },
    { id: 'claude-opus-5', name: 'Claude Opus 5', description: '旧世代 Opus に固定（$5/$0.5/$25 per MTok、1M ctx）' },
    { id: 'claude-fable-5.1', name: 'Claude Fable 5.1', description: '旧世代最高性能クラス（$10/$0.25/$50 per MTok、1M ctx）' },
    { id: 'sonnet', name: 'Claude Sonnet（最新追従）', description: 'バランス型。最新 Sonnet に自動追従（2026-11-26 再実測時点: Claude Sonnet 5.5。従来の Claude Sonnet 5 から移動済み）。-low/-medium/-high/-xhigh/-max で推論量指定可、例: sonnet-low' },
    { id: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5', description: 'バランス型・最新に固定（$2/$0.1/$10 per MTok、1M ctx）' },
    { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', description: '旧世代バランス型に固定（$2/$0.2/$10 per MTok、1M ctx）' },
    { id: 'haiku', name: 'Claude Haiku（最新追従）', description: '高速・低コスト。最新 Haiku に自動追従（2026-11-26 再実測時点: Claude Haiku 5.5。従来の Claude Haiku 4.5 から移動済み）' },
    { id: 'claude-haiku-5.5', name: 'Claude Haiku 5.5', description: '高速・低コスト・最新に固定（$0.1/$0.01/$0.5 per MTok、1M ctx）' },
    { id: 'claude-haiku-4.5', name: 'Claude Haiku 4.5', description: '旧世代高速・低コストに固定（$1/$0.1/$5 per MTok、200K ctx）' },
    // -- GPT --
    { id: 'gpt', name: 'GPT（最新追従）', description: '最新 GPT に自動追従（2026-09-28 時点: GPT-6 Sol）。-low/-medium/-high/-xhigh/-max で推論量指定可、例: gpt-low' },
    { id: 'gpt-6-sol', name: 'GPT-6 Sol', description: 'GPT-6 の本命・普段使い（$2/$0.2/$10 per MTok、1M ctx）' },
    { id: 'gpt-6-astra', name: 'GPT-6 Astra', description: 'GPT-6 最上位（$10/$1/$50 per MTok、1M ctx）' },
    { id: 'gpt-6-luna', name: 'GPT-6 Luna', description: '超低コスト（$0.1/$0.01/$0.5 per MTok、1M ctx）' },
    { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra', description: '旧世代バランス（$2/$0.2/$12 per MTok）' },
    { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna', description: '旧世代軽量（$0.2/$0.02/$1.2 per MTok）' },
    { id: 'codex', name: 'Codex（最新追従）', description: 'コーディング特化。最新 Codex 系に自動追従（2026-09-28 時点: GPT-5.3-Codex）' },
    { id: 'gpt-5.3-codex', name: 'GPT-5.3-Codex', description: 'コーディング特化に固定（$1.75/$0.17/$14 per MTok、400K ctx）' },
    // -- Gemini --
    { id: 'gemini', name: 'Gemini（最新追従）', description: '最新 Gemini に自動追従（2026-09-28 時点: Gemini 3.8 Flash）' },
    { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', description: '高速・低コストに固定（$0.75/$0.08/$3.75 per MTok、1M ctx）' },
    { id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro', description: '高精度 Gemini（$2/$0.2/$12 per MTok）' },
    // -- その他 --
    { id: 'swe', name: 'SWE（最新追従）', description: 'SWE 特化・高速。最新 SWE に自動追従（2026-09-28 時点: SWE-2）' },
    { id: 'swe-2', name: 'SWE-2', description: 'SWE 特化・高速に固定（262K ctx、無料）' },
    { id: 'glm-5.3', name: 'GLM 5.3', description: '低コスト（$1.4/$0.26/$4.4 per MTok）' },
    { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', description: '最安クラス（$0.22/$0.01/$0.66 per MTok、1M ctx）' },
  ],
  // opencode CLI 統合サイクル（2026-12-02）: opencode 自身のゲートウェイ（`opencode-go`＝有料枠、
  // `opencode`＝無料枠）経由で各モデルファミリーを使う。id は `-m` にそのまま渡す `provider/model` 形式。
  // 単価は `opencode models <provider> --verbose`（opencode v1.19.6）実測値（$/1M tokens）。
  // 【重要】他ツールと同じ罠（カタログに実機未検証の ID を書いて事故った前例が複数回ある）を踏まないため、
  // ここに載せた28件は全て実機疎通確認（`opencode run "..." -m <id> --format json` で exit 0・応答取得）
  // を経てから追加した（本コミット時点での確認状況は devlog 参照）。
  //
  // モデルカタログ拡張サイクル（2026-12-03）: 無料枠 `opencode/*` も実機疎通確認で正常動作を確認済み
  // （`opencode/deepseek-v4.1-flash-free` 等。前回サイクルの「contributor 限定等の制約があり不向き」
  // は未検証のまま書いた推測で誤りだった。有料枠と別エンドポイント＝同一認証で問題なく通る）。
  // 【リージョン制限】`opencode-go/deepseek-v4.1-flash`・`opencode-go/deepseek-v4-pro`・
  // `opencode-go/longcat-2.5` は EU/US 外ホストのため、opencode.ai コンソールの「Global regions」が
  // OFF だと `APIError`（statusCode 400）になる（モデル不在・認証エラーではない）。ON にして
  // 2026-12-07 に疎通確認できたので追加した。OFF の利用者は選んでも失敗する（description に明記）。
  //
  // モデル追加（2026-12-07）: Go プランの未登録18件を実機確認（opencode v2.4.5）して14件を追加。
  // 残り4件は「Allow paid endpoints that train on request data」の許可が必要なため未登録:
  //   muse-spark-1.2-contributor / muse-spark-1.3-contributor / beam-contributor / iceman-contributor-free
  // 単価・ctx・variants は https://models.dev/api.json の opencode-go より。
  opencode: [
    { id: 'opencode-go/glm-5.3-flash', name: 'GLM 5.3 Flash（既定候補）', description: '高速・低コスト（$0.15/$0.5 per MTok、1M ctx、variants: low/high/max）' },
    { id: 'opencode-go/claude-haiku-5-5', name: 'Claude Haiku 5.5', description: '超低コスト（$0.1/$0.5 per MTok、1M ctx、variants: low/medium/high/xhigh/max）' },
    { id: 'opencode-go/gpt-6-luna', name: 'GPT-6 Luna', description: '超低コスト（$0.1/$0.5 per MTok、1.05M ctx、variants: none/low/medium/high/xhigh/max）' },
    { id: 'opencode-go/glm-5.3', name: 'GLM 5.3', description: 'バランス型（$1.4/$4.4 per MTok、1M ctx、variants: low/high/max）' },
    { id: 'opencode-go/grok-4.7', name: 'Grok 4.7', description: '高性能（$2/$6 per MTok、500K ctx、variants: low/medium/high/xhigh）' },
    { id: 'opencode-go/kimi-k3.1-pro', name: 'Kimi K3.1 Pro', description: '高性能・大容量context（$2/$10 per MTok、1,048,576 ctx、variants: low/high/max）' },
    { id: 'opencode-go/hy4-flash', name: 'Hy4 Flash', description: '最安クラス（$0.07/$0.281 per MTok、1,048,576 ctx、variants: none/high）' },
    { id: 'opencode-go/mimo-v2.6-flash', name: 'MiMo V2.6 Flash', description: '超低コスト（$0.14/$0.28 per MTok、1,048,576 ctx、variant指定不可）' },
    { id: 'opencode-go/qwen3.8-flash', name: 'Qwen3.8 Flash', description: '低コスト（$0.15/$0.47 per MTok、1M ctx、variants: low/medium/xhigh）' },
    { id: 'opencode-go/qwen4-max', name: 'Qwen4 Max', description: '高性能（$1.5/$4.5 per MTok、1M ctx、variants: low/high/xhigh）' },
    { id: 'opencode-go/minimax-m3.1-flash', name: 'MiniMax M3.1 Flash', description: '低コスト・大容量出力（$0.15/$0.6 per MTok、1M ctx/出力512K、variants: low/medium/high/xhigh/max、長文(>512K)は単価上昇）' },
    { id: 'opencode-go/gemini-4-argon', name: 'Gemini 4 Argon', description: '最高性能クラス（$4/$20 per MTok、1,048,576 ctx、variants: low/medium/high）' },
    { id: 'opencode-go/kimi-k3', name: 'Kimi K3', description: '高性能・大容量context（$3/$15 per MTok、1,048,576 ctx、variants: max）' },
    { id: 'opencode-go/qwen3.8-max', name: 'Qwen3.8 Max', description: '高性能（$2/$6 per MTok、1M ctx、variants: low/medium/xhigh）' },
    { id: 'opencode-go/glm-5.4', name: 'GLM 5.4', description: 'バランス型（$1.4/$4.4 per MTok、1M ctx、variants: low/high/max）' },
    { id: 'opencode-go/step-5', name: 'Step 5', description: 'バランス型（$1/$2.7 per MTok、1M ctx、variant指定不可）' },
    { id: 'opencode-go/minimax-m4', name: 'MiniMax M4', description: 'バランス型（$0.8/$3.1 per MTok、1M ctx、variants: low/medium/high/xhigh/max）' },
    { id: 'opencode-go/hy4', name: 'Hy4', description: 'バランス型（$0.834/$2.501 per MTok、1,048,576 ctx、variants: none/high）' },
    { id: 'opencode-go/mimo-v2.6-pro', name: 'MiMo V2.6 Pro', description: '低コスト（$0.435/$0.87 per MTok、1,048,576 ctx、variant指定不可）' },
    { id: 'opencode-go/qwen3.7-plus', name: 'Qwen3.7 Plus', description: '低コスト（$0.4/$1.6 per MTok、1M ctx、variant指定不可）' },
    { id: 'opencode-go/minimax-m3', name: 'MiniMax M3', description: '低コスト（$0.3/$1.2 per MTok、1M ctx、variant指定不可）' },
    { id: 'opencode-go/gpt-5.6-luna', name: 'GPT-5.6 Luna', description: '低コスト（$0.2/$1.2 per MTok、1.05M ctx、variants: none/low/medium/high/xhigh/max）' },
    { id: 'opencode-go/subq-savant-1.4-free', name: 'SubQ Savant 1.4（期間限定無料）', description: '無料・超大容量context（$0 per MTok、4,194,304 ctx、variants: low/high/max、beta）' },
    { id: 'opencode-go/deepseek-v4-pro', name: 'DeepSeek V4 Pro', description: 'バランス型（$0.66/$1.98 per MTok、1M ctx、variants: high/max、EU/US外ホスト）' },
    { id: 'opencode-go/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1017', description: '低コスト（$0.15/$0.6 per MTok、1M ctx、variants: low/high/max、EU/US外ホスト）' },
    { id: 'opencode-go/longcat-2.5', name: 'LongCat 2.5', description: '低コスト（$0.3/$1.2 per MTok、1M ctx、variant指定不可、EU/US外ホスト）' },
    { id: 'opencode/deepseek-v4.1-flash-free', name: 'DeepSeek V4.1 Flash（無料枠）', description: '無料（$0 per MTok、200K ctx、variants: low/high/max）' },
    { id: 'opencode/seaglass-alpha-free', name: 'Seaglass Alpha（無料枠）', description: '無料・大容量context（$0 per MTok、1,048,576 ctx、variants: minimal/low/medium/high/xhigh/max）' },
  ],
};

/**
 * サーバー内部の要約・分類タスク（会話要約・ビルド要約・自然言語コマンド解析・Dev Report 生成等）が
 * 内部固定で使う Anthropic モデル ID。ユーザー選択可能な `AI_MODEL_CATALOG` とは別軸（ユーザーには
 * 露出しない内部ユーティリティ呼び出し専用）。
 *
 * #353 で 7 箇所に分散していた `'claude-haiku-4-5-20251001'` ハードコードをこの定数へ集約（値は無変更）。
 *
 * 【重要・次に触る人へ】このスナップショットの retirement は 2026-10-15 以降（カタログ内で最も近い）。
 * 差し替える際は、呼び出し元 7 箇所すべてが `temperature` を渡している点に注意すること
 * （`temperature`/`top_p`/`top_k` は Claude Opus 4.7 以降で 400 エラーになる。#353 調査時点の呼び出し先は
 * すべて Haiku 系のため無害だが、Opus/Sonnet 系スナップショットへ変更する場合は `temperature` を先に外すこと）。
 */
export const UTILITY_MODEL_ANTHROPIC = 'claude-haiku-4-5-20251001';

/** モデル ID として許可しない危険文字を含むかチェック（CLI 引数・TOML インジェクション防止） */
export function isUnsafeModelId(value: string): boolean {
  return /["'`;$\n\r]/.test(value) || /\s/.test(value);
}

/** ツール名が plan/exec モデル分離設定の対象かどうか判定 */
export function isModelSelectableAiTool(aiTool: string): aiTool is ModelSelectableAiTool {
  return aiTool === 'claude' || aiTool === 'codex' || aiTool === 'gemini' || aiTool === 'devin' || aiTool === 'opencode';
}

// Status emojis
export const STATUS_EMOJI = {
  online: '🟢',
  offline: '⚪',
  running: '🤖',
  starting: '🚀',
  stopped: '⏹️',
  error: '❌',
} as const;

// プランモード中に許可する読み取り専用 Bash コマンドのデフォルトリスト（Linux 用）
// 注意: `Bash(cmd)` は完全一致（引数なし）、`Bash(cmd *)` はプレフィックスマッチ（引数付き）
// 引数なしでも使うコマンドには両方必要
export const DEFAULT_ALLOWED_TOOLS_LINUX: string[] = [
  // PM2 ログ・ステータス確認
  'Bash(pm2 logs)',
  'Bash(pm2 logs *)',
  'Bash(pm2 log *)',
  'Bash(pm2 status)',
  'Bash(pm2 status *)',
  'Bash(pm2 list)',
  'Bash(pm2 list *)',
  'Bash(pm2 show *)',
  'Bash(pm2 describe *)',
  // システム・ログ確認
  'Bash(journalctl *)',
  'Bash(systemctl status *)',
  'Bash(systemctl is-active *)',
  // Git 読み取り
  'Bash(git log)',
  'Bash(git log *)',
  'Bash(git status)',
  'Bash(git status *)',
  'Bash(git diff)',
  'Bash(git diff *)',
  'Bash(git show *)',
  'Bash(git branch)',
  'Bash(git branch *)',
  // システム情報
  'Bash(ps *)',
  'Bash(free)',
  'Bash(free *)',
  'Bash(df)',
  'Bash(df *)',
  'Bash(du *)',
  'Bash(ss *)',
  'Bash(netstat)',
  'Bash(netstat *)',
  // Docker（参照のみ）
  'Bash(docker ps)',
  'Bash(docker ps *)',
  'Bash(docker logs *)',
  'Bash(docker compose ps)',
  'Bash(docker compose ps *)',
  'Bash(docker compose logs *)',
  // ファイル検索（読み取り専用）
  'Bash(find *)',
  'Bash(locate *)',
  'Bash(which *)',
  // ログ・ファイル読み取り
  'Bash(tail *)',
  'Bash(head *)',
  'Bash(wc *)',
  'Bash(ls)',
  'Bash(ls *)',
  // ネットワーク・サーバー状態
  'Bash(curl *)',
  'Bash(lsof *)',
  'Bash(uptime)',
  'Bash(uptime *)',
  // リバースプロキシ確認
  'Bash(caddy *)',
  // #332: 検証コマンド（テスト・型チェックのみ。ファイルを書く pnpm build 等は含めない）
  'Bash(pnpm test)',
  'Bash(pnpm test *)',
  'Bash(pnpm lint)', // --fix で書き込み得るため引数付き(*)は追加しない
  'Bash(npx tsc --noEmit)',
  'Bash(npx tsc --noEmit *)',
];

/**
 * #332: plan モードの strictReadonly ポリシー時に Bash 以外で常時許可するツール名。
 * 判断基準: 「読み取り専用か判断に迷うものは deny ではなく allow 側に倒す」（人間承認時の追記）。
 * - Read/Glob/Grep/NotebookRead: ファイル読み取り専用
 * - Task: サブエージェント起動（内部ツール呼び出しは親の canUseTool を経由する前提）。
 * - Agent: サイクルS1（2026-11-12）で追加。SDK 0.3 系（Claude Code 2.1.282 系）はサブエージェント
 *   起動ツールの名称を `Task` から `Agent` に変更している（稼働ログ実測 `Using tool: Agent`）。
 *   サブエージェント発のツール呼び出しも同一の `canUseTool`/PreToolUse フックに `agentID` 付きで
 *   ルーティングされる（SDK 型定義 `CanUseTool.agentID?`・PreToolUse hook input の `agent_id` で確認）
 *   ため、ツール起動自体を deny 側に倒す必要はない。`Task` は旧 SDK 互換のため残す。
 * - ToolSearch/TaskOutput/TaskStop: 前サイクルの調査ログで実使用を確認済みの読み取り/制御系ツール
 *   （TaskStop は実行中タスクの停止で書き込みではないため allow 側）
 * - TodoWrite: ファイル書き込みではなくセッション内タスクリストの更新のみのため allow 側
 * - WebFetch/WebSearch: 外部読み取りのみでリポジトリを変更しない
 * Write/Edit/MultiEdit/NotebookEdit/ExitPlanMode は意図的に含めない。
 */
export const PLAN_READONLY_TOOLS: string[] = [
  'Read',
  'Glob',
  'Grep',
  'NotebookRead',
  'Task',
  'Agent',
  'ToolSearch',
  'TaskOutput',
  'TaskStop',
  'TodoWrite',
  'WebFetch',
  'WebSearch',
];

/**
 * #333: strictReadonly の Bash 判定で「先頭コマンド名が単体で読み取り専用と確定できる」もの。
 * ここに載っていれば引数にグロブ（* ? []）や複数パスが含まれていても deny 理由にしない
 * （#333 の根本原因: 従来はコマンド文字列全体の前方一致だったため `ls doc/*` のような
 * グロブ付き読み取りコマンドが allowedTools のプレフィックスと一致せず deny されていた）。
 * サブコマンドで書き込みになり得るもの（git/pm2/docker/npm 等）はここに含めず、
 * 個別の allowedTools ルール（Bash(git log *) 等）側で判定する。
 * `env` は `env rm file` のように別コマンドの前段として書き込みを隠せるため意図的に含めない。
 * `sed`/`awk`/`xargs`/`echo`/`printf` も書き込み手段になり得るため含めない。
 */
export const PLAN_READONLY_BASH_COMMANDS: string[] = [
  'ls', 'cat', 'head', 'tail', 'wc',
  'grep', 'egrep', 'fgrep', 'rg',
  'find', 'locate', 'which', 'file', 'stat',
  'sort', 'uniq', 'cut', 'tr', 'nl', 'column', 'diff', 'jq',
  'basename', 'dirname', 'realpath', 'readlink', 'pwd', 'cd',
  'date', 'whoami', 'id', 'hostname', 'uname', 'printenv',
  'df', 'du', 'free', 'uptime', 'ps', 'pgrep', 'lsof', 'ss', 'netstat',
  // Windows CLI Agent（agents/linux で実行）向け
  'dir', 'type', 'where',
];

/**
 * #333: strictReadonly の Bash 判定で単体・先頭一致した時点で常に write（書き込み系）とみなすコマンド。
 * 単語 1 語のもの（例: 'rm'）は argv0 一致、"cmd sub" 形式（例: 'git commit'）は
 * git のグローバルフラグ（-C 等）を読み飛ばした先頭 2 トークン一致で判定する
 * （decideBashCommand/isWriteBashCommand を参照）。
 */
export const PLAN_WRITE_BASH_COMMANDS: string[] = [
  'rm', 'mv', 'cp', 'touch', 'mkdir', 'rmdir', 'chmod', 'chown', 'chgrp',
  'ln', 'dd', 'truncate', 'tee', 'install', 'kill', 'pkill',
  'git add', 'git commit', 'git push', 'git checkout', 'git reset',
  'git rm', 'git mv', 'git clean', 'git merge', 'git rebase',
  'git cherry-pick', 'git stash',
  'pm2 restart', 'pm2 stop', 'pm2 delete', 'pm2 kill',
  'systemctl start', 'systemctl stop', 'systemctl restart',
  'systemctl enable', 'systemctl disable', 'systemctl mask',
  'docker run', 'docker rm', 'docker exec', 'docker stop', 'docker kill',
  'docker rmi', 'docker build',
  'npm install', 'npm i', 'npm build', 'npm add', 'npm uninstall',
  'npm remove', 'npm ci', 'npm update', 'npm publish',
  'pnpm install', 'pnpm add', 'pnpm build', 'pnpm remove',
  'pnpm update', 'pnpm publish',
  'yarn install', 'yarn add', 'yarn build', 'yarn remove', 'yarn upgrade',
];

/**
 * #333: strictReadonly で Bash 以外に常に deny（writeTool 理由）とみなすツール名。
 * PLAN_READONLY_TOOLS には含まれないファイル書き込み系ツール一覧。
 */
export const PLAN_WRITE_TOOLS: string[] = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];

// プランモード中に許可する読み取り専用 Bash コマンドのデフォルトリスト（Windows 用）
// 注意: `Bash(cmd)` は完全一致（引数なし）、`Bash(cmd *)` はプレフィックスマッチ（引数付き）
// 引数なしでも使うコマンドには両方必要
export const DEFAULT_ALLOWED_TOOLS_WINDOWS: string[] = [
  // PM2 ログ・ステータス確認
  'Bash(pm2 logs)',
  'Bash(pm2 logs *)',
  'Bash(pm2 log *)',
  'Bash(pm2 status)',
  'Bash(pm2 status *)',
  'Bash(pm2 list)',
  'Bash(pm2 list *)',
  'Bash(pm2 show *)',
  'Bash(pm2 describe *)',
  // Git 読み取り
  'Bash(git log)',
  'Bash(git log *)',
  'Bash(git status)',
  'Bash(git status *)',
  'Bash(git diff)',
  'Bash(git diff *)',
  'Bash(git show *)',
  'Bash(git branch)',
  'Bash(git branch *)',
  // システム情報（PowerShell）
  'Bash(Get-Service *)',
  'Bash(Get-Process *)',
  'Bash(Get-EventLog *)',
  'Bash(tasklist)',
  'Bash(tasklist *)',
  'Bash(sc query *)',
  'Bash(netstat)',
  'Bash(netstat *)',
  // Docker（参照のみ）
  'Bash(docker ps)',
  'Bash(docker ps *)',
  'Bash(docker logs *)',
  'Bash(docker compose ps)',
  'Bash(docker compose ps *)',
  'Bash(docker compose logs *)',
  // ファイル検索・読み取り
  'Bash(Get-Content *)',
  'Bash(type *)',
  'Bash(dir *)',
  'Bash(where *)',
  'Bash(find *)',
  'Bash(Get-ChildItem *)',
  // ネットワーク・サーバー状態
  'Bash(curl *)',
  'Bash(Invoke-WebRequest *)',
  // #332: 検証コマンド（テスト・型チェックのみ。ファイルを書く pnpm build 等は含めない）
  'Bash(pnpm test)',
  'Bash(pnpm test *)',
  'Bash(pnpm lint)', // --fix で書き込み得るため引数付き(*)は追加しない
  'Bash(npx tsc --noEmit)',
  'Bash(npx tsc --noEmit *)',
];

// =============================================================================
// Scaffold テンプレート定義（プロジェクト雛形作成）
// =============================================================================

/** scaffold テンプレートが対応する OS 種別（Machine.managementInfo.os と一致） */
export type ScaffoldTemplateOs = 'linux' | 'darwin' | 'win32';

/**
 * scaffold テンプレートのメタデータ定義
 * サーバーのテンプレート検証・OS 制限・スキル SKILL.md 生成の単一ソース。
 * テンプレートの実体（ファイル内容・生成コマンド）は各 Agent 側の
 * scaffold-templates.ts に定義される（このリストは ID とメタ情報のみ）。
 */
export interface ScaffoldTemplateDef {
  /** テンプレート ID（API の template パラメータ値） */
  id: string;
  /** 表示ラベル */
  label: string;
  /** 説明文 */
  description: string;
  /** 対応 OS（この配列に含まれない OS のマシンでは使用不可） */
  os: ScaffoldTemplateOs[];
  /** 生成に必要な外部 CLI ツール名（未指定なら不要）。Agent 側が which/where で検出 */
  requiredTool?: string;
}

/** 利用可能な scaffold テンプレート一覧 */
export const SCAFFOLD_TEMPLATE_DEFS: ScaffoldTemplateDef[] = [
  {
    id: 'vite-react-web',
    label: 'Vite + React Web',
    description: 'Vite + React 19 + TypeScript + Tailwind CSS v4',
    os: ['linux', 'darwin', 'win32'],
  },
  {
    id: 'flutter-app',
    label: 'Flutter アプリ',
    description: 'flutter create による Flutter プロジェクト（iOS/Android/Web 対応）',
    os: ['linux', 'darwin', 'win32'],
    requiredTool: 'flutter',
  },
  {
    id: 'android-kotlin',
    label: 'Android (Kotlin)',
    description: 'Gradle Kotlin DSL の最小 Android アプリ',
    os: ['linux', 'darwin', 'win32'],
  },
  {
    id: 'xcode-swiftui',
    label: 'Xcode (SwiftUI)',
    description: 'XcodeGen による SwiftUI 最小 iOS アプリ（macOS 専用）',
    os: ['darwin'],
    requiredTool: 'xcodegen',
  },
  {
    id: 'empty',
    label: '空プロジェクト',
    description: 'CLAUDE.md のみの空プロジェクト（用途未定・自由記述向け）',
    os: ['linux', 'darwin', 'win32'],
  },
];

/** テンプレート ID から定義を取得（未定義なら undefined） */
export function getScaffoldTemplateDef(id: string): ScaffoldTemplateDef | undefined {
  return SCAFFOLD_TEMPLATE_DEFS.find((t) => t.id === id);
}

// Default config values
export const DEFAULTS = {
  logCount: 10,
  maxLogCount: 100,
  summaryPeriodDays: 1,
  sessionTimeoutMinutes: 30,
  websocketPingInterval: 30000,
  websocketReconnectDelay: 5000,
  // 再接続設定（baseDelay × 2^attempts でバックオフ、maxDelay で上限）
  // 2026-11-14: maxAttempts（旧: 30回で打ち切り）は撤廃した。打ち切ると process.exit もせず
  // プロセスが生きたまま永久に沈黙し、systemd/crontab の自動復旧も効かない事故があったため、
  // 無期限リトライ + maxDelay による遅延上限のみにする（詳細 doc/devlog/ 参照）。
  reconnect: {
    baseDelay: 2000,      // 初回遅延: 2秒
    maxDelay: 30000,      // 最大遅延: 30秒
    jitterRange: 1000,    // 0-1秒のランダムジッター（複数 Agent の同時再接続を分散）
  },
  /** 接続がこの時間以上安定していたら reconnectAttempts をリセット（ミリ秒） */
  reconnectStableThreshold: 60000,
} as const;
