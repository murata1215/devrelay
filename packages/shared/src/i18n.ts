/**
 * チャット（Discord/Telegram/LINE/WebUI）で使うメッセージの多言語化。
 * #316: WebUI の言語設定（#312/#313）はブラウザの React 層にしか効いておらず、
 * サーバーが返すチャット応答・Agent の進捗表示・AI へ渡すプロンプトは日本語ハードコードのままだった。
 *
 * server / agents(linux,macos,windows) / web の全パッケージが `@devrelay/shared` に依存しているため、
 * 翻訳カタログをここに集約する（#309 のモデルカタログ集約と同方針）。
 *
 * 既定言語は 'ja'（WebUI の既定 'en' とは異なる）。
 * `UserSettings.language` が未設定の既存ユーザーのチャット言語を維持するための意図的な非対称。
 * 明示的に English を選んだユーザーのみ英語になる。
 */

export type Language = 'en' | 'ja';

/** チャットの既定言語。WebUI の既定（'en'）とは異なる点に注意（既存ユーザー保護のため） */
export const DEFAULT_CHAT_LANGUAGE: Language = 'ja';

export function isLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'ja';
}

/**
 * チャット文言カタログ。`{param}` プレースホルダは `tChat()` の第3引数で置換する。
 * 絵文字は言語非依存のためそのまま両言語の値に含める。
 */
export const chatMessages = {
  // --- 共通 ---
  'common.unknownCommand': { en: '❓ Unknown command. Send `h` for help.', ja: '❓ 不明なコマンドです。`h` でヘルプを表示できます。' },
  'common.notConnected': { en: '⚠️ Not connected to a project.', ja: '⚠️ プロジェクトに接続されていません。' },
  'common.notConnectedGuide': {
    en: '⚠️ Not connected to a project.\n\nConnect with `m` → select agent → `p` → select project.',
    ja: '⚠️ プロジェクトに接続されていません。\n\n`m` → エージェント選択 → `p` → プロジェクト選択 の順で接続してください。',
  },
  'common.agentNotConnected': {
    en: '⚠️ Not connected to an agent.\nSend `m` to list agents and connect.',
    ja: '⚠️ エージェントに接続されていません。\n`m` でエージェント一覧を表示して接続してください。',
  },
  'common.sessionNotFound': { en: '❌ Session not found.', ja: '❌ セッションが見つかりません。' },

  // --- スレッド宛先バグ根治サイクル（2026-11-30）: web:command/`//connect` の宛先スレッド検証 ---
  // `not-found`/`not-owner` は同一文言（他人のスレッドの存在を漏らさないための既存 404 規約）。
  // 絵文字を含めない: 本カタログの他キーと異なり、これらは `web:error`（apps/web の
  // useWebSocket.ts が `❌ ${error}` の形で一律プレフィックスを付ける）専用のため、
  // ここで付けると「❌ ❌ …」の二重表示になる。
  'thread.targetNotFound': {
    en: 'The destination thread was not found. Please select a thread from the list on the left.',
    ja: '送信先のスレッドが見つかりません。左の一覧から選び直してください。',
  },
  'thread.targetUnavailable': {
    en: 'You cannot send to this thread.',
    ja: 'このスレッドには送信できません。',
  },
  'thread.targetProjectMismatch': {
    en: 'The destination thread does not belong to this project. Please select a thread again.',
    ja: '送信先スレッドがこのプロジェクトのものではありません。選び直してください。',
  },

  // --- machine (m) ---
  'machine.notLinked': {
    en: '⚠️ Not linked to a WebUI account.\n\nGet a link code with `link` and enter it on the WebUI Settings page.',
    ja: '⚠️ WebUI アカウントに連携されていません。\n\n`link` コマンドでリンクコードを取得し、WebUI の Settings ページで入力してください。',
  },
  'machine.empty': {
    en: '📡 No agents registered.\n\nTo add an agent:\n1. Click "Add Agent" on the WebUI Agents page\n2. Copy the generated token\n3. Run `devrelay setup` on the target machine and enter the token',
    ja: '📡 登録されているエージェントがありません。\n\nエージェントを追加するには:\n1. WebUI の Agents ページで「Add Agent」をクリック\n2. 生成されたトークンをコピー\n3. 対象マシンで `devrelay setup` を実行してトークンを入力',
  },
  'machine.listHeader': { en: '📡 **Agents**\n\n{list}', ja: '📡 **エージェント一覧**\n\n{list}' },
  'machine.notFound': { en: '❌ Agent not found.', ja: '❌ エージェントが見つかりません。' },
  'machine.offline': { en: '⚠️ {name} is offline.', ja: '⚠️ {name} はオフラインです。' },
  'machine.connected': { en: '✅ Connected to **{name}**', ja: '✅ **{name}** に接続しました' },

  // --- project (p) ---
  'project.empty': {
    en: '📁 No projects registered.\n\nRun `devrelay projects add <path>` on the agent side.',
    ja: '📁 プロジェクトが登録されていません。\n\nエージェント側で `devrelay projects add <path>` を実行してください。',
  },
  'project.listHeader': { en: '📁 **Projects** ({machine})\n\n{list}', ja: '📁 **プロジェクト** ({machine})\n\n{list}' },
  'project.notFound': { en: '❌ Project not found.', ja: '❌ プロジェクトが見つかりません。' },
  'project.userInfoFailed': { en: '❌ Failed to get user info.', ja: '❌ ユーザー情報の取得に失敗しました。' },

  // --- select (number) ---
  'select.noList': { en: '⚠️ No list to select from.\nSend `m` or `p` to show a list.', ja: '⚠️ 選択できる一覧がありません。\n`m` または `p` で一覧を表示してください。' },
  'select.outOfRange': { en: '⚠️ {number} is out of range. Enter a number from 1 to {max}.', ja: '⚠️ {number} は範囲外です。1〜{max} の数字を入力してください。' },
  'select.unknown': { en: '⚠️ Unknown selection.', ja: '⚠️ 不明な選択です。' },

  // --- handover (n): スレッド引継ぎ ---
  'handover.listHeader': {
    en: '📋 **Which handover do you want to use?** (project: {project})\n{current}\n{list}\n\nSend `n <number>` to use it (e.g. `n 1`).',
    ja: '📋 **どの引継ぎを使いますか？**（プロジェクト: {project}）\n{current}\n{list}\n\n`n 番号` で引継ぎます（例: `n 1`）。',
  },
  'handover.currentNote': {
    en: '⚠️ This thread currently uses the handover from "{title}". Using another one will discard it.',
    ja: '⚠️ 現在「{title}」の引継ぎを使っています。別の引継ぎを使うと元の引継ぎは消えます。',
  },
  'handover.empty': {
    en: '📋 There are no handover notes yet. Send `n make` in the original thread to create one.',
    ja: '📋 引継ぎ書がありません。元のスレッドで `n make` を送って作ってください。',
  },
  'handover.listItem': {
    en: '{index}. {title} (created: {created}){stale}',
    ja: '{index}. {title}（作成: {created}）{stale}',
  },
  'handover.staleMark': { en: ' ⚠️ conversation continued after it was created', ja: ' ⚠️ 作成後に会話あり' },
  'handover.notConnected': {
    en: '⚠️ Not connected to a thread. Open the thread first, then send `n` / `n make`.',
    ja: '⚠️ スレッドに接続していません。スレッドを開いてから `n` / `n make` を送ってください。',
  },
  'handover.makeAgentOutdated': {
    en: '⚠️ This agent does not support `n make` yet. Update it with `u`.',
    ja: '⚠️ このエージェントは `n make` に未対応です。`u` で更新してください。',
  },
  'handover.makeEmptyThread': {
    en: '⚠️ This thread has no conversation yet, so there is nothing to hand over.',
    ja: '⚠️ このスレッドにはまだ会話が無いので、引継ぐ内容がありません。',
  },
  'handover.made': {
    en: '✅ Handover note created: `doc/handover/{file}`\nSend `n` in the new thread and pick it.',
    ja: '✅ 引継ぎ書を作成しました: `doc/handover/{file}`\n新しいスレッドで `n` を送って選んでください。',
  },
  'handover.makeUnchanged': {
    en: '♻️ No new conversation since the last handover note, so it stays as is: `doc/handover/{file}`\nSend `n` in the new thread and pick it.',
    ja: '♻️ 前回の引継ぎ書の作成以降に会話が無いので、そのまま使えます: `doc/handover/{file}`\n新しいスレッドで `n` を送って選んでください。',
  },
  'handover.disabled': { en: '⚠️ Thread handover is disabled on this server.', ja: '⚠️ このサーバーではスレッド引継ぎが無効になっています。' },
  'handover.offline': { en: '⚠️ The agent is offline.', ja: '⚠️ エージェントがオフラインです。' },
  'handover.agentOutdated': {
    en: '⚠️ This agent does not support thread handover yet. Update it with `u`.',
    ja: '⚠️ このエージェントはスレッド引継ぎに未対応です。`u` で更新してください。',
  },
  'handover.terminalMode': {
    en: '⚠️ Thread handover is not available for terminal-mode projects.',
    ja: '⚠️ ターミナルモードのプロジェクトではスレッド引継ぎを使えません。',
  },
  'handover.currentRunning': {
    en: '⚠️ This thread is running an AI turn. Try again after it finishes.',
    ja: '⚠️ このスレッドは AI が実行中です。終わってからもう一度お試しください。',
  },
  'handover.sourceRunning': {
    en: '⚠️ "{title}" is running an AI turn. Try again after it finishes.',
    ja: '⚠️ 「{title}」は AI が実行中です。終わってからもう一度お試しください。',
  },
  'handover.busy': {
    en: '⚠️ A handover is already in progress. Please wait.',
    ja: '⚠️ 引継ぎ処理が進行中です。少しお待ちください。',
  },
  'handover.generating': {
    en: '📝 Asking the AI of this thread to write a handover note...',
    ja: '📝 このスレッドの AI に引継ぎ書を書いてもらっています...',
  },
  'handover.done': {
    en: '✅ Handover complete.\nFrom: {title}\nFile: `doc/handover/{file}`\n\n{preview}',
    ja: '✅ 引継ぎを完了しました。\n引継ぎ元: {title}\nファイル: `doc/handover/{file}`\n\n{preview}',
  },
  'handover.failed': { en: '❌ Handover failed: {error}', ja: '❌ 引継ぎに失敗しました: {error}' },
  'handover.emptyOutput': {
    en: 'the AI did not return a handover note',
    ja: 'AI から引継ぎ書が返ってきませんでした',
  },

  // --- clear (x) ---
  'clear.wWarning': {
    en: '⚠️ You have not run the `w` command (update docs / commit) yet.\n',
    ja: '⚠️ `w` コマンド（ドキュメント更新・コミット）を実行していません。\n',
  },
  'clear.confirm': { en: '{warnPrefix}⚠️ Clear conversation history? Send `x` again to confirm.', ja: '{warnPrefix}⚠️ 会話履歴をクリアしますか？ もう一度 `x` を送信してください。' },
  'clear.done': { en: '🗑️ Conversation history cleared', ja: '🗑️ 会話履歴をクリアしました' },

  // --- ai (a) ---
  'ai.noTools': { en: '⚠️ No AI tools are configured.', ja: '⚠️ AI ツールが設定されていません。' },
  // プロジェクト AI 選択サイクル（2026-12-06）: `a`（プロジェクトの既定も変更）と `a!`（このスレッドだけ）の
  // 案内文を分ける。{scopeHint} は呼び出し側（handleAiList）が scope に応じて差し込む
  'ai.listHeader': { en: '🤖 **AI Tools**\n\n{list}\n\n{scopeHint}', ja: '🤖 **AI ツール**\n\n{list}\n\n{scopeHint}' },
  'ai.scopeHintProject': { en: 'Switch with `a 1` or `a claude` (also changes this project\'s default AI for new threads). Use `a!` for this thread only.', ja: '`a 1` または `a claude` で切り替え（このプロジェクトの既定 AI＝新しいスレッドの AI も変更します）。このスレッドだけなら `a!` を使ってください。' },
  'ai.scopeHintThread': { en: 'Switch with `a! 1` or `a! claude` (this thread only; the project\'s default AI stays unchanged).', ja: '`a! 1` または `a! claude` で切り替え（このスレッドだけ。プロジェクトの既定は変わりません）。' },
  'ai.projectDefaultMark': { en: ' (project default)', ja: '（プロジェクトの既定）' },
  'ai.listFailed': { en: '❌ Failed to get AI tool list.', ja: '❌ AI ツール一覧の取得に失敗しました。' },
  'ai.switched': { en: '🔄 Switched AI to **{name}**', ja: '🔄 AI を **{name}** に切り替えました' },
  'ai.switchedThreadOnly': { en: '🔄 Switched AI to **{name}** for this thread only (the project\'s default AI stays unchanged)', ja: '🔄 このスレッドだけ AI を **{name}** に切り替えました（プロジェクトの既定は変わりません）' },
  'ai.switchFailed': { en: '❌ Failed to switch AI: {error}', ja: '❌ AI 切り替えに失敗しました: {error}' },
  'ai.switchFailedGeneric': { en: '❌ Failed to switch AI.', ja: '❌ AI 切り替えに失敗しました。' },
  'ai.unknownError': { en: 'unknown error', ja: '不明なエラー' },

  // --- status (s) / recent (r) / continue (c) ---
  'status.notConnected': { en: '📊 Not connected\n\nSend `m` to list agents', ja: '📊 未接続\n\n`m` でエージェント一覧を表示' },
  'recent.empty': { en: '📜 No work history yet.', ja: '📜 作業履歴がありません。' },
  'recent.header': { en: '📜 **Recent work**\n\n{list}', ja: '📜 **直近の作業**\n\n{list}' },
  'continue.noPrevious': {
    en: '⚠️ No previous connection.\n\nSend `m` to list agents and connect.',
    ja: '⚠️ 前回の接続先がありません。\n\n`m` でエージェント一覧を表示して接続してください。',
  },
  'continue.projectNotFound': {
    en: '❌ Previous project not found.\n\nSend `m` to list agents and connect.',
    ja: '❌ 前回のプロジェクトが見つかりません。\n\n`m` でエージェント一覧を表示して接続してください。',
  },
  'continue.offline': { en: '⚠️ **{name}** is offline.\n\nPrevious: {prev}', ja: '⚠️ **{name}** はオフラインです。\n\n前回: {prev}' },
  'continue.reconnected': { en: '🔄 **{project}** reconnected\n{ai} session restored', ja: '🔄 **{project}** に再接続\n{ai} セッション復元' },
  'continue.connected': { en: '🚀 **{project}** connected\n{ai} started', ja: '🚀 **{project}** に接続\n{ai} 起動完了' },

  // --- update (u) ---
  'update.updating': { en: '🔄 Updating agent...\n(connection will be briefly interrupted)', ja: '🔄 Agent を更新中...\n（接続が一時的に切断されます）' },
  'update.checkFailed': { en: '❌ Version check failed: {error}', ja: '❌ バージョン確認に失敗しました: {error}' },
  'update.devRepoWarning': {
    en: '⚠️ Running from a dev repository, remote update unavailable.\nUse `pnpm deploy-agent` instead.',
    ja: '⚠️ 開発リポジトリから実行中のため、リモート更新は不可。\n`pnpm deploy-agent` を使用してください。',
  },
  'update.upToDate': { en: '✅ Agent is up to date\n  commit: {commit} ({date}){runningCodeLines}', ja: '✅ Agent は最新です\n  commit: {commit} ({date}){runningCodeLines}' },
  'update.available': {
    en: '📦 **{machine}**\n  local: {localCommit} ({localDate})\n  remote: {remoteCommit} ({remoteDate})\n  ⚠️ Update available{runningCodeLines}\n\nSend `u` again to update.',
    ja: '📦 **{machine}**\n  ローカル: {localCommit} ({localDate})\n  リモート: {remoteCommit} ({remoteDate})\n  ⚠️ 更新があります{runningCodeLines}\n\nもう一度 `u` を送信すると更新を実行します。',
  },
  // #350: git は最新だが実行中コードが古い（stale dist デッドロック）。もう一度 u で再ビルドを促す
  // #352 Fix C-1: 2回目の u でも stale が消えない場合、u では直せない（自己増殖ループ）ためインストーラー再実行を案内
  'update.staleRebuild': {
    en: '✅ Git is up to date, but the running code looks stale\n  commit: {commit} ({date}){runningCodeLines}\n\nSend `u` again to rebuild.\n\nIf `stale` is still shown after the 2nd `u`, `u` alone cannot fix it — please re-run the installer.',
    ja: '✅ git は最新ですが、実行中コードが古い可能性があります\n  commit: {commit} ({date}){runningCodeLines}\n\nもう一度 `u` を送信すると再ビルドを実行します。\n\n2回目の `u` でも「古い」と表示され続ける場合、`u` では直りません。インストーラーを再実行してください。',
  },
  // #320: u の非同期通知（agent-manager.ts、sessionId/UserContext を持たないためここに専用キー）
  'update.completed': { en: '✅ **{machine}** update completed', ja: '✅ **{machine}** の更新が完了しました' },
  'update.failed': { en: '❌ Agent update failed: {error}', ja: '❌ Agent 更新に失敗しました: {error}' },
  'update.timedOut': {
    en: '⚠️ Agent update timed out (5 min).\nCheck `~/.devrelay/logs/update.log`.',
    ja: '⚠️ Agent 更新がタイムアウトしました（5分）。\n`~/.devrelay/logs/update.log` を確認してください。',
  },
  'update.agentOffline': { en: 'Agent is offline', ja: 'Agent がオフラインです' },
  'update.versionCheckTimeout': { en: 'Timed out', ja: 'タイムアウト' },
  'update.required': { en: '⚠️ This agent needs an update. Send `u` to update.', ja: '⚠️ この Agent は更新が必要です。`u` コマンドで更新してください。' },
  // サイクルSB-1b: Sandbox が ON のプロジェクトだが、宛先 Agent が 'sandbox-host' capability を
  // 未申告（Windows 以外・古い版）のため送信を拒否した
  'sandbox.capabilityMissing': {
    en: '⚠️ Sandbox is ON for this project, but this agent does not support Sandbox execution (Windows + a recent agent version required).',
    ja: '⚠️ このプロジェクトは Sandbox が ON ですが、この Agent は Sandbox 実行に対応していません（Windows かつ最新版の Agent が必要です）。',
  },
  // サイクル3.1: 実行中 AI ターンがあるため更新を保留した（D4）。force=true の `u force` で無視できる
  // 2026-10-24: 未知の busy 理由のフォールバック専用に残す（通常は下の理由別キーが使われる）
  'update.deferredBusy': {
    en: '⏸️ AI turn in progress ({count}). Update held. Send `u` again after it finishes, or `u force` to update now anyway.',
    ja: '⏸️ AI 実行中（{count}件）のため更新を保留しました。終了後に `u` を再送するか、`u force` で今すぐ更新できます。',
  },
  // 2026-10-24: busy 理由を正直に分ける（数えていない値を件数として表示しない）。
  // in-flight turn（実行中ターン台帳）由来のみ件数つき、他は件数なしの文言。
  'update.deferredBusyTurn': {
    en: '⏸️ AI turn in progress ({count}). Update held. Send `u` again after it finishes, or `u force` to update now anyway.',
    ja: '⏸️ AI 実行中（{count}件）のため更新を保留しました。終了後に `u` を再送するか、`u force` で今すぐ更新できます。',
  },
  'update.deferredBusySessionRunning': {
    en: '⏸️ A process is currently running. Update held. Send `u` again after it finishes, or `u force` to update now anyway.',
    ja: '⏸️ 実行中の処理があるため更新を保留しました。終了後に `u` を再送するか、`u force` で今すぐ更新できます。',
  },
  'update.deferredBusyRecentAi': {
    en: '⏸️ AI output was produced in the last 10 minutes. Update held. Send `u` again after it finishes, or `u force` to update now anyway.',
    ja: '⏸️ 直近10分に AI の出力があったため更新を保留しました。終了後に `u` を再送するか、`u force` で今すぐ更新できます。',
  },
  // 2026-10-24: `u force` 一発化（確認なしで即実行した場合の応答）
  'update.forcedUpdating': {
    en: '🔄 `u force`: updating now ({localCommit} → {remoteCommit})...\n(connection will be briefly interrupted)',
    ja: '🔄 `u force`: 今すぐ更新を実行します（{localCommit} → {remoteCommit}）\n（接続が一時的に切断されます）',
  },
  'update.forcedRebuilding': {
    en: '🔄 `u force`: rebuilding now (commit {commit})...\n(connection will be briefly interrupted)',
    ja: '🔄 `u force`: 今すぐ再ビルドを実行します（commit {commit}）\n（接続が一時的に切断されます）',
  },

  // --- claude auth（Claude ログイン切れ検知、リモート再ログイン中継 Phase1） ---
  'claudeAuth.expired': {
    en: '🔒 **{machine}**: Claude login has expired. Log in again on that machine, or send `login` from the WebUI chat for that machine to reconnect remotely.',
    ja: '🔒 **{machine}**: Claude のログインが切れました。そのマシンで再ログインするか、そのマシンの WebUI チャットから `login` を送信してリモート再ログインしてください。',
  },
  'claudeAuth.recovered': { en: '✅ **{machine}**: Claude login recovered', ja: '✅ **{machine}**: Claude のログインが復旧しました' },
  'claudeAuth.runtimeExpiredHint': {
    en: '🔒 Claude login has expired on this machine. Log in again there, or send `login` from the WebUI chat for that machine to continue.',
    ja: '🔒 このマシンで Claude のログインが切れています。再ログインするか、WebUI チャットから `login` を送信してから続けてください。',
  },

  // --- claude login（`login` コマンド、リモート再ログイン中継 Phase2） ---
  'claudeLogin.starting': {
    en: '🔐 Starting Claude re-login for **{machine}**… (fetching the login URL can take up to a minute)',
    ja: '🔐 **{machine}** の Claude 再ログインを開始しています…（URL の取得に数十秒かかることがあります）',
  },
  'claudeLogin.started': {
    en: '🔐 Started Claude re-login for **{machine}**.\nOpen the URL below in your browser, log in, then send the code shown as `login <code>` (within 10 minutes).\n{url}',
    ja: '🔐 **{machine}** の Claude 再ログインを開始しました。\n下の URL をブラウザで開いてログインし、表示されたコードを `login <コード>` の形式で送ってください（10分以内）。\n{url}',
  },
  'claudeLogin.codeAccepted': {
    en: '🔐 Authorization code submitted. Waiting for the result…',
    ja: '🔐 認可コードを送信しました。結果をお待ちください…',
  },
  'claudeLogin.success': {
    en: '✅ **{machine}** re-logged in to Claude{account}',
    ja: '✅ **{machine}** の Claude に再ログインしました{account}',
  },
  'claudeLogin.failed': { en: '❌ Claude re-login failed: {error}', ja: '❌ Claude 再ログインに失敗しました: {error}' },
  'claudeLogin.noFlow': {
    en: '⚠️ No re-login is in progress. Send `login` first.',
    ja: '⚠️ 進行中の再ログインがありません。先に `login` を送ってください。',
  },
  'claudeLogin.timeout': {
    en: '⚠️ Claude re-login timed out (10 min). Send `login` again.',
    ja: '⚠️ Claude 再ログインがタイムアウトしました（10分）。もう一度 `login` を送ってください。',
  },
  'claudeLogin.cancelled': { en: '⛔ Claude re-login cancelled', ja: '⛔ Claude 再ログインを中止しました' },
  'claudeLogin.invalidCode': {
    en: '⚠️ Invalid code format. Please paste only the code shown after logging in.',
    ja: '⚠️ コードの形式が正しくありません。ログイン後に表示されたコードだけを貼り付けてください。',
  },
  'claudeLogin.webOnly': {
    en: '🔒 `login` is only available from the WebUI (to prevent account hijacking via shared channels).',
    ja: '🔒 `login` は WebUI からのみ実行できます（共有チャンネル経由のアカウント乗っ取りを防ぐため）。',
  },
  'claudeLogin.offline': { en: '⚠️ No machine is connected, or it is offline.', ja: '⚠️ 接続中のマシンがない、またはオフラインです。' },
  'claudeLogin.unsupportedAgent': {
    en: '⚠️ This Agent does not support remote re-login (old Agent, or Claude could not be started at all). Please log in directly on that machine (`claude auth login`).',
    ja: '⚠️ この Agent はリモート再ログインに対応していません（旧 Agent、または Claude が全く起動できない状態）。そのマシンで直接ログインしてください（`claude auth login`）。',
  },

  // --- link ---
  'link.webNotNeeded': {
    en: '✅ You are operating directly from the Web interface, so account linking is not needed.',
    ja: '✅ Web インターフェースから直接操作しているため、アカウント連携は不要です。',
  },
  'link.alreadyLinked': {
    en: '✅ This account is already linked to a WebUI account.\n\nLinked to: {target}\nLinked on: {date}',
    ja: '✅ このアカウントは既に WebUI にリンクされています。\n\nリンク先: {target}\nリンク日: {date}',
  },
  'link.code': {
    en: '🔗 **Account Link Code**\n\n`{code}`\n\nEnter this code on the DevRelay WebUI Settings page.\n⏰ Expires in: 5 minutes\n\nWebUI: https://devrelay.io/settings',
    ja: '🔗 **アカウント連携コード**\n\n`{code}`\n\nこのコードを DevRelay WebUI の Settings ページで入力してください。\n⏰ 有効期限: 5分\n\nWebUI: https://devrelay.io/settings',
  },

  // --- agreement ---
  'agreement.sessionUnavailable': { en: '⚠️ Could not retrieve session info.', ja: '⚠️ セッション情報を取得できませんでした' },

  // --- log ---
  'log.notStarted': { en: '⚠️ No session has been started.', ja: '⚠️ セッションが開始されていません。' },
  'log.empty': { en: '📝 No messages.', ja: '📝 メッセージがありません。' },
  'log.header': { en: '📝 **Conversation Log** ({count} messages)\n\n{log}', ja: '📝 **会話ログ** ({count}件)\n\n{log}' },

  // --- summary ---
  'summary.comingSoon': { en: '📋 Summary feature coming soon.\n\nUse `log` to check the log.', ja: '📋 要約機能は準備中です。\n\n`log` でログを確認できます。' },

  // --- disconnect (remote) ---
  'disconnect.notConnected': { en: 'No remote project is currently connected.', ja: '接続中のリモートプロジェクトはありません。' },
  'disconnect.done': { en: '🔌 Disconnected from {name}. `e` / `w` will return to your own project.', ja: '🔌 {name} との接続を解除しました。`e` / `w` は自身のプロジェクトに戻ります。' },

  // --- exec (e) ---
  'exec.forwarding': { en: '🔗 Forwarding to {name}...', ja: '🔗 {name} に転送中...' },
  'exec.defaultInstruction': {
    en: 'exec (start executing according to the plan)',
    ja: 'exec（プランに従って実装を開始してください）',
  },
  'exec.sessionInfoNotFound': {
    en: '❌ Session info not found. Send `c` to reconnect.',
    ja: '❌ セッション情報が見つかりません。`c` で再接続してください。',
  },
  'exec.reconnected': { en: '🔄 Reconnected to the last project ({machine} / {project})', ja: '🔄 前回の接続先（{machine} / {project}）に再接続しました' },

  // --- quit (q) ---
  'quit.done': { en: '👋 Disconnected', ja: '👋 切断しました' },

  // --- progress（サーバー進捗ボックス + Agent ツール使用表示、#318） ---
  // #318: elapsedSec/elapsedMin はアイコン無しの「経過時間ラベル」。
  // session-manager.ts では自前で ⏱️ を前置し、ai-runner.ts の Devin/Codex ハートビートでは
  // 「(45s elapsed)」のように括弧内へそのまま埋め込むため、あえてアイコンを含めない。
  'progress.processing': { en: '🤖 **Processing...**', ja: '🤖 **処理中...**' },
  'progress.elapsedSec': { en: '{n}s elapsed', ja: '{n}秒経過' },
  'progress.elapsedMin': { en: '{n}m elapsed', ja: '{n}分経過' },
  'progress.usingTool': { en: '🔧 Using {tool}...', ja: '🔧 {tool}を使用中...' },
  'progress.mcpTool': { en: 'MCP tool', ja: 'MCP ツール' },
  'progress.devinRunning': { en: '⏳ Devin running... ({label}{limit})', ja: '⏳ Devin 実行中... ({label}{limit})' },
  'progress.codexRunning': { en: '⏳ Codex running... ({label})', ja: '⏳ Codex 実行中... ({label})' },
  'progress.opencodeRunning': { en: '⏳ opencode running... ({label})', ja: '⏳ opencode 実行中... ({label})' },
  'progress.runtimeLimitSuffix': { en: ' / limit {min}m', ja: ' / 上限{min}分' },
  'progress.timeout': { en: '⏱️ Timeout: no response from agent ({min} minutes elapsed)', ja: '⏱️ タイムアウト: エージェントから応答がありませんでした（{min}分経過）' },
  'progress.complete': { en: '✅ Done', ja: '✅ 完了' },
  // 2026-09-30: 停止手段の発見可能性改善。長時間実行中の Discord/Telegram 進捗ボックスにのみ表示
  // （WebUI は進捗表示に停止ボタンがあるため対象外。progress-cancel-hint.ts の shouldShowCancelHint 参照）。
  // 先頭絵文字は 💡 固定（⏳/🔧/📊 Rate Limit は progress-markers.ts の除去パターンと衝突するため避ける）。
  'progress.cancelHint': { en: '💡 Send `k` to stop this run', ja: '💡 停止するには `k` を送信してください' },

  // --- agent-manager.ts（sessionId のみ保持するハンドラ、#319） ---
  'aiStatus.error': { en: '❌ Error: {error}', ja: '❌ Error: {error}' },
  'aiStatus.running': { en: '🤖 AI Status: {status}', ja: '🤖 AI Status: {status}' },
  'agreement.upToDate': { en: '✅ DevRelay Agreement up to date', ja: '✅ DevRelay Agreement 対応済み' },
  'agreement.outdated': { en: '⚠️ DevRelay Agreement outdated - update to the latest with `ag`', ja: '⚠️ DevRelay Agreement 旧版 - `ag` で最新版に更新できます' },
  'agreement.none': { en: '⚠️ DevRelay Agreement not applied - apply it with `ag`', ja: '⚠️ DevRelay Agreement 未対応 - `ag` で対応できます' },
  'storage.saved': { en: '💾 Storage context saved ({n} chars)', ja: '💾 ストレージコンテキストを保存しました（{n}文字）' },
  'cancel.done': { en: '⛔ AI process cancelled', ja: '⛔ AI プロセスをキャンセルしました' },
  // #355: `c` が実際には効かなかった場合に正直に伝える（従来は cancelAiSession() の戻り値を
  // 無視して常に「キャンセルしました」と表示しており、138分ループでも「止めた」と嘘をついていた）。
  'cancel.failed': { en: '⚠️ Could not stop the AI process (no matching running process was found — it may have already finished, or the machine does not yet support cancellation for this run mode).', ja: '⚠️ AI プロセスを停止できませんでした（対象の実行中プロセスが見つかりませんでした。既に終了しているか、この実行方式ではまだキャンセルに対応していない可能性があります）。' },
  // 2026-09-30: Agent オフライン時に `k` が完全に沈黙していた既存の穴を塞ぐ（rules/project.md #157
  // 「キャンセルは実際に止められたかを正直に報告する」の要求）。cancelAiProcess() の WS 送信自体が
  // 届かないため、agent:ai:cancelled を待たずコマンドハンドラ側で即時に返す。
  'cancel.agentOffline': { en: '⚠️ Could not send the stop request because the agent is not connected (the AI process may still be running on the target machine).', ja: '⚠️ エージェントに接続されていないため停止要求を送れませんでした（AI プロセスは対象マシン上で動き続けている可能性があります）。' },

  // --- session-manager.ts 残り（#319） ---
  'session.machineOffline': { en: '⚠️ Session ended because the machine went offline. Send `c` to reconnect.', ja: '⚠️ マシンがオフラインになったため、セッションが終了しました。`c` で再接続できます。' },

  // --- command-handler.ts の formatDuration/formatRunningCodeLines/handleSession/handleBuild（#319） ---
  'duration.hoursMinutes': { en: '{h}h {m}m', ja: '{h}時間{m}分' },
  'duration.minutesSeconds': { en: '{m}m {s}s', ja: '{m}分{s}秒' },
  'duration.seconds': { en: '{s}s', ja: '{s}秒' },
  'runningCode.line': { en: '\n  Running code: {mtime}', ja: '\n  実行中コード: {mtime}' },
  'runningCode.staleWarning': { en: '\n  ⚠️ Running code may be stale (missed rebuild? Please rebuild the Agent)', ja: '\n  ⚠️ 実行中コードが古い可能性（再ビルド漏れ？ Agent を再ビルドしてください）' },
  'session.notConnected': { en: '📍 Not connected', ja: '📍 未接続' },
  'session.lastConnection': { en: '   Last: {machine} / {project} (send `c` to reconnect)', ja: '   前回: {machine} / {project} (c で再接続)' },
  'session.fetchFailed': { en: '⚠️ Failed to retrieve session information', ja: '⚠️ セッション情報を取得できませんでした' },
  'build.noLogsYet': { en: '📋 No build logs yet. Build logs are recorded when you run `e` / `exec`.', ja: '📋 ビルドログがありません。`e` / `exec` で実行するとビルドが記録されます。' },
  'build.noProjects': { en: '⚠️ No projects found.', ja: '⚠️ プロジェクトがありません。' },
  'build.header': { en: '📋 **Build Log**', ja: '📋 **ビルドログ**' },

  // --- Agent 3OS ai-runner.ts の Codex/Devin 進捗表示 残り（#318 で mcp_tool_call のみ対応済み、#319） ---
  'progress.codexCommand': { en: '💻 Running command: {cmd}', ja: '💻 コマンド実行中: {cmd}' },
  'progress.codexFile': { en: '📝 Updating {path}...', ja: '📝 {path} を更新中...' },
  'progress.codexSearch': { en: '🔍 Searching: {query}', ja: '🔍 検索中: {query}' },
  'progress.devinStep': { en: '{tool} running', ja: '{tool} を実行中' },

  // --- #355: Claude SDK auto-compact 無限ループ検知（sdk-loop-guard.ts） ---
  // 実測 138.3 分・79 回連続の空回りを自動停止するための通知。
  // いずれも「なぜ止めたか」と「セッションを破棄したので次は新規で始まる」を明記する。
  'loopGuard.compactLoop': {
    en: '🛑 **Stopped: auto-compact loop detected**\nAuto-compact happened {compacts} times in a row with no progress (no reply text, no new tool). The session context was already near its limit (~{preTokens} tokens) and kept compacting itself without moving forward for about {minutes} minutes.\nThe session has been discarded, so the next message will start a brand-new session (no resume). Please try your request again.',
    ja: '🛑 **停止しました: auto-compact の無限ループを検知**\n進捗（返信テキストや新しいツール使用）が無いまま auto-compact が{compacts}回連続で発生しました。セッションのコンテキストが既に上限付近（約{preTokens}トークン）で、約{minutes}分間空回りし続けていました。\nセッションは破棄したので、次のメッセージは新規セッションから始まります（resume しません）。お手数ですがもう一度リクエストしてください。',
  },
  'loopGuard.toolRepeat': {
    en: '🛑 **Stopped: identical tool call repeated**\nThe same tool call ({tool}, same arguments) repeated {repeats} times in a row with no progress, over about {minutes} minutes.\nThe session has been discarded, so the next message will start a brand-new session (no resume). Please try your request again.',
    ja: '🛑 **停止しました: 同一ツール呼び出しの連打を検知**\n同じツール呼び出し（{tool}、同じ引数）が進捗なく{repeats}回連続しました（約{minutes}分間）。\nセッションは破棄したので、次のメッセージは新規セッションから始まります（resume しません）。お手数ですがもう一度リクエストしてください。',
  },
  'loopGuard.wallClock': {
    en: '🛑 **Stopped: execution time limit reached**\nThis run has been going for about {minutes} minutes ({compacts} auto-compacts so far) and was force-stopped as a safety net.\nThe session has been discarded, so the next message will start a brand-new session (no resume). Please try your request again.',
    ja: '🛑 **停止しました: 実行時間の上限に到達**\nこの実行は約{minutes}分続いており（これまでの auto-compact 回数: {compacts}回）、安全のため強制停止しました。\nセッションは破棄したので、次のメッセージは新規セッションから始まります（resume しません）。お手数ですがもう一度リクエストしてください。',
  },
  // #355 Workstream C（根治）: 今回のターン中に auto-compact が閾値回数以上発生した場合、
  // ターン自体は最後まで完走させた上でこのメッセージを添え、次のメッセージから新規セッションにする
  // （resume しない）。異常停止ではなく予防的なローテーションのため loopGuard.* とは別キーにする。
  'sessionRotate.autoCompact': {
    en: '🔄 **Note: session rotated (repeated auto-compact)**\nThis turn triggered auto-compact {count} times (threshold: {threshold}), which usually means the conversation history has grown too large. This turn completed normally, but the next message will start a brand-new session (no resume) to avoid the summary growing further.',
    ja: '🔄 **お知らせ: セッションをローテーションしました（auto-compact の多発）**\n今回のターンで auto-compact が{count}回発生しました（しきい値: {threshold}回）。会話履歴が肥大化しているサインのため、このターン自体は最後まで完了しましたが、次のメッセージからは新規セッションで開始します（resume しません）。サマリーがこれ以上肥大化するのを防ぐための予防的な措置です。',
  },

  // --- #377: SDK maxTurns 打ち切りの可視化（get_build_status / BuildLog 完了通知の先頭マーク） ---
  'buildStatus.truncatedMark': {
    en: '⚠️ Stopped early ({stopReason}): ',
    ja: '⚠️ 途中終了（{stopReason}）: ',
  },

  // --- 権限/セキュリティ ---
  'security.permissionDenied': { en: '🔒 You do not have permission to run commands.', ja: '🔒 コマンドを実行する権限がありません。' },
  'security.ipRestricted': {
    en: '🔒 Organization IP access restriction is active; commands cannot be issued from Discord/Telegram. Please use the WebUI from your corporate network.',
    ja: '🔒 組織のIPアクセス制限が有効なため、Discord/Telegram からのコマンド発行はできません。社内ネットワークから WebUI をご利用ください。',
  },

  // --- Devin CLI 非対応フラグ対応（#329: caps 駆動化 + 静かなフォールバック禁止） ---
  // #345: {detail} は「本当に非対応と判定したのか、環境差の疑いがあるのか」を切り分けるための
  // 診断サフィックス（例: "devin 3000.1.27 / help 4128 chars / probe=ok"）。全 OS の呼び出し側で必ず渡す。
  // #347: --config（--agent-config の後継）が使える端末では読み取り専用は実際に強制される（自動）。
  // このキーが出るのは --config も --agent-config も無い端末だけになった（両方見て先頭分岐が選ばれなかった場合）。
  'devin.readonlyUnsupported': {
    en: '⚠️ This machine\'s Devin CLI has neither `--config` nor `--agent-config`. Plan-mode read-only enforcement is prompt-instruction only (file writes cannot be fully blocked). For a permanent fix, add a `permissions.deny` rule to this machine\'s Devin CLI config file (e.g. `~/.config/devin/config.json` or `%APPDATA%\\devin\\config.json`). Note that `Exec()` rules are prefix-matches, not globs, and `Exec(**)` is not a valid rule (per Devin\'s own docs) — use concrete prefixes instead, such as `"permissions": { "deny": ["Write(**)", "rm", "git push"] }`.\n({detail})',
    ja: '⚠️ この端末の Devin CLI には `--config` も `--agent-config` もありません。プランモードの読み取り専用強制はプロンプト指示のみになります（ファイル書き込みを完全にはブロックできません）。恒久的な対策としては、この端末の Devin CLI の config ファイル（例: `~/.config/devin/config.json` や `%APPDATA%\\devin\\config.json`）に `permissions.deny` ルールを追加してください。なお `Exec()` は glob ではなく「プレフィックス一致」であり、`Exec(**)` は無効なルールです（Devin 公式ドキュメントに明記）。具体的なプレフィックスを使ってください（例: `"permissions": { "deny": ["Write(**)", "rm", "git push"] }`）。\n({detail})',
  },
  // --- #346: --agent-config 非対応時に「このマシンで何が使えるか」を1回だけ可視化する（診断強化） ---
  'devin.flagList': {
    en: '🔎 Flags exposed by this machine\'s Devin CLI: {flags}',
    ja: '🔎 この端末の Devin CLI が公開しているフラグ: {flags}',
  },
  'devin.unknownFlagRetry': {
    en: '⚠️ Devin CLI rejected the `{flag}` flag as unknown. Retrying without it...',
    ja: '⚠️ Devin CLI が `{flag}` フラグを認識しませんでした。外して再試行します...',
  },
  'devin.unknownFlagFailed': {
    en: '❌ Devin CLI still failed after removing `{flag}`. Please check the devin CLI version on this machine (`devin --help` / `devin update`).\n\n[stderr]\n{stderr}',
    ja: '❌ `{flag}` を外しても Devin CLI が失敗しました。この端末の devin CLI バージョンを確認してください（`devin --help` / `devin update`）。\n\n[stderr]\n{stderr}',
  },

  // --- #344: probe 失敗時の楽観化 + argv フォールバック廃止 + (No response from AI) の置き換え ---
  // 2026-10-27 `chatgpt-user` 障害の根治: 「`u` で再起動すると再検出されます」という従来の
  // 案内は誤りだと実証された（commit が最新だと `u`/`u force` は再起動しない。また再検出は
  // 既存エントリを自動では書き換えない場合がある）。実際に効く手段（`a` で切替・WebUI の
  // 再起動ボタン）に訂正する。
  'ai.cliNotFound': {
    en: '❌ {tool} CLI (`{command}`) was not found by the Agent. Try `a` to switch to another installed AI tool, or restart the Agent from the WebUI machine page (Note: `u` does NOT restart the Agent when it is already up to date, even with `force`).',
    ja: '❌ {tool} CLI（`{command}`）が Agent から見つかりませんでした。`a` で別の AI ツールに切り替えるか、WebUI のマシンページから Agent を再起動してください（`u`/`u force` は Agent が既に最新の場合は再起動しません）。',
  },
  'ai.cliFailed': {
    en: '❌ {tool} CLI exited with code {code} without producing any output.\n\n[stderr]\n{stderr}',
    ja: '❌ {tool} CLI が出力なしで終了しました（exit {code}）。\n\n[stderr]\n{stderr}',
  },
  // --- 今サイクル: kill しても停まらなかったターンの強制確定（孤児プロセス警告） ---
  'ai.killEscalationFailed': {
    en: '⚠️ {tool} was asked to stop but did not terminate. This turn has been finalized, but a process (pid {pid}) and its children may still be running on the machine. Check and kill it manually if needed.',
    ja: '⚠️ {tool} に停止を要求しましたが終了しませんでした。このターンは確定しましたが、プロセス（pid {pid}）とその子プロセスがマシン上に残っている可能性があります。必要に応じて手動で終了してください。',
  },
  'devin.probeFailed': {
    en: '⚠️ Failed to probe this machine\'s Devin CLI (`devin --help`). Proceeding assuming all flags are supported; if an unsupported flag is rejected, DevRelay will automatically retry without it.\n({detail})',
    ja: '⚠️ この端末の Devin CLI のプローブ（`devin --help`）に失敗しました。全フラグ対応ありと仮定して続行します。非対応フラグが拒否された場合は自動的に外して再試行します。\n({detail})',
  },
  'devin.promptFileUnsupported': {
    en: '❌ This machine\'s Devin CLI does not support `--prompt-file`, so DevRelay cannot safely deliver the prompt (passing it as a raw command-line argument is unsafe and was removed in #344). Please update the devin CLI on this machine.',
    ja: '❌ この端末の Devin CLI は `--prompt-file` に対応していないため、プロンプトを安全に渡せません（コマンドライン引数への直接展開は #344 で廃止しました）。この端末の devin CLI を更新してください。',
  },
  'devin.execPermissionUnsupported': {
    en: '⚠️ This machine\'s Devin CLI does not support `--permission-mode`, so tool auto-approval in exec mode is not enforced by a flag (Devin\'s own default behavior applies).\n({detail})',
    ja: '⚠️ この端末の Devin CLI は `--permission-mode` に対応していないため、exec モードのツール自動承認はフラグでは強制されません（Devin 自身の既定動作に従います）。\n({detail})',
  },
  // --- このサイクル: `--model` が指定されているのに devin CLI が非対応の場合、
  // 従来は黙って無視していた（#325「静かなフォールバック禁止」違反）。プロセス寿命中 1 回だけ通知する ---
  'devin.modelUnsupported': {
    en: '⚠️ Model `{model}` was requested, but this machine\'s Devin CLI does not support `--model`, so the request was ignored and Devin\'s own default model is being used instead. Please update the devin CLI on this machine.\n({detail})',
    ja: '⚠️ モデル `{model}` の指定がありましたが、この端末の Devin CLI は `--model` に対応していないため無視され、Devin 自身の既定モデルで実行されています。この端末の devin CLI を更新してください。\n({detail})',
  },
  // --- 2026-10-02 新設: #325 静かなフォールバック禁止。モデルが一切指定されずに Devin を起動した場合
  // （組織 AI デフォルトが未解決、または Project のデフォルト AI ツールと実際にこの機体へ
  // インストールされているツールが食い違っている等）の通知。セッション単位で 1 回だけ出す ---
  'devin.modelNotSpecified': {
    en: 'ℹ️ No model was specified, so Devin is running with its own default model. Please check the AI tool setting (`a`) and model setting (`l`) for this project.',
    ja: 'ℹ️ モデルが指定されていないため Devin の既定モデルで実行します。プロジェクトの AI ツール設定（`a`）とモデル設定（`l`）を確認してください。',
  },
  // --- 2026-10-02 新設: #325 静かなフォールバック禁止。--model で要求したモデルと、ATIF 実測の
  // 実モデルが食い違っていた場合の通知（Devin が黙って別モデルへ振り替えた可能性がある）。
  // 価格解決には使わない診断専用の通知（packages/shared/src/model-pricing.ts の
  // detectDevinModelMismatch() 参照） ---
  'devin.modelMismatch': {
    en: '⚠️ Model `{requested}` was requested, but Devin actually ran with `{actual}`. This may be due to session resume or a model restriction on Devin\'s side.',
    ja: '⚠️ モデル `{requested}` を指定しましたが、実際には `{actual}` で実行されました。セッション再開（resume）か Devin 側のモデル制限が原因の可能性があります。',
  },
  // --- このサイクル（G3実測で確定）: devin -r はモデル指定を無視しセッション作成時のモデルを
  // 使い続けるため、モデルが変わっていたら resume せず新規セッションで開始する。その理由を通知 ---
  'devin.modelChangedNewSession': {
    en: 'ℹ️ Model changed from `{previousModel}` to `{newModel}`. Devin does not apply `--model` when resuming a session, so a new session is being started instead of continuing the previous one.',
    ja: 'ℹ️ モデルが `{previousModel}` から `{newModel}` に変更されました。Devin はセッション再開（resume）時に `--model` を反映しないため、前回のセッションを継続せず新規セッションで開始します。',
  },
  // --- 変更6: --permission-mode auto フォールバック後もなおツール呼び出しが拒否された
  // （＝二重に空振りした）場合、もう一度プランモードで再試行しても同じ結果になる公算が高いため、
  // 「exec モードで依頼し直してください」と明示し、無駄なリトライを抑止する（#325 静かなフォールバック禁止） ---
  'devin.planToolRejectedNoRetry': {
    en: '⚠️ Devin refused a tool call even after falling back to `--permission-mode auto`. This usually means the task genuinely requires write/exec access. Please resend with `e` (exec mode) instead of retrying in plan mode.\n\n[stderr]\n{stderrTail}',
    ja: '⚠️ Devin は `--permission-mode auto` へのフォールバック後もツール呼び出しを拒否しました。書き込み/実行が本当に必要なタスクである可能性が高いです。プランモードで再試行せず、`e` を送って exec モードで依頼し直してください。\n\n[stderr]\n{stderrTail}',
  },
  // --- 2026-10-26: exec ターンで Gemini CLI がシェル自動承認フラグ（--approval-mode yolo /
  // --yolo）に非対応だった場合の劣化通知（#325 静かなフォールバック禁止、プロセス寿命中 1 回だけ） ---
  'gemini.yoloUnsupported': {
    en: '⚠️ This machine\'s Gemini CLI does not support `--approval-mode yolo` or `--yolo`, so shell commands in exec mode will still wait for confirmation that nobody can answer (they will likely fail silently). Please update the gemini CLI on this machine.',
    ja: '⚠️ この端末の Gemini CLI は `--approval-mode yolo` / `--yolo` に対応していないため、exec モードでもシェルコマンドは誰も答えられない確認待ちのままになります（無言で失敗する可能性があります）。この端末の gemini CLI を更新してください。',
  },
  // --- 2026-10-27: Gemini CLI が `--approval-mode` 自体に非対応（旧版）の場合、plan/exec とも
  // フラグを渡さず CLI 既定の承認モードで起動する（gemini-user 機体で `Unknown arguments:
  // approval-mode, approvalMode` により会話が一度も成立しなかった事故の根治、プロセス寿命中 1 回だけ） ---
  'gemini.approvalModeUnsupported': {
    en: '⚠️ This machine\'s Gemini CLI does not support `--approval-mode` at all, so it is starting with the CLI\'s own default approval mode instead. Run `gemini --version` to check, and update the gemini CLI on this machine.',
    ja: '⚠️ この端末の Gemini CLI は `--approval-mode` 自体に対応していないため、CLI 既定の承認モードで起動します。`gemini --version` で確認し、この端末の gemini CLI を更新してください。',
  },
  // --- 2026-10-27: `gemini --help` の実行自体に失敗した場合、承認モードフラグを一切渡さずに起動する
  // （フラグを渡して Unknown arguments で全滅するより安全側に倒す） ---
  'gemini.probeFailed': {
    en: '⚠️ Failed to run `gemini --help` on this machine, so no approval-mode flags will be passed and Gemini CLI will start with its own default behavior.',
    ja: '⚠️ この端末で `gemini --help` の実行に失敗したため、承認モード関連のフラグを一切渡さずに Gemini CLI を起動します（CLI 既定の挙動になります）。',
  },
  // --- 2026-10-27 Phase 2: #329 と同じ流儀の自動リトライ安全網。probe 誤判定で `Unknown arguments`
  // になった場合、該当フラグを1つ落として最大2回まで自動リトライする ---
  'gemini.unknownFlagRetry': {
    en: '⚠️ Gemini CLI rejected the `{flag}` flag as unknown. Retrying without it.',
    ja: '⚠️ Gemini CLI がフラグ `{flag}` を未知の引数として拒否しました。このフラグを外して再試行します。',
  },
  'gemini.unknownFlagFailed': {
    en: '❌ Gemini CLI still rejects the `{flag}` flag as unknown after retrying. This machine\'s gemini CLI may be a version DevRelay does not yet support.\n\n[stderr]\n{stderr}',
    ja: '❌ 再試行しても Gemini CLI がフラグ `{flag}` を未知の引数として拒否します。この端末の gemini CLI は DevRelay が未対応のバージョンの可能性があります。\n\n[stderr]\n{stderr}',
  },
  // --- 2026-10-27: Gemini API がモデル廃止/提供終了（404）を返した場合、二重エスケープされた
  // 生 JSON ではなく次の一手を提示する（gemini-user 機体で発覚。旧 CLI の既定モデル
  // `gemini-2.5-pro` が Google 側で提供終了されていた） ---
  'gemini.modelUnavailable': {
    en: '❌ Gemini CLI tried to use model `{model}`, which Google has discontinued (recommended replacement: `{suggestedModel}`).\n\n① Update this machine\'s gemini CLI — newer versions auto-resolve to an available model, so this stops happening when no model flag is passed.\n② To fix this right away, run `l {suggestedModel}` to pin an explicit model.',
    ja: '❌ Gemini CLI が使おうとしたモデル `{model}` は Google 側で提供終了しています（推奨移行先: `{suggestedModel}`）。\n\n① この端末の gemini CLI を更新してください — 新しい CLI は自動で有効なモデルに解決するため、モデル未指定の起動ではこの問題が起きなくなります。\n② 今すぐ直したい場合は `l {suggestedModel}` でモデルを明示指定してください。',
  },
  // --- #345: workspace trust 拒否（devin --respect-workspace-trust）への対処案内 ---
  'devin.workspaceUntrusted': {
    en: '❌ Devin CLI refused to run because it does not trust this workspace ({path}).\n\n① If your Agent is not yet updated, run `u` — DevRelay now passes `--respect-workspace-trust false` automatically (restores Devin\'s own documented default for non-interactive/print mode).\n② If it still happens, run `devin` interactively once in that directory on that machine to trust it.\n③ Or set `respect_workspace_trust: false` in the Devin CLI config on that machine.',
    ja: '❌ Devin CLI がこのワークスペース（{path}）を信頼していないため実行を拒否しました。\n\n① Agent が未更新の場合は `u` を実行してください — DevRelay は `--respect-workspace-trust false` を自動的に付与するようになりました（Devin 自身が文書化している非対話/print モードの既定値に戻すだけです）。\n② それでも発生する場合は、そのマシンでそのディレクトリで一度 `devin` を対話起動して trust してください。\n③ または、そのマシンの Devin CLI の config で `respect_workspace_trust: false` を設定してください。',
  },
  // --- 2026-10-27: workspace trust 拒否（gemini GEMINI_CLI_TRUST_WORKSPACE）への対処案内。
  // DevRelay は spawn env に GEMINI_CLI_TRUST_WORKSPACE=true を自動付与するためこの安全網に
  // 到達するのは DEVRELAY_GEMINI_TRUST_WORKSPACE=0 設定時、または環境変数非対応の旧 CLI のみ ---
  'gemini.workspaceUntrusted': {
    en: '❌ Gemini CLI refused to run because it does not trust this workspace ({path}).\n\n① If your Agent is not yet updated, run `u` — DevRelay now passes `GEMINI_CLI_TRUST_WORKSPACE=true` automatically (Gemini\'s own documented setting for headless/automated environments).\n② If `DEVRELAY_GEMINI_TRUST_WORKSPACE=0` is set on this machine, unset it, or run `gemini` interactively once in that directory to trust it.',
    ja: '❌ Gemini CLI がこのワークスペース（{path}）を信頼していないため実行を拒否しました。\n\n① Agent が未更新の場合は `u` を実行してください — DevRelay は `GEMINI_CLI_TRUST_WORKSPACE=true` を自動的に付与するようになりました（Gemini 自身が headless/automated 環境向けに文書化している設定です）。\n② この端末で `DEVRELAY_GEMINI_TRUST_WORKSPACE=0` を設定している場合は解除するか、そのディレクトリで一度 `gemini` を対話起動して trust してください。',
  },
  // --- 2026-10-27 サイクル2（plan→exec resume）: `--session-id` 自体が無い旧 CLI の場合、
  // MCP の approve_implementation が使えないことを実バージョン入りで案内する（#325 静かなフォールバック禁止、
  // プロセス寿命中 1 回だけ） ---
  'gemini.sessionIdUnsupported': {
    en: '⚠️ This machine\'s Gemini CLI ({version}) does not support `--session-id`, so MCP `approve_implementation` (plan→exec handoff) cannot work for this tool yet. Please send `e` from the chat screen instead, or update this machine\'s gemini CLI to 0.65.0 or later.',
    ja: '⚠️ この端末の Gemini CLI（{version}）は `--session-id` に対応していないため、MCP の `approve_implementation`（plan→exec の引き継ぎ）はまだ使えません。チャット画面から `e` を送って実行するか、この端末の gemini CLI を 0.65.0 以降に更新してください。',
  },
  // --- 2026-10-27 サイクル2: `--resume` 自体が無い旧 CLI の場合、exec ターンはプラン本文を
  // プロンプトに再注入して実行する（resume できないだけで実行自体は続行できる） ---
  'gemini.resumeUnsupported': {
    en: '⚠️ This machine\'s Gemini CLI ({version}) does not support `--resume`, so this exec turn will re-send the plan as part of the prompt instead of resuming the previous session.',
    ja: '⚠️ この端末の Gemini CLI（{version}）は `--resume` に対応していないため、このターンは前回セッションの再開ではなくプラン内容をプロンプトに含めて実行します。',
  },
  // --- 2026-10-27 サイクル2: `--resume` が exit 42 + `Error resuming session` で失敗した場合
  // （plan 時のセッションが壊れている/見当たらない）、resumeFailed に乗せて履歴（プラン）を
  // 再注入した新規セッションでリトライする（connection.ts の既存リトライ機構に合流） ---
  'gemini.resumeInvalid': {
    en: '⚠️ Gemini CLI could not find the plan session to resume. Retrying as a new session with the plan included in the prompt.',
    ja: '⚠️ Gemini CLI が resume 先のプランセッションを見つけられませんでした。プラン内容をプロンプトに含めた新規セッションとして再試行します。',
  },
  // --- 2026-10-27 サイクル2: 採番した UUID が既に使用中だった場合（通常は起きないが、クラッシュ後の
  // 再送信等）、別 UUID を採番し直して再試行する ---
  'gemini.sessionIdCollision': {
    en: '⚠️ Gemini CLI reported the generated session ID was already in use. Retrying with a new ID.',
    ja: '⚠️ Gemini CLI が、採番したセッション ID は既に使用中だと報告しました。別の ID を採番して再試行します。',
  },

  // --- Devin モデル選択サイクル・サイクル B（変更5）: ATIF から読み取った実モデル名の1行通知 ---
  'devin.modelUsed': {
    en: '🧠 Devin model: {modelName} ({modelId})',
    ja: '🧠 Devin のモデル: {modelName}（{modelId}）',
  },

  // --- 2026-10-08 新設: modelId が取得できず modelName のみのときは括弧の重複表示
  // （例: 「Claude Opus 5.5（Claude Opus 5.5）」）を避けるための単独表示版 ---
  'devin.modelUsedNameOnly': {
    en: '🧠 Devin model: {modelName}',
    ja: '🧠 Devin のモデル: {modelName}',
  },

  // --- 2026-10-08 新設: 古い Devin CLI は ATIF が steps/final_metrics を含まない簡易形式しか
  // 出力しないことが実機で確認された（agent.model_name のみ取得でき、生成モデル ID もトークン
  // 使用量も取れない）。この状態を検知したら「devin update してください」と1回だけ案内する
  // （#325 静かなフォールバック禁止。これまでこの原因は一度も通知されていなかった） ---
  'devin.atifDegraded': {
    en: 'ℹ️ This machine\'s Devin CLI produced a reduced export (no step details or token metrics), so token usage and cost cannot be shown for this turn. Please run `devin update` on this machine.',
    ja: 'ℹ️ この端末の Devin CLI の出力が簡易形式でした（ステップ詳細・トークン集計なし）。このターンのトークン使用量とコストは表示できません。この端末で `devin update` を実行してください。',
  },

  // --- 欠陥1対策（プランモード「無言で途中終了」検知）: ATIF の最後のステップがツール呼び出しで
  // 終わっている（＝そのあと AI のテキスト応答が無い）場合、黙ったまま終わらせず理由を明示する
  // （#325 静かなフォールバック禁止）。Devin の非対話 deny は拒否テキストを一切出さず exit 0 で
  // 終わるため、これが出ないと「前置きだけ言って黙った」ようにしか見えない。 ---
  'devin.planTurnTruncated': {
    en: '⚠️ {tool} ended this turn right after a tool call, without a final text response. This can happen when a write/exec operation was silently denied in plan mode. If you need write access, resend with `e` (exec mode).',
    ja: '⚠️ {tool} はツール呼び出しの直後にテキスト応答なしでこのターンを終えました。プランモードで書き込み/実行操作が無言で拒否された可能性があります。書き込みが必要な場合は `e` を送って exec モードで依頼し直してください。',
  },

  // --- #364 Phase1（1-A-3）: プランモードでツール拒否が発生したことを ATIF の observation から
  // 確認できた場合、汎用文言ではなく実際の拒否理由（300文字まで）をそのままチャットに出す
  // （extractRejectionEvidence()、失敗ターン限定・#361 の非表示方針への例外は最小限に留める）。 ---
  'devin.rejectionEvidence': {
    en: '⚠️ Devin rejected a tool call in plan mode. Reason from Devin: {evidence}\nIf you need write access, resend with `e` (exec mode).',
    ja: '⚠️ Devin がプランモードでツール呼び出しを拒否しました。Devin からの理由: {evidence}\n書き込みが必要な場合は `e` を送って exec モードで依頼し直してください。',
  },

  // --- #368 Phase1-3: ATIF から拒否された具体的なコマンドが特定できた場合、汎用文言ではなく
  // 実際に拒否されたコマンド文字列をそのままチャットに出す（extractBlockedCommands()、
  // #325 静かなフォールバック禁止）。 ---
  'devin.blockedCommands': {
    en: '⚠️ The following command was rejected, resulting in an empty response:\n   {commands}',
    ja: '⚠️ 次のコマンドが拒否され、応答が空になりました:\n   {commands}',
  },

  // --- #368 Phase1-5: 出力ゼロ + exit 0 で終わった場合、旧来はハードコード日本語の1文だけを
  // 出していた（#275由来）。他の拒否根拠（blockedCommands/rejectionEvidence/ログ検知/
  // endedWithoutAnswer）がいずれも無かった場合の最終フォールバックとしてこのキーを使う
  // （#304 型の同期漏れ再発防止のため close ハンドラ内の emitDevinPlanDiagnosis() に一本化）。 ---
  'devin.emptyExitZero': {
    en: '⚠️ Devin exited with no output (exit 0). The operation may have still run — please check the project for changes.{stderrTail}',
    ja: '⚠️ Devin が出力なしで終了しました（exit 0）。処理自体は実行された可能性があります。プロジェクトの変更状況を確認してください。{stderrTail}',
  },

  // --- #364 Phase1（1-A-4）: `--permission-mode smart` がサーバー側事情で使えず `normal` に
  // フォールバックしたことを示す警告（Phase0.6 実測で5回中5回とも発生）。`permissionModeSmart`
  // （--help 文字列 probe）はこの可用性を判定できないため、実行時のこの警告でしか分からない。
  // プロセス寿命中 1 回だけ通知する（#325 静かなフォールバック禁止）。 ---
  'devin.smartUnavailable': {
    en: '⚠️ Devin reported that `smart` permission mode is not available on the server side for this session and fell back to `normal`. This is a known server-side limitation (observed 5/5 times in testing) — DevRelay now defaults to `auto` instead of `smart` for this reason.',
    ja: '⚠️ Devin が今回のセッションではサーバー側の事情で `smart` パーミッションモードを使用できず、`normal` にフォールバックしたと報告しました。これは既知のサーバー側の制限です（検証では5回中5回とも発生）。DevRelay はこのため既定を `smart` ではなく `auto` に変更しています。',
  },

  // --- 欠陥2対策（ファイル変更ウォッチのノイズ抑止）: ターンあたりの通知件数が上限に達した際、
  // 黙って打ち切るのではなく1回だけ明示する（#325 静かなフォールバック禁止）。 ---
  'devin.fileWatchTruncated': {
    en: '⏳ File change notifications reached the limit for this turn ({limit}). Further changes in this turn will not be shown individually.',
    ja: '⏳ このターンのファイル変更通知が上限（{limit}件）に達しました。以降の変更は個別には表示されません。',
  },

  // --- #368 Phase2a-C: Devin はプランモードを廃止し常に dangerous で起動する。
  // その代わりターン前後の git 差分を自動で巻き戻す安全網（git-guard.ts）を追加した。
  // 非 git リポジトリではこのガードが効かない（2026-11-17 以降は毎ターンの警告がノイズのため
  // チャット通知を廃止し Agent ログのみ。旧キー devin.planGuardUnavailable は削除済み）。 ---
  'devin.planGuardRestored': {
    en: '🛡️ Plan-turn guard: reverted {restored} tracked file(s), quarantined {quarantined} untracked file(s) into {dir}.',
    ja: '🛡️ プランターンガード: 追跡済みファイル {restored} 件を復元、未追跡ファイル {quarantined} 件を {dir} へ退避しました。',
  },
  'devin.planGuardFailed': {
    en: '⚠️ Plan-turn guard: failed to restore {failed} file(s): {detail}',
    ja: '⚠️ プランターンガード: {failed} 件のファイル復元に失敗しました: {detail}',
  },

  // --- opencode CLI 統合サイクル（2026-12-02）: opencode の組み込み `plan` エージェントは
  // `edit` のみ権限レベルで deny し `bash` は allow のまま（実機確認済み）。DevRelay はプランターンで
  // `OPENCODE_PERMISSION` 環境変数経由で bash/webfetch/patch も明示 deny するため、プランターンでは
  // bash 系の調査（git log 等）が使えなくなる旨をプロセス寿命中 1 回だけ案内する（#325 静かなフォールバック禁止） ---
  'opencode.planBashDenied': {
    en: 'ℹ️ This plan turn runs with `bash`/`webfetch`/`patch` denied for opencode (read-only is structurally enforced; opencode\'s own `read`/`grep`/`glob` tools remain available).',
    ja: 'ℹ️ このプランターンは opencode の `bash`/`webfetch`/`patch` を構造的に deny して実行しています（読み取り専用の強制のため。opencode 内蔵の `read`/`grep`/`glob` は利用できます）。',
  },
  // --- opencode CLI 統合サイクル: 無効なモデル指定時、opencode は stdout に
  // `{"type":"error","error":{"name":"UnknownError","data":{"message":...}}}` を返す（実機確認済み）。
  // モデル名そのものはエラーメッセージに出ないため、DevRelay 側で指定したモデル名を文言に含める ---
  'opencode.errorDuringTurn': {
    en: '⚠️ opencode reported an error during this turn ({message}). The reply above may be incomplete.',
    ja: '⚠️ opencode が途中でエラーを返しました（{message}）。上の返事は途中で切れている可能性があります。',
  },
  'opencode.modelUnavailable': {
    en: '❌ opencode failed to start model `{model}` ({message}). Please check the model ID or choose another with `l`.',
    ja: '❌ opencode がモデル `{model}` の起動に失敗しました（{message}）。モデル ID を確認するか、`l` で別のモデルを選んでください。',
  },
  // --- opencode CLI 統合サイクル: resume 先セッションが見つからない場合、opencode は
  // `--format json` でも非 JSON のプレーンテキスト（`Error: Session not found`）を stderr に出す
  // （実機確認済み）。DevRelay はセッション ID を破棄し新規セッションにフォールバックする ---
  'opencode.sessionNotFound': {
    en: 'ℹ️ The previous opencode session could not be resumed (not found), so a new session was started instead. Conversation context before this point may be missing.',
    ja: 'ℹ️ 前回の opencode セッションを再開できなかった（見つからない）ため、新規セッションで開始しました。これより前の文脈は失われている可能性があります。',
  },

  // --- サイクルG: クロスユーザー ask（別ユーザーのプロジェクトへの質問）は、読み取り専用を
  // 権限で強制できない実効 AI（devin / gemini / claude+terminalMode）への質問を Agent 側で
  // 開始前に拒否する（G-7: Devin の git 自動復元ガードが所有者の未コミット作業を巻き戻す事故の
  // 根治。サーバー側の事前拒否が主防御、これは resolveEffectiveAiTool 等で実効 AI が変わった
  // 場合の最後の砦）。同一ユーザーの ask には影響しない。 ---
  'ask.crossUserUnsafeAiRefused': {
    en: '❌ This question could not be answered: the destination project runs {aiTool}, which cannot be forced into read-only mode for a cross-user question. Please ask the project owner directly.',
    ja: '❌ この質問には応答できません: 宛先プロジェクトは {aiTool} を使用しており、クロスユーザーの質問に対して読み取り専用を強制できません。プロジェクトの所有者に直接確認してください。',
  },

  // --- #334: 人間入力テキストの長さ上限（ゲート②: チャット `e,<指示>`） ---
  'humanText.tooLong': {
    en: '❌ Instruction is too long ({rawLength} chars, limit {limit} chars). Please shorten it and try again (not truncated automatically).',
    ja: '❌ 指示が長すぎます（{rawLength}文字、上限{limit}文字）。短くして再送してください（自動での切り詰めは行いません）。',
  },

  // --- #335: 人間入力テキストの長さ上限（ゲート⑤: ask <project>: <question>） ---
  'humanText.questionTooLong': {
    en: '❌ Question is too long ({rawLength} chars, limit {limit} chars). Please shorten it and try again (not truncated automatically).',
    ja: '❌ 質問が長すぎます（{rawLength}文字、上限{limit}文字）。短くして再送してください（自動での切り詰めは行いません）。',
  },

  // --- #348: 同一プロジェクトへの並行実行検知（輻輳の可視化） ---
  'concurrency.sameProjectRunning': {
    en: 'ℹ️ Note: {count} other session(s) are currently running for this project ({project}).',
    ja: 'ℹ️ 参考: 現在このプロジェクト（{project}）に対して他に{count}件のセッションが実行中です。',
  },
} as const;

export type ChatMessageKey = keyof typeof chatMessages;

/**
 * チャット文言を言語に応じて取得し、`{param}` プレースホルダを置換する。
 * @param lang 表示言語
 * @param key チャット文言カタログのキー
 * @param params プレースホルダ置換用パラメータ
 */
export function tChat(
  lang: Language,
  key: ChatMessageKey,
  params?: Record<string, string | number>
): string {
  const template = chatMessages[key][lang];
  if (!params) {
    warnIfUnresolvedPlaceholder(key, template);
    return template;
  }
  const result = template.replace(/\{(\w+)\}/g, (match, name) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
  warnIfUnresolvedPlaceholder(key, result);
  return result;
}

// #345: packages/shared は Node.js 固有 API を使わない方針（tsconfig の lib に DOM/Node 型を含まない）
// のため、token.ts の btoa/atob と同じ流儀でグローバルの最小シグネチャだけを宣言する。
declare const console: { warn(...args: unknown[]): void };

/**
 * #345: 置換後の文字列に未解決の `{placeholder}` が残っていないか検出する。
 * #86→#90 / #293→#304 / #345 §40 の `{tool}` 欠落と同クラスの「呼び出し側の同期漏れ」を
 * テストではなく実行時の構造で検出するための最小限のガード。表示は一切変えない（warn のみ）。
 */
function warnIfUnresolvedPlaceholder(key: ChatMessageKey, text: string): void {
  if (/\{[a-zA-Z][a-zA-Z0-9_]*\}/.test(text)) {
    console.warn(`[i18n] unresolved placeholder in tChat('${key}'): ${text}`);
  }
}

// -----------------------------------------------------------------------------
// `w` コマンドのプロンプト（AI へ渡す指示文）
// -----------------------------------------------------------------------------

/**
 * #372: `w` の MEMORY.md 更新ルール（日本語版）。git リポジトリ有無の両分岐で使い回すため定数化する。
 *
 * 従来は「MEMORY.md があれば更新してください」としか書いておらず、書式も分量も対象パスも
 * 指定していなかった。`doc/changelog.md` や `README.md` と並べて書かれているためモデルは
 * 「リポジトリ直下の MEMORY.md」と解釈するが、直下に無いプロジェクトではコンテキストに載っている
 * Claude Code の自動メモリ索引（`~/.claude/projects/<slug>/memory/MEMORY.md`）に本文を書き足す。
 * これが 1 サイクルごとに数 KB ずつ積み上がり、2026-09-07 に `-opt-devrelay` で 330KB /
 * 約 118,000 トークンまで肥大して、セッション開始時点で auto-compact しきい値の目前に達し
 * exec が機能しなくなった（#372）。exec モードの【記憶の引き継ぎ】と同じルールをここにも適用する。
 */
const W_MEMORY_RULE_JA =
  'MEMORY.md（リポジトリ直下に無い場合は Claude Code の自動メモリ索引 ' +
  '`~/.claude/projects/<プロジェクトの絶対パスの英数字以外を - に置換したスラッグ>/memory/MEMORY.md`）は、' +
  'Recent Changes に **1 行だけ** 追記してください。' +
  '書式: `- #NNN (YYYY-MM-DD) 見出し — [詳細](archive_worklog_YYYY-MM.md)`。' +
  '背景・原因・変更内容・検証結果などの本文は MEMORY.md に書かず、同じディレクトリの ' +
  '`archive_worklog_YYYY-MM.md`（無ければ新規作成）に追記してください。' +
  'MEMORY.md は毎セッション全文がコンテキストに載る索引ファイルで、本文を書くと数 KB ずつ肥大し、' +
  '最終的に auto-compact ループでセッションが機能しなくなります。';

/** #372: `w` の MEMORY.md 更新ルール（英語版）。内容は JA 版と同一。 */
const W_MEMORY_RULE_EN =
  'For MEMORY.md (if there is none at the repository root, this means the Claude Code auto-memory index ' +
  '`~/.claude/projects/<the absolute project path with every non-alphanumeric character replaced by ->/memory/MEMORY.md`), ' +
  'append **exactly one line** to its Recent Changes section, ' +
  'formatted as `- #NNN (YYYY-MM-DD) title — [details](archive_worklog_YYYY-MM.md)`. ' +
  'Do NOT write the body (background, root cause, changes, verification) into MEMORY.md; ' +
  'append it to `archive_worklog_YYYY-MM.md` in the same directory instead (create it if missing). ' +
  'MEMORY.md is an index file whose full contents are loaded into context every session: writing bodies into it ' +
  'grows it by several KB per cycle and eventually breaks the session with an auto-compact loop.';

/**
 * 「w」コマンドのワンショット exec プロンプト（日本語版）。
 * 実装後のドキュメント更新＋コミット/プッシュ専用。詳細は各言語版共通のコメントを参照。
 */
const W_COMMAND_PROMPT_JA =
  'まず `git rev-parse --is-inside-work-tree` を実行して、このディレクトリが git リポジトリかどうかを判定してください。' +
  '【git リポジトリの場合】' +
  'git status / git diff で未コミットの変更があるか確認してください。' +
  'コミット対象の変更が無い場合は、存在しないプランを推測せず「コミット対象の変更はありません」とだけ報告して終了してください（追加の実装・調査は不要）。' +
  '変更がある場合のみ以下を行ってください: ' +
  'doc/changelog.md があればそこに今回の変更を追記してください。rules/project.md があれば新しい設計判断を反映してください。CLAUDE.md を必要に応じて更新してください（技術スタック等の変更のみ）。' +
  W_MEMORY_RULE_JA +
  'README.md を今回の変更内容で更新してください。更新後、コミットしてプッシュしてください。' +
  '【git リポジトリでない場合（git コマンドが失敗する場合も含む）】' +
  'コミット・プッシュは一切行わないでください。git のエラーは無視して構いません。' +
  'git diff が使えないため、今回の会話でどんな作業を行ったか（作成・変更したファイル、決定事項）を会話履歴と現在のディレクトリの内容から把握し、以下のドキュメント更新のみを行ってください: ' +
  'README.md を今回の内容で更新してください（無ければ新規作成し、プロジェクトの概要・使い方・ディレクトリ構成を記載）。' +
  W_MEMORY_RULE_JA +
  'MEMORY.md がまだ無い場合は新規作成し、Recent Changes セクションと 1 行の索引エントリだけを書いてください。' +
  'doc/changelog.md・CLAUDE.md・rules/project.md など他の .md は、既に存在する場合のみ併せて更新してください（新規作成は README.md と MEMORY.md のみ）。' +
  '記録すべき作業内容が無い場合は、存在しないプランを推測せず「記録する変更はありません」とだけ報告して終了してください。' +
  '最後に「git リポジトリではないためコミット・プッシュはスキップしました」と、更新したファイルの一覧を報告してください。';

/** 「w」コマンドのワンショット exec プロンプト（英語版）。内容は JA 版と同一。 */
const W_COMMAND_PROMPT_EN =
  'First run `git rev-parse --is-inside-work-tree` to determine whether this directory is a git repository.' +
  '[If it is a git repository] ' +
  'Check git status / git diff for uncommitted changes. ' +
  'If there is nothing to commit, do not invent a plan — just report "There are no changes to commit." and stop (no further implementation or investigation needed). ' +
  'Only if there are changes, do the following: ' +
  'update doc/changelog.md with this change if it exists. Reflect any new design decisions in rules/project.md if it exists. Update CLAUDE.md if needed (tech stack changes only). ' +
  W_MEMORY_RULE_EN +
  ' Update README.md to reflect this change. After updating, commit and push. ' +
  '[If it is NOT a git repository (including when the git command fails)] ' +
  'Do not commit or push at all. Ignore any git errors. ' +
  'Since git diff is unavailable, infer what work was done in this conversation (files created/changed, decisions made) from the conversation history and current directory contents, and only update documentation as follows: ' +
  'Update README.md to reflect this work (create it if missing, describing the project overview, usage, and directory structure). ' +
  W_MEMORY_RULE_EN +
  ' If MEMORY.md does not exist yet, create it with a Recent Changes section containing only the one-line index entry. ' +
  'Other .md files such as doc/changelog.md, CLAUDE.md, rules/project.md should only be updated if they already exist (only README.md and MEMORY.md may be newly created). ' +
  'If there is nothing worth recording, do not invent a plan — just report "There is nothing to record." and stop. ' +
  'Finally, report "This is not a git repository, so commit/push was skipped." along with a list of the files you updated.';

/** `lang` に応じた `w` コマンドプロンプトを返す */
export function getWCommandPrompt(lang: Language): string {
  return lang === 'en' ? W_COMMAND_PROMPT_EN : W_COMMAND_PROMPT_JA;
}

/**
 * #304 の教訓: `w` 実行判定のプレフィックスはプロンプト本文から自動派生させ、同期漏れを防ぐ。
 * 過去の実行が JA/EN どちらの言語でも判定できるよう、両言語のプレフィックスを返す。
 */
export const W_COMMAND_PROMPT_PREFIXES: readonly [string, string] = [
  W_COMMAND_PROMPT_JA.slice(0, 30),
  W_COMMAND_PROMPT_EN.slice(0, 30),
];

// -----------------------------------------------------------------------------
// スレッド引継ぎ（`n`）: 引継ぎ元スレッドの AI に引継ぎ書を書かせるプロンプト
// -----------------------------------------------------------------------------

const HANDOVER_PROMPT_JA =
  '【スレッド引継ぎ】このスレッドの作業を、新しいスレッドに引き継ぐための「引継ぎ書」を Markdown で書いてください。' +
  '新しいスレッドの AI はこの会話を一切知らないので、それだけ読めば作業を再開できるように具体的に書いてください。\n' +
  '- ファイルの作成・変更・削除、コミット、コマンドの実行は一切しないでください（引継ぎ書を返答として出力するだけ）。\n' +
  '- 返答は引継ぎ書の本文だけにしてください（前置きやあいさつは不要）。\n' +
  '- 1 行目は `# <この作業を一言で表すタイトル>` にしてください。\n' +
  '- 続けて次の見出しをこの順で書いてください。該当が無い見出しは「なし」と書いてください。\n' +
  '  ## 目的\n  ## 完了したこと\n  ## 未完了・次の一手\n  ## 決定事項・制約\n  ## 触ったファイル\n  ## 落とし穴\n  ## 未解決の質問\n' +
  '- ファイルはパスで、決定事項は理由と一緒に書いてください。';

const HANDOVER_PROMPT_EN =
  '[Thread handover] Write a "handover note" in Markdown so that the work in this thread can be continued in a new thread. ' +
  'The AI in the new thread knows nothing about this conversation, so be concrete enough that it can resume the work from this note alone.\n' +
  '- Do not create, modify or delete any files, do not commit and do not run commands (just output the note as your reply).\n' +
  '- Reply with the note only (no preface or greetings).\n' +
  '- The first line must be `# <a short title for this work>`.\n' +
  '- Then write the following headings in this order. Write "None" under headings that do not apply.\n' +
  '  ## Goal\n  ## Done\n  ## Not done / next step\n  ## Decisions and constraints\n  ## Files touched\n  ## Pitfalls\n  ## Open questions\n' +
  '- Give files as paths and decisions together with their reasons.';

/** `lang` に応じた引継ぎ書作成プロンプトを返す */
export function getHandoverPrompt(lang: Language): string {
  return lang === 'en' ? HANDOVER_PROMPT_EN : HANDOVER_PROMPT_JA;
}
