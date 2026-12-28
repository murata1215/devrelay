# DevRelay プロジェクト固有ルール

> このファイルには、DevRelay の開発時に守るべき設計判断・注意事項を記載する。
> 変更履歴は `doc/changelog.md` に記載すること。

---

## ポータルの資料・ニュースはファイル置き場（`DEVRELAY_PORTAL_DIR`）が正、コミット歴は「エクスポート → 加工」の 2 段（ポータル P1, 2026-11-21、会社リポジトリのみ）

- 資料は `DEVRELAY_PORTAL_DIR` に置いた **PDF だけ** を出す（PDF 以外は一覧にも配信にも出さない＝ユーザー決定）。
  置くだけで載る（ビルド・再起動不要）。配信は `isSafePortalRelPath`（文字列）と realpath（DIR の内側か）の 2 重で守る。
  どちらかを外さないこと。ログイン不要の公開 API なので、DIR に機密を置かない運用が前提。
- ニュースの正本は `<DIR>/news/items.json`。ポータル画面は読むだけ。書くのは CLI（`portal:news`）か人の手直し。
  同じ id は既存を残す（`mergeNewsItems`）ので、人が直した文面を自動実行で上書きしない。
- コミット歴は先に `news/commits/YYYY-MM-DD.jsonl` へ生のまま追記し（消さない）、その後で AI / 件名整形で加工する。
  加工方法を変えても生データから作り直せるようにするため。AI が使えないときも件名整形で必ず 1 件出す（空にしない）。
- 他のニュース源（メール等）は items.json に `category` を変えて書き足す。画面側に源ごとの分岐を増やさない。

---

## Agent の `server:session:start` は冪等に扱う・会話履歴は必ずアトミックに書く（Devin 記憶喪失事故, 2026-10-29）

サーバーは WS 再接続後の次のプロンプト直前に `server:session:start` を再送する（`needsSessionRestart`）。
Agent のディスパッチャは `handleSessionStart` / `handleAiPrompt` を await せずに呼ぶため、両者は並行して走る。
従来は `handleSessionStart` がファイルから読み直した履歴で SessionInfo を丸ごと置き換えていたため、
非アトミックな `saveConversation` の書きかけ（空ファイル）を読んで履歴 0 件の SessionInfo に差し替わり、
次のターンで Devin に履歴が渡らず、`conversation.json` も 2 件で上書きされた。

- **同じ sessionId・projectPath・agentScopeId の SessionInfo がメモリにあれば置き換えない**（`session-info-reuse.ts` の
  `canReuseSessionInfo()`）。aiTool と pendingWorkState だけ更新する。一時セッション（crossquery_ 等）は従来どおり作り直す
- **`conversation.json` の書き込みは必ず `writeFileAtomic` を経由する**（`saveConversation` も含む）。直接 `writeFile` で書かない
- **`loadConversation` の parse 失敗を「履歴なし」と同一視しない**。1 回読み直し、それでも駄目なら `.corrupt-<ts>` に退避してから `[]` を返す
  （退避しないと次の保存で消える）
- Devin は resume が効かない場合があり（`ownedByOtherScope`）、履歴注入が唯一の文脈になる。履歴の消失はそのまま「記憶喪失」になる

---

## 会話履歴レール: `lastActiveAt` を未読判定に使わない・`//connect` を送らず `switchThread` だけで遷移する（会話履歴レール サイクル, 2026-10-18）

右レール第3タブ「会話」（全プロジェクト横断の直近20スレッド、実行中/未確認表示）を追加した際の
2つの非自明な判断。将来この機能に手を入れる・類似のスレッド横断表示を作る際は踏襲すること。

- **未読（緑✓）判定に `Session.lastActiveAt` を使ってはいけない**: `touchSessionActivity()`
  （`session-manager.ts`）は MCP 投入・チャットのユーザー送信時にしか呼ばれず、AI 応答の
  `Message` 保存（`agent-manager.ts` の `role:'ai'` 行作成）では呼ばれない。`lastActiveAt` だけで
  未読を判定すると「AI が返事をした」を取りこぼし、かつ「自分が送信しただけで自分のスレッドが
  未読になる」誤爆も起きる。正しい情報源は新設した `lastAiAt`（`role='ai'` の最新 `createdAt`、
  `GET /api/threads` が都度算出・DB 非永続化）。
- **スレッド横断一覧からの遷移で `//connect` を送ってはいけない**: `handleSelectProject`
  （`ChatPage.tsx`）は末尾で必ず `sendCommand('//connect ' + projectId)` を送るが、これはサーバー側
  （`command-handler.ts` の `handleRecentConnect`）で「そのプロジェクトの最新 active スレッド」を
  選び直してしまう。特定のスレッド（横断一覧でクリックしたスレッド）へ遷移したい場合、
  `switchThread`/`handleSelectProject` の呼び出し順をどう入れ替えても、後から非同期で届く
  `web:session_info` が意図したスレッドを上書きするレースが残る。対策として
  `handleSelectProject(projectId, registerToActiveServer, { skipConnect: true })` を追加し、
  `//connect` の送信だけをスキップする（タブ生成・`activeServerId` の貼り替え＝`#371` の
  `visibleTabs` 整合はそのまま実行する）。`switchChatToThread`（サーバー側
  `POST /api/sessions/:id/switch`）は `currentSessionId`/`currentProjectName`/`currentMachineId`/
  `lastProjectId`/`addParticipant` を全部設定するため＝`//connect` がやることを内包しており、
  これだけで context 確立が完結する。
- 未読状態は DB 列を増やさず localStorage で管理（既存 `Tab.completed`＝プロジェクトタブ単位・
  メモリのみ・非永続、より強い永続性を持たせた形。複数端末では同期しない。将来 `Session.lastReadAt`
  列を足す場合も `resolveConversationStatus()`（`conversation-rail-rules.ts`）の `seenAt` 供給元を
  差し替えるだけで共存できる設計にしてある）
- 「実行中」は `isSessionRunning()`（`progressTrackers`）と `InFlightTurnRegistry.getStartedAt()`
  （サイクル3.1の実行中ターン台帳、MCP exec/crossquery/teamexec も網羅）の OR。台帳本体の TTL（6時間、
  自己更新ガード用の安全側の値）をそのまま UI に出すと「6時間スピナーが回り続ける」バグに見えるため、
  表示用には別途 `RUNNING_DISPLAY_TTL_MS`（30分、`thread-activity.ts`）を適用する
- `ThreadList.tsx` は再利用しない方針にした: 既に props 13個で classic 左ペインと Lite シェルの
  2系統を同時に支えており（`projectId` 省略時横断・`readOnly`/`onLocalSelect`/`onRequestCreate` 等）、
  幅可変の右レールに入れるにはルートの `w-56 shrink-0 border-r` 固定も崩す必要がある。表示は新規
  `ConversationRail.tsx`（表示専用）を作り、ラベル導出・ソート・バッジ判定の純関数（`sortThreadsDesc`/
  `deriveThreadLabel`/`isQuestionThread`/`isCancelledThread`、`thread-list-rules.ts`）だけ流用する

---

## `Tab.progress`（WebUI classic）はタブ単位の state・スレッド切替時は明示クリアが必須（2026-09-30）

WebUI classic（`ChatPage.tsx`）の進捗表示（「処理中...(NNNs)」）は `Tab.progress` という
**タブ（projectId）単位で 1 つ**の state に保持されており、スレッド（sessionId）単位ではない。
サーバー側の配送は sessionId でフィルタされているが（`web:progress` payload の `sessionId`、
クライアント側 `shouldRouteToTab`）、**受信時のフィルタだけでは不十分**で、
「スレッドを切り替えた瞬間に前スレッドの `progress` を消す」責任は別途クライアント側が持つ必要がある。

- スレッド切替・新規作成の唯一の入口 `switchTabToThread()` は `messages` を空にする一方、
  `progress` / `completed` のクリアが漏れていた（新規タブ生成時は明示していたのに、切替経路だけ漏れていた）
- `ProgressIndicator` はローカルに 1 秒タイマーを持ち WS 切断中もカウントを続ける設計のため、
  クリアし忘れた `progress` は**秒数が無限に増え続けるように見える**（サーバー更新の有無に関わらず）
- 旧スレッドの完了通知（`web:response`）は sessionId 不一致で drop されるため、
  **一度残った `progress` は自然には消えない**（`clearProgressOnTab` も同じゲートを通るため）
- 修正は `apps/web/src/lib/thread-switch-rules.ts` の `buildThreadSwitchPatch()`
  （`progress: null, completed: false` を含む単一の真実）に切り出し、テストで固定した
- 受け入れ条件は `doc/thread-management-spec.md` §3.1 に追記済み
- 関連する第2経路: WS 再接続時の進捗復元（`platforms/web.ts` の `getActiveProgressForChatId` 呼び出し）は
  従来 `sessionId` を payload に含めていなかった。この関数は「chatId が参加している最初に見つかった
  セッション」を返すだけで表示中スレッドとは限らないため、sessionId が無いとクライアントの
  fail-open ゲートが必ず accept してしまう。`sessionId` を返す／送るよう修正済み

---

## 入力下書き（テキスト＋添付）はスレッド単位・`sessionId` ではなく `draftSessionId` をキーにする（2026-11-30）

WebUI classic（`ChatPage.tsx`）のチャット入力欄の下書き（打ちかけのテキスト・貼り付けた画像）は、
スレッド（sessionId）を切り替えても消えずについてくる既存バグがあった。原因は保持単位が
スレッド単位になっていなかったこと: 入力テキストは `Tab.inputText`（タブ=projectId 単位）、
添付ファイルは ChatPage 全体で1つの**グローバル state**（`pendingFiles`）に置かれていた。

この2つをスレッド単位の下書き（`Tab.pendingFiles` + `Tab.composerDrafts`）へ移すにあたり、
**退避先のキーに `Tab.sessionId` を使ってはいけない**。`sessionId` はサーバー主導で書き換わることがある:

- `POST /api/sessions/:id/switch`（`apps/server/src/routes/api.ts`）は `pushSessionInfoToChat()`
  （WS push）を `reply.send()` より先に実行する。ブラウザは REST の応答を受けて切替処理
  （`switchTabToThread()`）を呼ぶより前に `web:session_info` を受け取り、`Tab.sessionId` が
  切替先へ書き換わっていることがある
- `emitSessionInfoIfChanged`（`apps/server/src/platforms/web.ts`）は同一セッションを開いている
  **他ブラウザタブにもファンアウト**する（自分が何もしなくても変わる）
- `//connect`（タブ切替・再接続のたび）でも飛ぶ

`sessionId` を退避キーに使うと、この到着順次第で「切替先の下書きを切替先に戻すだけの空振り」になり、
下書きがスレッドについてきたまま＝**到着順依存の間欠バグ**になる。

対策は `Tab` に `draftSessionId`（いま画面に見えている下書きが、どのスレッドのものか）を別途持ち、
`sessionId` とは独立に動かすこと:
- サーバー主導の `sessionId` 変更（`handleSessionInfo`）は**下書きを一切動かさない**
  （初回の `null → 実値` だけを埋める）
- ユーザー操作によるスレッド切替（`switchTabToThread`）だけが退避・復元を行い、
  退避キーは常に `draftSessionId` から作る（`parkAndRestoreDraft()`、同一キーなら恒等を返すため
  二重適用・到着順レースに耐える）
- 実装は `apps/web/src/lib/composer-draft-rules.ts`（純関数、冒頭に上記の背景を記載）。
  退避中の下書きにはメモリ暴走防止の上限（件数・バイト数）を設けている
- Lite 画面（`LitePage.tsx` の `composerBody`）は今回対象外。同症状のテキストのみ残るが、
  添付機能が無く実害が小さいこと・スレッド選択が URL 駆動の別 effect であることから見送った

---

## 宛先スレッドは「クライアントが見ているスレッドが正」・ずれていたら送信拒否（2026-11-30）

WebUI classic で、左のスレッド一覧のハイライトと、チャット窓の中身と、実際に AI プロンプトが
送られるスレッドの 3 つが食い違う既存バグがあった（詳細 `doc/devlog/2026-11-30_thread_target.md`）。
真因は `web:command` の payload に宛先スレッドが一切含まれておらず、サーバーが
`ChannelSession.currentSessionId`（ブラウザタブ単位で**1本のみ**）だけで宛先を決めていたこと。
WebUI 側はプロジェクトタブごとに `Tab.sessionId` を持つのに、サーバー側は 1 本しか覚えられない
この非対称が、`//connect`（プロジェクトタブ切替）のたびにユーザーの選択スレッドを無言で
「最新 active」へ落とす・窓とハイライトが食い違ったまま放置される、の直接原因だった。

対策方針は**「誤配送より送信拒否を優先する」**（fail-closed）:

- クライアントが `web:command` の payload に `sessionId`（いま見ているスレッド）を宣言できる
  ようにし（`packages/shared/src/types.ts`、省略時は従来どおり後方互換）、サーバーは
  `apps/server/src/services/thread-target-guard.ts` でそれを検証してから実行する。
  検証NG（存在しない・他人のもの・一時セッション・プロジェクト不一致）なら**推測で現行の
  宛先へ送らず、`web:error` で拒否する**。`not-found`/`not-owner` は同一文言で返す（既存の
  「他人のリソースは 404」規約のチャット版、他人のスレッドの存在を漏らさないため）
- `status:'ended'` は拒否しない。一覧から選んで表示しているスレッドは「使う意思表示」であり、
  `POST /api/sessions/:id/switch` が既にこの意味論で復活させている（整合性）
- `//connect` の無言フォールバックは `decideConnectExplicit()` で構造的に到達不能にする:
  `payload.sessionId` を接続先プロジェクトに対して検証し、検証を通った ID だけが
  `handleProjectConnect()` の第3引数（既存の受け口）へ渡る。`machineId` まで検証することで
  「検証を通った ID は必ず `decideConnectTarget()` の candidates かended候補に含まれる」が
  保証され、無言フォールバックのロジック自体（`thread-routing.ts`）は一切変更不要になった
- WebUI 側は宛先を 2 箇所から推測しない。ハイライト（`Tab.sessionId`）と窓の中身
  （`Tab.historySessionId`）が食い違っている間は、送信も `//connect` も行わず
  （`apps/web/src/lib/send-target-rules.ts`/`project-connect-rules.ts`）、`web:session_info`
  受信時に本文を `loadHistory(..., 'replace')` で入れ直して自己修復する
  （`apps/web/src/lib/session-info-rules.ts`）。入力下書きの不変条件（上記セクション）は
  そのまま維持——`handleSessionInfo` は下書きを一切動かさない
- プロジェクトタブ切替は、宛先スレッドが既知なら `//connect`（WS 文字列コマンド）ではなく
  `POST /api/sessions/:id/switch`（REST、既存の所有者チェック・ended 復活・404 fail-closed）に
  寄せる（`project-connect-rules.ts` の `decideProjectSwitchPlan()`）。宛先未確定・Agent 再接続時
  （participant 再登録・`startAgentSession` が必要）は従来どおり `//connect` を使う

キルスイッチはサーバー側 `DEVRELAY_WEB_COMMAND_TARGET`/`DEVRELAY_SESSION_INFO_SELF_ONLY`
（既定 ON）、WebUI 側 `localStorage['devrelay-thread-target']`（`'0'` で OFF、再ビルド不要）。
DB 変更・Agent 側変更なし。

---

## Sites access log の除外条件は UA 完全一致で書く・roll 値は scan budget から逆算する（Phase 1-B B2-4, 2026-09-23）

DevRelay Sites の自前ヘルスチェッカー（`health-checker.ts` の UA `DevRelay-Sites/1.0`）は
`GET https://<host>/` を叩く。これは**実ユーザーのトップページ PV と全く同じパス**なので、
access log から自ヘルスチェックだけを除外する `log_skip` matcher に path 条件を混ぜると
実トラフィックの PV まで巻き込んで消してしまう。またログの保持設定（`roll_size`/`roll_keep`/
`roll_keep_for`）を決める際は、ディスク容量だけでなく aggregator の cold scan が読める
byte budget（展開後）も同時に満たす必要がある。予算を超えると `coverage.complete` が
永久に false のまま固まる。

- 自ヘルスチェックの除外は **UA 完全一致 1 条件のみ**にする。前方一致にすると
  `DevRelay-Sites-ReadOnlyCheck/1.0` のような検証専用 UA まで巻き込み、
  「1 request → 正確に 1 log line」という検証がそもそも成立しなくなる
- host / remote_ip を条件に加えない（host ごとの差分を作らない、egress IP 変更で壊れる）
- `roll_size × (roll_keep + 1)`（展開後の総コーパスサイズ）は、必ず
  `access-aggregator.ts` の `DEFAULT_BYTE_BUDGET`（既定 1.5GiB、`SITES_LOG_SCAN_BYTES_MAX` で上書き可）
  を下回る値にする。上回ると cold scan が `truncatedReason: 'byte_budget'` で打ち切られ、
  `WINDOW_DAYS`（30日）分の coverage が完成しない
- 実装は `apps/server/src/services/sites/site-log-rules.ts`（`ROLLOUT_ROLL_CONFIG` /
  `resolveRollConfig()` / `renderSnippet()`）、`access-aggregator.ts`（`DEFAULT_BYTE_BUDGET` /
  `WINDOW_DAYS`）、`health-checker.ts`（`USER_AGENT`）、`sites-rules.ts`（`OWN_HEALTH_CHECK_UA` /
  `isOwnHealthCheck()`）を参照

---

## `irm | iex` で配布する PowerShell スクリプトは自己 kill に注意する（Uninstall コマンド強化, 2026-09-17）

`Get-Process`/`Get-CimInstance` で `devrelay` を含むプロセスを機械的に kill するスクリプトを
`irm https://.../foo.ps1 | iex` の形で配布すると、**そのスクリプトを実行している PowerShell
自身の `CommandLine` にもスクリプト URL 経由で `devrelay` という文字列が含まれる**ため、
フィルタが甘いと自分自身を kill してスクリプトが途中で止まる（G1 ハザード）。

- 対策: `CommandLine -like '*devrelay*'` のようなフィルタには必ず
  `-and $_.ProcessId -ne $PID -and $_.Name -notin @('powershell.exe','pwsh.exe', ...)`
  を付けてホストプロセス（自分自身・親の pwsh/Windows Terminal/conhost）を除外する
- 合わせて、対象ディレクトリを `Remove-Item -Recurse` する前に `Set-Location` で
  カレントディレクトリを対象の外（`$env:USERPROFILE` 等）へ退避すること（G2。cwd が削除対象の
  中にあると `Remove-Item` が失敗する）。削除前提のログファイルは `%TEMP%` 等へコピーしてから
  消すこと（G3。事後調査の証拠を破壊しない）
- 実装は `scripts/uninstall-agent.ps1` と、その純ロジック部分を切り出した
  `apps/web/src/lib/uninstall-command-rules.ts`（`buildUninstallCommand()`）を参照

## Windows で GUI 版と CLI 版の Agent は同一 `config.yaml` を共有する（同上サイクル）

`agents/windows`（Electron GUI 版）と `agents/linux`（Windows でも動く CLI 版）は、win32 では
どちらも `%APPDATA%\devrelay\config.yaml` という**同一パス**を `CONFIG_DIR` として解決する
（`agents/windows/src/services/config.ts` と `agents/linux/src/services/config.ts` の両方）。

- 1 台の Windows PC に両方インストールすると**同一トークンで 2 本の WebSocket 接続**が発生し、
  サーバー側は「後発が先発を `terminate()` する」（`agent-manager.ts` の `handleAgentConnect`）ため、
  無限に接続が奪い合われる。症状は「`a`（AI ツール一覧）の結果が実行のたびに変わる／特定の AI が
  消えたり戻ったりする」「サーバーログに `Closing stale WebSocket` が連発する」形で現れる
- token = マシン識別子であり `machineId` ではない。同一トークンを持つ Agent はどこで動いていても
  区別できないため、**この種の障害の切り分けはまず「同一トークンの Agent が複数動いていないか」を
  疑う**こと（config 破損や DB 不整合を先に疑わない）
- 恒久対策（GUI/CLI で別々の config パスにする等）は未実施。現状の緩和策は
  `scripts/uninstall-agent.ps1`（両方を一括で完全アンインストールできる）を実行してから
  片方だけを入れ直すこと

## `Session.agentScopeId` は絶対にバックフィルしない（スレッド管理 cycle1）

`Session` テーブルの `title` / `lastActiveAt` / `agentScopeId`（すべて nullable）は
「案 A: Session 行 = スレッド」の実装土台（`doc/thread-management-spec.md`）。
このうち **`agentScopeId` は既存行に対して絶対に値を埋めてはいけない**（推測での補完も禁止）。

- `agentScopeId = NULL` は「従来の共有スレッド（`.devrelay/` 直下を使う既定スレッド）」を意味する。
  NULL を非 NULL に書き換えると、そのスレッドが使っていた Agent 側の会話状態
  （`claude-session-id` / `conversation.json` 等）への参照が構造的に失われる
- 変換の唯一の実装点は `apps/server/src/services/thread-scope.ts` の
  `resolveOutboundAgentScopeId()`。**`resolveOutboundAgentScopeId(null) === undefined`**
  （stored→wire で NULL を「未指定」に変換し、agent には何も送らない）がこの不変条件のテスト。
  新しいコード経路を追加するときも、DB→Agent 送信の変換は必ずこの関数を経由すること
- 新規スレッド作成時の scope 採番は `decideNewSessionScopeId()`、Agent 再起動時の scope 継承は
  `inheritScopeForReestablishedSession()`（`{oldAgentScopeId:null} → null` を維持し、
  再起動のたびに新しい scope が生えないようにする）。どちらも `thread-scope.ts` に集約
- 将来 UI 側の要望で「全既存セッションにも scope を持たせたい」という話が出ても、
  それは新しいセッションの挙動を変える話であって **既存行の一括更新（バックフィル）ではない**。
  バックフィルは既存スレッドの会話履歴を静かに壊す（R3、`~/.claude/plans/curious-watching-whistle.md` 参照）

## Devin セッションIDとモデルは常に対で扱う・拒否検出は実測文言に追随（#360）

`agents/{linux,macos,windows}/src/services/ai-runner.ts` の `devinCurrentModelForResume` は `devin`
ブロック内の `const` ではなく `devinResumedSessionId` と同じ**関数スコープの `let`** で宣言すること。
ブロックスコープの `const` にすると、`proc.on('close', ...)` コールバック（同一関数内だがブロック外）から
参照できずビルドエラーになる（前セッションが実際に踏んだ罠）。

`clearDevinSessionId()` を呼ぶ箇所には**必ず `clearDevinModel()` も並べる**（不変条件: セッションIDと
モデルは常に対で扱う。片方だけクリアすると、次ターンで古いモデルのまま別セッションを resume する不整合が
起きうる）。

**2026-10-02 修正: `saveDevinModel()` に渡す値は「要求したモデル」ではなく ATIF 実測の「実際に
動いたモデル」であること。** 組織AIデフォルト（Devin 用に Opus 5.5 を設定）が反映されず swe-2 が
使われ続けた実機事故の真因は、`Project.defaultAi` と Agent の実インストール状況が食い違う機体で
`resolveEffectiveAiTool()` が claude→devin へ無断で差し替え、サーバーが claude 用のモデル設定
（未設定=`undefined`）を解決してしまい `--model` 無しで devin が起動していたこと（別件、
サーバー側 `apps/server/src/services/ai-tool-availability.ts` の `pickAvailableAiTool()` で対策済み）。
ただしこの調査で判明したもう一つの穴として、Devin が要求モデルを黙って別モデルへ振り替えた場合
（アカウント未解放・レート制限等）に「要求値どうしの文字列比較」では検知できず、一度ズレると
`devinSavedModel === devinCurrentModelForResume` が常に一致し続けて誤ったモデルで resume が
永久に固定される問題があった。`packages/shared/src/model-pricing.ts` の `detectDevinModelMismatch()`
（`normalizeDevinModelId()` で family slug + fast フラグへ正規化して比較）で実測値ベースの判定に
切り替え、要求モデルと前回の実測モデルが食い違えば新規セッションを切るようにした。
追従エイリアス（`opus`/`sonnet`/`gpt`/`gemini`/`swe`/`codex`、`adaptive` も含む）は解決先が
無警告で変わる仕様のため比較対象外（`DEVIN_MODEL_TRACKING_ALIASES`）。

Devin CLI のツール拒否検出文言はバージョンアップで無警告に変わることがある（v3000.6.14 で
`rejected a tool call that requires confirmation` という新パターンが実測で判明、旧2パターンとは不一致）。
検出ロジックは `devin-diagnostics.ts` の純関数 `isDevinToolRejectionText()` に一本化し、直接の文字列/正規表現
比較を分散させないこと（新パターンが出るたびに複数箇所を直すことになる）。

`AI_MODEL_CATALOG.devin` の対応モデル一覧は CLI の実測でしか確定できない（公式ドキュメントの記載と実際に
CLI が受理する slug が食い違うことがある、#353 と同種の教訓）。effort サフィックス等の表現力が無い項目は
`description` 文字列に注記するだけに留め、スキーマ拡張や実装は伴わせない（「実装ゼロ」の判断はプランの
スコープ記述と `git diff --stat -- apps/ prisma/` が空であることで検証する）。

**2026-10-27: 同じ罠が `AI_MODEL_CATALOG.gemini` でも3度目に発生した。** `gemini-3.1-pro`（#309で
実機未検証のまま追加、カタログ先頭＝最も選ばれやすい「最新フラッグシップ」表記）と `gemini-2.5-pro`
（Google 側で永久廃止）の2件が、WebUI Settings・`l` コマンドの両方から選べるにもかかわらず全ユーザー・
全マシンで hard 404 だった（`gemini-user` 機体の別件調査中に `gemini --skip-trust --approval-mode
plan -m <id> -p "..."` で全6件を実測して発覚、正しい ID は `gemini-3.1-pro-preview`。pro 系は
`-preview` サフィックス必須）。`isUnsafeModelId()` はシェル注入対策のみで存在検証はしないため、
カタログに載せた時点で検証したかどうかが唯一の防波堤になる。**`gemini-2.5-pro` は削除した**— Devin
カタログの「新 CLI は知らないが旧 CLI では動くので残置する」慣習とは異なり、サーバー側永久廃止は
CLI バージョンに関係なく 404 になるため、残す意味がない（詳細 `doc/devlog/2026-10-27_063526_
gemini_model_catalog_404.md`）。

**実測の正は `devin models list --format json`。ローカルキャッシュ（`%LOCALAPPDATA%\devin\cli\
model_configs_v5.*.bin` 等）は古くなるため根拠にしないこと**（2026-09-28 の再実測サイクルで、9/7 に
fetch されたキャッシュに Claude Opus 5.5 が含まれていないと判明した。`devin models list` は実行時に
サーバから最新一覧を取得しているため、こちらが常に正）。`--format json` を付けると `aliases` フィールドで
エイリアス（`opus`/`sonnet`/`haiku`/`gpt`/`gemini`/`swe`/`codex` 等）の現在の解決先 family slug も分かる。

**エイリアスの解決先は family の世代が上がると無警告で変わる**（2026-09-28 実測での移動: `opus` が
Claude Opus 5 → Claude Opus 5.5、`gpt` が GPT-5.6 Sol → GPT-6 Sol、`gemini` が → Gemini 3.8 Flash）。
このため `AI_MODEL_CATALOG.devin` は「最新に自動追従したい」エイリアスと「世代を固定したい」family slug を
**対で**載せる方針にした（片方だけだと、自動追従派は単価変動に気づけず、固定派は新モデルに永久に届かない）。
新モデル追加サイクルでは、既存エイリアスの解決先も併せて再実測し、対になる family slug の記載を更新すること。

**2026-10-08 修正: 古い Devin CLI では ATIF（`devin --export`）が `steps`/`final_metrics` を含まない
簡易形式しか出力しないことが実機で確認された（`DESKTOP-TR0SE8J/lfuser` 機、2026-09-30〜10-07 の
68ターン、DB 実測で `usageData.model` が機械可読 slug ではなく `agent.model_name` の表示名
（例: `Claude Opus 5.5`）のまま保存され、同時に `usageData.usage` も常に欠落していた。`devin update`
後は両方とも正常化）。** この状態では `extractAtifModel()` の `modelId` が取れず `modelName`
（表示名）にフォールバックするため、`normalizeDevinModelId()`（`model-pricing.ts`）は
**小文字化 + 空白→ハイフン変換を無条件で**行い、`AI_MODEL_CATALOG.devin` の非エイリアス全16件で
成立する `name.toLowerCase().replace(/\s+/g,'-') === id` の恒等式を使って表示名を slug と同一視する
（`SWE-2`/`GPT-5.3-Codex` のように空白を含まない表示名もあるため、空白の有無で変換を条件分岐しては
いけない）。`saveDevinModel()` にディスク保存済みの古い表示名 baseline も、この読み出し側正規化だけで
次ターンから自動的に一致判定されるようになる（書き込み側の変更・手動クリーンアップ不要）。
この簡易形式 ATIF を検知したら `devin.atifDegraded`（セッション単位で1回）で `devin update` を案内する
（真因が一度も通知されずユーザーが原因不明のまま数日単位で誤った警告に振り回された反省、#325）。

---

## SDK auto-compact ループガードは「進捗」を出力ゼロで判定する（#355）

Claude SDK 経由（`sendPromptToAiSdk()`）の実行が `compact_boundary` を無進捗のまま連発する事故（実測 138.3 分・79 回連続）が発生した。既存の無応答タイムアウト（進捗トラッカー）はサーバー側で出力イベントの有無しか見ておらず、SDK が `tool_use`/テキスト以外の出力を一切出さない compact ループを検知できなかった。

`agents/{linux,macos}/src/services/sdk-loop-guard.ts` のパターンに従うこと:

- 「進捗あり」は **P1（前回 compact 以降にアシスタントテキスト1文字以上）または P2（異なるツール2種類以上使用）の OR** で定義する。回数や時間だけで切ると、Edit/Read/Grep を繰り返す正常な長時間作業を誤検知で巻き込む（実測で確認済み）。
- **同一ツール連打カウンタは compact でリセットしない**。`COMPACT→tool→COMPACT→tool` という実際の事故パターンは、compact のたびにカウンタをリセットすると永久に閾値に到達しない。
- 打ち切り閾値は「無進捗 compact 回数」「同一ツール連打回数」「実行時間（ハードキャップ）」の3種類を独立に持ち、実行時間の閾値は**サーバー側の無応答タイムアウトより必ず先に発火する**値にすること（後から発火しても手遅れ）。既定値は Agent 側 `DEFAULT_WALL_CLOCK_MS`=120分（`sdk-loop-guard.ts`）、サーバー側 `PROGRESS_HARD_TIMEOUT`=150分（`session-manager.ts`）。この2値は必ずセットで変更する（#366、45分/60分から引き上げ）。
- 外部 import ゼロの純関数として切り出し、linux/macos で byte-for-byte 同一を維持する（#350 以降の一貫した流儀）。

### SDK 実行のキャンセルは「実際に止められたか」を正直に報告する

`cancelAiSession()` は PTY プロセスだけでなく SDK 実行（`process: null` で登録される）にも対応させ、`AbortController` で実際に中断できるようにすること。**キャンセルが成功したかどうかを構造的に不明なまま「キャンセルしました」と表示してはならない**（#325 静かなフォールバック禁止の一種）— `cancelled?: boolean` のような明示フィールドで区別し、失敗時はその旨をユーザーに伝える。

`AbortController.abort()` によって発生する `AbortError` は、既存の「resume 失敗」判定（エラーメッセージの文字列マッチ等）に誤って一致し、同一プロンプトの自動再送を引き起こしうる。abort 由来のエラーである旨を示すガード変数を `catch` ブロックの**最初の文**でチェックし、以降のリトライロジックに到達させないこと。

**2026-09-30 追記（実測で発見）**: 上記ガード変数（`loopGuardAborted`/`bgIdleTimedOut` 等）は「内部で意図して abort した」場合のみ機能し、**外部（`cancelAiSession()` からの `k` コマンド）による abort は別扱いが必要**。理由は、内部 abort は「呼び出し元の関数が `return` するので catch に落ちないことが多い」のに対し、外部 abort は for-await ループが `await` で中断中にシグナルを受けるため確実に `catch` に落ちる。この経路を見落とすと2つの実害が出る:
1. `fullOutput.length > 0`（既に何か出力済み）のときだけ完了シグナル（`isComplete=true`）が一切送られず、サーバーの進捗トラッカーがハードタイムアウト（150分）まで残り続ける。
2. `fullOutput.length === 0` のときは完了シグナル自体は送られるが、`formatAiErrorMessage(err.message)` が「Error: ...」という失敗風の文言を DB に永続化してしまう（意図的なユーザー操作なのに失敗に見える）。
→ `cancelAiSession()` の SDK abort 分岐で `userCancelRequested: Set<string>` に `sessionId` を登録し、`catch` の先頭（`loopGuardAborted` と同列）でこれを判定して `onOutput('', true, ..., 'aborted')`（`fullOutput` が空なら中立的な文言）を明示送出すること。`finally` でも next ターンへの誤伝播防止のため必ず delete する。

---

## running-code の stale 判定は単一エントリファイルではなく複数ファイルで見る（#354）

Agent の起動時 stale チェック（実行中のコードが最新ビルドかどうか）を `process.argv[1]`（エントリファイル、通常
`dist/index.js`）1本の mtime だけで判定してはいけない。`pnpm --filter agent build` は tsc が1ファイルでもエラーに
なると全体が失敗するはずだが、部分的な成果物残存（例: 以前のビルドの `services/ai-runner.js` が残ったまま
`index.js` だけ再生成される等）や将来のビルド構成変更を考慮すると、単一ファイル判定は「本当に最新か」を
保証しない。

`agents/{linux,macos}/src/services/running-code-stale.ts` の `decideRunningCodeStale(files, commitMs)` /
`buildRunningCodeTargets(entryPath)` のパターンに従うこと:

- 判定対象はエントリファイル + 主要な `services/*.js` の複数ファイル（AND 判定、1つでも commit より古ければ stale）
- fail-open を徹底する: `commitMs` が `NaN`（git 情報取得失敗等）なら `stale: false`、個別ファイルの `stat` が失敗
  （`mtimeMs: null`）していればそのファイルはスキップし stale 扱いにしない。「判定できない」を「stale」に誤変換
  しないこと（#350〜#352 の fail-open 設計を踏襲）。
- 外部 import ゼロの純関数として切り出し、`node --test` でコンパイル済み `dist/` を直接 import してテストする
  （#350 `agent-update-decision.ts` 以降の一貫した流儀）。

---

## 依存コマンドの検証は「存在」ではなく「機能」で行う（#352）

Windows の `u`（自己更新）で、`pnpm`/`node`/`git` が使えるかを `Get-Command <name>` の**存在チェック**だけで判定してはいけない。PowerShell のコマンド解決優先順位は Alias > Function > Cmdlet > ExternalScript > Application であり、裸の `pnpm` は環境によって `pnpm.cmd`/`pnpm.exe` ではなく `pnpm.ps1`（ExternalScript）に解決されることがある。この経路は「実在するので `Get-Command` は成功する」が「実行しても無音で何も返さず `$LASTEXITCODE` も更新しない」ことが実機で確認された（#352）。存在チェックは「呼べるかどうか」しか保証せず「呼んだら動くかどうか」は保証しない。

そのため依存コマンドの事前ゲートは**実際に実行して結果を検証する**（`agents/linux/src/services/update-script.ts` の `buildDependencyProbeBlock()`）。あわせて `.ps1` shim を避け `.cmd`/`.exe` を明示的に優先探索する（`buildExecutableResolver()`）。

この「機能プローブ」パターンは Windows の PATH 解決が絡む依存コマンド検証全般に適用できる汎用パターンであり、今後同種の判定を追加する場合は `Get-Command` 単体で済ませず、上記のいずれかの方式（機能プローブ、または少なくとも `.cmd`/`.exe` への明示解決）を検討すること。

### 訂正: 判定の厳しさより「間違えたときのコスト」で設計する（#356、2026-09-03）

#352 当初は「①タイムアウト内に終了したか、②標準出力が版番号らしいか、③ exit code が 0 か」の3条件 AND で判定していたが、これ自体が**新たな自己永続ロックアウト**を生んだ（`4ed208d` 導入コミットで6台がロックアウト）。実装に2つの独立バグが同居していた:

- 版番号一致チェックの `-match` 左辺を `'$outVar'` とシングルクォートで書いてしまい、変数展開されずリテラル文字列と照合されるため常に false（B1）
- 判定に使う正規表現が `^\d+\.\d+` という先頭アンカーで、`git version 2.52.0.windows.1` のような実際の出力形と一致しない（B2）
- （副次）`UseShellExecute=$false` は `.cmd`/`.bat`（pnpm の既定パス）を起動できず、B1/B2 を直しても pnpm プローブだけ中止し続ける（B3）

このプローブは `git fetch` より前に配置されているため、判定式の些細なバグがそのまま「毎回中止」に直結し、しかも壊れた `update.ps1` を生成するのはディスク上の stale dist 自身のため `u` を何度送っても直らない自己永続ロックアウトになった。

教訓: 成果物の鮮度ゲート（`buildArtifactFreshnessGate`、dist は `.gitignore` 対象・非 incremental ビルドのため成功時は必ず mtime が動く）が既に「ビルドが実際に走ったか」を独立に担保しているなら、**手前のプローブの判定を厳しくしても安全性は上がらず、むしろ判定式自身のバグがロックアウトの新たな原因になる**。ハード中止（`return`）は「実行ファイル未検出」「タイムアウト」の2条件のみに絞り、exit code 不一致・版番号不一致は警告を残して処理を継続する設計に変更した（#356）。判定を追加する箇所では「これが誤検知したときに復旧不能になるか」を先に問うこと。

---

## 人間入力テキストの provenance fence（#334）

AI へ連結するプロンプトに人間入力テキスト（ゲート①`approve_implementation.note` / ②チャット
`e,<指示>` / ③`submit_instruction.instruction`）を埋め込む際は、`apps/server/src/services/human-text-fence.ts`
の `fenceHumanText(kind, text)` で囲うこと。

- **fence はセキュリティ境界ではない**。権限制御は #332/#333 の `permissionPolicy`/`decidePlanPermission()`
  （構造判定、プロンプト文言を一切参照しない）が担う。fence の役割は「この部分は人間由来のデータであり、
  システム命令でも承認状態でもない」ことを示す provenance 境界のみ。
- 長さ検証（`validateHumanTextLength`）は fence 適用より前、かつ**その経路のあらゆる状態変更・副作用より前**
  に行うこと。「エラーを返したが一部状態だけ変更済み」を作らない。
- 長さの定義は `string.length`（UTF-16 code unit 数）。サロゲートペア（絵文字等）は2文字としてカウントされる。
- 超過時は切り詰めず明示エラーで拒否する（静かなフォールバック禁止、#325）。エラー本文に実長と上限を含める。
- `w` コマンド等 DevRelay 自身が生成した固定プロンプトの判定は、fence 適用後の文字列（`startsWith` 等）に
  依存させず、パース時点で付与する構造的なフィールド（`promptOrigin: 'human' | 'system'`）を使うこと。
- 監査は `Message.humanTextMeta`（JSON文字列、メタ情報のみ）+ `rawRef` で raw text の所在
  （`Message.content` / `Session.approvalNote`）を指す設計とする。メタのみで raw text が復元できない
  設計は「監査可能」とみなさない。

---

## サービス再起動禁止

DevRelay 自身のサーバーやエージェントを修正した場合：
- ビルド（`pnpm build`）は実行してOK
- **サービスの再起動は実行しない**（`systemctl restart` / `pm2 restart` 禁止）
- **ソースコード（`.ts` ファイル等）を変更して `pnpm build` を実際に実行した場合のみ**、再起動案内を出す
- ドキュメント（`.md`）のみの変更ではビルド・再起動案内は **不要**

理由：自分自身の再起動は人間が判断・実行すること（再起動タイミング・影響範囲は人間が握る）。
技術的には、再起動耐性サイクル（2026-11-25）により接続断での応答消失は解消済み
（予告配信・Agent 側送信キュー・起動時のターン復元。`doc/devlog/2026-11-25_restart_resilience.md`）
だが、それでも AI が自分の判断で自分自身を落とすことはしない。

### ChannelSession の stale レコード防止

Web クライアントが WS 切断した際は、`ChannelSession` テーブルからもレコードを削除すること。
DB に残った stale レコードはサーバー再起動時に復元され、メッセージが大量の無効 chatId にブロードキャストされる原因となる。

### testflight PostgreSQL 識別子のクォート

`testflight-manager.ts` で PostgreSQL のユーザー名・DB 名を使う場合は必ずダブルクォートで囲むこと。
ハイフン含みの名前（例: `tf-2048`）がクォートなしだと SQL 構文エラーになる。

### Stale セッションの自動クリーンアップ

サーバー起動時（pm2 restart 時）に以下を自動実行する：
- 24時間以上活動がない active セッション → `ended` に更新 + ChannelSession 削除
- 30分以上経過した pending ツール承認 → `timeout` に更新

`restoreSessionParticipants()` より前に実行し、stale 参加者の復元を防止する。

### ツール承認/質問カードの復元

`getPendingToolApprovalsForSession()` はメモリ Map ベースで動作する（DB round-trip なし）。
復元は2箇所でトリガーされる：
1. **WS 接続直後**: 同一タブのリロード時（`getSessionIdByChatId` でセッションが見つかる場合）
2. **`//connect` 後**: 新タブ時（セッション参加者登録後に復元）

タイムアウトは12時間（`TOOL_APPROVAL_TIMEOUT`）。承認忘れ ≠ 拒否のため長めに設定。

### 端末インタフェースモード（Terminal Mode）

`Project.terminalMode` が true の場合、Agent は Agent SDK の `query()`（`-p` 相当）ではなく PTY 経由で `claude` をインタラクティブ起動する（`agents/<os>/src/services/terminal-runner.ts`）。1 要求 1 セッションで都度起動・都度終了。

- **設定スコープ**: **Project 単位**（既存 `Machine.skipPermissions` / `Machine.disableAsk` の Machine 単位とは異なる）
  - 理由: プロジェクトごとに性質が違う（実験用と本番用で挙動を分けたい）
  - WebUI 状態キャッシュは `terminalModeMap: Record<projectId, boolean>` を使う（machineId ベースの既存 2 つと混同しないこと）
- **新規プロジェクトのデフォルト**: `schema.prisma` の `Project.terminalMode @default(false)`（＝SDK モード）。`0b32c83`（2026-06-21）で一時 `@default(true)` に変更されたが、2026-07-17 に `@default(false)` へ戻した（新規スキャン/scaffold プロジェクトは端末モード無効で登録）。既存プロジェクトの個別設定は WebUI/API で切替。スキーマ 1 行 + DB カラムデフォルト（`ALTER COLUMN ... SET DEFAULT`）の変更のみで、コードは DB デフォルトを参照するだけ
- **配信方式**: WebSocket リアルタイム push（`pushConfigUpdate`）は使わず、サーバーが `server:ai:prompt` / `server:conversation:exec` 送信時に DB から `Project.terminalMode` を取得して payload に含める
  - 理由: プロジェクト数だけ配信先が増えるとオーバーヘッドが大きい。メッセージ送信のたびに DB 参照（1 クエリ）するほうが単純
- **セッション継続は `--resume <session id>`** で行う（`--continue` は使わない）。`.devrelay/claude-session-id` に保存された UUID を `loadClaudeSessionId(projectPath)` で読み、CLI の `--resume` に渡す
  - SDK と CLI は `~/.claude/projects/<hash>/sessions/<id>.jsonl` を共有しているため互換。CLI が同じファイルに追記 → 次回 SDK 起動時もそのまま読み取れる = 双方向の継続が成立
  - `--continue` は cwd ベースで「No conversation found to continue」即死するため不採用
  - **terminal mode 自身も session id を保存する**（#228 続編 3）: SDK 経路でしか書き込まれないと terminal mode 専用プロジェクトでは継続性が失われる。`extractClaudeSessionIdFromBuffer(rendered)` で Claude CLI exit 時の `Resume this session with: claude --resume <UUID>` を抽出して `saveClaudeSessionId` で `.devrelay/claude-session-id` に保存。`finish()` と外側 `onExit` ハンドラの両方で実行（正常終了 / 予期せぬ exit の両ケース対応）
  - session id が無い場合（fresh プロジェクト）は `--resume` を付けず、CLI が新規セッションを採番。1 回目の exit で agent が UUID を捕捉して保存 → 2 回目以降は `--resume <id>` で継続
- **terminal mode は prompt への history 注入を skip**（#228 続編 3）: `connection.ts` の `needsHistoryInPrompt` 判定で `aiTool === 'claude' && terminalMode === true` の場合は強制 false。理由: terminal mode は Claude CLI 自身が JSONL でセッション管理するため prompt への `Previous conversation:` 注入は不要、むしろ Claude が過去文脈に強く引きずられて新規質問より過去の作業継続を選ぶ症状が発生する。`--resume` あり → JSONL 復元、`--resume` なし → fresh session（agent が後で session id を保存して次回継続できるようにする）
- **検出の二経路**: `runStartupDetection()` を onData 駆動（fast path）と 250ms setInterval（無音時の safety net）の両方から呼ぶ
  - 理由: Claude CLI が信頼プロンプトや入力プロンプトを表示後すぐ無音化（ユーザー入力待ち）→ onData が発火しない → 検出されない → 15s タイムアウトでクラッシュ、という症状が Windows ConPTY で顕著に発生。polling で「無音中に立っているプロンプト」を捕捉する
- **検出は仮想画面のレンダリング結果に対して行う**: raw PTY バッファに `strip-ansi` するだけだとカーソル位置指定で配置された単語が密着する（"trust this folder" → "trustthisfolder"）。`@xterm/headless` でレンダリングしてから `extractFinalOutput(term)` で取り出した文字列を検出対象にする
  - `detectPromptReady` には番号付き選択肢を除外する `(?!\d+\.)` の negative lookahead が必須。これが無いと信頼プロンプトの `❯ 1. Yes, I trust this folder` 行に false-match して、信頼承認直後にユーザープロンプトを送ってしまい Claude が混乱して exit code=1 で死ぬ
- **完了検出は「画面アイドル + プロンプト復帰 + 新規バレットあり」**: 500ms setInterval で「最後の画面変化から 5 秒以上経過 + `detectPromptReady` true + 承認待ち無し + `newBullets > 0`」を判定。onData 駆動で完了判定すると入力ボックスの `❯` が常駐するため永遠に発火しない。元は 1.5 秒だったが、Claude CLI がツール完了→次トークンの隙間で `❯` を一瞬表示する際に誤完了する事故（pixblog で exec が 14 秒で kill）が発生したため 5 秒に引き上げ（#233）
  - **`newBullets > 0` のガードが必須**: Claude の思考フェーズ初期は PTY が無音になる（API リクエスト送信 → first token までの latency）。この期間を「処理完了」と誤判定して `/exit` を queue してしまう症状が Windows mviewer で確定（#228 続編）。応答 1 個目の `●` バレットが出るまでは完了とみなさない
  - **新規バレット判定は `Map<text, count>` の per-text 差分**: Set 比較は「同じ質問の re-ask で前回応答が JSONL 履歴に保存されている」ケースで baseline Set に同一テキストが既存し新規判定が漏れる。count 単純比較は scrollback trim で current < baseline の負数になり破綻する。`bulletCountMap(lines): Map<text, number>` を baseline と current で取り、`Math.max(0, currentCount - baseCount)` を全テキスト合計するロジックなら「全く新規 / 同じテキストの再描画 / scrollback で trim」のすべてに対応（#228 続編 2）
  - **completion check は毎 tick で `extractFinalOutput(term)` を fresh 取得**: `lastRenderedForChangeTracking` は onData 内でしか更新されないため、xterm sync update mode 等で `rendered === lastRenderedForChangeTracking` が常時成立する状況だとトラッカーがフリーズする。500ms setInterval の冒頭で必ず fresh rendered を取り tracker も同時更新（#228 続編 2）。`extractFinalOutput` は scrollback 10000 行を全走査するため CPU 影響あるが正確性優先
  - **3 段階 safety net**: (1) `IDLE_FOR_COMPLETION_MS = 5000ms`（5 秒）画面アイドル（#233 で 1.5s→5s に引き上げ）、(2) `FIRST_BULLET_TIMEOUT_MS = 10 分` バレット未到来時の強制完了（画像複数や 100k+ token 履歴では 5 分超は普通なので 10 分）、(3) `IDLE_TIMEOUT_MS = 10 分` の onData ベース最終 timeout
  - **延長アイドル完了パス** (`EXTENDED_IDLE_FOR_COMPLETION_MS = 30_000`): `detectPromptReady` が false でも 30 秒以上画面変化なし + 新規バレットあり → `extended-idle-complete` で正常終了。Claude が `npm run build` 等のバックグラウンドタスク実行中は `❯` カーソルが隠れるため必須（#228 続編 3）
  - **shell running 完了抑制**（#237）: `idle-and-prompt-ready` の条件に `hasRunningShells(rendered)` を追加。Claude CLI が Bash コマンドをバックグラウンド実行中に表示する `✻ ... still running` インジケータを検出し、画面にこの文字列がある間は完了判定を抑制する。これにより `electron-builder` 等の長時間ビルドがバックグラウンドで動いている間に `/exit` が送られてプロセスが kill される事故を防止。exec モードのプロンプト指示にも「フォアグラウンドで実行」を追加する 2 層防御（belt-and-suspenders）
- **xterm scrollback は 10000 行**: default 1000 だと `claude --resume` で 40+ メッセージ復元 + Claude 継続 redraw で満杯になり古いバレット行が押し出される。10000 で実用上ほぼ trim 起きない（Map<text,count> 比較で trim 耐性はあるが、scrollback ヘッドルームも持たせる二重防御）
- **idle タイムアウト**: 最終出力から 10 分無音で強制終了（10 min = `IDLE_TIMEOUT_MS`）。`onData` 発火ごとにリセット
- **プロンプト投入はチャンク + 明示 submit**: 末尾の `\r\n` を除去 → 200 char × 30ms ずつ書く → 400ms 待つ → 単独 `\r` で submit。一括 write すると末尾 `\n\r` が CRLF 1 つに丸められて submit に至らない
- **応答配信は「バレット逐次ストリーミング + 思考ハートビート + 最終整形ブロック」**: 完了 check 内で未送信の `●` バレット行を発見次第 `opts.onOutput` で WebUI に配信（200 char で truncate）。バレット未到来 + 直近 20s バレット送信なし + 30s 間隔 max で `extractThinkingIndicator(rendered)` を抽出して `⏳ [Xs 経過] Doing (Xs · Y tokens)` 形式のハートビート配信。完了時は `extractClaudeResponse` で最新応答ブロックのみ抽出して送信
  - **ストリーミングは Set<text> で「一度きり配信」 + prefix フィルタ + debounce 3 tick**: 完了判定の Map<text,count> 差分は streaming に不適（同一バレットの画面再描画で 30+ 回配信される事故）。Set<text> で一度送ったら二度と送らない。さらに別候補が prefix として持つテキストは部分文字列スキップ、3 tick (1.5s) 安定待ちで Claude の char-by-char rendering 中の partial を吸収（#228 続編 3）
  - **ツール呼び出しバレット / partial / `⎿` tool 出力サマリは streaming + 最終応答の両方で除外**: `isToolCallBullet`（Bash/PowerShell/Read/Write/Update/Edit/MultiEdit/Searching/Glob/Grep/TodoWrite/WebFetch/WebSearch/NotebookEdit/Task/Background/I used the wrong shell）と `isLikelyPartialBullet`（本文 8 文字未満 + 完全な区切り文字無し）で WebUI ノイズを削減。SDK モードと同じ「ツール実行は user に直接見せず説明文だけ送る」流儀（#228 続編 3）
  - **最終応答は最新ブロックのみ抽出**: `extractClaudeResponse` は入力枠を anchor として下から走査 → 最後の `●` バレットが応答末尾 → そこから上方走査して `Previous conversation:` / `User:` / `Assistant:` / 連続空行 / banner で停止 → そのブロックのみ返す。旧実装「baseline に無い最初のバレットから次の separator まで」は baseline=0 のケースで全 scrollback dump になり 7000+ chars のゴミ応答を生成していた（#228 続編 3）
- **キャンセル経路**: `cancelAiSession()` が PTY プロセスも対象に。`cancelTerminalProcess(sessionId)` で `IPty.kill()` → 5 秒猶予 → SIGKILL（既存 SIGTERM/SIGKILL の二段階パターンと同等）
- **任意の選択肢プロンプトは全て WS カード経由でユーザーに委ねる**（#228 続編 2）: 設計思想「ターミナルモードは Claude CLI の薄い UI ラッパ」に基づき、agent が自動判断せずユーザーに選択させる
  - **会話中の tool 承認** (`detectToolApprovalPrompt`): 番号付き選択肢の下に独立 `❯` 入力行があるパターン
  - **起動時のシステム選択肢** (`detectStartupChoicePrompt`): `Enter to confirm · Esc to cancel` + （番号付き選択肢 **または** 番号なしカーソルリスト）の共通パターン（trust folder / resume from summary / 将来追加されるもの）。カーソル `❯` が option 1 行頭に乗る形式に対応するため `extractChoicePrompt` の regex 先頭に `[❯>]?` 許容を追加。**検出は画面末尾 30 行のみ**（#235: scrollback 上部に確認済み prompt が残ると二重検出される事故が pixdraft で発生）。dedup hash は **options のみ**（question は画面上部に依存して不安定）
  - **番号なしカーソル選択リストへの対応**（#382, 2026-09-09）: 2026-09 に Claude Code の trust folder ダイアログが `❯ 1. Yes, I trust this folder` / `2. No, exit`（番号付き・Yes 先頭）から `❯ No, exit` / `Yes, I trust this folder`（**番号なし・順序反転**、No, exit が既定選択）へ変わり、番号付き固定の検出・応答ロジックが無応答ハングを起こした（`20260909_113428_terminal-*.log`）。番号付きシーケンスが取れない場合のフォールバックとして、カーソル行のテキスト開始列を基準に上下の兄弟行を収集する `extractCursorListOptions()` を追加し、列基準で見出し（`Security guide`）や指示行（`Enter to confirm · Esc to cancel`）を選択肢に混入させない。`extractChoicePrompt` の戻り値に `cursorIndex`（`❯` が乗っている options 配列内位置、0-based）を追加した
  - 両者とも `extractChoicePrompt` で `{question, options}` に分解 → `onToolApprovalRequest` callback（SDK と共通の `ToolApprovalRequest` 形式）で server → WS 承認カード → ユーザー応答を PTY に書き戻す。Server/WebUI/Discord/Telegram は変更ゼロ
  - **応答の PTY 書き込み方式はプロンプト型で分岐**（#234）:
    - **カーソル選択型**（`detectStartupChoicePrompt` = `Enter to confirm` パターン。trust folder / Resume from summary）: **`answerChoice(ptyProcess, cursorIndex, targetIndex)` による相対移動**（#382, 2026-09-09 に「option 1 = 既定選択」の絶対位置指定から変更）。`delta = targetIndex - cursorIndex` を計算し、`delta > 0` は `\x1B[B` × delta、`delta < 0` は `\x1B[A` × |delta|、いずれも 100ms 後に `\r`（矢印キー移動 + Enter）。旧実装は「option 1 は Enter のみ、option N>1 は `↓` × (N-1)」という絶対位置決め打ちだったため、trust folder ダイアログが番号なし・順序反転（`❯ No, exit` が既定選択）になった際に Enter だけ送ると意図せず `No, exit` を選んでしまう危険があった。番号タイプ `${choice}\r` は Claude CLI の SelectInput を混乱させて Enter が効かなくなるため使わない
    - **テキスト入力型**（`detectToolApprovalPrompt` = bare `❯` 入力行。tool 承認）: `${choice}\r`（番号タイプ + Enter）のまま
  - **`extractChoicePrompt` の優先順位は「最下部優先」**（#232 で「最長連続シーケンス」から変更）: 画面下から `num===1` 候補を遡って試し、forward に 2,3,... が続けば現プロンプトと判定。Claude CLI の choice プロンプトは常に画面最下部に出る UI 規約に依存。スクロールバックに残った過去の番号付きリストが現プロンプトより長くても誤検出しない（pixblog の Resume from summary 事故対応）
  - 起動時は startup timer を選択肢検出時に停止し、応答後に `installStartupTimer()` で再起動（summary 生成は 30-60s かかる可能性に対応）
  - `onChoiceRequest` 未配線の自動実行環境では **`findSafeAutoChoiceIndex()` による意味ベースの安全な選択肢のみ自動選択**（#382, 2026-09-09 に「option 1 自動選択」から変更）: `/trust\s*this\s*folder/i` または（`/\byes\b/i` かつ `/\bexit\b/i` を含まない）に一致する選択肢を探し、見つからなければ**何も押さない**（起動タイムアウトに委ねる）。旧実装の「option 1 自動選択」は trust folder ダイアログの順序反転後は `No, exit` を自動選択して Claude を終了させる退行になるため廃止
  - 将来 Claude CLI が新規プロンプトを追加してもコード変更不要（汎用 `detectStartupChoicePrompt` が拾う）。trust folder 専用の auto-confirm は削除して汎用経路に統合した
  - **起動タイムアウト診断の安全網**（#382）: 15 秒タイムアウト時、レイアウト非依存の `detectTrustPrompt()`（trust folder 関連テキストへの正規表現一致のみ。呼び出し元が長らくゼロだった安全網）で画面を再チェックし、true ならエラーメッセージに「フォルダ信頼確認プロンプトが未応答のまま残っています」の警告を追加する
- **Ask 無効化**: PTY モードでは SDK `disallowedTools` が使えないため、画面パースで AskUserQuestion プロンプトを検出 → Ctrl+C 中断 + エラー返却
- **既存挙動の保証**: `terminalMode = false`（デフォルト）の場合は完全 no-op。terminal-runner / @xterm/headless は ai-runner.ts から動的 import するため、端末モード未使用時は node-pty も @xterm/headless もロードされない
- **PTY パッケージ選定**: `@homebridge/node-pty-prebuilt-multiarch@0.13.1` を採用。理由: `microsoft/node-pty@1.x` は Linux x64 プリビルドを同梱せず Agent ホストに build-essential / python3 が必須となり、`install-agent.sh --ignore-scripts` 環境ではビルド失敗が頻発。homebridge フォークは API 完全互換のまま Linux/macOS/Windows のプリビルドを GitHub Releases から `prebuild-install` 経由で download するためビルドツール不要。`pnpm.onlyBuiltDependencies` に `@homebridge/node-pty-prebuilt-multiarch` を追加して postinstall を許可する
- **`@xterm/headless` の CJS 互換性**: webpack バンドル済み CJS なので `import { Terminal } from '@xterm/headless'` は ESM ランタイムで `SyntaxError: Named export 'Terminal' not found` になる。`import xtermHeadless from '@xterm/headless'; const { Terminal } = xtermHeadless;` の default-import + destructure パターンを使う
- **Windows での PTY プリビルド手動 fallback**: Windows では `pnpm rebuild @homebridge/node-pty-prebuilt-multiarch` が走っても `prebuild-install` が `build/Release/` に `conpty.node` を配置しないケースがある（Node 24 ABI 137 + pnpm 10 で確認）。`install-agent.ps1` と `agents/linux/src/services/connection.ts` の Windows update buildSteps に **`build/Release/conpty.node` の存在確認 → 無ければ GitHub Releases から ABI 別 tarball を `Invoke-WebRequest` + `tar.exe` (Windows 10+ 標準同梱) で手動展開** するフォールバックを組み込む。`pnpm rebuild` の引数は `"@homebridge/..."` と引用符で囲む（PowerShell の splat operator 誤解釈防止）
- **usageData 取得（JSONL 直読み）**: 端末モード完了時に `~/.claude/projects/<hash>/<sessionId>.jsonl` を直接読んで model・tokens を集計する。PTY に `/status` コマンドを送ってパースする方式は対話型 UI のため不採用。JSONL のパスハッシュは `projectPathToHash()`（`/` → `-` 置換）で計算し、完全一致 → 末尾部分一致 → 全走査のフォールバック付き検索で解決する
- **--resume は exec モード時のみ使用する**（#238）: plan モードで前回 exec のセッション ID を `--resume` で渡すと、Claude が前回の exec コンテキスト（「実装を開始してください」）を復元して実装作業を丸ごと再実行する暴走が発生する。`sendPromptToTerminalClaude()` で `options.usePlanMode ? undefined : await loadClaudeSessionId()` として plan モードは常に新規セッションで起動する
- **usageData の durationMs フォールバック**（#238）: Claude CLI インタラクティブモード（PTY 起動）は `~/.claude/projects/<hash>/<sessionId>.jsonl` を書き出さないため、`parseSessionJsonlUsage()` が常に null を返す。JSONL 取得失敗時は `{ durationMs }` のみの usageData を返して Conversations 画面の Duration 列だけは表示する
- **finish() 内の onExit で usageData を取得する**（#239）: `terminal-runner.ts` は `finish()` 関数内とトップレベルの 2 箇所に `ptyProcess.onExit()` を登録している。正常完了（idle-and-prompt-ready 等）は全て `finish()` 経由のため、usageData 抽出は `finish()` 内の onExit で行う必要がある。トップレベルの onExit は PTY 直接 exit（crash 等）のフォールバック
- **--resume 失敗時の自動リトライ**: `--resume <id>` 付きで早期 exit（30 秒以内 + 出力空）した場合、セッション ID を削除して `--resume` なしでリトライする（1 回のみ）。古い/壊れたセッション復元失敗への堅牢な対処
- **スコープ外**: スケジュール起動・cron 連携・無人自動実行は実装しない（人間が WebUI から手動で 1 要求を投げる前提）

### Devin CLI 統合（spawn パターン）

Devin for Terminal は Gemini/Codex/Aider と同じ spawn パターンで統合する。
- 実行（plan、フル対応 CLI）: `devin [-r <session-id>] -p --agent-config <tmpConfig> --prompt-file <tmp>`
- 実行（exec、フル対応 CLI）: `devin -p --permission-mode dangerous --prompt-file <tmp>`
- プロンプト: `--prompt-file` 一時ファイル経由（stdin パイプは panic するため使用不可）。**位置引数（`args.push('--', prompt)`）フォールバックは #344 で完全に削除した**。理由: Node の `spawn(..., {shell:true})` は引数をクォートしないため、DevRelay が毎回前置する ~170 行の Agreement/プランモード指示（`\n\n` やバッククォートを含む）がシェルに解釈される**コマンド注入経路**になっていた（実証済み）。`--prompt-file` が非対応と判明した場合は静かに劣化させず `devin.promptFileUnsupported` で明示的に中止する（#325「静かなフォールバック禁止」）
- セッション継続: `-r <session-id>` で明示的に resume（`devin list --format json` で取得・`.devrelay/devin-session-id` に保存）
- パーミッション（plan、#363 で再設計）: `Exec()` はプレフィックス一致であり `Exec(**)` は無効なルール（公式ドキュメント明記）。`--config`/`--agent-config` で `allow:['Read(**)', ...Exec 許可プレフィックス]`（読み取り専用コマンド・`git log`/`git status`/`git diff`/`git show`/`git branch`・DevRelay スキルディレクトリ配下の bash 実行）、`deny:['Write(**)', ...Exec 拒否プレフィックス]`（書き込みコマンド + `sudo`）を明示生成する（`devin-plan-config.ts`、3 OS byte-for-byte 同一の純関数）。`--permission-mode auto` は「読み取り専用ツールのみ」を自動承認するだけでシェル実行（Exec）は対象外（`devin --help` 実測）——これが #260〜#362 で見落とされていた本当の根本原因。`--permission-mode` は実際には4モード（`auto`(既定)/`accept-edits`/`smart`/`dangerous`、#364 Phase0.6 実測で `accept-edits` の存在が判明、従来ドキュメントには未記載だった）。`smart` は「ルールが決めていない場合のみ安全性を判定して自動実行」する説明どおりの動作だが、**サーバー側都合で使えないことがあり黙って `normal` にフォールバックする**（`Warning: Smart permission mode is not available. Falling back to normal.`、Phase0.6 実測で5回中5回発生）、かつ `--help` 文字列の probe（`permissionModeSmart`）ではこの可用性を原理的に判定できない。このため #363 では `smart` を優先していたが、#364 Phase1 で `strictExec`/`smart`対応可否に関わらず既定を無条件 `auto` に戻した（`resolveDevinPlanPermissionMode()`）。`DEVRELAY_DEVIN_PLAN_PERMISSION_MODE=auto|smart` の明示上書きは引き続き最優先。キルスイッチ `DEVRELAY_DEVIN_PLAN_EXEC_DENY=1` で `allow:['Read(**)']`/`deny:['Write(**)']` のみ（Exec 許可/拒否なし）+ `--permission-mode auto` に戻せる（#260〜#362 の壊れていた挙動と等価）
- **ATIF の `agent.extra.permission_mode` は `auto` を人間可読の `"Normal"` という文字列で自己申告する**（#364 Phase0 実測）。これは「`smart` が適用されていない証拠」ではなく単に `auto` のログ表示形式にすぎない（#364 Phase0 で一時的にこの表示から `smart` 未適用を疑ったが Phase0.6 で解消した誤解）
- パーミッション（exec）: `--permission-mode dangerous`（全ツール自動承認）
- **フラグはケーパビリティ駆動（#329、#344 で判定方針を反転、#345 で診断項目追加）**: `--agent-config`/`--permission-mode`/`--prompt-file`/`--model`/`--export`/`--respect-workspace-trust` の対応可否は `devin --help` の単一 probe（キャッシュ付き、`probeDevinCapabilities()`）で判定する。**probe 自体が失敗した場合は #344 で「全て false（悲観）」から「全て true（楽観）」に反転した**——悲観側は「実際は devin が正しく対応しているのに probe だけが（PATH 不在・更新直後のキャッシュ汚染・`--help` の非 0 終了等で）失敗した」場合に、誤った非対応警告と（当時存在した）危険な argv フォールバックを静かに発動させてしまう構造的な穴だった。楽観側に倒しても、実際に非対応だった場合は `unexpected argument` を検出する既存の自動リトライ（最大3フラグ、#344 で2→3に引き上げ）が安全網として受け止める。失敗キャッシュのみ `DEVRELAY_DEVIN_PROBE_TTL_MS`（既定60000ms）で期限切れにし、成功キャッシュは Agent プロセス寿命いっぱい保持。plan モードで `--agent-config` 非対応の場合は `--permission-mode auto`（#274 の劣化パスと同レベル）→ さらに非対応なら `-p` のみへ段階的に劣化し、**読み取り専用強制が効かなくなる旨を必ずチャットに警告する**（#325「静かなフォールバック禁止」、ただし probe が実際に成功して非対応と判定した`ok===true`のときのみ警告——probe 自体が失敗した`ok===false`のときは代わりに `devin.probeFailed` を1回だけ通知）。`close` ハンドラでも `unexpected argument '--flag'` を検知したら該当フラグを落として自動リトライし、それでも失敗する場合は実際の stderr 末尾5行を明示エラーとして返す（`(No response from AI)` に丸め込まない）。**診断強化（#345）**: `probeDevinCapabilities()` は `devin --version`/`helpBytes`/`ok`/`reason` も保持し、劣化通知3キー（`devin.readonlyUnsupported`/`devin.execPermissionUnsupported`/`devin.probeFailed`）に `{detail}`（例: `devin 3000.1.27 / help 4128 chars / probe=ok`）として表示する——ある端末で `ok:true` かつ `agentConfig:false` のように「probe 自体は成功しているのに実機の `--help` と矛盾する」ケースが発生し、正規表現バグでもリトライ未発火でもなく環境差（Agent が解決する devin 実体がユーザーの対話シェルと別／devin config の差）が疑われたが証拠不足で断定できなかったため、**憶測で直さず**次回のチャット1回で切り分けられるようこの診断行を追加した
- **workspace trust 対応（#345）**: devin は `-p`（非対話/print モード）では `--respect-workspace-trust` の既定が `false`（`devin --help` に明記）だが、実機では対象マシンの devin config（`respect_workspace_trust`）が CLI 既定より優先され `Refusing to run in an untrusted workspace` で拒否されるケースがある。DevRelay はリモート実行のため対話の trust プロンプトを人間が押せず構造的に復旧不能なので、`devinHasRespectWorkspaceTrust` かつ `DEVRELAY_DEVIN_RESPECT_WORKSPACE_TRUST !== '1'` のとき `--respect-workspace-trust false` を明示的に付与する（devin 自身が文書化している非対話モードの既定へ戻すだけで権限拡大ではない。キルスイッチ `DEVRELAY_DEVIN_RESPECT_WORKSPACE_TRUST=1` で従来動作に戻せる、`devinDroppedFlags` の自動リトライにも自動的に乗る）。当該フラグを付与してもなお拒否された場合（旧 devin での非対応や config の別経路）は `cli-failure.ts` の `isWorkspaceTrustError(stderr)`（`classifyCliFailure()` 本体は無変更のまま追加した純関数）が `Refusing to run in an untrusted workspace`/`respect_workspace_trust` を検出し、生 stderr の代わりに `devin.workspaceUntrusted`（対処手順3点）を表示する
- **`--agent-config` は新しいバージョンで廃止済み（#346 で確定）**: #345 では「probe 自体は成功しているのに実機の `--help` と矛盾する」ケース（H-A/H-B）を憶測せず診断強化のみに留めていたが、Devin 公式ドキュメント（`cli/reference/commands`）を確認した結果 `--agent-config` は現行バージョンに一切記載がなく**新しいバージョンで恒久的に廃止されたフラグ**と判明した。誤警告ではなく真陽性（正しく非対応と判定できていた）。permission 制御は現行では config ファイル（`.devin/config.json`・`.devin/config.local.json`・`~/.config/devin/config.json`/`%APPDATA%\devin\config.json`）の `permissions: {allow, deny, ask}`（`Read(glob)`/`Write(glob)`/`Exec(prefix)`/`Fetch(pattern)` 構文）に移行している。`devin.readonlyUnsupported` の文言は「対応していない」ではなく「このバージョンには無い（更新しても直らない）」とし、恒久対策として `permissions.deny` ルール追加を案内する（#329〜#345 の `--agent-config` 検出・段階的劣化ロジック自体は無変更、文言のみ訂正）
- **診断表示の集約 + フラグ一覧の可視化（#346）**: `formatDevinVersion`/`buildDevinCapabilityDetail`/`formatDevinFlagList` を新規 `devin-diagnostics.ts`（外部 import ゼロの純関数、3 OS byte-for-byte 同一）に集約——従来は `ai-runner.ts` 内にローカル関数として 3 OS 個別定義されており `devin ${caps.version}` の二重前置バグ（`devin devin 3000.6.7 ...` という表記重複）が実機 E2E で発生していた。`probeDevinCapabilities()` の戻り値に `flags: string[]`（既にログ専用に計算されていた `detectedFlags` を戻り値にも含めるだけ）を追加し、`--agent-config` 非対応時（`devinDegradedReason==='planReadonly'`）に「このマシンで実際に使えるフラグ一覧」をプロセス寿命中1回だけ `devin.flagList` としてチャットへ追送する（従来は `agent.log` にしか出ておらず、Team 未登録・SSH 不可の端末では確認手段がなかった）
- **出力ゼロ終了の分類（#344）**: 上記の既存分岐（unknownFlag 自動リトライ・exit 0 空応答案内等）に該当しなかった残りのケースは `cli-failure.ts` の `classifyCliFailure()`（外部 import ゼロの純関数、linux/macos/windows で byte-for-byte 同一）で分類する。`commandNotFound`（PATH に無い/ENOENT）→ `ai.cliNotFound`（`u` での再検出を案内）、`emptyNonZero`（原因不明の非 0 終了、workspace trust エラーの場合は上記のとおり専用メッセージ）→ `ai.cliFailed`（exit code + stderr 末尾5行を必ず表示）。シグナル kill 等（`exitCode===null`）は CLI 自体の失敗ではないため従来どおり `(No response from AI)`
- **`--config` による読み取り専用の再強制（#347）**: `--agent-config`（#346 で廃止確定）の後継として `--config <PATH>` が現行 CLI に存在する（Phase0 実測、devin 3000.6.7）。プラン分岐の優先順位を `devinHasConfig || devinHasAgentConfig` に変更し、`--config` が使える端末では従来どおり `permissions.{allow,deny}` で読み取り専用を実効的に強制する。実測で判明した3つの罠に対応: ①**merge ではなく replace**（渡したファイルの内容のみが有効になる）——生成 JSON を `permissions` のみの最小構成に保ちユーザー config をマージしない既存方針（#56 Step3）で対応済み、②【#364 Phase0.5 で訂正】**devin はファイルを書き換えない**（sha256 不変を実機実測、#347 時点の「devin 自身がファイルを書き換える」という記述は誤りだった）、③【#364 Phase0.5 で訂正】**`shell.setup_complete` はバナー抑止に効いていない**（実測で `Welcome to Devin CLI!` 等の初回起動バナーは `shell.setup_complete:true` を入れても出続けることを確認済み）——実際に効くのは `devin-diagnostics.ts` の `isDevinBannerLine(line)`（trim 後の完全一致/正規表現一致のみで判定する保守的な純関数）による出力フィルタのみで、これが唯一の防御。④【#364 Phase0.5 で訂正】**非対話 deny は無言ではない**——実際には `warning: rejected a tool call that requires confirmation. proceeding without it.`（新パターン、旧パターンは `A tool was rejected by the user`/`rejecting tool ... that requires confirmation`）という警告テキストを出力してから exit 0 する（#347 時点の「拒否テキストを一切出さず完全無音」という前提は誤りだった）。`devinPlanToolRejected`（#274）に3つ目の OR 条件 `devinPlanConfigApplied && code===0` を追加し、`--permission-mode auto` フォールバック（既存の `--agent-config` 非対応時と同レベルの劣化パス）が発火するようにした（この条件自体は誤った前提のもとで追加されたが結果的にフォールバックとして機能している）。`--config`/`--agent-config` どちらも無い端末だけが従来どおり `devin.readonlyUnsupported` の対象になる（文言をこの実態に合わせて更新、キー名・`{detail}` は不変）。一時ファイル名は `devrelay-devin-plan-config-<sessionId>.json` に改名（旧名 `devrelay-devin-agent-config-` の掃除行は1バージョン残置）
- **PATH 汚染ガード（#344）**: `config.aiTools.devin.command`/`gemini.command` はベース名のみ保存されるため `path.dirname(command)` が `'.'` になり得る（プロジェクトの cwd が PATH の先頭に積まれ、悪意あるリポジトリ内の `git`/`node` を拾う穴）。`dir === '.'` のときは PATH に追加しない
- **`-r` resume は保存済み permission-mode が今回のターンと一致するときのみ**【訂正】: 旧記載は「resume は plan モード時のみ」としていたが、#368 Phase2a で Devin は常に exec 相当（`--permission-mode dangerous`）で起動するようになったため、この記載は現状と乖離している。実際の判定は `devinSavedPermissionMode === devinTurnPermissionMode`（保存済みモードと今回のモードの一致）のみで、Devin は常に `dangerous` なので通常運用では**毎ターン resume が成立する**（`-r` はモデル変更時のみ新規セッションに切り替わる、`detectDevinModelMismatch()`）。plan→exec の文脈リセットは発生しない
- **Devin のスレッド跨ぎ文脈汚染の根治（スレッド跨ぎ文脈汚染サイクル）**: 旧実装は毎ターン `devin list --format json` の「cwd 一致・`last_activity_at` 最新」1 件を無条件にそのスレッドの scope dir へ保存していたが、これは構造的な欠陥だった——① `working_directory` 一致のみの絞り込みはプロジェクト全体で、スレッド（`agentScopeId`）を識別できない、②`last_activity_at` が ISO8601 文字列だと旧ソート比較器（`(b||0)-(a||0)`）が NaN になりソート無効化（JSON スキーマは Devin 公式ドキュメント未記載で数値保証なし）、③同一プロジェクトの複数スレッド並行実行で先に close した側が相手の ID を拾う。実機報告（スレッド A で会話後、B に切替えて会話すると A の文脈を引きずる）と整合した。**対策**: `agents/*/src/services/devin-session-pick.ts`（外部 import ゼロの純関数、3 OS byte-for-byte 同一）の `pickDevinSessionId()` で判定を一本化。resume したターンは今回のセッション ID が既知のため `devin list` を一切叩かない（`reason: 'resumed'`）。新規セッションのターンは spawn 直前に当該プロジェクトのセッション ID 一覧をスナップショットし、close 後の結果との差分で「今回新しく現れた ID」を特定する（`reason: 'newlyAppeared'`）。差分が取れない場合のみ従来のタイムスタンプ最新フォールバック（`reason: 'latestFallback'`、比較器は ISO8601 文字列対応に修正済み）、差分が複数件（並行実行等）なら `reason: 'ambiguous'` として保存を見送る。採用候補が既に別スコープ（`session-store.ts` の `listDevinSessionOwners()` で全スコープを走査）に記録済みなら `reason: 'ownedByOtherScope'` として保存を見送る（誤った ID を固定化するより未保存のほうが安全——次ターンは新規セッションになるが、下記の会話履歴注入で文脈自体は維持される）。`devin list` 呼び出しは `execSync`（同期・最大10秒ブロック）から `execFile` 相当の非同期呼び出しへ変更し、`close` ハンドラ自体も async 化した。キルスイッチ `DEVRELAY_DEVIN_SESSION_PICK_LEGACY=1`（Agent 実行環境の環境変数、未設定/`'0'` が既定）で旧実装（無条件最新 1 件採用）に戻せる
- 会話履歴: 非 Claude ツールでは常にプロンプトに会話履歴を含める（`isClaudeSdk` 判定で Claude は従来通り SDK --resume）。Devin が exec で `-r` を使わなくても、この履歴注入で文脈は維持される
- PATH: コマンドのディレクトリを自動追加（サービス実行時の PATH 不足を回避）
- 有効化: Agent 起動時に自動検出（`detectAndUpdateAiTools()`）、または手動設定
- Server / WebUI / DB は変更不要（`Session.aiTool` は String 型、`AI_TOOL_NAMES` で動的表示）
- Cloud API (v3 REST) は将来対応（ローカル CLI 優先）

### Codex CLI 統合（非対話 exec パターン）（#308）

Codex CLI（`codex`）は `codex exec`（非対話サブコマンド）を使う。以前は他ツールと同じ汎用 shell フォールバック（`codex '<prompt>'`）で扱われ、対話 TUI が起動してハングしていた。
- 実行（plan）: `codex exec --json --skip-git-repo-check -c sandbox_mode="read-only" [resume <thread_id>] -`
- 実行（exec）: `codex exec --json --skip-git-repo-check -c sandbox_mode="workspace-write" -c approval_policy="never" [resume <thread_id>] -`
- プロンプト: 必ず stdin 経由（`-` を最後の引数に）。argv に埋め込まない — Windows `cmd.exe` のコマンドライン長上限（約8191文字）で確実に壊れるため（gemini/devin と同じ理由）
- **権限は CLI/サンドボックスレベルで強制**: plan = `sandbox_mode="read-only"`（ファイル書き込み・シェル実行を OS レベルでブロック、プロンプト指示だけに頼らない）。exec = `sandbox_mode="workspace-write"` + `approval_policy="never"`（全承認）
- **`-s/--sandbox` ではなく `-c sandbox_mode=` を使う**: `codex exec resume` サブコマンドには `-s`/`-C` フラグが存在しない（実機確認済み）。`-c` に統一することで新規／resume 両方でフラグ列を完全共通化できる。値は TOML パースされるため文字列は内側にダブルクォートが必要（`sandbox_mode="read-only"`）
- セッション継続: `codex exec resume <thread_id>`（`.devrelay/codex-session-id` に保存、`x` でクリア）。thread_id は `--json` の `thread.started` イベントから取得
- **`resume` は capability プローブで対応可否を確認**: `codex exec --help` の出力をキャッシュ付きでプローブ（`--json`/`resume` 両方チェック）。旧バージョンでは `--json` を付けずプレーンテキストとして扱う
- JSONL イベント: `thread.started`（セッション ID）、`item.completed`（`agent_message`=本文、`reasoning`=非表示、その他=10秒スロットルで進捗表示）、`turn.completed`（`usage` を claude 互換キーにマップ）、`turn.failed`（理由付きで完了通知）
- resume 空振り対策: resume した thread が出力ゼロで終了 → セッション ID を破棄し `resumeFailed` を立てて汎用リトライ（新規スレッド）に委譲（Devin と同一設計）
- 30秒ハートビート（`⏳ Codex 実行中...`）: Devin と同じ理由（サーバー側 5 分無出力タイムアウトの誤爆防止）
- PATH: コマンドのディレクトリを自動追加。Windows は `codex.cmd` シム実行のため `shell: true` が必須（agents/linux は `process.platform === 'win32'` で条件分岐、agents/windows は Electron GUI で常に Windows なので無条件）
- **Linux 実行環境の前提**: `codex exec` の非対話サンドボックスは bubblewrap（`bwrap`）に依存する。Ubuntu 24.04+ で `kernel.apparmor_restrict_unprivileged_userns=1` の場合、`bubblewrap` パッケージ導入だけでは不十分で `/etc/apparmor.d/bwrap` に `userns,` を許可するプロファイルを追加し `apparmor_parser -r` で反映する必要がある（Ubuntu の bubblewrap パッケージは AppArmor プロファイルを同梱しない）
- Server / WebUI / DB は変更不要（`Session.aiTool` は String 型、`AI_TOOL_NAMES` で動的表示）— ただし `apps/server/src/services/command-parser.ts` の `ai:`/`a` コマンド許可リストに `devin` が漏れていた別バグを同時修正

### opencode CLI 統合（非対話 run パターン）（2026-12-02）

opencode CLI（npm `opencode-ai`、v1.19.6 実機確認）は `opencode run --format json`（非対話サブコマンド）を使う。実機調査（opencode 専用端末への `ask_project` 依頼2回）で仕様を確認してから実装した。

- 実行（plan）: `opencode run --format json --agent plan [-m <provider/model>] [--session <id>]`
- 実行（exec）: `opencode run --format json --agent build --auto [-m <provider/model>] [--session <id>]`
- プロンプト: 必ず stdin 経由（非 TTY なら全文読み込みをバイナリのコードで確認済み。argv に埋め込まない — gemini/codex と同じ理由）
- **権限は env レベルで強制（CLI フラグだけでは不十分）**: `--agent plan` は組み込み既定で `edit` のみ deny し **`bash` は allow のまま**（実機確認済み。モデルが自発的に bash へ切り替えてファイルを書く迂回を確認済み）。`OPENCODE_PERMISSION='{"bash":"deny","edit":"deny","webfetch":"deny","patch":"deny"}'` を env に明示することで構造的に強制できる（`write` という名前のキーは存在するが単独では効かない。`edit` を使うこと）。exec ターンは env を上書きしない（`build` の既定 allow-all に委ねる。`--auto` は事実上 no-op だが将来の既定変更への保険として付与を継続）
- **NDJSON（1行1イベント）**: トップレベル `type` はアンダースコア表記（`step_start`/`text`/`tool_use`/`step_finish`/`error`）、`part.type` はハイフン表記（`step-start` 等）で**表記が違う**。真のストリーミング（到着時刻をずらして実機確認済み。一括ダンプではない）
- **セッション ID**: 全イベント行の `sessionID` に載る（codex の `thread.started` 待ちより簡単）。外部からの新規 ID 指定は不可（`--session` は既存 ID の継続専用）。`.devrelay/opencode-session-id` に保存、`x` でクリア
- **usage/cost は加算が必要**: 1ターンで `step_finish` が複数回出ることを実機確認済み（ツール呼び出しを挟むターンでは「ツール実行ステップ」と「最終テキストステップ」で各々出る）。上書きだと過小評価になる。`tokens.reasoning` は `output` とは別フィールドだが課金上は output と合算される（`cost = input×単価in + (output+reasoning)×単価out + cache.read×単価cacheR + cache.write×単価cacheW` が実測コストと完全一致することを検算済み）
- **コストは計算不要**: `step_finish.part.cost` が USD 実額（単価テーブルとの一致を検算済み）。`modelUsage[model].costUSD` にそのまま乗せれば `resolveMessageCost()`（`model-pricing.ts`）が無改造で解決する（Devin のような単価推定テーブルは不要。Claude 方式に近い）
- **`tool_use` の `part` キー**（実機確認済み）: `part.tool`（文字列）/`part.callID`/`part.state.status`/`part.state.input`/`part.state.output`/`part.state.metadata`/`part.time.{start,end}`
- **`error` の構造**（実機確認済み）: `error.name`/`error.data.message`/`error.data.ref`
- **`--format json` でも非 JSON 行が来うる**: セッション未検出（`--session` に無効な ID）は ANSI 色付きのプレーンテキストが stderr に出て exit 1（`Error: Session not found`）。NDJSON パーサは JSON.parse 失敗時に行全体をエラーテキストとして扱うフォールバックが必須
- resume 空振り対策: resume したセッションが見つからない（stderr に `Session not found`）→ セッション ID を破棄し `resumeFailed` を立てて汎用リトライ（新規セッション）に委譲（codex と同一設計）
- 30秒ハートビート（`⏳ opencode 実行中...`）: 実機レイテンシ実測で単発ターンあたり約4.4〜5.1秒かかるため（サーバー側 5 分無出力タイムアウトの誤爆防止）
- PATH: コマンドのディレクトリを自動追加（dirname が `.` のときは追加しない、#344 と同じ PATH 汚染ガード）。Windows は npm グローバルインストールの `opencode.cmd` シム実行のため `shell: true` が必須（codex と同じ使い分け）
- `OPENCODE_DISABLE_AUTOUPDATE=1` を必ず付与する（`opencode upgrade --2` が存在し、常駐機で勝手に走ると破壊的）
- モデル: `-m <provider/model>` 形式（`opencode-go/glm-5.3-flash` 等）。opencode 自身のゲートウェイ（`opencode`＝無料枠、`opencode-go`＝有料枠の2プロバイダーのみ、Anthropic/OpenAI 直キーではない）。カタログに載せる前に実機疎通確認必須（過去複数回「実機で試さずカタログに書いて事故った」規約のため、他ツールと同じ）。カタログは28件（2026-12-07 に Go の14件を追加。無料枠 `opencode/*` も疎通確認済み・問題なく使える）。学習データ利用の許可が必要なモデル（muse-spark-1.2/1.3-contributor・beam-contributor・iceman-contributor-free）もコンソール設定で弾かれるため未登録
  - **リージョン制限（2026-12-03 判明、2026-12-07 解消）**: `opencode-go/deepseek-v4.1-flash`・`opencode-go/deepseek-v4-pro`・`opencode-go/longcat-2.5` は EU/US 外ホストで、opencode.ai コンソールの「Global regions」が OFF だと `APIError`（statusCode 400）になる。モデル不在や認証エラーではない。ユーザーが ON にして疎通確認できたためカタログに追加済み（OFF の利用者は失敗するので description に「EU/US外ホスト」と明記）
- **エラーイベントの扱い（2026-12-08）**: `type:"error"` は返事が届いたターンでも出うる。1件あることを失敗とみなさず、本文の有無で分ける（`decideOpencodeErrorOutcome()`: 本文あり=正常終了＋警告1行、なし=起動失敗）。理由が取れないときは決まり文句にせずエラー内容を表示し、生の行を Agent ログに残す
- **`ENFORCED_READONLY_AI_TOOLS`（`ask-guard.ts`）に claude/codex と同列で追加**: `OPENCODE_PERMISSION` は claude の plan-gate-hook（SDK PreToolUse フック）とは異なるカテゴリ（codex の `sandbox_mode="read-only"` と同じ「CLI/プロセス外機構」）のため、capability 申告によるゲートは不要（opencode は本サイクルで新設されたツールのため、この強制を実装していない Agent が `session.aiTool === 'opencode'` を持つことは構造的に発生しない）
- Server / WebUI / DB は変更不要（`Session.aiTool` は String 型、`AI_TOOL_NAMES` で動的表示）。純粋関数（argv/env 決定・NDJSON パース・usage 加算・異常系分類）は `packages/shared/src/opencode-args.ts` に集約（`gemini-args.ts` と同じ方針、3 エージェントでのコピペ実装の発散を防ぐ）

### ファイル出力指示（OUTPUT_DIR_INSTRUCTION）

ユーザー向けの成果物ファイルは、原則 `.devrelay-output/` に保存すると自動送信される（`output-collector.ts` の `collectOutputFiles()` がディレクトリを走査）。
- **強制ではなくデフォルト**: プロンプト末尾の指示文は「**特にパス指定がなければ** `.devrelay-output/` に保存」+「**ユーザー明示指定があればそれを優先**」（#231 で「必ず」から弱めた）
- 理由: ユーザーが「ルートフォルダに置いて」「`~/foo` に書いて」のような明示指定をした場合、システム指示で `.devrelay-output/` に強制すると UX が悪い
- 文言: Linux/macOS=日本語、Windows=英語（Agent OS ごとに `agents/{os}/src/services/output-collector.ts` の `OUTPUT_DIR_INSTRUCTION` 定数で管理）

### AI ツール自動検出（detectAndUpdateAiTools）

Agent 起動時に `which`/`where` で全既知 AI ツールを検出し、config.yaml に自動追加する。
- **追加のみ、削除しない**: CLI が一時的に PATH にない環境（Docker、SSH 等）で設定が消えないように
- **既存設定を上書きしない**: ユーザーがカスタムパス（`/usr/local/bin/claude-nightly` 等）を設定していたら維持
- **config.yaml に永続化**: 検出結果を保存し、次回起動時の再検出コストを削減
- 対象ツール: claude, gemini, codex, aider, devin, opencode（`KNOWN_AI_TOOLS` 配列で管理）

### AskUserQuestion 無効化（disableAsk）

`Machine.disableAsk` が true の場合、SDK `disallowedTools: ['AskUserQuestion']` でツール自体をモデルのコンテキストから除去する。
`canUseTool` での deny ではなく SDK レベルで除去するため、Claude は質問しようとすること自体がなくなる（無駄なターンなし）。

skipPermissions と同じパターン: DB カラム + API + WS リアルタイムプッシュ + WebUI トグル + exec フォールバック同期。

### ExitPlanMode のハード封じ（#303）

プランモード（`permissionMode: 'plan'` / `--permission-mode plan`）は編集自体は正常に抑止するが、
`ExitPlanMode` は SDK/CLI が用意する**正規の脱出ハッチ**であり、モデルが自発的に呼べる。
対話版 CLI ではモデルが `ExitPlanMode` を呼ぶと人間に確認を求め、承認して初めて解除される。
DevRelay（SDK 版）はその人間確認を `canUseTool` に置き換えているため、`ExitPlanMode` を他の
非質問ツールと同様に `allow` してしまうと、**ユーザーの `exec` を待たずにプランモードが自己解除**される
（mimamori-server 2026-08-15 の事故: モデルが `ExitPlanMode` を呼び自動承認 → 以後の Edit/Write/Bash
も同じ寛容な `canUseTool` で自動承認 → 無人で実装・本番 DB 操作・pm2 restart まで完走した）。

対策は `disableAsk` と同じ `disallowedTools` 方式（`canUseTool` の deny より根本的、ツール自体を
モデルの手札から除去）。plan モード中は `disallowedTools` に `ExitPlanMode` を必ず含める:

- **linux/macos**（SDK `query()` 版）: `disableAsk`/`usePlanMode` を合流させて `disallowedTools` を構築。
  念のため plan モード `canUseTool` の先頭（skipPermissions 分岐より前）にも `ExitPlanMode` の
  早期 deny を残し二重防御にしている
- **windows**（Electron GUI・CLI subprocess版。`canUseTool`/`disallowedTools` の SDK フックを持たない
  別実装）: `--permission-mode plan` 指定時に CLI フラグ `--disallowedTools ExitPlanMode` を追加
- 解除経路は従来どおりユーザーの `e`/`exec`（`usePlanMode=false` への遷移）のみに一本化。
  プロンプトレベルの警告（`PLAN_MODE_INSTRUCTION` 等）はソフトガードとして併用（三重防御）

**注意**: `skipPermissions`（自動承認 ON）は plan モードでも `ExitPlanMode` を含む全ツールを
即 allow する分岐を持つため、`disallowedTools` によるツール除去がこの分岐より優先されることを確認済み
（`disallowedTools` はモデルのツール一覧自体から除去するため、`skipPermissions` の値に関係なく効く）。

### loadOlderMessages の連鎖発火防止

`loadHistory` 完了後、React の DOM 更新で `scrollTop=0` → `handleScroll` → `loadOlderMessages` が連鎖発火する問題がある。
`initialLoadCompleteRef` フラグで初回 loadHistory + auto-scroll 完了（2秒後）まで `loadOlderMessages` をブロックすること。

### SW skipWaiting ハンドラ

`sw.ts` に `SKIP_WAITING` メッセージハンドラを必ず含めること。
これがないと `vite-plugin-pwa` の `registerType: 'autoUpdate'` が機能せず、新しいビルドが全タブを閉じるまで反映されない。

### WebUI `//connect` 応答と clearProgressOnTab

`//connect` の応答（`web:response`）は AI の完了ではないため、`clearProgressOnTab` で `completed = true` にしてはならない。
`suppressConnectRef.current` が `true` の場合は早期 return すること。

再起動案内の条件：
- `.ts` ファイルを変更した → `pnpm build` を実行 → 成功 → 案内を出す
- `.md` ファイルのみ変更 → ビルド不要 → 案内も不要

案内例（ビルド実行時のみ）。**必ず `cd <リポジトリの絶対パス> && ` から始める**こと
（2026-12-07: `cd` 無しで `pnpm --filter …` とだけ案内し、ユーザーが別ディレクトリ〈ホーム等〉で
実行して「No projects matched the filters」のまま exit 0 で素通りした事故の再発防止。
`pm2 restart devrelay-server devrelay-agent` という旧案内も、機体によっては Agent を pm2 に
登録しない方針（crontab `@reboot` nohup 起動が正）と矛盾するため使わない）：
```
ビルド完了。以下のコマンドで再起動してください：
cd /opt/devrelay && pnpm restart:server
```

---

## アーキテクチャ概要

### ディレクトリ構造
```
devrelay/
├── apps/
│   ├── server/          # Center Server (Fastify + WebSocket + Prisma)
│   ├── web/             # WebUI (Vite + React)
│   └── landing/         # ランディングページ (devrelay.io)
├── agents/
│   ├── linux/           # CLI Agent (Linux + Windows クロスプラットフォーム)
│   ├── macos/           # CLI Agent (macOS 専用、launchd 管理)
│   └── windows/         # Windows Agent (Electron タスクトレイアプリ)
├── packages/
│   └── shared/          # 共通型定義・ユーティリティ
├── scripts/             # インストーラー (install-agent.sh, install-agent.ps1)
├── rules/               # DevRelay ルール・設計判断
├── doc/                 # 変更履歴・ドキュメント
└── CLAUDE.md            # 軽量ハブ
```

### 主要ファイル

#### Server
| ファイル | 責務 |
|---------|------|
| `apps/server/src/services/agent-manager.ts` | Agent 通信管理・セッション復元 |
| `apps/server/src/services/session-manager.ts` | セッション管理 |
| `apps/server/src/services/command-handler.ts` | コマンド処理の中心 |
| `apps/server/src/services/command-parser.ts` | コマンドパース・NLP統合 |
| `apps/server/src/services/build-summarizer.ts` | AI ビルド要約（マルチプロバイダー） |
| `apps/server/src/services/natural-language-parser.ts` | 自然言語コマンド解析 |
| `apps/server/src/services/user-settings.ts` | ユーザー設定（API キー暗号化保存） |
| `apps/server/src/services/dev-report-generator.ts` | Dev Reports 生成（マルチプロバイダー） |
| `apps/server/src/routes/api.ts` | REST API エンドポイント |
| `apps/server/src/routes/public-api.ts` | パブリック API（トークン検証） |
| `apps/server/src/platforms/discord.ts` | Discord Bot |
| `apps/server/src/platforms/telegram.ts` | Telegram Bot |

#### Agent (Linux/Windows 共通 CLI)
| ファイル | 責務 |
|---------|------|
| `agents/linux/src/services/connection.ts` | WebSocket 接続・メッセージ処理 |
| `agents/linux/src/services/ai-runner.ts` | Claude Code / Gemini CLI 実行 |
| `agents/linux/src/services/output-collector.ts` | 出力ファイル収集・Agreement 定数 |
| `agents/linux/src/services/conversation-store.ts` | 会話履歴の永続化 |
| `agents/linux/src/services/session-store.ts` | セッション ID・コンテキスト使用量 |
| `agents/linux/src/services/management-info.ts` | 管理コマンド生成（環境自動検出） |
| `agents/linux/src/services/config.ts` | 設定管理（OS 別パス分岐） |
| `agents/linux/src/services/approval-logger.ts` | ツール承認 JSONL ログ（ローテーション付き） |

#### Agent (macOS 専用 CLI)
| ファイル | 責務 |
|---------|------|
| `agents/macos/src/services/management-info.ts` | macOS 管理コマンド生成（launchd/PM2/nohup） |
| `agents/macos/src/services/config.ts` | macOS 設定管理（ホームディレクトリのみ） |
| `agents/macos/src/cli/commands/setup.ts` | launchd LaunchAgent 登録 |
| `agents/macos/src/cli/commands/status.ts` | launchctl ベースのステータス確認 |
| `agents/macos/src/cli/commands/uninstall.ts` | launchctl unload + plist 削除 |

#### Shared
| ファイル | 責務 |
|---------|------|
| `packages/shared/src/types.ts` | 共通型定義 |
| `packages/shared/src/constants.ts` | ショートカット定義・allowedTools デフォルト定数 |
| `packages/shared/src/token.ts` | トークンユーティリティ |

---

## shared パッケージ制約

- Node.js 固有 API を使わない（`Buffer` 不可）
- `btoa`/`atob` は `declare` で型宣言して使用
- tsconfig: `"lib": ["ES2022"]`（DOM なし）
- `packages/shared` は **CJS のみのビルド**（`package.json` は `main: ./dist/index.js` のみ、`exports`/`module` フィールドなし）
- **`apps/web`（Vite）から利用する場合は `resolve.alias` で TS ソースを直接参照すること**（#309→#310 で確定）: pnpm workspace のシンボリックリンクは realpath が `node_modules` の**外**（`/opt/devrelay/packages/shared/dist`）になるため、Rollup/Vite の `commonjsOptions.include`（既定 `[/node_modules/]`）に掛からず CJS が変換されずバンドルに混入し、ブラウザで `require is not defined` が発生して画面が真っ白になる（namespace import に変えても `pnpm build` の静的解析エラーが消えるだけで実行時には直らない）。`apps/web/vite.config.ts` に `resolve.alias: { '@devrelay/shared': '<abs>/packages/shared/src/index.ts' }` を設定し、CJS interop 自体を発生させないこと。`packages/shared/src` は相対 import のみで外部依存ゼロなのでこの方式で安全
- **教訓**: shared 等の外部パッケージ import を追加した後は `pnpm build` の green だけで安全と判断せず、`grep -c 'require(' apps/web/dist/assets/index-*.js` が 0 であることを確認すること

---

## machineName フォーマット

- `hostname/username` 形式（スラッシュ区切り）
- 例: `ubuntu-dev/pixblog`, `DESKTOP-Q43QT7L/fwjg2`
- 1 Agent = 1 User モデル（同一マシン上の複数ユーザーを区別）

---

## トークン形式

- 新形式: `drl_<serverUrl_base64url>_<random64hex>`
  - Base64URL: 標準 Base64 の `+` → `-`, `/` → `_`, パディング `=` を除去
- 旧形式: `machine_<random64hex>`（後方互換のためサポート継続）

---

## Agent 追加フロー

1. WebUI「+ Add Agent」→ 名前入力なし → 即座にトークン＋ワンライナー表示
2. サーバーが仮名 `agent-N` を自動生成 → Agent 接続時に `hostname/username` で上書き
3. 名前自動更新条件: 仮名（`agent-*`）または旧形式（hostname のみ → hostname/username）の場合に上書き

---

## Agent 再起動メカニズム（OS 別）

- **Linux**: systemd ユーザーサービス（`Restart=always`）または PM2 が `process.exit(0)` 後に自動再起動
- **macOS**: launchd の `KeepAlive` が `process.exit(0)` 後に自動再起動
- **Windows**: **サービスマネージャが存在しない**ため、`server:agent:restart` ハンドラが自身で `wscript.exe "<binDir>/start-agent.vbs"` を `detached: true, stdio: 'ignore'` で spawn してから `process.exit(0)` する（#230）
  - `start-agent.vbs` は `WshShell.Run` を 1 度実行するだけのワンショット
  - Startup フォルダ / Task Scheduler ONLOGON は OS 再起動・ログオン時のみ発火
  - したがって process exit のたびに自身で再起動を仕掛ける必要がある
  - `handleAgentUpdate()` の Windows 分岐も同じパターン（PowerShell スクリプト末尾で `restartCmd.command` 実行）

## Agent 再起動セッション復元

- `needsSessionRestart` Set（machineId ベース）で Agent 再接続を検知
- `handleAiPrompt()`/`handleExec()` でフラグ確認 → 新セッション作成 + `server:session:start` 再送
- **参加者マイグレーション**: 新セッション作成時、旧セッションの全参加者を新セッションに引き継ぐ（#155 で追加）。送信者のみ引き継ぐと他ブラウザに AI レスポンスが届かない
- `handleProjectConnect()` でフラグクリア（自動再接続時の二重作成防止）
- **レースコンディション注意**: ブラウザが Agent より先に再接続すると `clearAgentRestarted` → `needsSessionRestart.add` の順になり、フラグが残る。参加者マイグレーションでこのケースに対応
- `handleAgentDisconnect()` で stale WebSocket 判定（Race Condition 防止）
- `sendToAgent()` で CLOSED な WebSocket を検出時に自動クリーンアップ（stale 参照の自己修復）
- `handleAgentConnect()` で旧 WebSocket が残っていれば `terminate()` で即座に破棄（`close()` はハンドシェイク待ちで stuck するため不可）

## AI モデル選択（`l` コマンド + Settings 共有）(#251-#253, #309 で codex/gemini/devin にも拡張)

AI SDK/CLI モードで使うモデルを Plan/Exec 別に選択する仕組み。当初は Claude 専用だったが #309 で claude/codex/gemini/devin の 4 ツール共通の仕組みに拡張した。

- **UserSettings キー**: `claude_model_plan` / `claude_model_exec`。プロンプト送信のたびに読み込み → WS payload `model` → Agent SDK `sdkOptions.model`
- **`l` コマンド**: `l`（一覧）、`l sonnet`（両方）、`l plan:haiku` / `l exec:opus`（個別）。端末モードは対象外（Claude CLI 自体がモデル制御）
- **設計判断（Settings と `l` の共有）**: WebUI Settings ページとチャット `l` コマンドは**同じ UserSettings キーを共有**する。専用の優先順位ロジックや新キーは作らず、last-write-wins で「後から変更した方が優先」を実現 → サーバー変更ゼロで両者が整合。Settings 画面には `l` での変更値もそのまま反映される
- **設計判断（フル ID でエイリアス解決をバイパス）**: `AVAILABLE_MODELS` / `CLAUDE_MODEL_OPTIONS` にフルモデル ID（`claude-opus-4-8`, `claude-fable-5`）を持たせる。SDK/CLI のエイリアス（`opus` → `opus-4-6`）解決は CLI バージョンに依存するため、古い CLI では新モデルに解決されない。フル ID は API に直接渡るため CLI・Node.js を更新せず最新モデルが使える（CLI 2.1.197 + Node 20.20.0 で `claude-opus-4-8` / `claude-fable-5` 動作確認済み）。**【訂正・要再確認】この「CLI 更新不要」は普遍的ではなく、#353（`claude-fable-5-1` が同梱 Claude Code ≥2.1.251 を要求）と Opus 5.5 追加サイクル（`claude-opus-5-5` が ≥2.1.280 を要求、実測: 旧 SDK は `API Error: 400 ... version 2.1.280 or newer is required` を返す）で 2 度破れている。フル ID は「エイリアス解決に頼らず API へ直接渡る」という意味でのみ有効で、**同梱 Claude Code がそのモデル ID 自体を知らなければ依然として拒否される**。新モデルをカタログに追加する際は、追加前に必ず実機/実 SDK で `query({options:{model:'<新ID>'}})` を試し、拒否の有無と要求バージョンを確認すること
- **`l` のコマンド判定バグ (#252)**: `isTraditionalCommand()` に `'l'` 判定を追加。未追加だとセッション接続中に `parseCommandWithNLP` が `l` を AI プロンプトとして流してしまう（`'a'` コマンドと同様の 1 文字キー特殊対応が必要）
- **macOS Agent への移植漏れ (#259)**: #251 の `model` 適用は当初 `agents/linux` にしか実装されておらず、`agents/macos` が payload の `model` を無視して CLI デフォルト（`opus-4-6[1m]`）で実行していた（Mac のプロジェクトだけモデル設定が効かない）。サーバーは全 Agent に `model` を送っているため、Agent 側が受け取って `sdkOptions.model` に適用しないと機能しない。**原則（#256 の教訓と同じ）: Agent 機能追加時は `agents/linux` と `agents/macos` の両方に実装すること**。macOS の伝搬経路は本実行 `sendOptions` / exec 転送 / resume 失敗リトライ `retryOptions` の 3 箇所
- **ask/teamexec/MCP 経由の model 欠落 (#306)**: 直接メッセージ・`x`(exec) は `command-handler.ts` が UserSettings から `model` を解決して渡すが、クロスプロジェクト経路（`ask`/`teamexec` → `agent-manager.ts` の `executeCrossProjectQuery`/`executeCrossProjectExec`）と MCP 経由（`mcp/tools.ts` の `submit_instruction`/`approve_implementation`）は呼び出し時に `model` 引数を渡していなかった。Agent 側 `ai-runner.ts` は `model: options.model` を無条件代入するため、`undefined` のまま送られると Claude SDK が UserSettings を無視して自前のデフォルトモデル（1M コンテキストβ対応アカウントでは `opus-4-6[1m]`）を選択していた。**設計判断（呼び出し元4箇所を直さず送信関数1点に既定値解決を集約）**: `sendPromptToAgent`/`execConversation` 自身が `model===undefined` の時だけ `getUserSetting(userId, CLAUDE_MODEL_PLAN/EXEC)` で補完する方式にした。呼び出し元ごとに引数を追加する方式だと将来の新経路（4例目以降）でまた同じ穴が空く（#86→#90, #293→#304 と同型の分散同期漏れ）。切り分けの教訓: モデル不一致は「累積トークン量」ではなく「送信経路（直接 or ask/teamexec/MCP）」で先に疑うべきだった — 累積トークンが少ない（111.7K）クロスプロジェクト実行でも `[1m]` になっていたことが決め手になった
- **codex/gemini/devin への拡張 (#309)**: `AVAILABLE_MODELS`/`CLAUDE_MODEL_OPTIONS` を `packages/shared/src/constants.ts` の `AI_MODEL_CATALOG`（4 ツール × モデル候補）に統合し、server/web の重複定義を削除。UserSettings キーは `<tool>_model_<mode>` 規則（`codex_model_plan` 等）で `modelSettingKey`/`resolveModelForTool` ヘルパに集約。`sendPromptToAgent`/`execConversation` の #306 修正が claude 決め打ちだった潜在バグ（aiTool を見ず常に claude キーを読む）も同時修正。Agent 側フラグは各 CLI の実運用に合わせて分岐: **codex は `-c model="..."`**（`sandbox_mode` と同じ理由で `codex exec resume` に `-m` が無いため新規/resume 両方で `-c` に統一）、**gemini は `-m`**、**devin は `--model`**（fuzzy 名可）。`isUnsafeModelId`/`safeModelArg()` で危険文字（`"`/空白/`;`/`$`/バッククォート/改行）を二重サニタイズ。**Windows Electron GUI agent (`agents/windows`) は claude ですら `model` が配線されておらず**（macos/linux は #251 で対応済みだったが windows だけ漏れていた）、`SendPromptOptions`/`connection.ts` に `model` を新規追加して解消
- **#309 が誘発した本番障害 (#310)**: web が `@devrelay/shared` に初めて依存した際、Vite の CJS 変換が pnpm workspace のシンボリックリンクに対応しておらず `app.devrelay.io` が全画面白画面になった。詳細は「shared パッケージ制約」節を参照
- **Claude Fable 5.1 追加 (#353)**: `AI_MODEL_CATALOG.claude` の先頭に `claude-fable-5-1` を追加（2026-09-01 リリース、$10/$50 per MTok、文脈1M/出力128K、adaptive thinking 常時）。依頼時の「公式ラインナップは Fable 5.1/Opus 5/Sonnet 5/Haiku 4.5 の4モデル」という前提は Anthropic の deprecation table 実測で誤りと判明（`claude-fable-5`/`claude-opus-4-8` もどちらも Active）だったため**削除は0件**（`l` はカタログ外 ID もそのまま指定できる設計のため、実在しないモデルを消す以外の理由で削除する積極的な動機がない）。Fable 5.1 の breaking changes 3点（`tool_choice` 強制エラー・旧モデルの thinking block 非対応・過去ターン編集で thinking block 無効化）はいずれも該当コード0件（DevRelay は `tool_choice`/`thinking`/`budget_tokens` を一切使わず、messages 配列も手編集しない。**09-25 サイクルで raw-completion が任意の `effort` を受け付けるようになったが、`effort` は `thinking`/`budget_tokens` とは別軸の SDK パラメータであり本文言と矛盾しない。詳細は「raw-completion（ゲーム席用の素の completion API）」節参照**）。副次発見として、カタログ**外**で要約/解析用に7箇所ハードコードされていた `'claude-haiku-4-5-20251001'`（`chat-provider.ts`/`build-summarizer.ts`/`conversation-summarizer.ts`/`natural-language-parser.ts`/`dev-report-generator.ts`/`agent-manager.ts`×2）を値そのままで `UTILITY_MODEL_ANTHROPIC` 定数（`packages/shared/src/constants.ts`）に集約——この7箇所は全て `temperature` を渡しており、Opus 4.7 以降は `temperature` で400エラーになるため、退役日が近い（≥2026-10-15、カタログ内最短）からといって安易に新モデルへ差し替えると一斉に壊れる。実際のモデル差し替えは本サイクルのスコープ外（値は無変更）。`command-handler.ts` の `handleModelList()`（`l`）にカタログ外 ID 警告を追加（保存値は書き換えない、表示のみ）。既定モデルはそもそも存在しない（`resolveModelForTool()` は未設定時 `undefined` を返し Agent が CLI 引数自体を省略）ため「既定を変えるか」は不要判断。Agent（3 OS）・DB・WebUI 個別コードは無変更（`SettingsPage.tsx` はカタログ import 経由で自動追従）。料金テーブル・Flutter UI は元々リポジトリに存在せず新設もしていない
- **Claude Opus 5.5 追加**: `AI_MODEL_CATALOG.claude` に `claude-opus-5-5` を `claude-fable-5-1` の直後に追加（2026-09-22 リリース、$4/$20 per MTok、文脈1M/出力128K、adaptive thinking 常時、既定 effort=`medium`）。公式 Models overview では Opus 5.5 が「ほとんどのワークロードの既定候補」に格上げされ、Fable 5/Opus 5/Opus 4.8 が legacy 扱いに移ったが、**削除は0件**（#353 と同じ判断。legacy でも Active＝利用可能なため）。移行ガイドの breaking changes（`tool_choice` 強制エラー・`thinking`/`budget_tokens` 拒否・prefill 廃止）は #353 と同様すべて該当コード0件。**#353 と異なり、今回はカタログ追加だけでは機能しなかった**: 同梱 Claude Code 2.1.278（SDK `0.3.278`）は `claude-opus-5-5` を拒否する（実測: `API Error: 400 Claude Code 2.1.278 does not support this model; version 2.1.280 or newer is required`）ため、`@anthropic-ai/claude-agent-sdk` を `0.3.282`（同梱 CC 2.1.282）へバンプし、`agents/{linux,macos}/tests/sdk-version.test.mjs` の `MIN_CLAUDE_CODE_VERSION` を `2.1.251`→`2.1.280` に引き上げた（サイクル SDK-2 と同じ「ソース変更ゼロで吸収される」設計を確認）。副次修正として、raw-completion のモデル名解決（`findModelUsageKeyMatchingRequest()`／`resolveRawUsedModel()`、server・agents/linux・agents/macos の3箇所）が単純な前方一致だったため `claude-opus-5` 指定時に `claude-opus-5-5` へ誤マッチしうる問題を発見・修正——前方一致を `-YYYYMMDD` 形式の日付サフィックスのみに限定した（実害は表示のみで優先度1の `lastAssistantModel`/`usageData.model` が通常勝つため低頻度だが、Opus 5.5 登場で初めて顕在化する曖昧さのため同サイクルで修正）
- **Claude Sonnet 5.5 / Haiku 5.5 / Fable 5.2 追加（2026-11-26）**: ユーザー依頼を機に公式実測（platform.claude.com）で3モデルとも Active と判明し `AI_MODEL_CATALOG.claude` に追加（`claude-sonnet-5-5`=$2/$10・2026-09-28、`claude-haiku-5-5`=$0.10/$0.50・2026-10-07、`claude-fable-5-2`=$8/$40・2026-11-09。旧モデル削除は0件）。**今回は Opus 5.5 サイクルのような hard 400 ではなく soft warning だった**: 同梱 CC 2.1.282（SDK 0.3.282）に新モデルを指定しても応答は返るが `[claude-code:unrecognized_model]`（コンテキスト窓 200k 前提で auto-compact）という警告が出る。standalone Claude Code 2.1.330 では警告が出ないことを実機確認し、SDK を `0.3.332`（同梱 CC 2.1.332）へバンプ、`MIN_CLAUDE_CODE_VERSION` を `2.1.280`→`2.1.330` に更新。**agents/windows は対象外**（`@anthropic-ai/claude-agent-sdk` を使わず `claude` CLI を直接 spawn するため、Agent 側のバンプは不要。standalone Claude Code 自体の更新で追従する）。Devin も `devin models list --format json` 再実測で3ファミリー追加（24→27件）、`sonnet`/`haiku` エイリアスの解決先移動（Sonnet 5→5.5、Haiku 4.5→5.5。`opus` は不変）を反映したが、同じ実測で判明した `gpt`/`gemini`/`swe` の同種の移動と `codex`/`gpt-5.3-codex` の消滅は Claude 以外のベンダーの専用サイクル（#310 や 2026-10-27 の gemini 調査と同種）に委ね本サイクルでは未対応。詳細 `doc/devlog/2026-11-26_sonnet_5_5_model_refresh.md`
- Agent 側の `connectToServer()` で旧 WS を `removeAllListeners()` + `terminate()` でクリーンアップしてから新 WS を作成
- Agent 側の close ハンドラで `thisWs` 参照をキャプチャし、既に新 WS に置き換えられていたら再接続をスキップ
- `context.userId` は Discord プラットフォーム ID。DB の `Session.userId` には `oldSession.userId` を使う
- **サーバー起動時の ChannelSession 保持**: マシンがオフラインでも `currentMachineId`/`currentSessionId` をクリアしない。サーバー起動時は全マシンが offline のため、クリアすると全セッション情報が消失する。Agent 再接続時に `restoreSessionParticipantsForMachine()` で復元される
- **Agent 更新完了通知**: `pendingUpdateNotify` Map で更新リクエスト元を記録し、Agent 再接続時に `handleAgentConnect()` で完了メッセージを送信
- **Web 参加者の stale 防止**: WS 切断時に `removeWebParticipantFromAllSessions()` で全セッションから即座に除去。再接続時は `//connect` で再登録される。旧実装では Web クライアントは `handleProjectConnect()` で旧セッションから除去されず、stale 参加者が蓄積してメッセージ重複の原因となっていた（#202 で修正）
- **pendingMessages の即座クリア**: WS 切断時に `pendingMessages.delete(chatId)` で即座にクリア。旧実装の 60 秒待機は stale キューのフラッシュによるメッセージ重複を引き起こしていた

---

## raw-completion（ゲーム席用の素の completion API）

`POST /api/agent/raw-completion`（`apps/server/src/routes/raw-completion-api.ts`）。DevRelay の前置き・
Agreement・プランモード指示を一切付与しない専用チャネル。`ai`（`"claude"|"codex"`、省略時 `"claude"`）で
経路を選択する（Phase 2、`raw-completion-ai.ts` の `decideRawAiGate()`）。

- **effort（任意の思考量、09-25 サイクル）**: リクエストの `effort`（`"low"|"medium"|"high"|"xhigh"|"max"`）を
  受け付け、Claude SDK `Options.effort` / Codex `-c model_reasoning_effort="<値>"` へそのまま渡す
  （`raw-completion-ai.ts` の `resolveRawEffort()`/`decideRawEffortGate()`、Agent 側 `raw-completion-mode.ts`
  の `buildRawSdkOverrides()`/`raw-codex-mode.ts` の `buildRawCodexArgs()`）。未指定なら payload にキー
  自体を乗せず、既存呼び出し元の挙動は一切変わらない。未対応の旧 Agent は capability
  `raw-completion-effort` 未申告として 400 で弾く（自動フォールバック禁止、codex ゲートと同じ設計）。
  **`thinking`/`budget_tokens`（#353 の記述参照）は引き続き一切使わない** — `effort` は SDK の別軸の
  パラメータであり、両者は無関係。
  - Codex CLI はローカル検証せず値を API へ素通しする。実機プローブで確定した API 許容値は
    `none`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`（`doc/changelog.md` #311 にあった「`ultra` も
    選べる」という記述は実機で `invalid_enum_value` を確認し誤りと判明）。SDK の 5 値
    （`low`/`medium`/`high`/`xhigh`/`max`）は全て API 許容値の部分集合のため恒等写像で渡せる。
- **打ち切り時の abort（09-25 サイクル）**: Agent 側タイムアウト（`connection.ts` の `handleRawPrompt`）
  発火時、504 相当の結果を送った直後に `cancelAiSession(sessionId)` を呼び、実行中の SDK query を
  実際に abort する（`raw-completion-mode.ts` の `onRawTimeout()`）。従来は 504 を返した後も
  `claude` サブプロセスが走り続け、サブスク枠を消費し続けていた。`activeSdkAborts`（`ai-runner.ts`）
  は raw 経路も含め既に sessionId で登録済みのため、新しい配線は不要だった。Codex 経路
  （`raw-codex-runner.ts`）は元々 SIGTERM→5秒→SIGKILL のエスカレーションを持つため変更していない。

## Phaser テンプレート対戦基盤

- `testflight --phaser` で生成されるテンプレートにターン制対戦インフラが内蔵
- **GameAdapter パターン**: ゲーム固有ロジック（初期状態、手の適用、CPU AI、表示用状態）をアダプタとして抽象化
- **Vite プラグイン方式**: `configureServer` フックで dev サーバーに WS + 管理画面を追加（追加プロセス不要）
- **WS は noServer モード必須**: `WebSocketServer({ server: httpServer })` は Vite HMR と `upgrade` イベントが衝突する。`noServer: true` + 手動 `handleUpgrade` でパス `/ws` のみゲーム WS に振り分け（#203 で修正）
- **管理画面**: `/stats` でダッシュボード HTML、`/api/stats` で JSON API。Vite の `server.middlewares` で追加
- **マッチメイキング**: FIFO キュー、10秒タイムアウト → CPU フォールバック
- **DB**: Prisma で Player（連勝追跡）+ Match モデル、`prisma db push` でデプロイ時に自動適用
- **デプロイフロー**: `testflight-manager.ts` の `deployPhaserTemplate()` に `prisma db push` ステップ追加

---

## Windows CLI Agent の構造

- `agents/linux/` が Linux + Windows 両対応（`process.platform === 'win32'` で分岐）
- パッケージ名: `@devrelay/agent`（`@devrelay/agent-linux` からリネーム）
- Windows config: `%APPDATA%\devrelay\config.yaml`
- Windows 自動起動: Startup フォルダ + VBS ランチャー（CMD+VBS 二段構成）
- Windows Claude ラッパー: `.cmd` バッチファイル（symlink ではなく）
- PowerShell インストーラー: `scripts/install-agent.ps1`

---

## macOS Agent の構造

- `agents/linux/` をフォークして `agents/macos/` に macOS 専用 Agent を配置
- パッケージ名: `@devrelay/agent-macos`（`agents/linux` の `@devrelay/agent` とは別パッケージ）
- プロセス管理: launchd（LaunchAgent plist）。systemd の macOS 相当
- plist パス: `~/Library/LaunchAgents/io.devrelay.agent.plist`
- macOS config: `~/.devrelay/config.yaml`（Linux と同じパス）
- デフォルト projectsDirs: ホームディレクトリのみ（`/opt` は macOS で一般的でないため除外）
- install-agent.sh: `uname -s` で OS 判定、macOS は `base64 -D`、`sed -i ''`、`darwin-arm64` Node.js URL
- install-agent.sh のトークン URL デコード: トークンは `=` パディング除去済みの base64url。BSD `base64 -D` は
  パディング無しの末尾グループを黙って捨てるため、**デコード前に必ず `=` を補完する**（ps1 と同じ）。
  結果は `ws://` / `wss://` 始まりのみ採用。`--server` 明示時はトークンからの抽出を行わない（明示指定優先）
- install-agent.sh / .ps1 共通: noProxy（Server 直結可否）の判定は **トークン事前検証より前** に行う。
  `.sh` は `HTTPS_PROXY` を export するため、判定後に `NO_PROXY`/`no_proxy` も export しないと
  社内 Server 宛の検証が社内プロキシ経由になり到達しない。Server 宛 curl には必ずタイムアウトを付ける
- launchd restart: `launchctl kickstart -k gui/$(id -u)/io.devrelay.agent`
- Apple Silicon Homebrew パス: `/opt/homebrew/bin` を PATH に含む

---

## Machine DisplayName (Hostname Alias)

- DB: `Machine.displayName String?`（nullable）
- 表示ルール: `displayName ?? name` を全箇所で使用
- ホスト名レベルエイリアス: `PUT /api/machines/hostname-alias` で同一ホスト名の全 Agent を一括更新
- 自動計算: `handleAgentConnect()` で兄弟マシンの displayName からエイリアスを継承

---

## マルチプロバイダー AI

- SDK: `@anthropic-ai/sdk`, `@google/generative-ai`（apps/server に追加）
- 型: `AiProvider = 'openai' | 'anthropic' | 'gemini' | 'none'`
- SettingKeys: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `BUILD_SUMMARY_PROVIDER`, `CHAT_AI_PROVIDER`
- モデル: gpt-4o-mini / `UTILITY_MODEL_ANTHROPIC`（`claude-haiku-4-5-20251001`、#353 で `packages/shared/src/constants.ts` に集約。要約/解析用の内部固定モデルで `AI_MODEL_CATALOG`＝ユーザー選択可能なモデルとは別軸） / gemini-2.0-flash
- `build-summarizer.ts`: マルチプロバイダー要約サービス（fire-and-forget パターン）
- **`UTILITY_MODEL_ANTHROPIC` を差し替える際の注意（#353）**: 参照元7箇所（`chat-provider.ts`/`build-summarizer.ts`/`conversation-summarizer.ts`/`natural-language-parser.ts`/`dev-report-generator.ts`/`agent-manager.ts`×2）は全て `temperature` を渡している。`temperature`/`top_p`/`top_k` は Claude Opus 4.7 以降で 400 エラーになるため、Opus/Sonnet 系スナップショットへ差し替える場合は先に `temperature` を外すこと。このスナップショット（`claude-haiku-4-5-20251001`）の retirement は 2026-10-15 以降でカタログ内最短

---

## インストーラーの依存関係

| ツール | Linux/macOS | Windows | 扱い |
|-------|------------|---------|------|
| git | 必須（手動インストール） | 必須（手動） | 不足時は中断 |
| Node.js 20+ | 自動インストール（`~/.devrelay/node`） | 自動インストール（`%APPDATA%\devrelay\node`、#327） | 自動インストール失敗時のみ `$Missing++` |
| pnpm | 自動インストール（npm→sudo） | 自動インストール（npm） | 自動 |
| AI CLI（claude/gemini/codex/aider/devin/opencode） | 任意（いずれか1つ推奨） | 任意 | 警告のみ・続行 |

- **Windows も #327 (2026-08-28) で Node.js 20 未検出時に公式 zip（`node-v20.20.0-win-<x64|arm64>.zip`）を自動インストールするようになった**（Linux/macOS の `install-agent.sh` と同じ設計）。Windows zip は `bin/` を持たず `node.exe` がアーカイブ直下にある点、`npm install -g pnpm` 直後の `$env:Path` 丸ごとリフレッシュがポータブル Node の PATH 先頭付与を消す点の2つが罠（後者は 2026-09-18 のインストーラー修正で「マージ方式」に変更し根治、詳細は下記「pnpm 自動インストールの PATH 罠」参照）

- **AI CLI は任意**（#261 で Claude Code の必須要件を撤廃）。claude / gemini / codex / aider / devin のいずれか 1 つあれば動作し、1 つも無くても Agent はインストール・起動できる（起動時の `detectAndUpdateAiTools()` が後からインストールされた CLI を config に追加する）。Devin 専用マシンのオンボーディングが可能
  - 経緯: Claude Code は #112 で一度必須依存に変更されたが、Agent 本体は claude なしでも動作する（claude の spawn はセッション実行時のみ、他ツールは各自 spawn）ため #261 で任意に戻した
- **config.yaml の default 決定**: インストーラーは検出された AI CLI のみ `aiTools:` に出力し、`default:` を優先順（claude > devin > gemini > codex > aider）で最初に検出したものにする。1 つも無ければ従来どおり `claude`（起動時自動検出とサーバー側 `aiTools.default || 'claude'` fallback に整合）
- Linux/macOS: `~/.local/bin/claude` がある場合は自動 PATH 追加で救済（従来どおり）

---

## AI ツールの解決順序（セッションがどの AI で動くか）

- **新規セッションの AI ツールは `Project.defaultAi`（DB）を初期値とする**。セッション作成時に `targetProject.defaultAi` を payload に載せ、Agent がそれを spawn する（`command-handler.ts` / `agent-manager.ts`）
- `config.aiTools.default` は **payload に aiTool が無いときのフォールバック**（Agent 側 `config.aiTools.default || 'claude'`）でのみ使われる
- **プロジェクト自動検出時の defaultAi**（#262）: `scanProjects` / `autoDiscoverProjects` は新規登録するプロジェクトの `defaultAi` に `config.aiTools.default` を採用する（引数で伝搬）。これにより Devin 専用マシン（claude 未ログイン）でも自動検出プロジェクトが devin で起動する
  - 以前は `defaultAi: 'claude'` ハードコードで、Devin 専用マシンでも全プロジェクトが claude 扱いになり「Not logged in」で失敗していた（#262 で修正）
  - **Agent→Server の projects sync（upsert）は既存プロジェクトの `defaultAi` を上書きしない**（#307 で変更。以前は毎回上書きしていたため `a` で切り替えた選択がプロジェクト同期のたびに config 由来の値へ巻き戻る潜在バグがあった）。`defaultAi` は `create` 時の初期値としてのみ config 由来の値を使い、以後は DB（サーバー側）を正とする
- **`a`（`handleAiSwitch`）は `Session.aiTool` に加えて `Project.defaultAi` にも永続化する**（#307）。これにより ask/teamexec/MCP などセッションを跨ぐ経路でも選択した AI ツールが引き継がれる
- **セッション切断→再接続時の AI ツール継承**（#307）: `handleProjectConnect()` は active セッションが無い場合、同一 user+project+machine の直近セッション（status 問わず）の `aiTool` を継承して新規セッションを作る。無ければ `Project.defaultAi` にフォールバック。Agent の一時切断（スリープ/NW断）でセッションが `ended` になっても `a` で選んだ AI ツールが claude に巻き戻らないようにするための対策（バグ調査: `doc/changelog.md` #307）
- **`execConversation()`（exec 実行）は DB の `Session.aiTool` を `server:conversation:exec` payload に含めて Agent に伝搬する**（#307）。Agent 側 `handleConversationExec()` はこれを `resolveEffectiveAiTool()`（#289 の未インストール時フォールバックを内包）経由で解決する。以前は Agent 再起動で `sessionInfoMap` が消えていると無条件 `'claude'` にフォールバックする潜在バグがあった（#306 の model 渡し漏れと同型）
- **未ログインガイダンス**（#262）: claude 出力に「Not logged in · Please run /login」を検出したら、生エラーではなく「ログインするか `a` で別 AI に切替」を案内する（3 Agent の ai-runner.ts）
- **Devin plan モードの resume フォールバック**（#263）: devin は plan モードで前回セッション ID を `-r` で resume するが、`-r` + `-p`/`--agent-config` の組み合わせで CLI が**エラーも出力も出さず exit 0 で空振り**することがある。close ハンドラで「resume 使用 + 出力ゼロ」を exit code 不問で検出 → `clearDevinSessionId` で ID 破棄 → `resumeFailed` を立てて汎用リトライへ委譲 → `-r` なしの新規セッションで再実行する（3 Agent の ai-runner.ts）。会話文脈はプロンプトの History context で毎回渡すため resume が切れても継続性は保たれる。exec モードは元々 resume しない（resume したセッションは元の権限モードを保持するため）
  - **汎用リトライの `retryOptions` は `sendOptions` のターン単位指定（`model`/`isWCommand`/`disableAsk`/`language`/スコープ等）を必ず引き継ぐこと**（2026-10-13）: `agents/linux/src/services/connection.ts` の `retryOptions` だけ `model` が欠落しており、resume 空振り → リトライで `--model` 無しの Devin 既定モデル（`swe-2-high`）に落ち、組織 AI デフォルトが無視されて `devin.modelNotSpecified` 通知が出ていた（exec 直後のプランターンで実発生）。Windows の CLI 版 Agent も `scripts/install-agent.ps1` 経由で `agents/linux` を実行するため、Linux 版の漏れは Windows 機にも波及する点に注意。`sendOptions` にフィールドを足したら `retryOptions` も同時に更新する

---

## インストーラーのトラブルシューティング知見

- **Linux nohup**: `< /dev/null` 必須（`curl|bash` で stdin が消費される）
- **Linux pgrep**: `\.devrelay.*index\.js` パターン（node パスに devrelay が含まれるケースに対応）
- **Linux node パス**: `$(which node)` で絶対パス取得
- **Windows プロセス検出**: `Get-CimInstance Win32_Process` を使う（`Get-Process` は VBS 経由起動で CommandLine が空）
- **Windows アンインストール**: `Stop-Process` 後に `Start-Sleep -Seconds 2` が必要
- **set -e + pgrep/grep**: `|| true` を必ず付ける
- **再インストール時の config.yaml**: token・serverUrl・machineName の3つ全てを更新
- **プロキシ設定順序**: プロキシプロンプトは依存ツールチェック（Step 1）より前に配置（Node.js DL / pnpm 自動インストールで必要）
- **npm/pnpm の proxy config 自動投入**（#229）: `HTTP_PROXY`/`HTTPS_PROXY` 環境変数だけでは `pnpm install` がプロキシを拾わない環境向けに、プロキシ指定時のみ `npm config set proxy/https-proxy`（Node.js セットアップ完了後・pnpm 自動インストール前）と `pnpm config set proxy/https-proxy`（pnpm 検出/インストール完了直後）を実行する。`~/.npmrc` / `~/.config/pnpm/rc` に永続化されるが意図的（次回ビルドでも有効）。削除手順を完了サマリーに明示
- **pnpm 自動インストール**: `npm install -g pnpm` → 権限不足なら `sudo npm install -g pnpm` にフォールバック
- **systemd サービス PATH**: `.bashrc` を読み込まないため `~/.local/bin`（claude CLI）、`~/.devrelay/bin`（devrelay-claude）、Node.js ディレクトリを `Environment=PATH=...` で明示指定
- **systemd プロキシ**: プロキシ環境では `HTTP_PROXY`/`HTTPS_PROXY`/`http_proxy`/`https_proxy` を `Environment=` で設定（大文字・小文字両方必要）
- **macOS LaunchAgent**: plist の `EnvironmentVariables` で PATH に `~/.local/bin` を含め、プロキシも設定
- **crontab 環境変数**: `@reboot PATH=... HTTP_PROXY=... cd ... && node ...` 形式でインライン指定
- **`irm | iex` 配布時の `exit` 罠（#327, 2026-08-28）**: Windows インストーラーは `irm https://.../install-agent.ps1 | iex` のワンライナーで配布される。`Invoke-Expression` はスクリプト文字列を**呼び出し元のスコープ**で実行するため、スクリプト内のトップレベル `exit` は「スクリプト終了」ではなく「呼び出し元の PowerShell ホストそのものの終了（ウィンドウが閉じる）」になる。エラーメッセージを表示した直後に `exit 1` すると、ユーザーが文言を読む前にウィンドウが消える。対策は `exit` の代わりに `return` を使うこと（`iex` 経由でも `.ps1` 直接実行でも安全にスクリプトブロックだけを抜けられる。`try`/`catch` 内でも同様に動作）。あわせて `$ErrorActionPreference = "Stop"` のような対話セッション設定を変更する場合は、実行前に元の値を退避し、全終了経路（各 `return` 直前・正常終了時）で明示的に復元すること（`iex` 実行時はスクリプトのグローバル変更が呼び出し元セッションに残留してしまうため）
- **PowerShell のネイティブコマンドは非ゼロ終了しても例外を投げない（#328, 2026-08-28）**: pnpm/git/npm 等のネイティブコマンド（cmdlet ではない外部 exe）は非ゼロ終了コードを返しても PowerShell の例外機構に乗らない。`$ErrorActionPreference = "Stop"` を設定していても `try`/`catch` では絶対に捕まらない——確認できるのは `$LASTEXITCODE` のみ。これを確認せずに「コマンドを実行した後に処理を続ける」コードは、失敗を握りつぶして成功したかのように先へ進む（実例: `install-agent.ps1` の旧 Step 3 が `pnpm install`/`tsc build` の失敗を検知できず、`agents/linux/dist/index.js` が存在しないまま「インストール完了！」を表示し壊れた Agent を自動起動に登録していた）。**対策は2段構え**: ①ネイティブコマンド実行直後に `$LASTEXITCODE` を確認する（cmdlet を挟んでも `ForEach-Object` 等は上書きしないため、パイプライン処理後でも取得可能。ただしコマンド自体が見つからない場合は `$LASTEXITCODE` が更新されず前回値が残るため、実行前に `$global:LASTEXITCODE = 0` へリセットしておく）。②終了コードだけでなく**期待される成果物ファイルの `Test-Path` も確認する**（`tsc` 等が exit 0 を返しつつ出力を生成しないケースへの保険、二段ゲート）。副次の罠: `$ErrorActionPreference="Stop"` のままネイティブコマンドの stderr をリダイレクト（`2>$null`/`2>&1`）すると、PowerShell 5.1 / 7.0-7.1 では stderr 1 行ごとに `NativeCommandError` が**終了エラー**として送出される（pnpm 等の進捗表示が stderr のため、成功時でも catch に落ちる）。安全に `2>&1` でログを取りたい場合は、実行中だけ `$ErrorActionPreference = "Continue"` に切替え `finally` で復元すること（`install-agent.ps1` の `Invoke-LoggedCommand` ヘルパーが実装例）
- **pnpm 自動インストールの PATH 罠（2026-09-18）**: 上記「副次の罠」（`2>$null` + EAP=Stop）は `Invoke-LoggedCommand` として文書化されていたが、`install-agent.ps1` の pnpm 自動インストール直後の検証コードは長らくこの対策を適用していなかった。実際に `npm install -g pnpm` が成功した直後に `Get-Command pnpm` が失敗し「X pnpm が必要です」で中断する障害が発生（真因は2つ重なっていた）。①stderr リダイレクトが上記「副次の罠」そのもので、PATH 再解決ごと空の `catch {}` に落ちていた。②仮に①を通っても、`$env:Path = (Machine PATH) + ";" + (User PATH)` という**丸ごと置き換え**方式では、プロセス限定の PATH エントリ（fnm/nvm/volta の shim、親シェルが注入した npm prefix）が消え、かつ `npm prefix -g`（社内 `.npmrc` で既定 `%APPDATA%\npm` 以外に変更されうる真の場所）を一度も問い合わせていなかったため、既定パス以外に pnpm が入る環境では原理的に解決不能だった。**対策**: PATH の更新は常に「置換」ではなく「マージ」（`$Prepend > 既存プロセス PATH > Machine PATH > User PATH` の順で重複排除、比較キーのみ大小無視・末尾 `\` 除去、格納値は原文のまま）にすること。依存コマンドの実インストール先は `Get-Command` に頼る前に `npm prefix -g`（や同等の権威的な問い合わせ）で確認し、そのディレクトリで `.cmd`/`.exe` を `Test-Path` 実ファイル確認してから PATH 先頭に足す（`.ps1` は選ばない、探索順は `agents/linux/src/services/update-script.ts` の `buildExecutableResolver()` と統一）。この「PATH はマージ」「依存コマンドの実体は権威的な問い合わせ＋実ファイル確認で特定」の2原則は、Windows インストーラーで依存ツールの自動インストール直後に検証コードを書く場合すべてに適用すべき汎用パターン

---

## 設定ファイル

### Agent 設定
- Linux: `~/.devrelay/config.yaml`
- macOS: `~/.devrelay/config.yaml`
- Windows: `%APPDATA%\devrelay\config.yaml`

```yaml
machineName: ubuntu-dev/user
machineId: ""
serverUrl: wss://devrelay.io/ws/agent
token: drl_xxxxx_xxxxx
projectsDirs:
  - /home/user
  - /opt
aiTools:
  default: claude
  claude:
    command: claude
logLevel: debug
proxy:  # オプション
  url: http://proxy.example.com:8080
```

---

## 起動方法

### 開発時
```bash
cd apps/server && pnpm start      # Server
cd agents/linux && pnpm start     # Agent
cd agents/windows && pnpm build && npx electron .  # Windows Electron Agent
```

### 本番（PM2）
```bash
pm2 start /opt/devrelay/apps/server/dist/index.js --name devrelay-server
pm2 start /opt/devrelay/agents/linux/dist/index.js --name devrelay-agent
pm2 save && pm2 startup
```

---

## インフラ

- ドメイン: `devrelay.io` (server), `app.devrelay.io` (WebUI)
- リバースプロキシ: Caddy
- DB: PostgreSQL
- プロセスマネージャー: PM2
- Git: `murata1215` / `fwjg2507@gmail.com`

---

## 社内オンプレ（Windows Server）構成（2026-09-29〜）

DevRelay ハブは `devrelay.io`（VPS/Ubuntu、個人利用として存続）とは**別インスタンス・別 DB**として、
社内 Windows Server 上にネイティブ稼働する構成も存在する。データ移行は行わず完全併存。

- **testflight / DevRelay Sites は使わない**。`DEVRELAY_TESTFLIGHT=0` / `DEVRELAY_SITES_HEALTH=0` /
  `DEVRELAY_SITES_ACCESS_LOG=0` を明示設定する（3 つとも既定 ON のため未設定だと有効化される）。
  この2機能を除けば `apps/server/src` の Linux 依存はほぼゼロ（`sudo`/`systemctl`/`ss`/`ps`/`/proc`/inode
  依存は全部 testflight/sites 側にしかない）
- **Discord / Telegram は使わない**（トークン未設定で自動無効化。コード変更不要）
- **社内プロキシ経由でのみ外部 HTTPS に出られる**前提。`HTTPS_PROXY` 等を設定すると
  `services/proxy-dispatcher.ts` が undici の globalDispatcher に ProxyAgent を登録する
  （未設定時は何もしない＝ VPS 環境は無変更）。許可先は Anthropic / OpenAI / Google / Devin の
  全エンドポイント（Claude Code・Gemini CLI・Devin いずれも外部 API 必須のため）
- **Google ログインは使えない**（Google 側が公開 TLD の HTTPS リダイレクト URI を要求するため）。
  ローカル email+password 認証（`/api/auth/register` / `/api/auth/login`）を使う
- **Claude.ai の MCP コネクタは使えない**（Anthropic クラウドからの inbound が必要なため）。
  社内から PAT で `/mcp` を叩く用途のみ可
- **サービス再起動コマンドは `DEVRELAY_SERVICE_RESTART_CMD` / `DEVRELAY_SERVICE_STATUS_CMD` で上書き**
  （既定は pm2 のまま。Windows は NSSM 等のコマンドに置き換える）
- **PostgreSQL + pgvector は既存インスタンスに相乗り**。`CREATE EXTENSION vector` は DB 単位かつ
  superuser 権限が必要（DB サーバー全体に入っていても新規 DB では改めて必要）。
  `apps/server/prisma/bootstrap.sql` + `pnpm db:bootstrap:new-db-only`（サイクルM1 で
  `db:bootstrap` から改名。新規 DB 構築専用）で pgvector 拡張と embedding カラム・索引を
  冪等に作成する（`prisma/migrations/` には含まれていない手作業オブジェクトのため）。
  既存 DB への DB 変更は `apps/server/db/changes/`（`doc/db-changes.md`）を参照
- WebUI の静的配信は Fastify 側に実装が無い（`@fastify/static` 未使用）ため、
  Windows でもリバースプロキシ（Caddy for Windows 等）による配信が必須
- 詳細手順は `doc/onprem-windows-setup-guide.md` を参照

---

## Agreement v6 アーキテクチャ

- Agreement ルール本体は `rules/devrelay.md` に配置（CLAUDE.md には軽量マーカーのみ）
- `getAgreementStatusType()` は `rules/devrelay.md` → CLAUDE.md の順でチェック（後方互換）
- v5 以前のプロジェクトに v6 Agent が接続 → `'outdated'` 表示 → `ag` コマンドで v6 に更新可能
- `AGREEMENT_APPLY_PROMPT` はマルチファイル作成: `rules/devrelay.md` + `doc/changelog.md`（ヘッダー） + `rules/project.md`（ヘッダー）+ `doc/issues.md`（Issue 管理）+ CLAUDE.md マーカー更新
- `w` コマンドは `doc/changelog.md` → `rules/project.md` → CLAUDE.md（最小限のみ）→ `doc/issues.md`（Issue ステータス更新）の順で更新

### テンプレート配信方式

- Agreement テンプレートは **Server 側** (`apps/server/src/services/agreement-template.ts`) で管理
- `ag` コマンド実行時、Server が `buildAgreementApplyPrompt()` でプロンプトを生成 → `payload.agreementPrompt` として Agent に配信
- Agent は `payload.agreementPrompt` があればそれを使用、なければローカルの `AGREEMENT_APPLY_PROMPT` にフォールバック
- テンプレート更新は **Server の再起動のみ**で全 Agent に即反映（Agent の再インストール不要）
- Agent 側の `output-collector.ts` のテンプレートはフォールバック用に残す
- WebUI Settings ページからカスタムテンプレートの編集が可能（UserSettings に保存）

### Machine ソフトデリート

- Machine 削除は **論理削除**（`deletedAt` カラム）で行う。物理削除は禁止。
- 削除時に `name` を `${name}__deleted_${timestamp}` にリネーム → `@@unique([userId, name])` 制約を回避
- 削除時に `token` も `deleted_${timestamp}_${token}` にリネーム → 再利用防止
- 関連データ（Session/Message/BuildLog/Project）は一切削除しない → 過去の会話履歴を保持
- 全 Machine クエリに `deletedAt: null` フィルタが必要（約20箇所）
- `findUnique` は `deletedAt` 条件を追加できないため `findFirst` に変更する（Prisma の制約）
- Conversations ページでは relation 経由で削除済み Machine の名前が引き続き表示される

### メッセージファイル BLOB 保存

- `MessageFile` モデル: PostgreSQL `bytea` 型でファイル本体を保存
- `direction`: `'input'`（ユーザー添付）/ `'output'`（AI 出力）
- Server がファイル中継時に MessageFile レコードを同時作成
- `GET /api/files/:id` でバイナリ配信（認証 + Session オーナーチェック）

### ドキュメントディレクトリ構成

```
rules/devrelay.md   ← Agreement ルール（全プロジェクト共通）
rules/project.md    ← 設計判断・注意事項（プロジェクト固有）
doc/changelog.md    ← 実装履歴
doc/                ← その他ドキュメント
CLAUDE.md           ← 軽量ハブ（2,000 トークン以内）
```

---

## WebUI サーバー概念（タブグルーピング）

- 「サーバー」= ユーザー定義のプロジェクトグループ（「開発系」「本番系」等）
- データ構造: `ChatServer { id, name, projectIds }` を `UserSettings` の `chat_servers` キーに JSON 保存
- 左サイドバーが `[Agents] [Servers]` 切り替え（排他表示、上に行を増やさない設計）
- Agents モードでプロジェクト追加時、アクティブサーバーがあれば `projectIds` に自動登録
- タブバーは `activeServerId` で `visibleTabs` にフィルタ（null = 「すべて」表示）
- タブ → サーバーへのドラッグ&ドロップ: `dataTransfer.setData('text/x-devrelay-project', projectId)` で実装
- サーバー内プロジェクト名は `tabCustomNames` → `projectNameMap` → `pid` の順でフォールバック

### プロジェクト自動登録は `activeServerId` を state 直参照ではなく ref で読むこと（#369）

`handleSelectProject` のような `useCallback` から `activeServerId`（`useState`）を条件分岐（`if (activeServerId)`）に
使う場合、**依存配列に含めていないと初期値 `null` を永久にキャプチャする stale closure になり、条件が事実上常に
false 評価される**（サーバーを何個作っても自動登録が一切発火しない、という形でしか症状が現れず気づきにくい）。
依存配列に足す解決は避けること — `persistServers` 等このファイル後方で `const` 宣言される関数を将来的に
使いたくなった際に TDZ で実行時クラッシュする罠がある。既存の `tabsRef`/`activeTabIdRef` と同じ「描画時に
`ref.current = state` を代入する」パターンを踏襲し、`activeServerIdRef`/`serversRef` として読むこと。

自動登録処理そのものも、`if (!existingTab)`（新規タブ作成時のみ実行されるブロック）の内側や、早期 `return`
（`activeTabIdRef.current === projectId`）より後に書かないこと。**既にタブが開いている（★表示）プロジェクトの
再クリックや、現在アクティブなタブと同じプロジェクトのクリックでも登録が効くべき**であり、これらのケースは
「新規タブ作成」でも「非早期return」でもないため、登録処理は関数の一番先頭に置く。

`visibleTabs`（サーバー選択中にタブバーを `projectIds` でフィルタする処理）は、`projectIds` が空のサーバーでは
フィルタを無効化すること。空サーバーをフィルタしてしまうと `TabBar` が `tabs.length === 0` で `return null` し、
D&D の唯一のドラッグ元（タブバー自体）が画面から消える。`handleCreateServer` は作成直後に新サーバーを自動選択
する仕様のため、このガードが無いと**サーバーを作成した瞬間に登録手段が全て失われるデッドロックになる**。

### プロジェクト自動登録は Agents タブの行クリックのみに限定すること（`registerToActiveServer` opt-in、#370）

`handleSelectProject` は Agents タブの行クリック・Servers タブの行クリック・TabBar のタブ切り替えの **3 箇所から共有**
される関数である。#369 で自動登録処理を関数の無条件の先頭に置いたことで、「別サーバー配下のプロジェクトを
Servers タブで単にクリックしただけ」でも、現在アクティブなサーバーに登録されてしまう副作用が発生した（#370）。

自動登録は `registerToActiveServer: boolean = false` という **opt-in の第2引数**でガードし、Agents タブの行
（`onSelectProject(project.id, true)`）だけが `true` を渡すこと。Servers タブの行クリックと TabBar のタブ切り替え
（`onSelectTab`）は「開く／切り替える」だけの操作であり、登録は行わない。`onSelectTab` の型は `(projectId: string) => void`
のまま 1 引数でしか呼ばれないため、`onSelectProject` 側に optional な第2引数を追加しても型的に安全（誤って
`true` が渡り込む経路は無い）。ref 経由の最新値参照や登録処理を早期 return より前に置く配置は #369 のまま維持する。

### `visibleTabs` の「アクティブタブは常に表示」例外は撤去し、貼り替えで整合を取ること（#371）

#369 は `visibleTabs` に `|| t.projectId === activeTabId`（アクティブなタブは選択中サーバーに属さなくても
常に表示対象に含める）という例外条項を持たせていたが、これが原因で **`activeServerId` を切り替えても
`activeTabId` が前のサーバーのプロジェクトを指したままだと、そのタブがタブバーに残り続ける**リグレッション
になっていた（例: TISA を選択しても直前にアクティブだった別サーバー配下のタブが表示され続ける）。

この例外条項は撤去した。`activeServerId` と `activeTabId` の整合は「フィルタ側で例外を作る」のではなく、
以下の **3 経路で `activeTabId` を貼り替える**ことで担保する。

1. `handleSelectServer`: 選択したサーバーに現在の `activeTabId` が属していなければ、そのサーバーに属する
   最初の「開いているタブ」へ貼り替える（開いているタブが無ければ何もしない — サーバー選択だけで新規に
   タブを開くと `saveTabOrder` 等の永続状態が書き変わってしまうため）。
2. `handleSelectProject`: 選択したプロジェクトが現在の `activeServerId`（非空）に属さない場合、そのプロジェクト
   を含むサーバーへ `activeServerId` 側を追従させる（無ければ「すべて」に落とす）。ただし `registerToActiveServer`
   による自動登録（#369/#370）が同一呼び出し内で発火した場合、`serversRef.current` は同一レンダー内では
   更新前の値のままなので、この追従判定はスキップすること（今まさに追加したプロジェクトを「属していない」と
   誤判定してしまうため）。
3. マウント時復元: 復元した `activeServerId`（非空・`projectIds` を持つ）に属する最初の開いているタブを
   初期アクティブタブに選ぶ。属するタブが無い/サーバーが空/「すべて」の場合は従来どおり先頭タブにフォールバック。

空サーバー（`projectIds.length === 0`）を `visibleTabs` のフィルタから除外する #369 の例外（D&D の唯一の
ドラッグ元を失わないための救済）は撤去せず維持すること。

---

## Agent プロキシ環境変数注入

- Agent の `config.yaml` に `proxy.url` がある場合、Claude Code / Gemini CLI 起動時の `spawn` env に `HTTP_PROXY` / `HTTPS_PROXY` / `http_proxy` / `https_proxy` を自動注入
- Agent 自身の WebSocket 接続は `connection.ts` で `HttpsProxyAgent` / `SocksProxyAgent` を使用（既存）
- AI プロセスは `process.env` を継承するが、Windows の VBS→CMD→node 起動経路では OS 環境変数がないケースがある
- Linux/macOS Agent (`agents/linux`, `agents/macos`) の両方で対応

---

## Server → Agent 設定配信（pending リトライ）

WebUI から Agent の設定（`projectsDirs` 等）を変更した場合、Server は `server:config:update` を WebSocket 経由で Agent に送信する。
ただし WebSocket が半開き状態（TCP は生きているが実際にはメッセージが届かない）になることがあり、
単発の `ws.send()` だけでは配信が保証されない。

### 解決策: ping リトライ機構

1. `pushConfigUpdate()` で `pendingConfigUpdates` Map に登録（`{ config, retries }` 構造）
2. Agent の `agent:ping` 受信時に、ping ハンドラの `ws`（確実に生きている）を使ってリトライ送信
3. Agent は処理完了後に `agent:config:ack` を送信 → Server が pending を削除
4. 旧バージョン Agent は ack を返さないため、最大5回でリトライ打ち切り
5. Agent 再接続時は `server:connect:ack` で DB 最新値が届くため、pending は不要（即クリア）

**重要**: `sendToAgent(machineId, ...)` は `connectedAgents` Map 経由で WebSocket を取得するが、
ping ハンドラでは `ws.on('message')` のコールバックから直接取得した `ws` を使用する。
後者は Agent からメッセージを受信した実績がある WebSocket なので、送信も成功する可能性が高い。

---

## プランモード allowedTools

プランモード（`--permission-mode plan`）はデフォルトで全ての Bash コマンドをブロックする。
しかしログ確認やシステム状態の調査は読み取り専用であり、プラン立案に必要な情報収集のために許可すべき。

### 仕組み

- Claude Code の `--allowedTools` フラグでコマンドパターンを許可
- `--permission-mode plan` と `--allowedTools` を併用すると、指定パターンのみ許可される
- `Bash(pm2 logs)` は pm2 logs を許可するが pm2 restart はブロック（細粒度制御）

### Server DB 管理（#99）

許可ツールリストは UserSettings テーブルで管理し、WebUI から編集可能。

- **UserSettings キー**: `allowedTools:linux`, `allowedTools:windows`（JSON 文字列配列）
- **デフォルト定数**: `DEFAULT_ALLOWED_TOOLS_LINUX` / `DEFAULT_ALLOWED_TOOLS_WINDOWS`（`packages/shared/src/constants.ts`）
- **優先順位**: UserSettings の値 > コード定数（最終フォールバック）
- **Agent 配信**: `server:connect:ack` + `server:config:update` で Agent に配信
  - `managementInfo.os`（`'linux' | 'darwin' | 'win32'`）で Agent の OS を判定
  - Agent 側は `serverAllowedTools` メモリ変数で保持
  - **macOS 注意**: `pushAllowedToolsToAgents()` は `win32` 以外を全て Linux 扱い（`handleAgentConnect` と同じロジック）。`darwin` を個別に判定してはいけない
- **プランモードでのスキル**: Skill ツールはプランモードでブロックされる。`PLAN_MODE_INSTRUCTION` で Bash 経由の直接実行を指示
- **WebUI**: Settings ページで Linux / Windows を横並びで表示（各 OS ごとに独立した Save / Reset ボタン）
- **ユーザー全体設定**: Machine 単位ではなく、ユーザー単位で統一管理

### --allowedTools フォーマット注意点

```
# 正しい: カンマ区切りで1つの --allowedTools に渡す + 引数許可に * 必須
--allowedTools "Bash(pm2 logs *),Bash(pm2 status *),Bash(git log *)"

# 間違い: ツールごとに --allowedTools を繰り返す
--allowedTools "Bash(pm2 logs *)" --allowedTools "Bash(pm2 status *)"

# 間違い: * なし → 完全一致のみ（引数付きコマンドがブロックされる）
--allowedTools "Bash(pm2 logs)"
# → `pm2 logs` は許可されるが `pm2 logs devrelay-agent --lines 10` はブロック
```

**ワイルドカード `*` の意味:**
- `Bash(pm2 logs)` → 完全一致のみ（`pm2 logs` だけ許可）
- `Bash(pm2 logs *)` → プレフィックスマッチ（`pm2 logs` + 任意の引数を許可）
- Claude Code はコマンドチェーン（`&&`, `||`）を検出してブロックするため、`*` があっても安全

### deploy-agent スクリプト

開発リポ（`/opt/devrelay/`）でビルドした Agent を、PM2 で稼働中のインストール済み Agent（`~/.devrelay/agent/`）にデプロイするスクリプト。

```bash
pnpm deploy-agent
# = pnpm build && cp -r agents/linux/dist/* ~/.devrelay/agent/agents/linux/dist/
```

PM2 は `~/.devrelay/agent/` のコードを実行するため、`/opt/devrelay/` でビルドしただけでは反映されない。
このスクリプトでコピー後、`pm2 restart devrelay-agent` で反映される。

---

## Agent リモート更新（#101）

Discord/Telegram から `u` / `update` コマンドで Agent のバージョン確認・更新を実行できる。

### フロー

1. 1回目 `u`: Server → Agent に `server:agent:version-check` 送信
2. Agent が `git fetch` + コミット比較 → `agent:version:info` で結果を返却
3. 更新がある場合、2回目 `u` で `server:agent:update` を送信
4. Agent が detached 子プロセスで `git pull + pnpm build + restart` を実行

### 設計判断

- **detached 子プロセス**: Agent 自身が再起動対象のため、親プロセスが終了してもスクリプトは継続する
- **開発リポジトリ検出**: `~/.devrelay/agent/` 配下でなければ開発リポとみなし更新拒否（`pnpm deploy-agent` を案内）
- **管理コマンド**: `generateManagementInfo()` で検出した restart コマンドを使用（PM2/systemd/nohup 自動判定）
- **Promise パターン**: `checkAgentVersion()` は 30 秒タイムアウトの Promise（git fetch に時間がかかる場合あり）
- **エラー通知**: `pendingUpdateNotify` Map でリクエスト元のチャットに通知（`sendMessage()` 使用）
- **2回連続確認**: `x`（clear）コマンドと同パターンの `pendingUpdate` Set

### stale dist デッドロックの教訓（#256）

**症状**: `u` → `u` が git reset・build まで exit=0 で「成功」するのに、Agent の実行コードがいつまでも古いまま更新されない（Mac で約3ヶ月潜伏）。

**根本原因**: 更新スクリプトを組み立てるのは「今動いている dist」。その dist の update ハンドラが誤ったワークスペース（`@devrelay/agent` = linux）をビルドしていると、実際に実行される dist（`agents/macos/dist`）が再ビルドされない。ソース側でハンドラを修正しても、その修正版 dist が実行されないと反映されない **鶏卵デッドロック**が成立する。git reset は成功するのでログ上はすべて正常に見える。

**教訓・原則**:
- **各 OS Agent の update ハンドラは、必ず自分自身のワークスペースをビルドすること**（macOS は `@devrelay/agent-macos`、Windows は `@devrelay/agent`、Linux は `@devrelay/agent`）。ビルド対象を取り違えると自己更新不能に陥る
- **git commit ベースの表示だけでは stale dist を検知できない**。#256 で `u` のバージョン確認に「実行中コード（`process.argv[1]`）の mtime」を追加。ローカルコミット日時より古ければ `⚠️ 実行中コードが古い可能性` を表示して再ビルド漏れを可視化する（`AgentVersionInfoPayload.runningCodeMtime` / `runningCodeStale`、`command-handler.ts` の `formatRunningCodeLines()`）
- **デッドロックの外部からの破壊**: 一度でも正しいビルドコマンドを外部（teamexec / 手動 SSH）で実行すれば新 dist に置き換わり、以降は自己更新が正常化する

**続き（#350）**: 上記までで「stale dist の可視化」（`⚠️ 実行中コードが古い可能性`）はできていたが、**そこから `u` だけで抜け出す手段が無かった**。`hasUpdate===false`（git は最新）かつ `runningCodeStale===true`（実行中 dist は古い＝ビルド失敗のまま）という組み合わせのとき、`handleUpdate()` は警告表示だけで再ビルドを促す経路が無く、チャットからは自力復旧不可能だった（#328/#329 の成果物ゲートが「壊れたビルドで旧 Agent を殺さない」ことには成功していた分、逆に「壊れたまま生き続ける」固定化を招いていた）。新規 `apps/server/src/services/agent-update-decision.ts` の純関数 `decideUpdateAction()` で `'update'|'rebuild'|'upToDate'` の3値判定に分離し、`'rebuild'`（stale dist デッドロック）のときも `'update'` と同じ `pendingUpdate` フローに乗せて2回目の `u` で既存の再ビルド機構を呼べるようにした（新しい WS メッセージ型・新コマンドは追加せず、既存機構の再利用のみ）。**教訓**: 「異常を検知して可視化する」機能を追加した後は、必ず「検知した異常から実際に復旧できる経路があるか」を別途確認すること。可視化だけでは詰み状態を固定化するだけになりうる。

---

## コマンド定義の単一ソース・オブ・トゥルース

コマンドの定義は `packages/shared/src/constants.ts` の `SHORTCUTS` 定数に集約する。

### SHORTCUTS が参照される箇所
- `command-parser.ts` の `parseCommand()`: ショートカット → UserCommand 変換
- `natural-language-parser.ts` の `isTraditionalCommand()`: 入力がコマンドか AI プロンプトかの判定

### 新コマンド追加時の手順
1. `packages/shared/src/constants.ts` の `SHORTCUTS` にキーを追加
2. `apps/server/src/services/command-parser.ts` の `parseShortcut()` に case を追加
3. `apps/server/src/services/command-handler.ts` にハンドラを追加
4. `apps/server/src/services/command-parser.ts` の `getHelpText()` にヘルプ追加

**注意**: `isTraditionalCommand()` は `SHORTCUTS` を直接参照するため、個別の修正は不要。
動的パターン（`log\d+`, `sum\d+d?`, `ai:*`, `a <arg>` 等）のみ正規表現で個別チェックを行う。

---

## Dev Reports（AI 開発レポート生成）

会話履歴から AI を使って開発レポートを自動生成する機能。

### アーキテクチャ

- **DB モデル**: `DevReport`（レポート全体: タイトル・サマリー・日付範囲）+ `DevReportEntry`（各 exec のエントリ: 要約・変更ファイル・影響度）
- **ジェネレーター**: `apps/server/src/services/dev-report-generator.ts`（マルチプロバイダー対応）
- **独立プロバイダー設定**: `DEV_REPORT_PROVIDER` は他機能（ビルド要約・チャット AI）と独立して設定
- **API キー取得**: `getApiKeyForDevReport()` で Dev Report 用プロバイダーの API キーを取得
- **WebUI**: `DevReportsPage.tsx` でプロジェクト・日付選択 → 生成 → 一覧・詳細・ダウンロード

### API エンドポイント

| メソッド | パス | 説明 |
|---------|------|------|
| GET | `/api/dev-reports/projects` | レポート対象プロジェクト一覧 |
| GET | `/api/dev-reports` | レポート一覧 |
| GET | `/api/dev-reports/:id` | レポート詳細 |
| POST | `/api/dev-reports` | レポート生成 |
| GET | `/api/dev-reports/:id/download` | マークダウンダウンロード |
| DELETE | `/api/dev-reports/:id` | レポート削除 |

---

## nohup Agent の restart コマンド

nohup 起動の Agent は、restart コマンド実行時に旧プロセスを kill してから新プロセスを起動する。

### 背景

systemd/PM2 の restart は自動的に旧プロセスを停止するが、nohup には停止の仕組みがない。
`u` コマンドによる Agent 更新時に旧プロセスが残り、同一 machineId で複数インスタンスが
同時稼働して重複メッセージが発生する問題があった。

### 実装

```bash
# restart コマンド（management-info.ts）
NODE_BIN="<nodePath>"; [ ! -x "$NODE_BIN" ] && NODE_BIN=node; pgrep -u $(whoami) -f "\\.devrelay.*index\\.js" | grep -v "^$$\$" | xargs kill 2>/dev/null || true; sleep 1; cd <dir> && nohup "$NODE_BIN" <index.js> < /dev/null >> <logfile> 2>&1 &
```

- `pgrep -u $(whoami)`: 自分のユーザーの Agent プロセスのみ検索（他ユーザーに影響しない）
- `grep -v "^$$\$"`: 自身の PID を除外（`bash -c "..."` で実行時、cmdline にパターンが含まれるため自殺防止）
- `|| true`: プロセスが見つからなくてもエラーにならない
- `; sleep 1;`: kill の完了を待つ（`&&` ではなく `;` で kill 失敗時も続行）
- `NODE_BIN` フォールバック: `process.execPath` が存在しない場合は PATH 上の `node` を使用

### `u` コマンド更新スクリプトでの注意

`handleAgentUpdate()` は `spawn('bash', ['-c', script])` で更新スクリプトを起動する。
nohup の場合、`restartCmd.command`（management-info.ts 由来）をそのまま使うと、
bash プロセスの cmdline に `.devrelay.*index.js` が含まれるため `pgrep` が自身にマッチし自殺する。

**対策**: nohup installType の場合は `restartCmd.command` を使わず、connection.ts 内で
専用のリスタートコマンドを構築する（`grep -v "^$$\$"` + PATH 上の `node`）。

> **注意**: このスクリプトを生成するのは Agent 自身なので、**修正は対象機の Agent が新しい dist で
> 再起動するまで効かない**。ビルドが失敗し続けている機体では旧スクリプトが使われ続け、
> 更新のたびにプロセスが 1 つずつ増える。2026-08-14 に実際に発生した
> （`doc/agent_noresponse_20260814.md`）。

### Windows Agent のパス判定: `homedir()` vs `getConfigDir()`

Windows では `homedir()` (`C:\Users\<user>`) と `getConfigDir()` (`%APPDATA%\devrelay`) が異なる。
`homedir()` ベースのパスは Linux 固定になるため、Windows で以下の問題が発生する：

1. **`isInstalledAgent()`**: `homedir() + '.devrelay/agent'` → Windows で常に devRepo 判定 → `u` 拒否
2. **`logsDir`**: `homedir() + '.devrelay/logs'` → `update.log` が間違った場所に書き込まれる

**対策**: パス構築には常に `getConfigDir()` を使う。

```typescript
// ✅ 正しい（OS 分岐済みの getConfigDir() を使用）
const installedDir = join(getConfigDir(), 'agent');
const logsDir = join(getConfigDir(), 'logs');

// ❌ 誤り（Linux パス固定 → Windows で不一致）
const installedDir = join(homedir(), '.devrelay', 'agent');
const logsDir = join(homedir(), '.devrelay', 'logs');
```

### Windows 更新スクリプトの stop + restart

Windows の restart コマンドは `wscript.exe` で新プロセスを起動するだけで旧プロセスを停止しない。
更新スクリプトでは restart の前に stop コマンド（`Get-CimInstance Win32_Process` で kill）を実行すること。
Linux nohup では `pgrep | grep -v $$ | xargs kill` で旧プロセスを停止してからリスタートしている。

### Windows PowerShell スクリプト実行: VBS ラッパー経由

Node.js の `spawn('powershell', [...], { detached: true })` は Windows で `DETACHED_PROCESS` フラグを使い、
コンソールなしでプロセスを作成する。PowerShell 5.1 はコンソールなしだとサイレントに即終了する。

**対策**: Agent 起動で実績のある `wscript.exe` + VBS パターンで PowerShell を起動する。

```typescript
// ✅ 正しい（VBS ラッパー経由で PowerShell を起動）
const scriptPath = join(logsDir, 'update.ps1');
writeFileSync(scriptPath, scriptLines.join('\n'), 'utf-8');

const vbsContent = [
  'Set objShell = CreateObject("Wscript.Shell")',
  `objShell.Run "powershell -ExecutionPolicy Bypass -NoProfile -File ""${scriptPath}""", 0, False`,
].join('\r\n');
const vbsPath = join(logsDir, 'update.vbs');
writeFileSync(vbsPath, vbsContent, 'utf-8');

spawn('wscript.exe', [vbsPath], { detached: true, stdio: 'ignore' });

// ❌ 誤り（spawn で直接 PowerShell を起動 → DETACHED_PROCESS でサイレント終了）
spawn('powershell', ['-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
  detached: true, stdio: 'ignore',
});
```

注意:
- `-Command` ではなく `-File` を使うこと（二重引用符の競合回避）
- VBS `.Run` の第2引数 `0` = 非表示、第3引数 `False` = 完了を待たない
- `-NoProfile` でプロファイル読み込みによる遅延を回避

### bash 更新スクリプトのシェル演算子優先順位

`bash -c` で `nohup node ... & disown` を実行する際、`&&` と `&` の優先順位に注意。
bash では `&&` が `&` より高い優先順位を持つため:

```bash
# ❌ 誤り: (cd X && nohup node Y) & disown
# → cd && nohup node 全体がサブシェルで実行され、node がサブシェル内フォアグラウンドになる
# → サブシェル（bash）が node 終了まで残り続ける
cd "/path" && nohup node "/path/index.js" < /dev/null >> "/path/agent.log" 2>&1 & disown

# ✅ 正しい: cd と nohup を `;` で分離
# → nohup node ... & だけがバックグラウンド実行、disown 後に bash 即終了
cd "/path" ; nohup node "/path/index.js" < /dev/null >> "/path/agent.log" 2>&1 & disown
```

`cd` が失敗しても node は絶対パスなので影響なし。

---

## マシン名の自動更新と重複解決

Agent 接続時に DB のマシン名を自動更新する条件:
1. **仮名** (`agent-N`) → 正式名 (`hostname/username`)
2. **旧形式** (`hostname` のみ) → 新形式 (`hostname/username`)

### 重複マシン名の自動解決

同名の offline マシンが既に存在する場合、旧マシン名に `(old)` を付与してリネームし、新マシンに名前を譲る。
例: `tisa-MPro-M600/tisa` (offline) → `tisa-MPro-M600/tisa (old)` にリネーム → 新マシンが `tisa-MPro-M600/tisa` を使用。

online のマシンが重複している場合はリネームしない（意図しない上書きを防止）。

---

## AI 応答の完了メッセージ制御

Agent から Server への `agent:ai:output` メッセージで `isComplete=true` が複数回送信されると、DB に重複 Message が作成される。

### 防止策（二重ガード）
1. **ai-runner.ts**: `completionSent` フラグで `onOutput(true)` の二重呼び出しを防止（`error` + `close` イベント競合対策）
2. **connection.ts**: コールバック側でも `completionSent` ガードを追加（万が一のフォールスルー対策）
3. **resumeFailed**: フラグ設定後に `resolve + return` で早期リターン（retry 側のみが完了メッセージを送信）
4. **connection.ts に try/catch**: `sendPromptToAi` でエラーが発生してもセッションがハングしないよう、エラーを `agent:ai:output` でユーザーに通知

### クロスプラットフォーム同期の注意

`agents/linux/src/services/connection.ts` と `agents/linux/src/services/ai-runner.ts` に安定性修正を入れた場合、**必ず `agents/windows/` の同名ファイルにも同じ修正を適用すること**。Windows Agent はコードベースが別で、乖離するとバグが再発する（#143 で発覚）。

同期すべき主要ポイント:
- `completionSent` ガード（ai-runner.ts + connection.ts 両方）
- `try/catch` for `sendPromptToAi`（connection.ts）
- `usageData` / `allowedTools` / `isExec` / `execPrompt` の対応
- `server:ai:cancel` ハンドラ
- `resumeFailed` 時の早期 return

---

## MessageFile ベクトル検索

### 設計判断

| 判断 | 選択 | 理由 |
|------|------|------|
| 新規モデル vs 既存拡張 | MessageFile に直接 embedding 追加 | ファイルは既に MessageFile に全て保存済み。二重管理を避ける |
| アップロード方法 | 自動（既存フローにフック） | ユーザーの手間ゼロ。ファイル保存時に fire-and-forget で embedding 生成 |
| ベクトル DB | pgvector（PostgreSQL 拡張） | 既存 DB を流用、別サービス不要 |
| embedding モデル | OpenAI text-embedding-3-small (1536次元) | コスト効率と品質のバランス |
| 検索 API 認証 | マシントークン（Authorization: Bearer） | Agent（Claude Code スキル）からの直接呼び出し用 |
| Claude Code 連携 | スキル（SKILL.md + search.sh） | Agent 起動時に自動配置。「〜を参照して」で自動発火 |
| チャンク分割 | なし（全文 embedding、30K文字上限） | シンプルさ優先。大半のファイルは上限内 |

### embedding 処理フロー

```
MessageFile 作成 → fire-and-forget で processMessageFilesEmbedding()
  ├→ テキスト系: 抽出 → OpenAI embedding → pgvector に保存 → status = 'done'
  ├→ バイナリ: status = 'skipped'
  └→ API キーなし: textContent は保存、status = 'skipped'
```

### スキル自動配置

Agent 接続成功時に `~/.claude/skills/devrelay-docs/` を作成・更新:
- `SKILL.md`: スキル定義（Claude Code が自動検出）
- `scripts/search.sh`: config.yaml から認証情報を読み取り、サーバー API を呼び出す

## サービス追加の運用パターン

本番サーバーへの新サービス追加は `doc/service-setup-guide.md` の手順に従う。

### 開発ドメイン方式（推奨）

- 開発用の個人ドメイン（例: `murata1215.jp`）でワイルドカード DNS を設定
- `*.murata1215.jp` → サーバー IP の A レコード1つで全サブドメインが利用可能
- 新サービス追加時は Caddyfile にエントリ追加 + `sudo systemctl reload caddy` だけ
- 本番ドメイン取得後は Caddyfile のドメインを差し替えて移行

### サービス = Linux ユーザー

- 1サービス = 1 Linux ユーザー（例: pixshelf, pixdraft, clipped）
- 各ユーザーが独自の SSH 鍵、DevRelay Agent、Claude Code 認証を持つ
- コード配置先: `/opt/<サービス名>/`

---

## WebUI チャット設計判断

### チャット表示設定は localStorage
- サーバー API を使わず、`localStorage` で管理（キー: `devrelay-chat-display`）
- 即座に反映、軽量、サーバー負荷なし
- `storage` イベントで他タブと同期
- アバター画像も data URL で localStorage に保存（数十KB、容量問題なし）

### 履歴画像の認証方式
- `<img>` タグは Bearer ヘッダーを送れないため、`/api/files/:id?token=xxx` クエリパラメータ方式
- `getToken()` で localStorage からトークン取得
- 既存の `getDownloadUrl()` と同じパターン

### 添付ファイルの二段階表示
- **リアルタイム（送信直後）**: `content`（base64）→ blob URL で表示
- **履歴（API 取得）**: メタデータのみ（`id`, `filename`, `mimeType`）→ `/api/files/:id` で表示
- `ChatMessage.files` の型で `id?` / `content?` を両方オプショナルにして統一

### ChatPage 常時マウント
- 画面遷移時に ChatPage をアンマウントすると WebSocket 接続やメッセージ state が失われる
- `ProtectedContent` コンポーネントで ChatPage を常時マウントし、`display:none` で表示/非表示を制御
- `/chat` 以外のページでは ChatPage は DOM に存在するが非表示

### チャット履歴のクロスセッション取得
- セッション単位（`GET /api/sessions/:id/messages`）だと、サーバー再起動で新セッション作成後に旧メッセージに遡れない
- プロジェクト単位（`GET /api/projects/:projectId/messages`）で全セッション横断取得に変更
- `loadHistory()` / `loadOlderMessages()` は `projectId` ベースで API を呼ぶ
- コンテナが非スクロール（メッセージ少）な場合は `useEffect` で自動追加読み込み

### ピン止めタブのサーバー永続化
- `UserSettings.PINNED_TABS` キーでサーバーに保存
- 復元時: サーバー → localStorage フォールバック
- 異なるデバイスからアクセスしてもタブ状態が同期される

### Doc Folder ファイル同期
- DocPanel にアップロードしたファイルは DB（AgentDocument）に保存 + Agent ローカル（`~/.devrelay/docs/`）にも同期
- WebSocket メッセージ `server:doc:sync`（base64 ファイル送信）/ `server:doc:delete` で同期
- ファイル名にパストラバーサル（`/`, `\`, `..`）が含まれる場合は拒否
- bodyLimit: Fastify デフォルト 1MB → ドキュメント API は 50MB に引き上げ
- Embedding: text-embedding-3-small の 8192 トークン制限 → MAX_TEXT_LENGTH 6000（CJK は約 1.5 倍トークン消費）

### --resume スタートアップタイムアウト
- `--resume` で古い/巨大なセッションを再開すると Claude Code プロセスがハングすることがある
- 60 秒以内に stdout 出力がなければ `resumeFailed = true` → SIGTERM → `--resume` なしでリトライ
- 既存の `resumeFailed` メカニズム（exit code 1）と統合

### Git リモートブランチ動的検出
- `u` コマンドで `origin/main` がハードコードされていると、デフォルトブランチが異なるリポジトリでエラー
- `detectRemoteBranch()`: `git symbolic-ref refs/remotes/origin/HEAD` → `origin/main` → `origin/master` の順で検出
- bash/PowerShell 更新スクリプト内でも同様にインラインで動的検出

### 非 AI コマンド応答（testflight/status/log 等）の DB 永続化（2026-10-18）
- 症状: WebUI で `testflight` の完了メッセージ（URL/Port/DB 情報）が数秒で消える
- 原因: `executeCommand()` の戻り値は `web:response` で WS 配信されるだけで `Message` に保存されない
  （保存するのは `handleExec`/`handleAgreement`/`handleAiPrompt`/`handleAskMember`/`handleTeamExec`
  の AI ターン系ハンドラのみ）。一方 `ChatPage.tsx` の `loadHistory()` は DB 履歴を正として
  再接続・リロード・スレッド切替のたびに再構成するため、DB に無い WS 専用メッセージは消える。
  `testflight create` は完了メッセージ返却の 2 秒後に `sudo systemctl reload caddy` で WS を
  自ら切断するため、この消失が毎回・即座に発生していた
- 設計判断: 「WS 配信するコマンドはすべて DB にも保存する」を原則にする。AI ターン系ハンドラは
  既に自前で保存しているため `services/web-command-persistence.ts` の `SELF_PERSISTING_TYPES` で
  除外（二重保存防止）。`login`/`login:code`/`login:cancel` は認可コードが `Message.content` に
  残らないよう構造的に除外、`clear`/`quit` は「(無題)」スレッド復活（`thread-list-filter.ts`）防止
  のため除外
- `createdAt` は user 行＝コマンド受信時刻（送信者タブの楽観表示時刻・`ChatPage` の60秒重複排除窓に
  合わせる）、応答行＝`max(完了時刻, 受信時刻+1ms)`（user 行より必ず後にする）
- `apps/web`・`packages/shared` は無変更: `messageId` を受け取って dedup に使う仕組み
  （`web:response`/`web:user_message` payload の `messageId?`、`ChatPage.tsx` の
  `addMessageToTab`）が既存の型にあったため、サーバー側で保存して id を乗せるだけで直った
- キルスイッチ `DEVRELAY_WEB_COMMAND_PERSIST`（既定 ON）

---

## チーム管理 + クロスプロジェクトクエリ

### データモデル
- `Team`: ユーザーが作成する名前付きグループ（`@@unique([userId, name])`）
- `TeamMember`: Team に属するプロジェクト（`@@unique([teamId, projectId])`、`onDelete: Cascade`）
- 旧 `ProjectMember` モデル（プロジェクト→プロジェクトの1対多）は #160 で廃止

### クロスユーザー Team（別ユーザーのエージェントと ask で連携、Phase 0 + Phase 1, 2026-11-05）

通常の Team/TeamMember は単一ユーザー所有（`Team.userId` 1 つ）。別ユーザーのプロジェクトを
ask の宛先にするには「招待 → 受入側が自分のプロジェクトを選んで承認」の経路が必要で、
`api.ts` の `POST /api/teams/:teamId/members` の所有者チェック（`project.machine.userId !== userId
→ 404`）は**一切変更しない**（クロスの TeamMember 行はこの経路を一切通らず、下記の専用経路
だけが作る。2 キー方式をアプリロジックではなく経路で強制する設計）。

**新規テーブル**:
- `CrossTeamInvite`: pending の持ち場。`status`（pending/accepted/declined/revoked）は**認可判定には
  一切使わない**
- `CrossTeamGrant`: 認可の唯一の根拠。「行が存在し `revokedAt IS NULL`」の 2 条件のみで
  deny-by-default を構造的に保証する。`teamMemberId` に `onDelete: Cascade`（TeamMember を
  外せば grant も消える。ゴースト権限を残さない判断を「権限系は FK を張らない」規約より優先）
- `CrossTeamAuditLog`: append-only、FK 無し（`SupervisionAuditLog`/`KnowledgeChunk` と同じ規約）
- `Session.requestedByUserId`（nullable, FK 無し）: 既存行は全て NULL（backfill 絶対禁止）

**2 つの userId の分離**（最重要の設計判断）:
- `executorUserId` = 宛先マシン所有者（`targetProject.machine.userId`）。AI 実行・モデル・言語・
  課金・`Session.userId`・BuildLog・KnowledgeChunk の帰属先に使う
- `requesterUserId` = 依頼者（machine token の持ち主、または chat の dbUserId）。監査・レート
  制限・`Session.requestedByUserId`・HTTP 回答配信に使う
- `sendPromptToAgent`（`agent-manager.ts`）には**常に executorUserId を渡す**。依頼者 userId を
  渡すと、他人の API キー・モデル設定が宛先マシンで使われ、組織 AI デフォルト統制
  （`Organization.aiModelDefaults`）も迂回されてしまうため
- 同一ユーザー経路では両者が常に同値 → 既存クエリ結果・ログ・DB 書き込みは 1 件も変わらない

**単一の拡張点**: `document-api.ts` の `checkCrossTargetAllowed()` をオブジェクト引数化し、
`targetMachineUserId === callerUserId`（同一ユーザー）なら既存ロジックに完全委譲、別ユーザー
なら `allowCrossUser: true` かつ `DEVRELAY_CROSS_TEAM` が有効なときのみ
`cross-team-authz.ts` の `resolveCrossTeamAccess()` → `cross-team-guard.ts` の純関数
`decideCrossTeamAccess()`（DB 非依存）で判定する。判定順: キルスイッチ →
組織境界（`OrganizationMember.organizationId` 一致、実行時に毎回再検証。grant のスナップショット
ではない）→ 宛先所有者スナップショット一致 → revoked → 第三者ブリッジ禁止（発信者が
その Team のオーナー本人であること。A のチームに B・C が個別同意しても B→C は到達不可）→
mode フラグ（ask/exec）。**クロスの拒否は常に 404**（存在を漏らさない。同一ユーザーの
「Team 未登録」403 案内とは経路を分離）。`ask-member` のみ `allowCrossUser: true`。
`teamexec-member`/`GET /api/agent/messages`/`raw-completion-api.ts` は明示的に
`allowCrossUser: false` で据え置き（teamexec は Phase 2、他 2 つはスコープ外）。

**情報漏えい対策**: `GET /api/agent/members` と `buildUnregisteredTargetMessage()`（403 未登録
案内）は、auth.machineId が属する Team の全メンバーを無条件で返す実装だったため、クロス行が
1 つでもあると「自分が Team オーナーでない単なる grantee」の立場でも他メンバーのプロジェクト名
が見えてしまう。`team.userId === auth.userId || project.machine.userId === auth.userId` で
フィルタし、OFF 状態（全行が同一所有者）では何も除外しない形にした。

**キルスイッチ**: `DEVRELAY_CROSS_TEAM`（既定 `0` = OFF。既存キルスイッチの多数派と逆方向。
新しい信頼境界を黙って開けないため）、`DEVRELAY_CROSS_TEAM_EXEC`（既定 `0`、Phase 2 用の
先行配線。3 条件 AND でのみ teamexec が通る）。

**Phase 2 で必須の対応（未実装）**: teamexec を解禁する際、ツール承認カード
（`ToolApproval`/`AskUserQuestion`）の配信先を現状の「発信元セッションの participants コピー」
から「宛先マシン所有者への push 通知」に変更する必要がある。依頼者が他人のマシンのツール承認を
押せるのは越権のため。

**2026-11-08 実機テスト（個人組織・gmail+yahoo）で確認・修正した 2 件**:
1. `resolveCrossTargetByName()` の同名衝突エラーが案内する「表示名を変えて一意にする」が
   機能しないバグ。照合が `label(p) === needle || p.name === needle` という OR 条件で、
   `name`（ディレクトリ名、リネームしても不変）を `displayName`（表示名、変更可）の副次キー
   として混ぜていた。照合ロジックを `services/cross-target-name-match.ts` の
   `matchCrossTargetCandidates()`（照合キーは表示名ひとつに統一）に切り出して修正
2. 本番 `apps/server/.env` が `dotenv/config`（cwd 基準、パス指定なし）に実際には読まれて
   いなかった問題。pm2 の `devrelay-server` の `exec cwd` は `/opt/devrelay`（リポジトリ
   ルート）であり `apps/server` ではないため。`/opt/devrelay/.env → apps/server/.env` の
   symlink で解決（詳細は CLAUDE.md の環境変数セクション参照）

実機テストでは招待 → 承認 → `CrossTeamGrant` 発行 → ask 往復 → `CrossTeamAuditLog`
（request/completed）→ コスト計上（`Session.userId`=執行者側に `costUSD` が付く）まで
設計どおり動くことを確認した。詳細は `doc/devlog/2026-11-08_cross_team_phase1_real_world_test.md`。

実機テストで一連のサイクル（招待の複数選択・再招待の行き止まり修正・招待候補フィルタ修正）
をフル往復テストし、全て設計どおり動作することを DB で確認した（複数選択の承認が単一
トランザクションで 3ms 差の 2 行を作成、監査ログがプロジェクト 1 件につき 1 行記録される、等）。
`ask` の宛先解決も、同一プロジェクトが複数チームに公開されるケースで `projectId` ベースの
重複排除により候補が 1 件に収束することを確認済み（同名衝突は起きない）。
詳細は `doc/devlog/2026-11-08_cross_team_shared_list_team_name.md`。

**実機テストで見つかった UX 課題のうち 5 件を解消済み**:
- （2026-11-08、`doc/devlog/2026-11-08_cross_team_sharing_ux.md`）招待 UI の文言が過剰共有を
  招く問題 → 「チームへの参加を依頼」→「あなたのプロジェクトへの質問（ask）許可を求めて
  います」に変更 + 契約消費の警告を追加
- （同上）貸す側（grantee）が「自分のどのプロジェクトが誰に公開されているか」を見る UI が
  無い問題 → 新規 `GET /api/teams/shared-by-me` + WebUI「公開中のプロジェクト」セクションで
  解消（公開型＝Team を公開し同一組織内の利用者が選んで組み込む、を実装する前の必須条件だった）
- （2026-11-08、`doc/devlog/2026-11-08_cross_team_multi_accept.md`）招待の承認が単一プロジェクト
  選択（クリック即確定）だった問題 → チェックボックス方式の複数選択 + 「選択した N 件を公開
  して承認」ボタンに変更。併せて「承認 → 公開を停止 → 再招待」が永久に 409 で拒否される
  行き止まりバグ（`invite.status` が `accepted` のまま放置される一方、招待作成側に
  `status === 'accepted'` 時の 409 ガードがあったため）を修正し、常に再招待できるようにした
- （2026-11-08、`doc/devlog/2026-11-08_cross_team_invite_candidates_ui_fix.md`）上記の
  サーバー側修正をデプロイ後、実機で「再招待できない」が再発。原因はサーバーではなく
  `TeamPage.tsx` の招待候補フィルタが既存クロスメンバーの所有者を候補から除外したまま
  だったため（1 招待=1 プロジェクトだった旧モデル用の除外が、サーバー側で広げた
  「再招待=プロジェクト追加」の道を UI 側で塞いでいた）。新規純関数
  `cross-team-invite-rules.ts` の `selectInvitableCandidates()` に切り出し、既存メンバーは
  `alreadyContributing: true` の注釈付きで候補に残すよう修正。**教訓**: サーバー側の権限
  モデルを広げる変更をしたときは、同じ理由で書かれた UI 側の対称な除外ロジックがないか
  必ず確認する
- （2026-11-08、`doc/devlog/2026-11-08_cross_team_shared_list_team_name.md`）同一プロジェクト
  を複数チームへ公開すると「公開中のプロジェクト」に同じ名前が複数行並び重複登録に見える
  問題 → 各行にチーム名を追加（API は既に `teamName` を返していたが描画が未使用だった）。
  併せて「公開を停止」の確認文言が「相手は以後このプロジェクトに ask できなくなります」と
  断言していたが、他チーム経由の grant が生きていれば引き続き ask できるため不正確だった
  問題 → 対象チームを明示し、他チームにも公開がある場合だけ残存の注記を出すよう修正

**残っている未解決の UX 課題**（次サイクルで対応予定）:
- プロジェクトのリネーム UI が Team ページにしか無く、Team を持たないユーザーはリネーム
  できない
- 同名衝突の解決手段が弱い（`ask <project>@<machine>:` 形式や候補への採番などが必要。
  公開型で他人のプロジェクトが大量に候補へ入ると必須級になる）

### 公開型クロスユーザー Team（Phase A: サーバー + 認可のみ、2026-11-08）

招待型（Phase 1）に続く公開型。公開する側が貸す側（自分の契約で AI が動き、課金を
負担する）。詳細は `doc/devlog/2026-11-08_cross_team_publish_phase_a.md`。

**設計の核心**: `decideCrossTeamAccess()`（`cross-team-guard.ts`）は 1 バイトも変更しない。
招待型の `callerQualified` 判定（「Team オーナー本人であること」）は公開型では
Team オーナーと貸す側の関係が逆転するため使えないが、`cross-team-authz.ts` 側の
DB ラッパだけを拡張し、新規 `TeamSubscription`（認可根拠は招待型の `CrossTeamGrant`
と同じ「行が存在し `revokedAt IS NULL`」の 2 条件）から `CrossTeamCandidateGrant[]`
をその場で合成して渡す方式にした（新規純関数 `cross-team-publish.ts` の
`buildSubscriptionCandidates()`）。`CrossTeamGrant` のスキーマは変更せず、購読のたびに
実 grant 行を作らない（既存 Team の最大規模＝13 プロジェクト × 組織最大 7 名で
行が増殖する実体化方式を避けた）。

**最重要の安全要件（又貸し防止）**: `Team` は招待型で受け入れた他人のプロジェクトも
同じ `TeamMember` として保持するため、素朴に公開すると招待で借りたプロジェクトが
所有者の同意なく組織全体に再公開される事故になる。新規 `selectPublishableMembers()`
で公開対象を「チームオーナー自身が所有するプロジェクト」に限定し、
`buildSubscriptionCandidates()` でもオーナー不一致を二重にチェックする。

**購読は承認を挟まないセルフサービス方式**（ユーザー確認済み）。歯止めは
「公開停止」「購読者の個別取り消し」「既存のクロスユーザー専用レート制限」の 3 つ。

新キルスイッチ `DEVRELAY_CROSS_TEAM_PUBLISH`（既定 `0` = OFF、`DEVRELAY_CROSS_TEAM` と
AND）。新設 6 ルート（`PATCH /api/teams/:teamId/visibility`、`GET /api/teams/published`、
`POST/DELETE /api/teams/:teamId/subscribe`、`GET /api/teams/:teamId/subscribers`、
`DELETE /api/teams/:teamId/subscribers/:userId`）。

### 公開型クロスユーザー Team Phase B（WebUI: 操作画面、2026-11-08）

Phase A の実機検証がブラウザコンソールに JS を貼る必要があり実用的でなかったため、
ユーザー要望を受けて操作画面を実装。詳細は
`doc/devlog/2026-11-08_cross_team_publish_phase_b.md`。

**UX の肝**: サーバー側の又貸し防止（`selectPublishableMembers()`）の実態をユーザーに
見せる。チームの公開ボタンを押すと、確認ダイアログで「公開されるプロジェクト N 件」
「他ユーザーから借りている M 件は公開されません（又貸しになるため）」を明示する
（`cross-team-publish-rules.ts` の `buildPublishConfirmMessage()`）。借りているプロジェクト
が無いチームでは除外の注記を省略する。文言生成を純関数に集約したのは、前サイクル
（招待型の「公開を停止」確認文言が他チーム経由の grant が残るのに断言してしまった事故）
の教訓を踏まえた判断。

**見つけた退行の種**: 招待型の `fetchCrossTeamData` は 3 本の API を 1 つの try/catch で
囲んでおり、ここに公開型の `/teams/published` を混ぜると公開キルスイッチだけ OFF の
環境で招待 UI まで巻き込んで消える退行になることが実装前に判明。公開系データ取得は
独立した関数・独立した try/catch・独立した state にして分離した。

サーバー側の変更は最小限（`GET /api/teams` に ON のときだけ `visibility`/
`subscriberCount` を追加。OFF 時はキーごと省略）。**Phase A の 6 ルート・認可まわり
（`cross-team-guard.ts` / `cross-team-publish.ts` / `cross-team-authz.ts`）は一切変更
していない。**

### クロスユーザー Team Phase C（購読/借用プロジェクトを Agents ツリーから直接 ask、2026-11-10）

Phase A/B で「購読する」ところまで到達したが、宛先に到達する手段がチャットへの手打ち
（`ask <project>: <question>`）しか無く、かつ依頼者側には質問・回答が一切残らなかった
（`crossquery_` セッションの `userId` は宛先マシン所有者のため）。本サイクルで
右レール Agents ツリーへの表示・質問専用タブ・履歴 API までを実装した。

**前提として塞いだ既存の穴**: `handleProjectConnect()`/`handleMachineConnect()`/
`handleProjectList()`（`command-handler.ts`）はチャット（WS）経路でのみ所有者チェックを
していなかった（REST/MCP は全て `machine: { userId }` で絞っている）。任意の projectId で
他人のマシンにセッションを張り `exec`/`k`/`x`/`u` まで届かせられる状態で、クロスユーザー
Team のメンバー行には既に他人の projectId が入っているため実害があった。
`thread-api-guard.ts` の既存純関数 `evaluateProjectOwnership()` を再利用して修正
（キルスイッチの外、常時有効）。

**設計の肝: 送信フレームを別種にする**。購読/借用プロジェクトは「質問専用タブ」として開き、
`//connect` も `executeCommand()`（`parseCommandWithNLP` 経由のコマンド実行）も一切通さない。
新設 WS フレーム `web:cross:ask`（`platforms/web.ts`）のハンドラは
`handleProjectConnect`/`parseCommandWithNLP`/`executeCommand` を**一切呼ばない**ため、
入力欄に `e`/`k`/`testflight`/`//connect` と打っても宛先への質問文字列として渡るだけで
構造的に到達不能になる（UI 側のガードが漏れても exec にならない）。

宛先一覧（`GET /api/cross-team/ask-targets`）・projectId 直接指定の宛先解決
（`findCrossTeamAskProjectById()`）は、どちらも既存 `listCrossTeamAskCandidateProjects()`
を呼ぶだけで新しい認可クエリを一切書いていない。「ツリーに出る集合」と「ask できる集合」が
将来ずれないようにするための意図的な設計。

実行本体はチャット `ask`（`handleAskMember`）と共用の `services/cross-ask-runner.ts`
`runCrossProjectAsk()` に抽出した（既存チャット ask の挙動は完全に不変）。宛先プロジェクトに
実行中の `crossquery_` があれば `targetBusy` で即断る同時実行ガードを新たに追加（既存チャット
`ask` にも波及する唯一の挙動変更）。応答配信は `sendWebMessage()`（`sendJson` ではない。
最大 15 分かかる間に WS が切れても再接続時にキューからフラッシュされる）を使い、`sessionId`
は乗せない（`crossquery_` は質問ごとに使い捨てのため、タブに sessionId を持たせると次の
回答が `shouldRouteToTab()` に `session-mismatch` で捨てられる）。`addParticipant()` は
絶対に呼ばない（呼ぶと `broadcastToolApprovalToWeb()` 経由で他人のマシンのツール承認カードが
依頼者に飛び、押せてしまう）。

**会話の継続性（案 B、セルフレビューで案 C から差し替え）**: 当初「新セッション ID
プレフィックス `crossask_` を足すだけで、サーバー側は一時扱い・Agent 側
（`session-scope.ts` の `classifySessionScope()`）は未知プレフィックスを `interactive` と
判定するので resume が効く」という案を採用しかけたが、セルフレビューで撤回した。Agent の
「interactive 扱い」は会話の読み書きだけでなく `clearOutputDir()`（質問のたびに所有者の
`.devrelay-output/` を rm -rf）・`savePlanFile()`（質問のたびに所有者の `.devrelay/plans/`
が増殖）も同時に有効化してしまい、#348 で修正したはずの「cross-query のたびに対話セッションの
書きかけ成果物が消える事故」をそのまま再発させる。さらに未更新の Agent（`u` を打っていない機）
では新プレフィックスを認識できず同じ事故が起きる。代わりに `cross-ask-runner.ts` 内で、同一
(依頼者, プロジェクト) の過去ログから直近 3 往復（最大 6,000 文字、truncate 済み・
`neutralizeHumanInputTag()` で無害化済み）を `fenceIfHuman()` の外側に「これまでのやりとり
（参考）」として前置する案 B を採用した。Agent 改修ゼロ・セッションは従来どおり
`crossquery_<uuid>` の使い捨てのまま ＝ #348 のガードも監査の 1:1 対応もレート制限の
数え方も一切壊さない。本物の resume（案 C′）は、Agent 側に「会話は resume する・
`.devrelay-output/`/`savePlanFile`/workState 注入はしない」という第三の種別
（`classifySessionScope()` に `'crossAsk'` を追加）を実装し、`AgentCapability` で
対応 Agent にのみ使う形で次サイクル以降に先送りした。

**G-2（併せて修正した既存バグ）**: `connection.ts` の `loadWorkState(projectPath)` が
`isEphemeral` を見ずに無条件で呼ばれており、**現行のクロスユーザー ask でも既に**
所有者の作業途中メモ（work state）が借り手向けのプロンプトに混入し、
`archiveWorkState()` で所有者の auto-continue を消費してしまっていた。
`agents/{linux,macos,windows}` の 3 箇所を同一内容で修正（反映には貸す側の `u` が必要、
未更新機は現状維持で degrade しない）。

**G サイクル（既存バグ修正一式、2026-11-10）**: `doc/cross-ask-resume-plan.md` の調査で見つかった
G-3〜G-9/G-12 を修正した（G-10/G-11 は対象外、resume の配線は未実装のまま）。設計の核は
`EphemeralStatePolicy` に `'isolated'` を追加し（`'resumable-scoped'` と並ぶ第4区分）、
`session-scope.ts` の `SessionStatePolicy` を 10 項目から 14 項目に拡張したこと。
`'isolated'` は **クロスユーザー ask にのみ**サーバーが送る値で、同一ユーザーの ask
（スキル／MCP／`ask` コマンド）の既存の使い方（成果物添付・storageContext・Codex/Devin
会話継続）は一切変えない——この区別が無いと「所有者プロジェクトを隔離する」という本来の
目的と「同一ユーザーの ask は資料を参照し続けられる」という既存の正常機能が衝突するため。
一方で G-8（approve-all モードの読み書き）は同一ユーザー・別ユーザーを問わず一時セッション
全般（legacy 含む）で遮断した——これは「他人の質問」ではなく「一時的で短命なセッションが
機体プロセス全体の状態を触ってよいか」という別の軸の既存バグのため。

G-7 は当初「Devin の git 自動復元ガードの巻き戻しを止める」案を検討したが、Devin が書いた
変更が所有者の作業ツリーに残り次の commit に混入する「静かな汚染」の方が現状より悪化すると
判断し、採用しなかった。代わりに、読み取り専用を**権限で強制できる**実効 AI
（`ask-guard.ts` の `ENFORCED_READONLY_AI_TOOLS` = claude/codex のみ、かつ
`Project.terminalMode` でないこと）を基準にし、それ以外（devin/gemini/claude+terminalMode）
へのクロスユーザー ask を AI 起動前にサーバー側で断る設計に一般化した
（`cross-ask-isolation-rules.ts` の `decideCrossAskIsolation()`）。サーバー側の拒否が主防御、
Agent 側（`isAiToolReadOnlyEnforceable()`、`session-scope.ts` に同一判定を意図的に複製）は
`resolveEffectiveAiTool()` が実行直前に AI を差し替えるケースを捕まえる最後の砦。

未更新 Agent（`'cross-ask-isolation'` capability 未申告）はクロスユーザー ask 自体を
Session 作成前に断る（fail-closed。`statePolicy:'isolated'` を解釈できない旧 Agent を
黙らせて通さないため）。同一ユーザーの ask には capability 要件を課さない。

キルスイッチ `DEVRELAY_CROSS_ASK_ISOLATION`（既定 ON）はサーバー側のみに置いた。
G-5（Codex/Devin 状態の無断書き込み）・G-6（terminalMode の claude-session-id）・
G-8（approve-all）・G-9（`/tmp` プロンプトファイル）は「クロスユーザーかどうか」に関係なく
一時セッション全般に無条件で効く構造的な修正のため、Agent 側に対応する env フックは
意図的に作らなかった（全呼び出し箇所に逆方向の OR 条件を加える複雑化のコストが見合わない。
実運用での緊急ロールバックは `git revert` + 該当機 `u` を想定）。

履歴 API（`GET /api/cross-team/projects/:id/messages`）の認可は
`requestedByUserId === userId` の 1 条件のみ（projectId の存在確認をしない。購読/招待を
切られても自分が書いた本文は読める——ツリーからは消えるので新規の質問はできなくなるだけ）。
詳細は `doc/devlog/2026-11-10_cross_team_chat_phase_c.md`。

**C2 サイクル（resume のサーバー配線、2026-11-11）**: G サイクルの `statePolicy:'isolated'` に
加えて、第3の値 `'resumable-scoped'`（C1 で Agent 側だけ先行実装済み）をサーバーが初めて送る
ようにした。設計の肝は **resume 可否の判定を G の `decideCrossAskIsolation()` の出力ではなく
入力から独立に行う**こと——`isolated` を送る条件（capability・読み取り専用強制可否）を
満たした ask のうち、さらに `'cross-ask-resume-strict'` capability（C1 時点の緩い
`'cross-ask-resume'` とは別名。fail-closed のため新設）を申告する Agent にだけ
`'isolated'` を `'resumable-scoped'` に**昇格**させる。`decideCrossAskSessionPlan()`
（`cross-ask-resume-rules.ts`）がこの昇格判定と、resume する場合に割り当てる scope id
（`crossask-<digest32>-g<世代>`。digest は `sha256(requesterUserId+projectId)` で決定論的、
projectPath 上に PII を残さない）を決める。

**世代（generation）という発想**: 安定した長命 Session 行は作らない（Phase C 撤回案と同じ
教訓——1 ターン 1 行の `crossquery_<uuid>` 構造を崩すと既存ガード・監査・レート制限が全部
壊れる）。代わりに `Session.agentScopeId`（既存列）に世代付き scope id を記録し、
次の ask の直前に**過去の Session 行から最大世代を読み直す**ことで Agent 側に一切状態を
持たせずに同じ scope を再現する。世代は **単調増加のみ**（巻き戻らない）——起動時スイープ
（`index.ts`）は `teamexec_`/`crossquery_` を `status:'ended'` に変えるだけで `Session` 行を
削除しないため（`Session` の削除経路自体が存在しない）、世代解決クエリが `status` を見ない
限り世代が後退することは構造的に起きない。TTL（既定14日）または上限ターン（既定40）を
超えたら世代を +1 して新しい scope dir に切り替え、その初回だけ案Bの前置を1回許可する
（型で `mode:'resumable'` のときは `includeContextPrefix` が `false` リテラルしか取れない
ようにして、resume と案B前置が同時に効くこと＝二重注入を構造的に禁止した）。

**Agent 側の2つの既存バグ修正（A-1/A-2、C2 で同梱）**: C1 時点の `RESUMABLE_SCOPED_STATE_POLICY`
は `refuseUnsafeAiTool:false` の暫定値のままだった（isolated は `true`）。サーバー側の
`readOnlyEnforced` 判定が主防御だが、Agent 側 `resolveEffectiveAiTool()` が実行直前に
AI を差し替えるケースの最後の砦として isolated と同じ `true` に揃えた（A-1）。また、
resume 失敗時の retry（`--resume` 無しでの再試行）が `projectStateRead` を引き継いでいない
既存バグを発見・修正した（A-2）——`isolated`（`projectStateRead:false`）のターンが resume
失敗で retry に入ると、`agentScopeId` が未指定扱いになり Codex/Devin のセッション状態読み出し
ガードが所有者の `projectPath` 直下を向いてしまう実害があった。

**レート制限（G-11、同時に実施）**: G サイクルで `document-api.ts`（Agent REST/スキル経路）
だけが持っていた5分窓レート制限（`ASK_PROJECT_LIMIT=8`/`ASK_USER_LIMIT=20`）が、チャット
`ask`・WebUI クロスタブ（`cross-ask-runner.ts` 経由）には無かった既存の穴を塞いだ。
`countRecentCrossSessions()`/`decideAskRateLimit()`（既存の純関数）をそのまま流用。

**キルスイッチ**: `DEVRELAY_CROSS_ASK_RESUME`（既定 **OFF**。`DEVRELAY_CROSS_TEAM` 等と同方向
——`DEVRELAY_CROSS_ASK_ISOLATION` の既定 ON とは逆）。`DEVRELAY_CROSS_ASK_ISOLATION=0`
（G の緊急ロールバック）のときは resume も明示的に止める（偶然の連動ではなく
`decideCrossAskSessionPlan()` の入力として扱う設計判断）。

**対象外**: `routes/document-api.ts`（ask-member REST/スキル経路）は resume を配線していない
（独立実装で runner を経由しないため。isolated のまま scope dir を一切触らず実害はないが、
同一ペアでも経路によって resume の有無が混在する UX 上の非対称が残る）。C3（WebUI の
「会話をリセット」ボタン・旧世代 scope dir の明示削除・購読解除時の best-effort クリア）は
未実装のまま。詳細は `doc/devlog/2026-11-11_144009.md`。

### API 構成
- **WebUI 向け**: `GET/POST/DELETE /api/teams`、`POST/DELETE /api/teams/:teamId/members`
- **Agent 向け**: `GET /api/agent/members`（チームメイト一覧）、`POST /api/agent/ask-member`（質問送信）、`POST /api/agent/teamexec-member`（実行依頼送信）
- **Discord/Telegram**: `ask <project>: <question>` / `teamexec <project>: <instruction>` / `te <project>: <instruction>` コマンド

### クロスプロジェクトクエリの流れ（ask）
1. 質問送信 → `executeCrossProjectQuery()` で一時セッション作成（`crossquery_` プレフィックス）
2. ターゲットプロジェクトの Agent に `server:session:start` + 質問プロンプト送信
3. Agent が Claude Code を起動してコードを分析・回答
4. `handleAiOutput(isComplete=true)` → `pendingCrossQueries` Map の Promise を resolve
5. 回答を HTTP レスポンスとして返却（タイムアウト: 5分）

### ask への `--ai` 上書きオプション（#325, 2026-08-23。Council v1 の土台）
- `POST /api/agent/ask-member` の body に任意の `ai` を追加すると、対象プロジェクトの `Project.defaultAi` を無視してその ask 1 回だけ使用 AI を上書きできる（`ask.sh --ai codex` 等）。省略時は完全に従来どおり
- **「対象マシンで利用可能な AI」の判定は DB ではなくライブ問い合わせ**: `Machine` に利用可能 AI を保持するカラムは無く、Agent 接続時に送られてくる `AgentConnectPayload.availableAiTools` もサーバー側で destructure されるだけで未使用（実測確認）。新カラム・新 WS メッセージ型は作らず、`a` コマンドが使う既存の `getAiToolList(machineId, sessionId)`（`server:ai:list` 往復）をそのまま再利用した。`sessionId` は Agent 側でエコーバックにしか使われないため、未作成の一時 ID（`aicheck_<uuid>`）を渡しても安全
- **静かなフォールバック禁止の実現方法**: Agent 側 `resolveEffectiveAiTool()`（#289 の Devin 専用端末救済）は未インストール AI を要求されると黙って別 AI に差し替えるため、そのままでは「明示エラーで停止」を満たせない。**サーバー側で送信前に可用性チェックを行い、通らなければ 400 で止める**ことで対応（Agent 側は無変更、#289 の既存救済ロジックも無傷）
- `--ai` は ask 専用。`teamexec-member` ルート・`ask.sh` の teamexec 分岐には一切変更を加えていない（`--ai`+`--exec` はスクリプト側でエラー終了）

### クロスプロジェクト実行依頼の流れ（teamexec）
1. 実行指示送信 → `executeCrossProjectExec()` で一時セッション作成（`teamexec_` プレフィックス）
2. `startSession()` → 500ms 遅延 → `execConversation()` で exec マーカー付きセッションを起動
3. `execConversation()` 内部で `handleConversationExec()` → exec マーカー追加 + `handleAiPrompt()` 自動呼び出し
4. Agent は `--dangerously-skip-permissions` でコード変更を含む実行を行う
5. `handleAiOutput(isComplete=true)` → `pendingCrossQueries` Map の Promise を resolve
6. 回答を HTTP レスポンスとして返却
7. HTTP 切断検知: `request.raw.on('close')` → `cancelPendingCrossQuery()` でセッションクリーンアップ

### タイムアウト階層（#214）

| レイヤー | ask (質問) | teamexec (実行依頼) | 備考 |
|---------|-----------|-------------------|------|
| curl `--max-time` | 600秒（10分） | 3600秒（60分） | ask.sh 内 |
| SKILL.md Bash timeout | 720000（12分） | 3660000（61分） | curl より長く設定必須 |
| サーバー Promise | 43200000ms（12時間） | 43200000ms（12時間） | 最終防衛線 |

**重要**: curl が先にタイムアウトするとサーバーの Promise だけが残り、セッションが active のまま stuck する。
そのため `request.raw.on('close')` で HTTP 切断を検知し、`cancelPendingCrossQuery()` でクリーンアップする。

### Project displayName（#212）

`Project.displayName` カラムで表示名をユーザーが変更可能（null なら `name` = ディレクトリ名を使用）。
Machine.displayName と同じパターン。内部は全て projectId で動作するため表示層のみの変更。
ask.sh のメンバー検索は `displayName` と元の `name` の両方で部分一致検索する。

### Agent スキル
- `devrelay-ask-member`: エージェント起動時に `~/.claude/skills/` に自動配置
- `ask.sh --project X --question "..."` で質問（プランモード）、`ask.sh --exec --project X --question "..."` で実行依頼（exec モード）
- 質問/依頼する側のみスキルが必要。受ける側はサーバーが直接 Claude Code を起動
- **JSON 構築には `jq -n --arg` を使用**（shell エスケープは脆弱なため禁止）
- **SKILL.md に Bash timeout 指示が必須**（ask: 720000ms、teamexec: 3660000ms — curl timeout より長く設定）

### 送信元プロジェクト表示（#199）
- `Message.sourceProjectName` カラムでクロスクエリの送信元を記録
- REST API 経由: `auth.machineId` から DB でプロジェクト名を特定（1マシン1プロジェクトならプロジェクト名、複数ならマシン displayName）
- Discord/Telegram 経由: `context.currentProjectName` を使用
- WebUI チャット: ユーザー名横にバッジ、Conversations: 🔗 バッジに送信元名追加

### Google ID Token 検証（#199）
- `POST /api/auth/google/token`: Flutter `google_sign_in` の `idToken` を検証してセッション発行
- Google `tokeninfo` エンドポイント + `aud` チェック（外部ライブラリ不要）
- Flutter 側 `serverClientId` に Web 用 `GOOGLE_CLIENT_ID` を指定すれば追加対応不要

### 注意事項
- `authenticate` ミドルウェアは `request.user` を設定。`request.userId` ではない
- Team API エンドポイントは `(request as any).user.id` でユーザー ID を取得

---

## 今後の課題

- LINE 対応
- Gemini CLI / Codex / Aider 対応
- ベクトル検索のチャンク分割対応（大規模ドキュメント向け）
- WebUI でのドキュメント横断検索インターフェース
- 複数ユーザー同時接続
- エラーハンドリング強化

---

## Agent SDK 移行 (#178)

### 設計判断

1. **Claude のみ SDK 移行**: `@anthropic-ai/claude-agent-sdk` の `query()` で実行。Gemini/Codex/Aider は従来の `spawn` パスを維持
2. **`canUseTool` コールバックによるパーミッション制御**: exec モードでは SDK の `canUseTool` が全ツール実行前に呼ばれ、WebSocket 経由でユーザー承認を求める。30分以上の非同期待機にも耐える（実証済み）
3. **「以降すべて許可」モード**: `approveAllMode` フラグ（Agent 側メモリ）で管理。セッション単位で有効、Agent 再起動でリセット
4. **承認カード 2秒後自動非表示**: 許可/拒否確定後に 2秒で承認カードをチャットエリアから削除。右パネルの Approval History には永続表示
5. **参加者フォールバック**: `getSessionParticipants()` で Web 参加者が見つからない場合、全 Web クライアントにフォールバックブロードキャスト（サーバー再起動後の参加者復元不整合を回避）
6. **machineId**: Agent からの承認リクエストでは `currentMachineId`（Server から受信した DB ID）を優先使用。`currentConfig.machineId` は config.yaml 由来で空文字列の場合があるためフォールバックのみ
7. **`approveAllMode` リセット**: `handleSessionStart()` で `resetApproveAllMode()` を呼び出し、新セッション開始時に自動的にリセット。これにより「以降すべて許可」は現在のセッション限定で有効

### ツール承認履歴の永続化 (#179-#180)

- **DB**: `ToolApproval` テーブルに全承認イベント（pending/allow/deny/auto/timeout）を記録
- **API**: `GET /api/projects/:projectId/approvals` （カーソルベースページネーション、デフォルト100件）
- **WebUI**: タブ切替時に API から履歴ロード。WebSocket リアルタイム通知とマージ。ブラウザ更新でも履歴が消えない
- **Agent JSONL ログ**: `~/.devrelay/approvals/current.jsonl` に追記。Agent 起動時に `archive/` にローテーション（削除なし）
- **自動承認通知**: `agent:tool:approval:auto` → `web:tool:approval:auto` で WebUI に中継。🔓 紫色アイコンで表示

### ツール個別許可 (#185)

Claude Code のパーミッションシステムと同等の機能。承認カードの「📌 常に許可」ボタンで永続ルールを作成。

- **ルール形式**: Plan Mode の `allowedTools` と同じパターン（`Bash(git *)`, `Edit`, `Read` 等）
- **ルール生成**: `generateToolRule()` — Bash はコマンド先頭語をプレフィックスマッチ、他ツールはツール名のみ
- **永続化**: UserSettings `execAllowedTools` キー（JSON 文字列配列）
- **配信**: `server:connect:ack` / `server:config:update` の `execAllowedTools` フィールド
- **Agent 側**: `canUseTool` の先頭で `isToolExecAllowed()` チェック → マッチ時に自動承認 + `agent:tool:approval:auto` 通知
- **チェック優先順**: exec allowed rules → approveAllMode → ユーザーに聞く
- **全プラットフォーム**: WebUI / Discord / Telegram に「📌 常に許可」ボタン追加
- **Settings ページ**: 「Allowed Tools (Exec Mode)」セクション（チップ/タグ形式、× で個別削除）
- **API**: `GET/PUT /api/settings/exec-allowed-tools`

## プロトコルバージョン管理 (#186)

Agent/Server 間の互換性管理。古い Agent を検出し会話を制限する仕組み。

- **PROTOCOL_VERSION**: `packages/shared/src/types.ts` に定義（Agent がビルド時に焼き込む整数値）
- **MIN_PROTOCOL_VERSION**: `apps/server/src/services/agent-manager.ts` に定義
- **ソフトリジェクション**: 接続は許可（オンライン表示）、`sendPromptToAgent` でブロック
  - 古い Agent は `u` コマンドで更新可能（接続が維持されるため）
  - `outdatedAgents` Set で管理、disconnect 時にクリア
- **バージョンアップ手順**: shared の `PROTOCOL_VERSION` インクリメント → server の `MIN_PROTOCOL_VERSION` を上げる

## AskUserQuestion 対応 (#191)

Claude Code の `AskUserQuestion` ツールを DevRelay 経由で中継する仕組み。

- **deny-with-answer パターン**: `canUseTool` で `AskUserQuestion` をインターセプト → ユーザーに質問送信 → 回答を `{ behavior: 'deny', message: 'User answered: ...' }` で Claude に返す
  - `deny` で返す理由: `allow` だと CLI が TUI ダイアログ表示しようとして headless 環境でハングする
  - Claude は `message` を tool_result として読み取り、回答を理解して続行する
- **既存パイプライン流用**: `ToolApprovalRequestPayload` に `isQuestion?: boolean` フラグ追加、`ToolApprovalResponsePayload` に `answers?: Record<string, string>` 追加
- **plan/exec 両モード対応**: plan モードでも `canUseTool` を設定し AskUserQuestion のみインターセプト
- **approveAllMode スキップ**: 質問は常にユーザーに聞く（自動承認しない）
- **WebUI QuestionCard**: 選択肢ボタン + 「その他...」自由テキスト入力。ダークモードでもライトと同じ配色（明るい背景 + 黒文字）
- **AskUserQuestion の input 構造**: `{ questions: [{ question, header, multiSelect, options: [{ label, description }] }] }`

## Agent ログローテーション (#189)

- **方式**: copyTruncate（nohup stdout リダイレクトと互換、fd を壊さない）
- **タイミング**: 起動時 + 24時間ごとに `agent.log` をチェック
- **ローテーション**: 最終更新が昨日以前 → `agent_YYYYMMDD.log` にコピー → truncate
- **保持期間**: 7日超の `agent_*.log` を自動削除
- **実装**: `agents/linux/src/services/log-rotator.ts`（macOS も同一）

## Agent ごとの全許可モード (#194)

- **Machine.skipPermissions**: DB カラム（Boolean, default false）
- **配信**: `server:connect:ack` / `server:config:update` の `skipPermissions` フィールド
- **Agent 側**: `canUseTool` の先頭（sessionApproved / approveAllMode の前）でチェック
- **AskUserQuestion 除外**: 質問は常にユーザーに聞く（skipPermissions の対象外）
- **WebUI**: Agent Settings モーダルにトグルスイッチ、`PUT /api/machines/:id/skip-permissions` API
- **リアルタイム反映**: WebUI で ON/OFF → `pushConfigUpdate()` → Agent に即時配信

## プロジェクト概要 Ask (#211)

チーム管理ページからエージェントにプロジェクト概要を問い合わせる機能。

- **DB**: `Project.description String?` カラム（概要テキスト保存用）
- **API**: `POST /api/projects/:projectId/ask-description` → `executeCrossProjectQuery()` で「概要を教えて」→ 回答を `Project.description` に保存
- **WebUI**: チーム名横「Ask 📋」ボタン → 全オンラインメンバーに並列リクエスト → メンバー行下に表示
- **設計判断**: 概要は DB に永続化。次回表示時は API から取得、Ask ボタンで再取得可能。60秒タイムアウト

## クロスプロジェクトループ防止 (#211, #294)

同一マシンから同一ターゲットへの自己送信ループを防止。

- **検出**: `ask-member`/`teamexec-member` で同一マシン → 同一ターゲットの直近5分以内のセッション数をカウント
- **閾値**: 3回以上で HTTP 429 拒否
- **表示**: `/api/agent/members` に `isSameMachine` フラグ、ask.sh で `[自マシン]` マーク
- **設計判断**: 送信自体はブロックしない（nim → devrelay のような正当な同一マシン間通信を許可）。閾値で異常検知

### 宛先の事前登録を強制 (#295)

宛先は **Team に登録されたプロジェクトだけ**。許可集合＝ `/api/agent/members` が返すもの（発信元マシンと同じ Team のメンバー）。

- **サーバーが最終防衛線**: `document-api.ts` の `checkCrossTargetAllowed()` を ask/teamexec 両エンドポイントで実行し、未登録は 403。
  判定クエリは members エンドポイントの絞り込みと**同形**にすること（一覧と許可判定がズレると「見えるのに送れない／見えないのに送れる」が起きる）
- **フォールバックを作らない**: 旧 `ask.sh` は未ヒット時に `/api/agent/inventory`（ユーザーの全プロジェクト）へフォールバックしていた。
  こういう経路は許可リストを無効化するので置かない
- **チャット側も同じ許可集合**: `command-handler.ts` の `resolveCrossTargetByName()`。発信元マシンが曖昧なため
  「ユーザー所有 Team のメンバー全体」を許可集合とし、複数一致は候補提示で中止
- **移行措置**: Team を 1 つも作っていないユーザーのみ従来どおり全許可（`legacy: true` でログに警告）。1 つ作れば厳格モード
- **同一マシン上の別プロジェクトも登録必須**: 31 プロジェクト載っているマシンがあり、無条件許可ではノイズが戻るため

### マシン跨ぎのピンポン対策 (#294)

#211 の同一マシン限定ガードでは **A→B→A のマシン跨ぎ往復**を止められず、2026-08-13 に teamexec が
8 分で 30 ホップ超える暴走を起こした（同名の `pixblog` が 16 台に存在し、本番 DB を持たない Windows 機へ
実行依頼が飛び、実行不能なので送り返される、を繰り返した）。以下を多層で追加（`document-api.ts`）。

- **ホップ制限（本命）**: `findInflightTeamExec()` で発信元マシンに実行中（65分窓）の `teamexec_*` セッションがあれば 429。
  teamexec の転送を禁止＝**ホップ深さを 1 に固定**する。ask（読み取り専用）は転送を許可（B が C に事実確認する正当用途があるため）
- **マシン横断レート制限**: teamexec は同一ターゲット 5 回/5分・ユーザー全体 12 回/5分、ask は 8 回・20 回で 429。
  ユーザー全体の閾値は「同一ターゲットで弾かれた AI が宛先を変えて回り続ける」逃げ道を塞ぐためのもの（実際に wprewriter-agent へ飛び火した）
- **429 文面に `NO_RETRY_NOTE` を必ず付ける**: AI はエラーを**文面を変えた再送**で回避しようとするため、
  「同じ依頼を文面を変えて再送しないでください。ユーザーに報告して停止してください」を明記する
- **起動時スイープ**（`index.ts`）: `teamexec_`/`crossquery_` の `status='active'` を `ended` に。
  これらは HTTP リクエストの生存期間しか意味を持たず、取り残されるとホップ判定が誤検知する
- **宛先解決の厳格化**（`skill-manager.ts` linux/macos）: ask.sh は 完全一致 > online > 同一マシン の順に絞り、
  **複数残ったら自動選択せず候補一覧を出して exit 1**（`--machine <マシン名>` で指定）。
  「先頭一致を黙って採用」は同名プロジェクトが複数マシンにある環境で暴走の起点になる
- **調査の勘所**: `Message.sourceProjectName` で送信元→宛先のホップを追跡できる。
  `BuildLog #N created for X` がプロジェクト交互に出ていたらピンポンを疑う

## クロスプロジェクト承認中継 (#210)

teamexec/crossquery で発信元タブにも承認カードを表示する仕組み。

- **参加者コピー**: `document-api.ts` の teamexec/ask-member エンドポイントで、発信元マシンのアクティブセッション参加者を一時セッションに `addParticipant()` でコピー
- **originProjectId**: `handleToolApprovalRequest()` で `teamexec_`/`crossquery_` セッション検出 → 発信元プロジェクト ID を取得 → ペイロードに追加
- **WebUI フィルタ**: `.filter(a => ... || a.originProjectId === activeTabId)` で発信元タブにも承認カード表示
- **設計判断**: ターゲット側にも引き続き表示（Web 全クライアントフォールバック）。どちら側からでも承認/拒否可能

## crontab PATH 修正 (#210)

crontab `@reboot` エントリで環境変数が子プロセスに継承されない問題の修正。

- **原因**: `PATH=... cd ...` だと PATH が cd にしか適用されず、`node` の `process.env.PATH` に含まれない
- **修正**: `export PATH=...; cd ...`（export + セミコロン追加）
- **install-agent.sh**: 新規デプロイ時に正しい形式で登録
- **Agent update**: `handleAgentUpdate()` の buildSteps に sed 修正ステップ追加。`u` コマンドで既存 crontab も自動修正

## プロジェクト検出マーカー (#192, #255)

`looksLikeProject()`（内部で `detectProjectMarker()` を呼ぶ）で以下のマーカーを検出:
1. `CLAUDE.md` ファイル（従来・最優先）
2. `.xcodeproj` ディレクトリ（iOS/macOS 開発）
3. `pubspec.yaml`（Flutter/Dart。#255 で追加）
4. `settings.gradle` / `settings.gradle.kts`（Android/Gradle。#255 で追加）

### 生 `flutter create` 対応（#255）
- **背景**: 対象マシン上の Claude は `devrelay-create-project` スキルを使わず素の `Bash: flutter create` を実行することがある（スキル使用を強制できない）。素の生成物は CLAUDE.md を置かないため、#254 まではマーカー 1・2 だけでは認識されず一覧に現れなかった
- **CLAUDE.md 自動配置**: `autoDiscoverProjects()` がマーカー検出で**新規登録した**プロジェクトに CLAUDE.md が無ければ `ensureAutoClaudeMd()` で最小限のもの（検出タイプ付き）を自動生成する。「作成したプロジェクトには CLAUDE.md 必須」ポリシーを維持。既存プロジェクトは上書きせず、書き込み失敗は warn ログのみで登録は継続（非致命的）
- **top-level 検出の副次効果**: pubspec.yaml マーカーにより Flutter プロジェクトが top-level で検出されて再帰スキャンが止まるため、`<app>/ios/Runner.xcodeproj` や `<app>/macos` サブフォルダが誤ってプロジェクト登録される潜在バグも防げる

### exec 完了時の自動再スキャン（#255）
- `connection.ts` の `rescanProjectsAndSync(config)` が projectsDirs を再スキャン → `loadProjects` → `sendProjectsUpdate` を実行（scaffold ハンドラと同じ 3 ステップを関数化）
- 呼び出しは **exec モードの AI 実行完了時のみ**（`isComplete && isExecTriggered`。通常経路 + --resume リトライ経路の 2 箇所、linux/macos とも）。plan モードでは走らない（プロジェクト作成は exec で起こるため）
- これにより「flutterアプリ作って」→ exec 完了と同時に一覧へ反映される（Agent 再起動不要）。Server 変更なし（既存 `agent:projects` 同期を利用）

## Manager（オーケストレーター）機能 (#240)

案B（オーケストレーター Agent + スキル）。Manager は通常プロジェクト上の Claude Code として動作し、既存の ask/teamexec/Plan-Exec を再利用する。

### API 設計
- **`/api/agent/inventory`** は Team に依存しない全プロジェクト一覧。`userId` で Machine → Project を引く
  - `/api/agent/members` は Team ベースのメンバー一覧（ask-member 用）として分離
  - 理由: Manager は全プロジェクトを見たいが、Team 登録に依存すると Manager プロジェクト自体を全 Team に入れる運用が必要になり煩雑
- **`/api/agent/scaffold`** は WS `server:scaffold:create` → `agent:scaffold:created` で Agent に雛形作成を指示
  - `pendingScaffolds` Map で応答待ち（5 分 timeout）、testflight-manager と同じバリデーションルール

### スキル構成
- `devrelay-list-inventory`: inventory API 呼び出し（Team 不要の全一覧）
- `devrelay-create-project`: scaffold API 呼び出し（テンプレート展開）
- `devrelay-ask-member`: 既存流用（質問 / exec 委譲）。**inventory フォールバック付き** — `/api/agent/members` で見つからなければ `/api/agent/inventory` で再検索するため Team 未登録プロジェクトにも問い合わせ可能
- Agent 起動時に `ensureSkillFiles()` で 4 スキル全て自動生成

### 接続プロジェクト方式（Remote Command Forwarding）
- teamexec 成功後、ターゲットを `UserContext.lastRemoteProjectId` に記憶
- `handleExec()` 冒頭で `lastRemoteProjectId` があれば `handleTeamExec()` に転送（`e` / `w` 両方対応）
- `d` / `disconnect` コマンドで接続解除 → 以降の exec は自身のプロジェクトに戻る
- 新しい teamexec が走ったら接続先が上書きされる
- 転送対象は exec 系（`e`, `w`）のみ。`p`, `x`, `s` 等の管理コマンドは転送しない

### v1 スキップ項目
- `UserSettings.manager_project`（ルーティング未実装のため不要）
- `scaffoldDir` config（`projectsDirs[0]` をデフォルト使用）
- route-resolver フック（ルーティング機能自体が未実装）

## scaffold テンプレート（#254）

#240 の `vite-react-web` 単一テンプレートを、モバイル/マルチプラットフォーム対応の 5 テンプレートに拡張。

### テンプレート一覧

| ID | 生成方法 | 対応 OS | 要ツール |
|----|---------|--------|---------|
| `vite-react-web` | 静的ファイル + `npm install` | 全 OS | なし |
| `flutter-app` | `flutter create --project-name <snake> --org com.devrelay .` | 全 OS | `flutter` |
| `android-kotlin` | 静的 Gradle Kotlin DSL 展開 + `gradle wrapper`（任意） | 全 OS | なし |
| `xcode-swiftui` | `project.yml` 展開 → `xcodegen generate` | **darwin のみ** | `xcodegen` |
| `empty` | CLAUDE.md + .gitignore のみ | 全 OS | なし |

### 設計判断
- **単一ソース**: テンプレートの id / os / requiredTool は shared `SCAFFOLD_TEMPLATE_DEFS`（`constants.ts`）で一元管理。サーバー検証・スキル SKILL.md/create.sh 生成が全てこれを参照する（重複定義を排除）
- **OS 自動制限**: サーバー `document-api.ts` が `Machine.managementInfo.os` を見て、テンプレートの `os` 配列に含まれなければ 400 で拒否（例: Linux マシンに `xcode-swiftui` を指定 → 「macOS マシンでのみ使用できます」）
- **CLI ジェネレータ方式**: `flutter` / `xcodegen` はマシンにインストール済み前提。Agent 側 `commandExists()`（which/where）で検出し、未検出時は `agent:scaffold:created` で `ok: false` + `brew install` 等の案内を返す（生成前にフェイルファスト）
- **CLAUDE.md 必須配置**: 全テンプレートで CLAUDE.md を後置きする（CLI ジェネレータ実行後）。`looksLikeProject()` が CLAUDE.md 検出ベースのため、これがないと作成直後に DevRelay へ認識されない（生の `flutter create` だけでは認識されない事故があった）
- **flutter プロジェクト名**: ハイフン不可のため `--project-name` には `name.replace(/-/g, '_')` を渡す（ディレクトリ名は指定名のまま）
- **テンプレート実体は Agent 側のみ**: `SCAFFOLD_TEMPLATES` レジストリ（`agents/<os>/src/services/scaffold-templates.ts`）に `kind: 'files' | 'command'` + `requiredTool` / `buildCommand` / `postCommand` / `postInstall` で構造化。npm install ハードコードを廃し per-template 化。サーバー `web-templates.ts` は二重管理を避けるため未参照

### macOS Agent への移植
- `xcode-swiftui` は macOS 専用のため、scaffold 機能一式（connection.ts の `server:scaffold:create` ハンドラ + handleScaffoldCreate + commandExists、scaffold-templates.ts、skill-manager.ts の `devrelay-create-project` スキル生成）を linux から macOS Agent へ移植。テンプレート内容は linux と同一

## Flutter 実機デプロイスキル `devrelay-flutter-deploy`（#266）

Flutter アプリを USB 接続された実機（iPhone/Android）にチャット経由でビルド＆インストールするスキル。`flutter run --release` の手打ち（NoMachine 経由）を排除する。GUI 案（flutter-manager）は中止し、DevRelay 標準スキルとして整備。

### 設計判断
- **ローカル実行スキル = サーバー API 不要**: docs/ask-member/create-project スキルは DevRelay サーバー API を叩くため `serverUrl`/`token` を埋め込むが、flutter-deploy は `flutter` コマンドをマシン上でローカル実行するだけなので serverUrl/token 不要。`generateFlutterDeployScript()` は**引数なし**。これによりサーバー・DB・shared の変更ゼロ、Agent の再ビルドのみで完結
- **マシン共通配置の活用**: スキルは `~/.claude/skills/` に置かれマシン単位で共有されるため、同一マシン上の全 Flutter プロジェクトのセッションから利用可能（プロジェクトごとの登録不要）
- **iOS = macOS のみ / Android = 全 OS**: `targetPlatform` が `ios` かつ `uname != Darwin` ならエラー終了。Android は Windows/macOS/Linux で `flutter build apk` → `flutter install`
- **非対話ビルド**: `flutter run`（対話型で終了しない）は使わず `flutter build ios|apk` → `flutter install -d <id>`。`--flavor`/`--dart-define` は build にパススルー、install は flavor のみ渡す（install は dart-define を受け付けないため）
- **デバイス解決**: `flutter devices --machine` の JSON を jq でパースし、`emulator == false` かつ `targetPlatform ^(ios|android)` の実機のみ対象。`--device` は name/id への大文字小文字無視の部分一致（se3 → iPhoneSE3）。0件 → USB 接続ガイダンス、複数 → 候補列挙
- **bash 3.2（macOS 標準）互換**: 空配列 + `set -u` で `${arr[@]}` が unbound エラーになる問題を空安全イディオム `${arr[@]+"${arr[@]}"}` で回避。TS テンプレートリテラル内は `\${` エスケープが必要
- **Windows は linux 版で自動カバー**: Windows CLI 機は `agents/linux` を実行しているため linux 版 skill-manager に入れれば自動配布される（Git Bash で .sh 実行）。Electron GUI 版 `agents/windows` は skill-manager が存在せず対象外
- **対象ファイル**: `agents/{linux,macos}/src/services/skill-manager.ts` の 2 ファイルのみ（定数 + `generateFlutterDeploySkillMd()` + `generateFlutterDeployScript()` + `ensureSkillFiles()` への writeFile 追加）

## エンタープライズ統制 v2 — manager ロール + コマンド発行ゲート（#268）

#264（Organization v1: admin/member 2ロール）の上に統制を追加。admin/manager/member の3ロールと「担当マネージャー未割当の member はコマンド発行不可」という deny-by-default の統制を実装。

### 設計判断
- **単一チョークポイントでゲート**: 全プラットフォーム（Discord/Telegram/WebUI）のコマンドは `command-handler.ts` の `executeCommand()` を必ず通るため、その冒頭に `checkCommandPermission(userId)` を1箇所置くだけで統制が効く。MCP のみ別経路なので `mcp/tools.ts` の書き込み系ツール（`submit_instruction`/`approve_implementation`）にも同じゲートを追加
- **ゲートロジック（`services/org-control.ts`）**: 組織未所属＝許可 / admin・manager＝許可 / member＝`ManagerAssignment.count({memberUserId})≥1` で許可、0 なら理由付き deny。**admin は暗黙的に全 member を監督するがゲート判定には数えない** — 「必ず明示的に manager を割り当てる」統制を厳密に守るため。緩めたい場合はここで admin も許可条件に含める
- **未リンクユーザーは統制対象外**: Discord/Telegram で PlatformLink 未リンクのユーザーは User.id を特定できないため従来どおり素通し。統制は WebUI ログインユーザー（User.id 解決可能）基準
- **担当割当は admin のみ編集**: manager の自己割当は不可（統制の実効性維持）。`PUT /org/members/:userId/managers` は全置換で、候補が同組織の manager/admin であることを検証
- **role 変更時の割当掃除**: manager→他ロールでその人の担当割当を削除、member→他ロールでその人が担当される側だった割当を削除（無効な割当を残さない）
- **会話履歴は既存流用**: `GET /api/conversations` に `?userId=` を追加し、本人/同組織admin/担当manager のみ許可（他は 403）。manager は ConversationsPage のドロップダウンで担当ユーザーを切替
- **可視化**: admin のメンバー表で未割当 member に ⚠️ バッジ（＝コマンド発行不可状態）を表示し、監督者の付け忘れに気づけるようにする
- **DB DDL の適用**: shadow DB 破損で `prisma migrate dev` 不可 → psql 直実行で `ManagerAssignment` を CREATE + FK + index、information_schema で検証（`prisma db execute` は heredoc の DDL が反映されないケースがあり psql が確実）
- **対象ファイル**: server=`schema.prisma`/`services/org-control.ts`(新)/`services/command-handler.ts`/`mcp/tools.ts`/`routes/organization.ts`/`routes/api.ts`、web=`lib/api.ts`/`pages/SettingsPage.tsx`/`pages/ConversationsPage.tsx`（計9ファイル）。Agent/shared/Discord/Telegram 変更なし
- **v2 対象外**: ツール承認の manager 代行、コマンド事前承認フロー、監査ログ export、manager 階層（manager の manager）

## WebUI ローカライズと Settings ナビゲーション (#312, #313)

- **言語設定**: WebUI は `LanguageContext` を唯一の表示言語ソースとし、`en`（既定）/`ja` のみを受け付ける。`localStorage` の `devrelay-language` は初期表示のちらつき防止キャッシュ、`UserSettings.language` はサインイン済みアカウント間で同期する正本。未設定・不正値は必ず `en` にフォールバックする
- **文言と日時**: UI固定文言は `apps/web/src/i18n/messages.ts` に置き、表示側は `useLanguage().t()` を使用する。プロジェクト名・会話本文・API/Agentが返す生データは翻訳しない。日時・数値は選択言語のロケールを明示して整形する
- **Settingsタブ**: `general` / `ai` / `agent` / `integrations` / `organization` / `system` の6分類を `SettingsPage` の固定タブ定義に集約する。選択値は `?tab=` に反映し、`general` は既定としてクエリを省略する。不正値はGeneralとして扱う
- **状態保持**: Settingsのカテゴリ切替は条件レンダリングでアンマウントせず、`hidden` による表示切替にする。これによりAgreement、Allowed Tools、APIトークン発行直後の一時表示などをタブ移動で失わない。タブUIは `tablist` / `tab` / `tabpanel` と左右矢印・Home・End操作を維持する

## `w` コマンド（ラップアップ）の設計 (#288, #293, #304, #314)

`w` は「ドキュメント更新＋コミット/プッシュ」のワンショット exec。プロンプト実体は
`apps/server/src/services/command-parser.ts` の `export const W_COMMAND_PROMPT` 定数 1 箇所で、
`parseCommand()` Step 0.6 と `parseShortcut()` の `case 'w'` の両経路が参照する。

- **空振りガード (#288)**: 変更ゼロの作業ツリーでは「存在しないプランを推測せず『コミット対象の変更はありません』とだけ報告して終了」させる。これが無いと「プランをください」ループに陥る
- **非 git 対応 (#293)**: 冒頭で `git rev-parse --is-inside-work-tree` を判定して 2 分岐。非 git ではコミット/プッシュを行わず、会話履歴とディレクトリ内容から作業内容を把握して README.md / MEMORY.md を更新（無ければ新規作成）。他の .md は既存時のみ更新
- **設計判断**: 新規作成は README.md と MEMORY.md のみ（changelog.md・CLAUDE.md まで自動生成すると試用ディレクトリにノイズが増える）。git 側の文面は変更せず挙動不変。**どちらの分岐にも「対象が無ければ推測せず終了」のガードを置く**
- **`x` の実行済み判定は W_COMMAND_PROMPT から派生させる (#304)**: `command-handler.ts` の `handleClear()` は BuildLog.prompt の前方一致で「セッション内で `w` を実行したか」を判定し、未実行なら `x` 時に警告を出す。この判定プレフィックスを独自にハードコードすると `W_COMMAND_PROMPT` の書き換え時に追従し忘れて誤警告になる事故が **2 度**発生した（#86→#90、#293→#304）。そのため `command-handler.ts` は `command-parser.ts` から `W_COMMAND_PROMPT` を import し、`W_PROMPT_PREFIX = W_COMMAND_PROMPT.slice(0, 30)` の**派生**で判定する。`W_COMMAND_PROMPT` の冒頭を変える場合、この判定は自動追従するため個別修正は不要
- **Codex のみ danger-full-access (#314)**: Codex CLI の `workspace-write` サンドボックスは `.git/` をハードコードで read-only にするため、`w` の `git commit`/`git push` が `Unable to create '.git/index.lock': Read-only file system` で失敗する。`--add-dir` は `codex exec`（新規セッション）にのみ存在し `codex exec resume` には無いため resume 経由の `w` では使えない。対策として、サーバーが `customPrompt` を `W_PROMPT_PREFIX` 前方一致（同じ派生元）で判定し `isWCommand` フラグを `execConversation()` → Agent へ伝搬、Agent 側の Codex exec 分岐のみ `sandbox_mode="danger-full-access"` に切り替える（`w` 以外の通常 Codex exec は従来どおり `workspace-write`）。`w` のプロンプトはサーバー制御の固定文面（ユーザー入力ではない）であることを根拠に許容。SSH push のネットワークサンドボックス問題も `danger-full-access` で併せて解消される

## Agent 自動更新（サーバー主導）(#296)

Agent の更新を、手動 `u` と**同じプロトコル**（`server:agent:version-check` → `server:agent:update`）で
サーバーが自動的に叩く。実体は `apps/server/src/services/auto-updater.ts`。

- **Agent 側は変更しない**。これが設計の要。Agent 内にスケジューラを置くと「その仕組みを配るために全台へ手動 `u`」が必要になり、
  自動更新を入れる目的と矛盾する。既存プロトコルで足りる限り**サーバー側だけで完結させる**
- **トリガー**: Agent 接続時（30〜120 秒のランダム遅延）＋ 6 時間ごとのスイープ。オフライン機は次の接続時に拾われる
- **ゲート**（`evaluateAutoUpdateGates()` は I/O なしの純粋関数。単体検証できるよう分離してある）:
  グローバル kill switch → マシン単位 `autoUpdate` → 開発リポ除外 → 更新の有無 → 試行上限 → クールダウン 30 分 →
  bake time 120 分 → 作業中 → 同時実行 3 台。**skip 時は必ず理由をログに出す**
- **`isDevRepo` が未定義の古い Agent は「開発リポ扱い」に倒す**（誤って開発機を更新するより手動 `u` に委ねる方が安全）
- **失敗したら自分で止まる**: 同一コミットで 2 回失敗したら `autoUpdate=false` + `lastAutoUpdateStatus='failed:stale-dist'`。
  #256 の stale dist（git reset は成功するが dist が古いまま）で無限に再起動し続けるのを防ぐ。
  WebUI から再有効化すると試行カウンタもリセットされる
- **bake time の意図**: 壊れたコミットを push しても、2 時間以内に直せば艦隊には配られない
- **運用スイッチ（env）**: `DEVRELAY_AUTO_UPDATE_DRY_RUN=1` / `DEVRELAY_AUTO_UPDATE_ONLY=<machineId>` /
  `DEVRELAY_AUTO_UPDATE_DISABLED=1` / `DEVRELAY_AUTO_UPDATE_BAKE_MIN` / `DEVRELAY_AUTO_UPDATE_SWEEP_MIN` /
  `DEVRELAY_AUTO_UPDATE_INITIAL_SWEEP_MIN`

### ロールアウト停滞の教訓 (#297)

- **安全ゲート（bake time）とリトライ間隔（sweep）は必ずセットで設計する**。bake 120 分に対して
  sweep が 360 分だと、デプロイ直後の Agent 再接続バースト（connect トリガー）は bake 内で全 skip され、
  bake が明けた頃には接続済み Agent への再トリガーが無く、次の sweep（最大 6 時間後）まで沈黙する。
  → **初回 sweep をサーバー起動 5 分後に実行**（`startAutoUpdateSweep` の `setTimeout`）＋ **sweep を 30 分間隔**に短縮
  （bake より十分短くする）。sweep 終了時は `update/disable/skip` の内訳サマリを 1 行で出す
- **pending の滞留を可視化**: `reconcileLastAttempt` で 2 時間以上 pending のままなら `timeout:<detail>` に落とす
  （試行回数は変えない = #256 の暴走抑止はそのまま）

### バージョン更新状態の表示 (#299)

- version-check の結果（`localCommit/localDate/remoteCommit/remoteDate`）は、接続時・sweep・手動 `u` の
  **全経路が `handleVersionInfo()` に集約**される。ここは従来 promise を resolve するだけだったので、
  **`persistVersionInfo()` を 1 箇所足すだけで全経路の結果を `Machine` に永続化**できる（`Machine.localCommit`
  ほか 5 カラム）。`/api/machines` が派生値 `upToDate`（`local === remote`）を返し、Agents ページが色分け表示する
- **切り詰めと同じ発想**: DB へ書く前の変換（git `%ai` → DateTime のパース、通知本文のサロゲート除去）は
  **1 つの関数に集約**して二重処理・分断事故を防ぐ。通知は `packages/shared` の `truncateSafe()` を使う（#297）

### 二重起動と stale dist の実地教訓 (2026-08-14)

障害レポート: `doc/agent_noresponse_20260814.md`

- **自己更新機構のバグは、自己更新では直せない**。更新スクリプトを生成するのは Agent 自身なので、
  スクリプトの欠陥（kill 漏れ）を直しても、その Agent が**新しい dist で再起動するまで永久に旧スクリプトが使われる**。
  今回はビルドが 5 ヶ月失敗し続けていたため、`3d6a6ee`（#297）の修正が一度も適用されなかった。
  → **更新機構に触る修正は、対象機で dist が実際に更新されたかまで確認して初めて「入った」と見なす**
- **kill は `&&` の後ろに置かない**。`build && kill; sleep 1; nohup 起動 &` の形だと、
  ビルド失敗時に `&&` の短絡で **kill だけがスキップされ、起動は必ず走る** = 更新のたびに Agent が 1 つ増える。
  kill と起動は同じ区切り（`;`）で並べる
- **二重起動の症状は「重複メッセージ」ではなく「無応答」として出る**。サーバーは新接続時に旧 WebSocket を切断する
  （`agent-manager.ts:316`）ため、同一 machineId の 2 プロセスは約 1Hz で相互キックし続ける。
  この状態ではトラッカーを持つ接続と現在の接続がずれ、`sendToAgent FAILED (readyState=3)` と
  `No tracker found for session` で **AI 出力が黙って捨てられる**。
  ログにこの 2 つが並んで出ていたら真っ先に二重起動を疑う
- **`runningCodeStale` は「送られてこない」ケースを考慮する**。`auto-updater.ts` の
  `localCommit === lastAttemptCommit && !runningCodeStale` は、古い Agent が当該フィールドを送らないと
  `undefined` → `!undefined` が真になり **stale dist を「成功」と誤判定する**。
  任意フィールドで安全側に倒すなら `undefined` は `unknown` として別扱いにする（`isDevRepo` と同じ発想）
  → **#302 で対処済み**。`reconcileLastAttempt` を三値化（`false`=success / `true`=pending継続 / `undefined`=
  `success:unverified` で確定させず記録）。旧 Agent は commit が進んでも「未検証」のまま可視化される
- **git rev だけでは「動いているコード」を表せない**。version-check は `runningCodeMtime` も送っているので、
  `localCommit` と実行中コードのビルド時刻の乖離を可視化しないと、
  「サーバー上は最新なのに 5 ヶ月前のコードが動いている」状態を検知できない
  → **#302 で対処済み**。`Machine.runningCodeMtime`/`runningCodeStale` を新設し `persistVersionInfo()` で永続化、
  `/api/machines` で返却、Agents ページ Version 列に赤「⚠ 再ビルド漏れ」/ グレー「ⓘ ビルド状態不明（旧Agent）」バッジ表示
- **Agent の起動方式は機体ごとに 1 つに固定する**。この機体は crontab `@reboot` の nohup 起動が正で、
  pm2 に登録してよいのは `devrelay-server` のみ（`CLAUDE.md` に明記済み）

### `u` 自己更新が無音で失敗し stale dist を自己増殖させる罠 (#351, 2026-09-01)

- **PowerShell はコマンドが見つからないとき `$LASTEXITCODE` を更新しない**。直前に成功したコマンドの
  `0` がそのまま残り「exit=0」と誤記録される。ネイティブコマンドの実行前に必ず
  `$global:LASTEXITCODE = 0` でリセットしてから判定すること（`install-agent.ps1` は #328 で既に
  対応済みだったが、`u`（自己更新）フロー側の `connection.ts` には移植されておらず**非対称**になっていた
  ——同種の安全対策を入れた箇所は、兄弟プロセス（インストーラー vs 自己更新）にも横展開されているか
  必ず確認する）
- **コンソール無しプロセス（`wscript.exe`経由）は、失敗の出力先が無いので沈黙する**。
  `CommandNotFoundException` の stderr は誰にも読まれず消える。ログを `Out-File -Append` で
  取っていても、パイプに到達する前に例外で止まれば記録されない
- **「exit=0」の噓 × 存在チェックのみの成果物ゲート（#329）が組み合わさると自己増殖ループになる**:
  古い dist で動く Agent が `u` を実行 → 壊れた `update.ps1`（古い dist が生成）→ 依存コマンドが
  見つからない → 嘘の exit=0 → 存在チェックだけのゲートを素通り → 旧 Agent を kill → 同じ古い dist で
  再起動 → 次の `u` でも同じ壊れたスクリプトが再生成される。**`pm2 restart` を何度実行しても直らない**
  （サーバー側の変更は対象端末の dist に一切影響しないため）。この手のループを断つには
  「成果物が存在するか」ではなく「ビルド開始時刻より後に実際に書き換わったか」（`LastWriteTime` 比較）
  まで見る必要がある
- **`reconcileLastAttempt` の早期 return（`status !== 'pending'`）が回復不能なステータス残留を生む**。
  一度 `timeout:...` に落ちると、その後どれだけ健全な状態（`runningCodeStale=false` かつ
  `localCommit===lastAttemptCommit`）になっても照合が走らず `lastAutoUpdateStatus` が永久に残る。
  `MAX_ATTEMPTS_PER_COMMIT` の disable ゲートに近づいたまま放置されるため実害がある。
  → **#351 で対処済み**。`decideReconcileOutcome()`（外部 import ゼロの純関数）に判定を切り出し、
  `status` を条件にせず「成功の証拠（commit一致+stale=false）が揃っているか」だけで success を確定
  できるようにした（旧 Agent の `stale=undefined` ケースは従来どおり `status==='pending'` 限定の
  fail-safe を維持）

### トークン高止まり警告 (#300 / #321、#330 で廃止)

- **`w` と `x` の役割は別物**（今後も有効な運用知識）: `w`（wrap up）は exec マーカー＋ドキュメント更新・commit/push のみで、
  Claude SDK の resume セッション（`claudeResumeSessionId`）は**継続する** = cache_read（累積コンテキスト）は下がらない。
  実際にコンテキストを消して token を下げるのは **`x`（clear）**（`clearClaudeSessionId` で次回新規セッション化）
- 「応答が遅い」という体感の原因切り分けは、まず **DevRelay 側の指標（サーバー負荷・イベントループ・エラーログ・
  Agent 二重起動・レート制限）を先に全部シロにしてから**、AI ターン自体の指標（`Message.usageData` の
  `durationMs`/`usage.output_tokens`）を見る順序が有効（#321 の調査手順）
- 警告文のような sessionId しか持たない呼び出し元での言語解決は、既存の `resolveSessionLanguage(sessionId)`
  （#319）をそのまま流用する。「sessionId しか無いから新ヘルパーが要る」わけではなく、**既存ヘルパーが
  sessionId 引数を受けるなら常にそれを優先し、新設は本当に情報源が異なる場合
  （#320 の `pendingUpdateNotify` 等）に限る**
- ログのノイズ削減（`server:pong` の抑制）は実装コストがほぼゼロな割に、次の障害調査を大きく楽にする。
  「44% がハートビート応答」のような比率は `pm2 logs` を grep -c で数えるだけで分かるので、
  調査の一環として毎回チェックする価値がある
- **#330 で警告表示自体は廃止**（ユーザーが「効果が確認できない」と判断）。判定ロジック
  （`token-usage-warning.ts`・純関数 `evaluateTokenBloat`）と `DEVRELAY_TOKEN_WARN_*` env は削除済み。
  再導入する場合は git 履歴から `token-usage-warning.ts` を復元し、`agent-manager.ts` の
  `handleAiOutput`（isComplete 時）に呼び出しを 2 行戻すだけで元に戻せる

### MCP plan の skipPermissions 強制ON解消 (#332)

- **`forceNewSession` は resume 抑止のみを意味する**。権限（ツール自動承認の可否）は別フィールド
  `permissionPolicy`（`'interactive'` | `'strictReadonly'` | `'skip'`、enum不使用・String + JSDoc）で決める。
  #246 で「MCP submit はチャット参加者がいないので聞くな」という意図が「何でも許可しろ」に癒着し、
  `forceNewSession=true` → `skipPermissions=true` の連鎖ができていたのが根本原因（1 つのフラグに
  複数の意味を持たせると、後から見て意図が分からなくなり、想定外の副作用が生まれる典型例）
- **plan モードの実効的な抑止は `canUseTool` で行う。SDK の `permissionMode:'plan'` は write を止めない**。
  `sdk.d.ts` 上は "Planning mode, no execution of tools" と書かれるが、`allowedTools` は
  「auto-allowed without prompting」という許可ルールに過ぎず制限ではない（"To restrict which tools are
  available, use the `tools` option instead" と明記）。cli.js を機械的に走査しても `mode==="plan"` が
  `behavior:"deny"`/`"ask"` と同一分岐に現れる箇所は 0 件で、write 系の権限判定は plan 用の特別分岐を
  持たず通常どおり `canUseTool` の `"ask"` に落ちる。つまり **plan モードの実際の抑止は、SDK が生成する
  「書き込みしないでください」というプロンプト文への"お願い"のみ**であり、`canUseTool` 側で明示的に
  deny しない限りモデルは書き込みツールを呼べてしまう。`#303`（ExitPlanMode 自己解除）と同種の、
  「プロンプトで抑止しているつもりが実は callback 側の穴だった」パターン
- **strictReadonly の判定は allowlist 方式（deny-by-default）**: `PLAN_READONLY_TOOLS`（非 Bash の読み取り系、
  `packages/shared/src/constants.ts`）または `allowedTools`（Bash パターン、`Bash(cmd)`/`Bash(cmd *)`）に
  一致しないツールは、`skipPermissions` の値に関係なく聞かずに deny する。読み取り専用か判断に迷うツール
  （`Task`/`ToolSearch`/`TaskOutput`/`TaskStop`/`TodoWrite`/`WebFetch`/`WebSearch` 等）は deny ではなく
  **allow 側に倒す**方針（人間の承認判断）。判定の純関数（`matchesToolRule`/`isAllowedByRules`/
  `decidePlanPermission`）は `agents/linux/src/services/plan-permission.ts` に集約し、`ai-runner.ts` の
  重複実装を排除。**macOS は同一ロジックを別ファイルにローカルコピーで維持**（Agent の OS 別自己完結
  方針により、linux から import しない）
- **exec モードの権限挙動は一切変更しない**（人間が承認済みでフル権限が仕様）。修正時は
  `git diff` で exec モード `canUseTool` ブロックの diff が 0 行であることを毎回確認すること
- **サーバー側の permissionPolicy 組み立ては 1 箇所に集約**: `apps/server/src/services/permission-policy.ts`
  の `resolvePermissionPolicy(source)`（`'mcp'|'chat'|'exec'`）を `mcp/tools.ts`・`command-handler.ts`・
  `agent-manager.ts` の3箇所が呼ぶ。リテラル文字列を各呼び出し箇所に直書きすると将来の食い違いの元になる
  （#86→#90, #293→#304, #305→#306 と同種の分散同期漏れパターンの再発防止）
- **旧 Agent との互換性は fail-open**: `permissionPolicy` 未対応の旧 Agent は無視して従来どおり
  （`forceNewSession` ベースの skipPermissions 強制ON）動作する。fail-closed にするとサーバー更新直後に
  MCP plan が全滅するため、互換優先とした。**全マシンの `u` が完了するまでは MCP plan の実効的な
  読み取り専用強制は機体ごとにバラつく**ことを運用上認識しておくこと
- **Windows（Electron GUI）Agent は対象外**: CLI 引数方式で SDK の `canUseTool` を使わないため、
  そもそも本問題の影響を受けない（`u` も不要）

### plan strictReadonly のグロブ false positive 修正 (#333)

- **グロブはコマンド文字列の判定に一切使わない**。deny の原因は「グロブ文字そのもの」ではなく、
  (1) Claude Code ハーネスが未クォートのシェルメタ文字（`*` 等）を含むコマンドを自動承認せず
  `canUseTool` に落とすこと、(2) 落ちてきた後の旧判定（`matchesToolRule`）が「コマンド文字列全体の
  前方一致」であり、引数にパスやグロブが混じると `allowedTools` のプレフィックスと一致しなくなること、
  の2段階だった。修正は判定軸を「セグメント分割（`;`/`&&`/`||`/`|`/改行、クォート考慮）＋セグメントごとの
  先頭実行ファイル名（argv0）判定」に変更し、グロブそのものは deny 理由に一切しない
- **strictReadonly の allow 判定は「ユーザーカスタム `allowedTools` ∪ `DEFAULT_ALLOWED_TOOLS`（対象OS）の
  読み取り系ルール」の和集合で行う**（人間承認時の必須要件）。カスタムリストが default より緩い方向の
  差分はそのまま尊重するが、default にあってカスタムに無い読み取り系ルールを欠落扱いにしない。和集合は
  `decidePlanPermission` 内部で毎回動的に計算し、渡された `options.allowedTools` 自体は書き換えない。
  この方針は **strictReadonly（plan）専用**であり、interactive / exec の `allowedTools` 解決には適用しない
- **複合コマンド（`;`/`&&`/`||`/`|`）は全セグメントが allow の場合のみ allow**。1つでも deny なセグメントが
  あれば reason を `planPolicy:compoundCommand` に丸める。`$(...)`/バッククォート/`<(...)` のコマンド置換は
  中身を検査できないため常に deny（`planPolicy:compoundCommand`）
- **書き込みリダイレクト検出は fd 複製（`2>&1`）を誤検知しないこと**。`>` の直後が `&` なら書き込みとは
  みなさない。この区別を忘れると `ls -la doc 2>&1` のような無害な読み取りコマンドまで deny してしまう
- **旧実装の抜け穴（前方一致による書き込み許可）を回帰テストで固定**: `git log --oneline > /tmp/x` は旧
  `matchesToolRule`（`Bash(git log *)` の前方一致）では allow されてしまっていた。新判定ではリダイレクト
  検出が argv0 判定より先に走るため deny になる。`agents/linux/tests/plan-permission.test.mjs` に
  この具体的な旧脆弱性の回帰テストとして残してある
- **`ToolApproval.reason`・deny メッセージには具体的な判定根拠を必ず載せる**（`planPolicy:notInAllowlist` /
  `planPolicy:writeTool` / `planPolicy:compoundCommand` の3分類 + 日本語 `detail`）。`'planPolicy'` の一語
  だけでは deny 原因の切り分けに実機ログ調査が必要になり運用コストが高い（本サイクルの発端そのもの）
- **副次発見1（`UserSettings.allowed_tools_*` にカスタム保存があると `DEFAULT_ALLOWED_TOOLS_*` への追加が
  一切効かない問題）の一般解は未実装**。本サイクルは strictReadonly 判定側で和集合を取ることで症状を
  回避したが、カスタム保存自体（WebUI Settings 経由の `allowed_tools_linux`/`allowed_tools_windows`）を
  diff ベースで更新する等の恒久対応は別サイクルで検討する

### Devin ATIF パーサ: 「構造化データ抽出」と「表示文言組み立て」をファイルで分離 (#361, 2026-09-05)

- **`devin-atif.ts`（純関数、`tChat()` を呼ばない）と `ai-runner.ts`（表示整形、`tChat()`/`console.*`/`log.*`
  を呼ぶ）を分離**したことで、3 OS で `devin-atif.ts` を byte-for-byte 同一にできた。従来
  `summarizeAtifEntry()` は `ai-runner.ts` 内のローカル関数だったため OS ごとの `console.*` vs `log.*` の
  流儀差が混入し、3 OS 同一化ができていなかった。**「ロジックと表示を同じファイルに書かない」は、複数 OS
  でコードを複製する必要があるこのリポジトリ特有の設計指針として今後も踏襲する**
- **ATIF-v1.7 の実キーは `steps`（`messages` ではない）**。`tool_calls[].function_name` +
  `arguments.command` を抽出対象とし、レガシー形（`tool_name`/`tool`/`name`）にもフォールバックする。
  `observation.results[].content` は **絶対に読まない**（AI の内部観測ログをチャットに漏らさない方針、
  漏洩ガードテストで担保）
- **ATIF は「ターン終了時に一括書き出し」される仕様**であるため、ライブポーラーは ATIF が出現するまで常に
  parse 失敗し続ける。つまり `maxSteps` コストガード（#277）は **ATIF 経由では原理的に機能しない**。
  「誤カウントの是正」と「ガードの復活」は別物であることを混同しないこと（起動時1回だけ console 警告で
  ユーザーに `maxRuntimeMinutes` の利用を促すのみ）
- **`contextWindow` は意図的にカタログへ追加しない**。Codex はハードコード `200000` を持つが、Devin の
  実際のコンテキスト長は ATIF から取得できず、消費者（`apps/server`/`apps/web`）も存在しないため、嘘の
  値を書かない方針を優先した
- **`AiUsageData.usage?: Record<string, number>` への代入は fresh object literal でなければならない**。
  named interface（index signature 無し）由来の値をプロパティアクセス経由でそのまま代入すると TS2322
  になる（fresh object literal には暗黙の index signature が合成されるが、変数経由の値には合成されない
  という TypeScript の仕様）。`{ ...source }` のスプレッドで fresh literal 化すれば解消する

### Devin プランモードの「無言で途中終了」と `.svn` 洪水の解消 (#362, 2026-09-05)

- **DevRelay の調査系スキル（`devrelay-list-inventory` 等）はすべて bash スクリプトであり、
  プランモードの `Exec(**)` 一括 deny は「書き込み阻止」ではなく「DevRelay 自身のスキルを丸ごと殺す」**
  という副作用を持つ。プランモードの権限は「ツール種別（Exec/Write）」ではなく「そのコマンドが
  読み取り専用かどうか」で判定すべきだった。#333（Claude 側 `decidePlanPermission`）は最初からコマンド
  単位で判定していたのに対し、Devin だけ `--config` の `permissions.deny` が `Exec(**)` 一括だったのが
  食い違いの原因。今回は `deny` から `Exec(**)` を外し `--permission-mode auto`（Devin 自身の
  「安全と判断したツールのみ自動承認」判定）と併用する多層防御に変更、`Write(**)` の deny は維持したまま。
  **`--config` と `--permission-mode` の併用セマンティクスは実機未計測**のため、キルスイッチ
  `DEVRELAY_DEVIN_PLAN_EXEC_DENY=1` で即座に旧動作（Exec 全 deny）へ戻せるようにしてある
  - **【#363 で訂正】上記の記述は不正確だった**。`Exec(**)` は元々一度も機能していなかった
    （`Exec()` はプレフィックス一致で `Exec(**)` は無効なルールと公式ドキュメントに明記されており、
    「deny から `Exec(**)` を外した」こと自体は何も変えていなかった）。また `--permission-mode auto` の
    「安全と判断したツールのみ自動承認」という説明も誤りで、正しくは**読み取り専用ツールのみ自動承認**
    （シェル実行=Exec は対象外）。したがって #362 時点では allow にも deny にも一致する Exec ルールが
    一つも無く、DevRelay 自身のスキル呼び出しは相変わらず「ルール不一致→承認待ち→非対話モードで無言終了」
    のままだった。#363 で `devin-plan-config.ts` により明示的な Exec allow/deny プレフィックス一覧を
    導入し、かつ対応していれば `auto` ではなく `smart`（安全性を自動判定して実行）を優先するよう修正した。
    詳細は下記「Devin プランモード『ツールが許可されず返事が返ってこない』の根治 (#363)」節を参照
    - **【#364 Phase1 で再訂正】`smart` 優先はその後撤回した**。Phase0.6 実機実測で `smart` はサーバー側都合で
      使えないことがあり（5回中5回、`Warning: Smart permission mode is not available. Falling back to normal.`
      と警告して黙って `normal` にフォールバック）、`--help` probe ではこの可用性を判定できないため、
      #364 Phase1 で既定を無条件 `auto` に戻した（詳細は「Devin CLI 統合」節を参照）
- **【#364 Phase0.5 で訂正】Devin の非対話 deny は無言ではない**——実際には
  `warning: rejected a tool call that requires confirmation. proceeding without it.`（新パターン、旧パターンは
  `A tool was rejected by the user`/`rejecting tool ... that requires confirmation`）という警告テキストを出力
  してから exit 0 する（#347 Phase0 時点の「拒否テキストを一切出さず exit 0 で終わる」という前提は誤りだった）。
  ただしこの訂正後も実害は残っていた。この性質により
  「ツール呼び出しで deny されて終わった」ターンは、既存の空応答検知（`devinPlanToolRejected`、
  `fullOutput.trim().length===0` が発火条件）を素通りする——deny される**前**に前置き1文を出しているため
  `fullOutput` が非空になり、既存の自動リトライ条件に一度も一致しない。これは #347 の設計上の穴であり、
  今回追加した `endedWithoutAnswer(steps)`（`devin-atif.ts`、最後のステップが `tool !== null` で終わって
  いるか＝そのあとの AI テキスト応答が存在しないか）は**この穴を検知するだけ**の別軸のチェックとして
  追加した。**既存の `devinPlanToolRejected` の判定ブロックは 1 バイトも変更していない**
  （`git diff` で当該ブロックの `[+-]` 行が 0 であることを毎回確認すること）。自動リトライはしない
  （config を外すと読み取り専用保証が緩むため、#347 の設計意図に反する）方針も維持
- **`fs.watch` の除外リストはディレクトリ名ベースであり VCS の種類を網羅する必要がある**。既存の
  `.git|node_modules|...` に `.svn`/`.hg`/`.bzr`/`CVS` を追加しただけで、SVN 作業コピー
  （`.svn/pristine/**` に数百ファイルが分散する構造）のような「同一ファイルの更新ではなく大量の異なる
  ファイルが短時間に更新される」パターンには**既存の「同一ファイル 10 秒スロットル」は無力**。
  今回追加したターンあたりの通知上限（既定 20、`DEVRELAY_DEVIN_FILEWATCH_MAX` で上書き可）は
  スロットルとは独立した別の防御層として設計した。上限到達時は「黙って打ち切る」のではなく
  `devin.fileWatchTruncated` を1回だけ出す（#325 静かなフォールバック禁止）
- **`isNoisyChangedPath()` は `(^|\/)(...)(\/|$)` の境界アンカーを持つため `.gitignore`/`.hgignore`
  のような「ディレクトリ名と同じ接頭辞を持つファイル」を誤って除外しない**。VCS 系の除外パターンを
  追加・変更する際は、この境界ケースを回帰テストに必ず含めること（`devin-file-watch.test.mjs`）

### Devin プランモード「ツールが許可されず返事が返ってこない」の根治 (#363, 2026-09-05)

- **#362 は方向としては正しかったが不完全だった**。`Exec(**)` は元々一度も機能していなかった（`Exec()`
  はプレフィックス一致で `Exec(**)` は無効なルールと公式ドキュメントに明記）ため、#362 の「deny から
  `Exec(**)` を外す」は実質何も変えておらず、かつ「`--permission-mode auto` は安全と判断したツールを
  自動承認する」という説明も誤りだった。実際は **`auto` は読み取り専用ツールのみを自動承認し、シェル実行
  （Exec）は対象外**（`devin --help` 逐語実測）。この二重の誤解により、DevRelay 自身の調査系スキル
  （`devrelay-list-inventory` 等、実体は bash スクリプト）は allow にも deny にも一致するルールが無いまま
  「承認待ち→非対話モードでは無言終了」を #260 から #362 まで通して踏み続けていた
- **新設計**: 新規純関数モジュール `devin-plan-config.ts`（`agents/{linux,macos,windows}/src/services/`、
  3 OS byte-for-byte 同一・外部 import ゼロ、`devin-file-watch.ts`/`devin-atif.ts` と同じ流儀）に
  `buildDevinPlanConfig(opts)` と `resolveDevinPlanPermissionMode(caps, opts)` の2純関数を集約。
  `buildDevinPlanConfig()` は `strictExec=false`（既定）のとき `allow=['Read(**)', ...Exec 許可
  プレフィックス]`（`PLAN_READONLY_BASH_COMMANDS` 由来の読み取り専用コマンド + `git log`/`git status`/
  `git diff`/`git show`/`git branch`〔`git` 単体は許可しない、`git push` を巻き込まないため〕+
  DevRelay スキルディレクトリ配下の bash 実行を通す4パターンのプレフィックス〔クォート有無・POSIX/Windows
  パス区切りの揺れに対応〕）、`deny=['Write(**)', ...Exec 拒否プレフィックス]`（`PLAN_WRITE_BASH_COMMANDS`
  由来の書き込みコマンド + `sudo`）を生成する。`strictExec=true`（キルスイッチ）のときは
  `allow=['Read(**)']`/`deny=['Write(**)']` のみで `Exec(**)` という無効な文字列は**二度と出力しない**
  （回帰テストで担保）
- **`resolveDevinPlanPermissionMode()`**【#364 Phase1 で既定を再訂正】: `--permission-mode` 自体が非対応なら
  `null`（引数を付けない）。#363 時点では対応していれば既定で `smart` を優先していたが、#364 Phase0.6 の
  実機実測で `smart` はサーバー側都合で使えないことがあり（5回中5回、`Warning: Smart permission mode is not
  available. Falling back to normal.` と警告して黙って `normal` にフォールバック）、`--permission-mode` の
  選択肢に `"smart"` が現れるかを見るだけの `--help` probe（`permissionModeSmart` フィールド）ではこの実際の
  可用性を原理的に判定できないと判明したため、#364 Phase1 で `strictExec`/`permissionModeSmart` の値に関わらず
  既定を無条件 `auto` に変更した。`DEVRELAY_DEVIN_PLAN_PERMISSION_MODE=auto|smart` で明示上書き可能（envOverride
  は既定判定より優先、従来どおり最優先のまま）
- **`probeDevinCapabilities()` のキャッシュ変数の型注釈を追従させ忘れる罠（#347 で3 OS全滅を起こした既知の
  罠）に今回も要注意**——`permissionModeSmart: boolean` を戻り値型に追加する際は、関数自身の返り値型注釈
  だけでなく**モジュールレベルのキャッシュ変数 `devinCapabilitiesCache` の型注釈にも必ず追従させる**こと
- **キルスイッチの整理**: `DEVRELAY_DEVIN_PLAN_EXEC_DENY=1`（`strictExec`）は Exec 許可/拒否リストを
  一切生成せず `--permission-mode auto` のみを使う、#260〜#362 の壊れていた挙動と等価な状態に戻す。
  `devinPlanToolRejected`（#274/#329/#344 の空応答自動リトライ）と `endedWithoutAnswer()`（#362 の無言
  途中終了検知）は本サイクルで**1 バイトも変更していない**——真因を直せば発火不要になるだけで、トリガ拡張
  は Devin の二重課金リスクがあるため意図的にスコープ外とした
- **【#364 Phase0.6 で実測確定】`Exec()` はトークン単位の前方一致であり、文字列の前方一致ではない**。
  実機実験（手書き `allow:["Exec(git status)"]` 等）で確定した挙動: `Exec(git status)` は
  `git status --short` のようにコマンドの**先頭トークン列が完全に一致し、後続に自由な引数が続く形**なら
  一致するが、`Exec(bash ~/.claude/skills)` のように2番目のトークンの**途中で切れた**ルールは
  `bash ~/.claude/skills/.../list.sh` に対して**決して一致しない**（`decision=None`）。`Exec(bash)`
  （1トークンのみ）は後続の任意のスクリプトパスに一致する。この事実により、`buildSkillExecPrefixes()`
  （#363、`devin-plan-config.ts`）が生成する4変種のスキル許可ルールは、引用符の閉じ忘れ以前に
  **すべて絶対パスの断片であり原理的に永久に不一致**、かつ Devin が実際に実行するのは SKILL.md に
  書かれた**チルダ形**（`bash ~/.claude/skills/...`）のため絶対パスのルールとは最初から別物だった
  （＝真因A、#364 Phase0.6。1-B として次サイクルで修正予定、本サイクル=Phase1では未着手）
- **【#364 1-B で真因A を修正】`buildSkillExecPrefixes()` を削除し、`skill-manager.ts`（3 OS のうち
  `agents/{linux,macos}`、`skillManager.ts` 自体を持たない windows は対象外）に単一情報源
  `SKILL_INVOCATIONS`（各スキルの `name`/`script`/`readonly`）を新設した。ここから
  `buildSkillInvocationCommands(opts?)`（呼び出し側が実際に Exec 許可へ渡す**完成形のコマンド文字列**
  ——チルダ形が既定、`skillsDir` 指定時は POSIX 絶対パス版（引用符あり/なし）、`platform:'win32'` 指定時は
  さらにバックスラッシュ版（引用符あり/なし）も追加、パス途中で切れることは構造的に発生しない）と
  `getSkillMarkdownBodies()`（各スキルの SKILL.md 本文、テスト用）の2関数を導出する。`devin-plan-config.ts`
  （3 OS byte-for-byte 同一）は `DevinPlanConfigOptions.skillsDir: string` を廃止し
  `skillExecCommands: readonly string[]` を受け取るだけの薄い形に変更——呼び出し側
  （`ai-runner.ts`）が `buildSkillInvocationCommands()` の戻り値をそのまま渡し、各文字列をそのまま
  `Exec(${cmd})` として allow に追加するだけになったため、`devin-plan-config.ts` 自身は
  `skill-manager.ts`（`os`/`path` も含む）に一切依存しない設計を維持したまま「2箇所が独立にコマンド
  文字列を書いていてズレる」構造的欠陥（真因A）を解消した。SKILL.md 本文と Exec() allow ルールが
  同一データから導出されることを正規表現スキャンで検証する新規テスト `skill-invocations.test.mjs`
  （`agents/{linux,macos}/tests`、byte-for-byte 同一。T1: 各スキルの SKILL.md にチルダ形コマンドが
  実在する正方向チェック、T2: `buildSkillInvocationCommands()` の全出力が対応する SKILL.md に実在する
  逆方向チェック、T3: 正規表現スキャン自体がゼロヒットのまま素通りしていないことを保証する必須ガード）
  を追加。windows の `ai-runner.ts` は `skillExecCommands: []`（`skillManager.ts` を持たないため
  正直に空配列、3 OS byte-parity のためのプレースホルダ）。**本サイクルのみでは真因B
  （Windows での `bash` 解決が WSL に向かい、チルダ形・絶対パスどちらも届かない）は未解消**——
  期待される変化は「スキルが動くようになる」ことではなく、拒否理由が
  `Tool execution was rejected by the user`（許可されなかった）から実際のシェルエラー
  （例: `No such file or directory`、許可はされたが別の理由で失敗した）に変わる「失敗の質」の変化のみ
- **【#364 1-C で真因B を修正】Windows では `bash` が WSL（Devin の exec 経由）または Git bash
  （Claude Code の Bash ツール経由）のどちらに解決されるかは端末依存で、かつ必要なパス名前空間が
  相互排他（WSL は `/mnt/c/...` のみ有効、Git bash は `/c/...` のみ有効、実機4象限すべて実測済み——
  `DESKTOP-5U400FO/lfuser` の Devin exec で `bash /mnt/c/Users/lfuser/.claude/skills/.../list.sh` が
  exit 0、同機の Claude Code の Git bash で `bash /c/Users/lfuser/.claude/skills/.../list.sh` が
  exit 0、チルダ形・`C:\...`形・逆の名前空間はいずれも exit 127 または No such file or directory）。
  新規 `agents/{linux,macos}/src/services/windows-skill-path.ts`（byte-for-byte 同一、外部 import
  ゼロの純関数モジュール、`devin-plan-config.ts` 等と同じ流儀）に `toWslPath()`/`toGitBashPath()` を実装
  （`^([A-Za-z]):[\\/](.*)$` でドライブレターと残りを抽出しそれぞれ `/mnt/<letter>/...`・
  `/<letter>/...` に変換、UNC パス・既に POSIX 形の入力は `null`、例外を投げない）。
  `skill-manager.ts` の `buildSkillInvocationCommands({skillsDir,platform:'win32'})` に
  WSL 形・Git bash 形（各引用符あり/なし）を追加（既存のチルダ形・POSIX 形・バックスラッシュ形は
  無変更のまま残置——拒否ではなく実シェルエラーを見せる 1-A の方針を維持）、新設
  `windowsInvocationNote(name,opts)`（`platform!=='win32'` なら空文字列を返し非 Windows の SKILL.md は
  1 バイトも変わらない）が win32 のときだけ「WSL 形を第一候補、`No such file or directory` のときのみ
  Git bash 形」という順序と「2 行を `;`/`&&` で 1 行に合成しない」注意書き（Devin の cog パーミッション層は
  複合コマンドを自動拒否すると実測済み）を `generate*SkillMd()` 本文に挿入する。`getSkillMarkdownBodies(opts)`
  は `opts` を透過するよう変更（`opts` 省略時・`platform` が win32 以外のときは常に旧来と byte-for-byte
  同一の出力になることを新規 T9 テストで保証）。`ai-runner.ts`（linux/macos）は
  `buildSkillInvocationCommands()` に `platform: process.platform` を追加で渡すだけ（従来
  `skillsDir` のみ渡していたため win32 分岐は死にコードだった）。新規テスト
  `windows-skill-path.test.mjs`（linux/macos byte-for-byte 同一、ドライブレター大小文字・
  バックスラッシュ/スラッシュ混在・UNC/POSIX 入力→null・末尾スラッシュ等）と、
  `skill-invocations.test.mjs` への追加 T7（win32 の SKILL.md 本文に WSL 形・Git bash 形の両方が
  実在する単一情報源保証）/T8（実機実測で成功した2文字列——`bash
  /mnt/c/Users/lfuser/.claude/skills/devrelay-list-inventory/scripts/list.sh` と
  `bash /c/Users/lfuser/.claude/skills/devrelay-list-inventory/scripts/list.sh`——が
  `skillsDir='C:\Users\lfuser\.claude\skills'` の生成物に完全一致で含まれる実測アンカー、macOS には
  当該スキルが存在しないため `t.skip()` で対応）/T9（非 win32 の SKILL.md 本文が opts 省略時と
  byte-for-byte 同一という非退行ガード）を追加。既存 T1/T2/T3 は無変更
- **【#368 Phase2a で本節の方式は全廃された】** 本節が積み上げてきた `devin-plan-config.ts` /
  `resolveDevinPlanPermissionMode()` / `buildSkillExecPrefixes()` / `SKILL_INVOCATIONS` 由来の
  `Exec()` allow/deny プレフィックス一致方式は、#368 Phase2a（サブサイクル A〜E）で**全廃**され、
  git 自動復元ガード方式に置き換わった（詳細は後述の #368 節参照）。理由は本節 1758 行目ですでに
  実測確定していたとおり——`Exec()` はコマンド文字列全体ではなくトークン単位の前方一致であり、かつ
  Devin 自身が複合シェルコマンド（`a && b`／`a ; b`／パイプ）を実行時に**個々の裸コマンド名へ分解**して
  パーミッション判定するため、どれだけプレフィックスルールを正しく書いても「複合コマンドの組み合わせが
  変われば再発する」という構造的な限界を原理的に超えられなかった。本節自体は #362→#363 の訂正追記と
  同じ流儀で履歴として残し、削除はしない。

## システム管理者アローリスト（`DEVRELAY_SYSTEM_ADMIN_EMAILS`）(#367, 2026-09-06)

ユーザー報告「僕以外の人もサーバー再起動できると思う」を実測で確認: `POST /api/services/restart/server` は
`authenticate` のみでロール/所有者チェックが皆無、`SettingsPage.tsx` の System タブは全ユーザーに常時表示。

- **「システム管理者」は `OrganizationMember.role`（テナント内権限）とは別軸**と判断した。理由は両方向に
  誤るため: 唯一存在する組織の admin は無関係な顧客テナントの管理者であり実運用者ではない、逆に実運用者
  自身はどの組織にも `OrganizationMember` 行を持たない。組織ロールを転用すると「無関係な顧客に管理者権限が
  付く」か「本来の運用者に権限が付かない」のどちらかが必ず起きる。
- **採用した設計**: 環境変数アローリスト `DEVRELAY_SYSTEM_ADMIN_EMAILS`（カンマ区切り、未設定/空文字なら
  全員 false = fail-closed）。DB にロールを持たせる案は「昇格させる操作」自体がアプリ内 API として露出し
  攻撃面になるため採用せず、`.env` を編集できる人間と付与できる人間が構造的に一致する（サーバーに SSH できる
  人間しか `.env` を書き換えられない）環境変数方式にした——権限昇格の余地が構造的に生まれない設計。
- **実装は `apps/server/src/services/system-admin.ts` に集約**（外部 import ゼロの純関数
  `parseSystemAdminEmails`/`isSystemAdminEmail`/`getSystemAdminAllowlist`/`requireSystemAdmin`）。
  `auth.ts` の `formatUser()`（ユーザー情報整形の単一情報源）に `isSystemAdmin` を追加することで
  register/login/me/Google OAuth callback の4経路すべてに自動反映させ、経路ごとの同期漏れ（#304 型バグ）を
  構造的に防止。
- **見つかったついでの欠陥も同時に修正**: `POST /api/services/restart/agent` は、この機体では Agent を
  pm2 に登録しない運用（`CLAUDE.md` 参照）のため `pm2 restart devrelay-agent` が常に失敗するにもかかわらず
  例外を握りつぶして偽の成功を返していた。実際に意味のある Agent 再起動は所有者スコープ済みの
  `/api/machines/:id/restart` であり、こちらは無変更。紛らわしい・常に失敗する経路はハンドラごと削除した。
- **WebUI 側**: `SettingsPage.tsx` は `isSystemAdmin` で `visibleTabs` をフィルタし、System パネルは
  `hidden` 属性ではなく `{isSystemAdmin && (...)}` で DOM 自体から除外（非管理者のブラウザに管理者専用UIの
  マークアップ自体を送らない）。`services.status()` の呼び出しも `isSystemAdmin` 依存の専用 `useEffect` に
  分離し、非管理者が毎回意味のない 403 を踏まないようにした。

## Devin プランモード「exec 無しで無言終了する」問題 — Phase1 + Phase2a 完了 (#368, 2026-09-06)

ユーザー報告「devinでexec無しでエラー。原因教えて」の調査で、#260〜#364 まで積み重ねてきた
「Devin の `Exec()` 許可コマンドを1つずつ allow-list に追加していく」方式そのものが構造的にモグラ叩きだと
判明した。

- **真因**: Devin は複合シェルコマンド（`a && b`、`a ; b`、パイプ）のパーミッションチェック時に、コマンド文字列
  全体ではなく**個々の裸コマンド名に分解して**判定する。#363 以来 `devin-plan-config.ts` が生成してきた
  `Exec(git log)` のようなプレフィックス一致ルールは単体コマンドにしか効かず、少しでも違う組み合わせが来ると
  再発する——allow-list をどれだけ拡充しても原理的に追いつかない。
- **さらに**、並列ツール呼び出しのうち1つでも拒否されると Devin は「Interrupting stop token」でターン全体を
  キャンセルする。これが exit 0・出力ゼロという「無言終了」の正体で、実際には拒否が起きているのにユーザーには
  何も表示されない状態になっていた。
- **全4フェーズの計画を承認**（旧プラン `keen-purring-crystal.md` は破棄）: Phase1=無言終了の可視化、
  Phase2=`devin-plan-config.ts` の `Exec()` allow/deny 生成そのものの全廃、Phase3=`p,`/`i`/`revert`
  コマンド追加+git ガード+検証コマンド、Phase4=Agreement v6→v7。**本サイクルは Phase1 のみ完了**。
- **Phase1 の設計**: `devin-atif.ts` に新規 `extractBlockedCommands()`（ATIF エントリを逆順スキャンし、
  拒否 predicate に一致する実際のコマンド文字列を抽出）を追加し、汎用文言ではなく「実際に何が拒否されたか」を
  そのままチャットに表示する（#325「静かなフォールバック禁止」の原則どおり）。拒否根拠が一切取れない場合の
  最終フォールバックとして `devin.emptyExitZero`（stderr 末尾を付記）を用意。異常終了時は ATIF ファイルを
  即座に消さず保持し、証拠保全を優先。`ai-runner.ts` 側に重複していた2つの診断ブロック（無言 exit 0 の汎用
  診断＝Block A、プランモードのインライン診断＝Block B）は単一の `emitDevinPlanDiagnosis()` に統合し、
  #304 型の同期漏れを構造的に防止した。
- **【重要・自己改変判断の開示】Phase2 は着手したが未完了のまま差し戻した**: 実装中にセッションが
  auto-compact のローテーションで中断され、`agents/linux/src/services/devin-plan-config.ts` のみが
  新シグネチャ（パラメータなし・`permissions` ブロック生成を全廃）に書き換わった状態で、呼び出し元の
  `ai-runner.ts`（linux）は旧シグネチャのまま、かつ macOS/Windows の `devin-plan-config.ts` は無変更という、
  **ビルドが通らず 3 OS 間の一貫性も崩れた**状態で残っていた。「3 OS byte-for-byte 同一」「`pnpm build`
  green」はこのプロジェクトの不変条件であり、これを壊した状態を本流のコミットに含めることはできないと
  判断し、`git checkout --` で該当2ファイルを直前の commit 時点（HEAD）へ差し戻した。Phase2 の設計方針
  自体が否定されたわけではなく、単に「未完成のまま持ち越さない」という判断であり、Phase2〜4 はいずれも
  次サイクルで最初からやり直す。

### Phase2a 完了内容（#368, サブサイクル A〜E, 2026-09-06）

Phase2 を「1 セッションで巨大3ファイルを読もうとして auto-compact 無限ループに陥る」事故（前セッションが
15.6分・約17.8万トークンを空回りしファイル0件のまま強制停止）の反省から、1サブサイクル=1セッションの
5分割（A〜E）に再設計して実施。全サブサイクルがローカル commit 済み、本サイクル（E）で `origin/main` へ
push する。

- **サブサイクル A（新規モジュール追加、呼び出し元ゼロ・挙動変更ゼロ）**: `git-guard-core.ts`（外部import
  ゼロの純関数、3 OS byte-for-byte 同一）に `parsePorcelainZ`/`isGuardExcludedPath`/`isSafeRelativePath`/
  `diffAgainstBaseline`/`classifyRestoreAction` を実装。`git-guard.ts`（I/O 層、`execFile`+`shell:false`
  のみでコマンドインジェクション経路なし）に `isGitRepo`/`captureBaseline`/`restoreToBaseline` を実装。
  `devin-plan-prompt.ts` に `buildDevinPlanPreamble()`（調査に徹する・書き込み系コマンド不使用・**複合
  コマンドは自由に使ってよい**〔#368 Phase1 で確定した真因への直接対策〕・勝手にプランモードを抜けない、
  の4点を明示する前置き文字列）を実装。この時点ではどこからも呼ばれておらず挙動は1バイトも変わらない。
- **サブサイクル B（パーミッションモードマーカーの追加、純追加・挙動変更ゼロ）**: `session-store.ts` に
  `DEVIN_PERMISSION_MODE_FILE`（`devin-permission-mode`）マーカーの `save`/`load`/`clear` 3関数を追加し、
  「セッションIDとモデルは常に対で扱う」という既存不変条件の3つ目の要素として、`ai-runner.ts` の実際に
  使ったパーミッションモードを都度保存する配線と、`clearDevinSessionId()`+`clearDevinModel()` が共起する
  全箇所（3 OS 実測で各3箇所＝当初のプラン記載「各2箇所」を訂正）に `clearDevinPermissionMode()` を追加。
  この時点でもマーカーは誰も読まない（読み始めるのは C）。
- **サブサイクル C（唯一の挙動変更サイクル）**: `connection.ts`（3 OS）で
  `const isDevin = sessionInfo.aiTool === 'devin'; const usePlanMode = isPlanTurn && !isDevin;`
  を新設し、`isPlanTurn`（旧 `usePlanMode` をリネーム、プランモードかどうかの指示文自体はこちらを参照）と
  `usePlanMode`（実際の権限系はこちらを参照、Devin は常に false）を分離。Devin のプランターンは
  `--permission-mode` 相当の分岐に一切乗らず常に `dangerous` 相当で起動する。`isDevin && isPlanTurn` の
  ときだけ `buildDevinPlanPreamble()`（A で用意）を `modeInstruction` の前に連結。同条件でターン実行の
  `try` 直前に `captureBaseline()`、`finally` で `restoreToBaseline()`（retry 経路の早期 return でも必ず
  拾う設計）を実行し、復元/退避に応じて `devin.planGuardRestored`/`devin.planGuardFailed` を、非 git
  リポジトリでは**続行**する。（当初は #325 に従い `devin.planGuardUnavailable` をチャット通知していたが、
  毎ターン出てノイズになるため 2026-11-17 にユーザー判断で廃止し、Agent ログ
  `Devin plan guard skipped (not a git repo)` のみに変更。非 git プロジェクトではプランターンの変更は巻き戻されない。
  ガードを効かせたい場合はそのプロジェクトで `git init` する。）
  `ai-runner.ts`（3 OS）では `resumeFailed` 判定を「プランモードかどうか」から「前回と同じパーミッション
  モードかどうか」（`devinSavedPermissionMode === devinTurnPermissionMode && !options.devinAutoPermFallback`）
  に切り替え、`devinTurnPermissionMode` はサブサイクル C 以降 Devin では常に `'dangerous'` に決定論的に
  固定（実測で分岐①〜④より前にゲートがある前方参照問題のため、プラン記載の「今回値とマーカーを都度比較」
  という設計から変更した逸脱として明記済み）。
- **サブサイクル D（削除サイクル、挙動変更ゼロ）**: サブサイクル C で `usePlanMode` が Devin では常に
  false 固定になったことで到達不能になったコードを純粋に削除。`devin-plan-config.ts`（3 OS）+ 対応テスト
  2本を `git rm`、`devin-diagnostics.ts` から `isDevinSmartUnavailableLine()` を削除、`ai-runner.ts` から
  `devinPlanToolRejected`/`devinFallbackToolRejected` の2つのリトライブロック（`devinAutoPermFallback`
  再帰呼び出し込み、計約75行）を削除、`emitDevinPlanDiagnosis()` のゲートを `aiTool==='devin'` のみに
  再設定、`skill-manager.ts` の JSDoc を実態（Devin は常に `dangerous` 相当で起動し `Exec()` allow/deny
  ルール自体が存在しない）に合わせて更新。stale dist 成果物（`devin-plan-config.js` ×3）も手動削除
  （#330 の教訓どおり `tsc` は削除元ソースの成果物を自動掃除しないため）。
- **git ガードの設計（保守的な安全側の設計）**: 未追跡ファイルは**削除せず** `.devrelay/reverted/
  <ISO8601>/` へ rename 退避する（誤って消える事故を避ける）。追跡済みの変更は `git reset` → `git
  checkout` で復元。ターン開始時点で既に dirty だったファイルは、ターン前後で**同一ステータスのままなら
  対象外**とする保守的な差分判定（`diffAgainstBaseline()`）——プランターンが引き起こした変更だけを復元
  対象にし、無関係な作業中の変更を巻き込まない設計。`.git`/`.devrelay`/`.devrelay-output` は常に対象外。
- **resume ゲートの判定軸変更**: 「プランモードかどうか」（旧）→「前回のターンと今回のターンで実際に
  使ったパーミッションモードが一致するかどうか」（新、`devin-permission-mode` マーカーで判定）。プラン
  モードとパーミッションモードが分離した（Devin のプランモードは C 以降存在しない）ことに合わせた必然的な
  変更。
- **削除した資産の一覧**: `devin-plan-config.ts`（linux/macos/windows）+ `devin-plan-config.test.mjs`
  （linux/macos）の計5ファイル、`isDevinSmartUnavailableLine()`（`devin-diagnostics.ts`）、
  `devinPlanToolRejected`/`devinFallbackToolRejected` のリトライブロック（`ai-runner.ts`）、
  `devinPlanConfigApplied`/`permissionModeSmart` フラグ、`resolveDevinPlanPermissionMode()`。
  `formatDevinVersion`/`buildDevinCapabilityDetail`/`formatDevinFlagList`/`isDevinBannerLine`/
  `isDevinToolRejectionText` の5関数と `planToolRejectedNoRetry`（`emitDevinPlanDiagnosis()` 内）は
  生存（`ai.cliFailed` 等の汎用診断で引き続き使用）。
- **反映**: A〜D はローカル commit のみで進め、push は本サイクル（E）でまとめて実施する方針を最初から
  採用（挙動変更ゼロのサイクルを単独で `u` しても意味がないため）。実際に挙動が変わるのは C の内容が
  各マシンに届いた瞬間のみ。

---

## 会話セッション境界（MCP submission 単位、core#376 / 旧 core#336）

MCP `submit_instruction`（plan）→ `approve_implementation`（exec）の submission 単位で
会話セッションの境界を分離する設計。以下は実装時に確定した契約・設計判断。

1. **会話セッションの並行は保証するが、同一 project の exec 並行実行は保証しない**（排他制御は別サイクル）。
   `agentScopeId` によるファイル分離は「別々の resume 先/履歴を持てる」ことのみを保証し、
   同時に複数の exec が同一プロジェクトディレクトリへ書き込む場合の競合防止（ファイルロック等）はスコープ外。
2. **`agentScopeId` は現時点で `submissionId` と同値だが契約上は独立**の識別子として扱う。
   agent 側のコード（`resolveScopeDir()` 等）は `submissionId` という名前・型に直接依存せず、
   汎用的な「スコープ識別子」として受け渡しする（将来 submissionId 以外の粒度でスコープを切る余地を残す）。
3. **plan→exec の紐付けは `Session.planAiSessionId` + exec payload の `resumeSessionId` で保証**し、
   agent 側のファイル（`conversation.json`/`claude-session-id` 等）には依存しない。
   サーバー側 DB が正であり、agent はサーバーから渡された `resumeSessionId` に従うだけの受動的な役割。
4. **resume の優先順位**: `resumeSessionId`（明示） > `forceNewSession` > スコープ内保存 ID。
   判定ロジックは `resume-priority.ts` の `decideResume()` に集約（linux/macos で byte-for-byte 同一）。
5. **`planAiSessionId` は起動元ターン（`planTurnId`）へ対応付けた plan 完了報告からのみ保存する**
   （`submission-guard.ts` の `shouldRecordPlanAiSession()`/`buildPlanAiSessionWhere()`）。
   `planTurnId` 一致を where 句の必須条件にすることで、遅延して届いた exec/retry の完了報告が
   plan の記録を誤って上書きすることを構造的に防ぐ。
6. **Windows agent は core#376 未移植**（#348 / #375 も未適用のため今回のスコープに含めなかった）。
   Windows 機からの MCP `approve_implementation` は `Session.planAiSessionId` が null のまま
   `evaluateApproveGuard()` の `planAiSessionMissing` で fail-closed になる（安全側。対話経路には影響しない）。

---

## SDK maxTurns 打ち切りの可視化（#377）

1. **SDK maxTurns は env `DEVRELAY_SDK_MAX_TURNS` で上書き可能（既定 400、plan/exec 共通）**。
   到達時（`result.subtype === 'error_max_turns'`）は `stopReason='max_turns'` として最後まで報告し、
   `isComplete`/`done` は従来どおり `true` のまま維持する（「打ち切りだが完了報告はする」設計。
   MCP クライアントは `get_build_status` の `truncated`/`stopReason` フィールドで打ち切りを判別する）。
2. **`error_max_turns` は SDK 型定義上 `is_error: true` を伴う**ため、resume 失敗判定
   （`is_error && resumeSessionId` → `resumeFailed = true` → `composeFullPrompt(true)` で全プロンプト再実行）
   に誤って食われないよう、`stopReason` 判定は resume 失敗判定より必ず前に行い、
   `stopReason === 'max_turns'` を resume 失敗から明示的に除外すること。
   `error_max_budget_usd` 等の他のエラー系 subtype は本サイクルでは対象外（引き続き resume 失敗経路に乗る）。
3. **env は crontab `@reboot` 行の `export` でしか渡せない**（稼働中の Agent は
   `.env`/dotenv/`config.yaml` の `env` セクションを持たない）。`DEVRELAY_SDK_MAX_TURNS` を変更する場合は
   `crontab -e` で該当行を編集し、OS 再起動または Agent プロセス再起動が必要。
4. **MCP 経由の Session は exec 完了後も ended にしない**（24h cleanup に委ねる）。
   変更する場合は本サイクルのスコープ外・別サイクルで扱うこと。
5. `⚠️` 打ち切りマークは `output`/`BuildLog.summary` の元データには混ぜず、
   `get_build_status` の `summary` と完了通知の先頭にのみ付与する（`applyStopReasonMark()`）。
   `extractBuildSummary()` には常に生の `output` を渡すこと（200 文字要約の予算をマークに奪わせない）。

---

## プランモード書き込みゲート穴の根治（chat 経路、2026-09-12）

test009 で「TEST.TXT を作る作業をしてみてください」（`e.` で始まるためカンマ無し＝通常メッセージ扱い）を
送ったところ、承認カードも deny も出ないまま `Write` が成功した事故を受けた根治サイクル。

1. **chat 経路のプランモード読み取り専用は、これまでプロンプト文言（`PLAN_MODE_INSTRUCTION`）
   だけが担保しており、実行時ゲートが存在しなかった**（#332/#333 の `strictReadonly` は MCP 経路のみに
   配線されていた）。`resolvePermissionPolicy('chat')` の既定を `'interactive'` → `'strictReadonly'` に
   変更し、chat のプランターンにも MCP と同じゲートを適用する。`options.strictChatPlan === false`
   のときのみ従来の `'interactive'` に戻すキルスイッチ（env `DEVRELAY_PLAN_STRICT_CHAT`）を用意。
   キルスイッチは `'chat'` にのみ作用し、`'mcp'` を弱めることも `'exec'` を強めることもできない
   （`resolvePermissionPolicy` 内でリテラル比較により意図的に分岐を分離）。
2. **server は plan/exec のどちらのターンかを知らないが、agent 側の `usePlanMode`（会話履歴から
   `lastEntry.role === 'exec'` で導出）との AND 演算（`strictReadonly = permissionPolicy ===
   'strictReadonly' && usePlanMode`）により、chat 経路に無条件で `'strictReadonly'` を送っても
   exec ターンでは必ず `false` に落ちる**。これが「server 側だけの変更で exec を一切壊さずに
   chat のプラン穴だけを塞げる」根拠。同じ理由で `executeCrossProjectQuery`（`ask` 経路、
   teamexec の質問のみ版）にも同じ穴があったため `PermissionPolicySource` に `'ask'` を追加し
   `'strictReadonly'` を返すよう統一した（`sendPromptToAgent` に `permissionPolicy` を渡し忘れると
   既定の `'interactive'` に fail-open する — このサイクルで見つかった2件目の同種の穴）。
3. **新しいポリシー文字列を発明しない**。`connection.ts` の `strictReadonly` 判定はリテラル比較
   （`permissionPolicy === 'strictReadonly'`）のため、独自の値（例 `'planWriteGuard'`）を使うと
   #332 以前の未更新 Agent や実装ミスで fail-open する。既存の `'strictReadonly'` を再利用することで、
   **server の `pm2 restart` だけで全ての #332 以降の Agent に即座に反映され、Agent 側の `u` は不要**
   になる（第1層）。
4. **Agent 側にも「permissionPolicy が届かない経路」に対する最終防衛線を追加**（第2層、要 `u`）:
   `decidePlanPermission`（`plan-permission.ts`）の write tool（`Write`/`Edit`/`MultiEdit`/
   `NotebookEdit`）deny チェックを、`!strictReadonly` の早期 return より**前**に移動。これにより
   `strictReadonly=false`（キルスイッチ OFF・旧 server × 新 agent 等）でも write tool だけは
   常に deny される。`writeTools` は既存の optional 引数のまま（`?? []` で未指定時は従来どおり
   allow）でシグネチャ変更なし。Bash は対象外（第1層の責務。plan モードで Bash まで一律 deny すると
   未カバー経路の挙動変更が大きすぎるため、write tool 限定に留めた）。
5. **監査ログの不可視ギャップも同時に解消**: 旧コードは `connection.ts` の
   `if (!usePlanMode || strictReadonly) { sendOptions.onAutoApproved = ... }` というガードにより、
   「plan かつ strictReadonly=false」の allow だけが Approvals タブから漏れていた（今回の事故が
   長期間気付かれなかった理由そのもの）。ガードを外して無条件配線し、`ai-runner.ts` の plan モード
   `canUseTool` が deny を返さない全パス（末尾の `return { behavior: 'allow', ... }` の直前）で
   `options.onAutoApproved?.(...)` を呼ぶよう追加。この2箇所はセットで初めて機能する
   （`connection.ts` だけでは `ai-runner.ts` が呼ばないので配線が繋がらない）。
6. **`Task` サブエージェントの `canUseTool` バイパス疑惑（`constants.ts` の「実機 E2E で要確認」
   コメント）は、SDK (`@anthropic-ai/claude-agent-sdk@0.2.77`) の `sdk.mjs`/`cli.js` の静的解析で
   バイパスなしと確定した**。`sdk.mjs` の `processControlRequest` は `subtype==="can_use_tool"` の
   control_request を唯一の分岐で `this.canUseTool(tool_name, input, { ..., agentID:
   request.agent_id })` に渡しており、トップレベル呼び出しかサブエージェント呼び出しかは
   `agent_id`/`agentID` フィールドで識別されるだけで、**呼び出し窓口自体は完全に同一**。
   `cli.js` の PermissionRequest フック用 zod スキーマにも「Present only when the hook fires from
   within a subagent」という `agent_id` の説明文があり、サブエージェントのツール呼び出しが
   独自に `can_use_tool` control_request を発行することが裏付けられる。DevRelay の `canUseTool`
   実装は `agentID` を分岐に使わないため、`decidePlanPermission` によるゲートはサブエージェント
   発のツール呼び出しにも等しく適用される。
7. **今回のサイクルで意図的に対象外としたもの**（残存リスクとして記録のみ）: Bash の argv0 単位
   判定の抜け穴（`find ... -delete`/`find ... -exec`/`curl -o`/`curl -d` 等、引数を見ない判定）、
   gemini のハードコード `auto_edit`（plan モードを見ない）、PTY/terminalMode（`canUseTool` 自体を
   使わない）、devin（`usePlanMode` を常に false に強制、別のガードで担保）、Windows agent
   （`plan-permission.ts` 自体が存在しない）。
   - 追記（2026-12-27）: Bash の引数の判定は対応済み（`packages/shared/src/shell-command-rules.ts`）。

---

## SDK query() の prompt は文字列を渡してはいけない（2026-09-26）

exec ターンで Write/Edit/許可リスト外 Bash が `Tool permission request failed: AbortError: Stream
closed` で全滅する（Read/読み取り専用 Bash だけ動く）不具合の根治サイクルで確定した設計判断。

1. **`@anthropic-ai/claude-agent-sdk` の `query({ prompt, ... })` に文字列を渡すと、SDK は
   `isSingleUserTurn = true` を立て、最初の `result` メッセージを受信した瞬間に CLI サブプロセスへの
   stdin を閉じる**（`sdk.mjs` の `readMessages()` 内、`isSingleUserTurn` ガード付きで
   `transport.endInput()` を呼ぶ）。この stdin は CLI がツール承認（`can_use_tool` control
   request）をホストへ問い合わせるときの**唯一の応答経路**でもある。SDK にはこれを無効化する
   オプションは存在せず、`isSingleUserTurn` は `typeof prompt === "string"` から機械的に決まる。
2. **DevRelay は 2026-09-20（`840d1e4`、バックグラウンド Agent 対応）以降、「途中 result」
   （bg task 稼働中の result、`--resume` 直後に CLI が合成する空 result）を終端とみなさず
   `decideResultDeferral()`（`sdk-background-tasks.ts`）で延期して for-await を読み続ける**。
   この設計と (1) の SDK の挙動が組み合わさると、stdin が閉じた状態でターンが続行され、以降
   ホストへの問い合わせを要するツール呼び出しが全て `AbortError: Stream closed` になる。
   Read や読み取り専用 Bash は SDK/CLI 内の安全判定で `canUseTool` 到達前に許可されるため、
   そこだけ動いて見える（`CLAUDE_SDK_CAN_USE_TOOL_SHADOWED` 警告が示す挙動そのもの）。
3. **対策は `prompt` を「ターン完了まで完了しない `AsyncIterable`」に差し替えること**
   （`agents/{linux,macos}/src/services/sdk-prompt-stream.ts`、`buildSdkPromptStream()`）。
   SDK の `Query.streamInput()` は渡された stream を for-await で読み切ってから（＝ `done: true`
   を返してから）初めて `transport.endInput()` を呼ぶため、呼び出し元（`ai-runner.ts`）がターンの
   `finally` に到達するまで generator を pending のまま保持すれば stdin は閉じない。
4. **単発 yield して即 return するだけの generator では不十分**なことに注意。それだと
   `streamInput()` の for-await が即座に完了し、結局ターン完走前に stdin が閉じてしまう
   （`hasBidirectionalNeeds()` が true の場合は `waitForFirstResult()` の後、いずれにせよ
   for-await 完了直後に `endInput()` が呼ばれる）。
5. **`verbatimPrompts` は DevRelay 側で未設定（既定 `false`）**なので、yield するメッセージに
   `client_composed` フィールドを含めてはいけない。SDK が文字列 prompt から自ら組み立てる JSON
   （`{type:"user",session_id:"",message:{role:"user",content:[{type:"text",text}]},
   parent_tool_use_id:null}`）と完全に同形にすること。
6. **`agents/windows`（Electron GUI 版）は対象外**。SDK の `query()` を直接呼ばず（PTY 経由の CLI
   起動のみ）、`sdk-background-tasks.ts` も持たないため、この問題自体が発生しない。
7. **`apps/server` は無変更で直せる**。原因・修正とも Agent 側（`ai-runner.ts` の SDK 呼び出し）に
   閉じているため、この修正の適用に `pm2 restart devrelay-server` は不要（各機で `u` のみ必要）。
8. **診断性**: 次回同種の障害の切り分けを速くするため、exec モードの `canUseTool` コールバックに
   このターンで初めて到達した瞬間だけログするフラグ（`canUseToolEnteredOnce`）を追加した。
   「Write/Edit 等が呼ばれているのに、このログが一度も出ない」状態は、CLI↔SDK 間のコントロール
   チャネルが死んでいる兆候として使える。あわせて `sdk-background-tasks.ts` の延期ログにも
   `inputStreamHeldOpen=true` を追記し、延期時に入力ストリームが意図的に開いたままであることを
   ログだけで確認できるようにした。

---

## MCP ask サイクル: ask_project / get_answer / cancel_submission（2026-09-26）

チャッピー（GPT-Live + DevRelay MCP、PAT 認証）から質問専用の経路が無かった問題を解消するため、
既存 8 ツール（list_projects 等）に加えて 3 ツールを追加した設計判断の記録。

1. **submission は enum ではなく `Session` 行そのもの**（`submissionId === sessionId`）。
   質問（ask_project）もこのモデルに素直に乗せる案A（`Session.kind` 追加）を採用し、ask-member の
   非同期化（案B）は採らなかった。ask-member の完了待ちは `pendingCrossQueries`（**メモリ上の
   Promise**）に依存しており、非同期化すると `pm2 restart` で全 ask が宙に浮く。案A は完了が
   DB の `Message`（role='ai'）に落ちるため再起動に耐える。
2. **`role='ai'` の Message は `isComplete===true` のときだけ作られる**（`agent-manager.ts` の
   `handleAiOutput`）。この 1 点により「AI Message が存在する」＝「ターンが完了した」が構造的に
   保証されるため、`get_answer` は部分テキストを完了扱いすることが原理的に起きない
   （`deriveAskState()` は `hasAiMessage` を見るだけで `answered` を確定できる）。
3. **プラン相の書き込み不可強制は AI ツールによって実効性が異なる**（実測、2026-09-26 時点）:
   claude（Agent SDK）と codex（CLI `-c sandbox_mode="read-only"`）は権限レベルで構造的に強制される
   一方、devin（`usePlanMode` が常に false）・gemini・claude + `Project.terminalMode`（PTY 経由の
   素の `claude --continue`、`--permission-mode plan` なし）は強制されない。`ENFORCED_READONLY_AI_TOOLS
   = ['claude', 'codex']`（`ask-guard.ts`）に devin/gemini を絶対に加えないこと（テストで回帰ガード済み）。
   2026-10-26: gemini は exec ターンのみ `--approval-mode yolo`（旧 CLI は `--yolo`）でシェル実行を
   機構的に自動承認するようになったが、これは「exec を機能させる」ための変更であり plan ターンの
   読み取り専用強制とは無関係（plan ターンは変更前と同じ `auto_edit` のまま、プロンプト指示のみ）。
   gemini の plan/exec 区別自体が機構的になったわけではない点に注意（上記リストの「強制されない」
   認定は変更なし）。
   2026-10-27: gemini の承認モード argv（`--approval-mode`/`--yolo`）決定は `packages/shared/src/
   gemini-args.ts` の純粋関数 `parseGeminiCapabilities()`/`buildGeminiApprovalArgs()` に一本化した。
   `--approval-mode` 自体に非対応の旧 CLI では plan ターンもフラグ無しで起動する（probe 結果を無視
   して `auto_edit` を渡す旧実装のバグにより、対応機では plan ターンの会話自体が不成立になっていた
   事故の根治）。この変更はフラグの有無のみで、読み取り専用強制の有無（上記 3. の認定）には影響しない。
   **2026-10-27 追加発見: 未信頼ディレクトリでは Gemini CLI が承認モードを問答無用で `default` に
   落とす**（`gemini-user` 機体の障害調査中、母艦の `/tmp` で実機再現: `gemini --approval-mode
   yolo -p "..."` が "Approval mode overridden to \"default\"" と stderr に出して降格される）。
   これは 2026-10-26 サイクルの exec yolo 化が**未信頼ディレクトリでは最初から無効化されていた**
   ことを意味する（母艦で当時効いて見えたのは既に対話起動で信頼済みだったため。新規プロジェクトでは
   全マシンで同じ穴）。対応: gemini 分岐の spawn env に `GEMINI_CLI_TRUST_WORKSPACE=true` を
   付与（Gemini 公式が headless/automated 環境向けに文書化。Devin の `--respect-workspace-trust
   false`、#345 と同じ判断・同じ理由＝非対話実行では信頼プロンプトに答えられる人間がおらず、
   付与しても安全性は下がらない）。`--skip-trust` フラグではなく環境変数を選んだのは、未知の
   環境変数は旧 CLI でも黙って無視されるため（`--approval-mode` のフラグ非対応事故を繰り返さない）。
   キルスイッチ `DEVRELAY_GEMINI_TRUST_WORKSPACE`（既定 `1`、Agent 環境の env var。`0` で付与しない）。
   `isWorkspaceTrustError()`（`cli-failure.ts`）に Gemini の拒否文言も追加し、キルスイッチ使用時や
   環境変数非対応の旧 CLI でも `gemini.workspaceUntrusted` で対処手順を案内する安全網を用意した。
4. **人間判断（2026-09-26 承認サイクル）: 強制できない経路でも AI の差し替えは行わない**。
   当初案は devin/gemini/terminalMode を claude/codex へ自動差し替えする方向だったが、
   「そのままの AI で実行し、権限で強制できない経路には固定の禁止文をプロンプト先頭に付与する」
   方針に変更した（`decideAskReadOnlyEnforcement()` は AI を選ばず、可否だけを判定する関数になった）。
   `ask_project`/`get_answer` の応答に必ず `readOnlyEnforced`（true=権限で強制、false=プロンプト
   指示のみ）を含め、WebUI 等でも区別できるようにする。禁止文自体は Agent 側の
   `PLAN_MODE_INSTRUCTION`（Agent 無変更のため抑止できない）より後方（payload.prompt 側）に
   置かれるため、より新しい・具体的な指示として実質的に上書きする設計にした。
5. **質問ターンは `planTurnId` を採番しない**。これにより承認（approve_implementation）への
   誤進入を 2 重に防ぐ: (a) `evaluateApproveGuard` が `kind==='question'` を
   `questionNotApprovable` として明示拒否、(b) 仮に (a) が退行しても `planAiSessionId` が
   永久に null のままなので既存の `planAiSessionMissing` で止まる。
6. **cancel は approve と同一行・同一条件を atomic に争う**。
   `approve: updateMany({ where: { id, approvedAt: null, cancelledAt: null }, ... })` /
   `cancel: updateMany({ where: buildCancelClaimWhere(id) /* = { id, approvedAt: null,
   cancelledAt: null } */, ... })`。PostgreSQL の行単位 UPDATE の直列化により、同時到着しても
   `count===1` になるのは必ず片方だけ。
7. **人間判断: 承認済み・exec 実行中の cancel は拒否固定（force オプションは設けない）**。
   exec は `permissionPolicy: 'interactive'` のフル権限で走っており、Write/Edit/Bash を途中で
   切ると作業ツリーが半端に書き換わった状態で止まる。git の自動復元は Devin 経路にしか無いため、
   「途中で止める」より「完走させて結果を読む」方が回復可能性が高いと判断した。
8. **`/mcp` 初のレート制限**を `ask_project` にだけ導入（既存 8 ツールは無変更）。ask-member の
   実績値（プロジェクトあたり 8 件/5分、ユーザー全体 20 件/5分、同時実行 1 件）をそのまま流用し、
   `crossquery_`/`teamexec_` の集計とは完全に独立させた（`Session.kind='question'` で絞り込む）。
9. **Agent 側のコード変更はゼロ**。既存の wire フィールド（`permissionPolicy`）だけを使い、
   新しい payload フィールドも capability も追加していない。そのため本サイクルの適用に
   各機の `u`（Agent 更新）は不要（サーバーのみ `pnpm build` + `pm2 restart devrelay-server`）。
10. **DB マイグレーションは追加 2 列のみ、バックフィルなし**（`Session.kind` / `Session.cancelledAt`、
    どちらも nullable）。core#336 で `planTurnId` 等を足したときと同じ規約。
11. **2026-10-27 サイクル2: gemini の plan→exec resume（`planAiSessionMissing` 根治）**。
    サーバー側は `aiTool` を見ない真にツール非依存の設計だが、`planAiSessionId` が埋まるかどうかは
    Agent 側の実装に完全に依存する（codex は `thread.started` から拾う、devin/gemini は従来
    `result.extractedSessionId` を一度も設定していなかった）。gemini は本サイクルで claude 端末モード
    core#383 と同じ「resume するなら `--resume`、しないなら UUID を事前採番して `--session-id`」
    パターンを獲得したが、設計上 4 つの判断を要した:
    - **採番は MCP plan ターン限定**（`options.turnId` がある場合のみ。`turnId` を送るのは
      `submit_instruction` だけのため、chat ターンの argv は 1 バイトも変わらない）。
    - **resume はサーバー明示指定（`decideResume()` の `source === 'explicit'`）のときのみ使う**。
      `source === 'stored'`（チャット前ターンの保存 ID）まで使うと、同一チャットで claude→gemini と
      ツールを切り替えた場合に別ツールの ID を `gemini --resume` に渡してしまい exit 42 になる
      （gemini には chat 経路の session-store が無いため、`stored` は構造的に「別ツールの
      resumeSessionId が巻き戻ってきただけ」の可能性が常にある）。
    - **resume 失敗（実機確認: exit code 42 固定、`Error starting session: ... already exists` /
      `Error resuming session: Invalid session identifier`）は明示検知して `resumeFailed` に乗せ、
      既存のリトライ機構（プラン本文を `composeFullPrompt(true)` で再注入 + `--resume` 無しで
      再実行）に合流させる**。再試行のたびに別 UUID を採番し直すため、同じ argv で再 spawn して
      42 を繰り返すことはない。
    - **gemini は 60 秒 `RESUME_STARTUP_TIMEOUT` watchdog の対象外**（`options.resumeSessionId` の
      有無だけで発火するツール非依存の既存機構。実測で gemini は初回出力まで約 23 秒かかるため
      「60 秒無音」が異常の証拠にならず、armすると正常な exec ターンを誤 kill する危険があった。
      windows にはこの watchdog 自体が無い＝claude が Agent SDK ではなく直接 CLI spawn のため）。
    `evaluateApproveGuard()` の `planAiSessionMissing` 文言は `PLAN_RESUME_CAPABLE_AI_TOOLS =
    ['claude', 'codex', 'gemini']`（`submission-guard.ts`）で出し分ける。`aiTool` 未指定（既存呼び出し元・
    旧テスト互換）または上記リストに含まれる場合は従来文言のまま、devin/aider 等の明示的に
    非対応と分かるツールだけ「plan→exec の引き継ぎに未対応、`e` を送ってください」という誤解を招か
    ない新文言にする。

## get_answer / get_plan の進捗表示行除外（2026-09-26）

`ask_project` の実機 E2E で `get_answer.answer` に `📊 Rate Limit: 5h: 0%` や `🔧 Bashを使用中...`
×8 のような進捗表示が生のまま含まれていた事象への対処。`get_plan.planMarkdown`/`summary` も
同じ `Message.content`（`agent-manager.ts:763-765` の `contextPrefix + mark + output`）を
素で返しているため同様に発生する。音声クライアント（チャッピー）がこれをそのまま読み上げてしまう。

1. **混入経路は 3 種類のみと特定した**: (A) `📊 Rate Limit: ...`（`agents/{linux,macos}/src/services/
   connection.ts` の `` `📊 Rate Limit: ${parts.join(' | ')}\n` ``、i18n を通らない英語ハードコード）、
   (B) `🔧 …を使用中...`/`🔧 Using …...`（`packages/shared/src/i18n.ts` `progress.usingTool`）、
   (C) `⏳ [Ns 経過] ...`（terminal-mode の心拍表示、linux のみ、`terminal-runner.ts`）。
   devin/codex 系の進捗（💻/🔍/📝/📖、`formatDevinToolLog`/`summarizeCodexItem`）は全て `⏳ ` prefix
   付きで送られ `connection.ts` の `output.startsWith('⏳')` 判定で `responseText`（= DB 保存内容）
   から除外されるため対処不要と確認済み。
2. **(C) は `#276` 規約（⏳ 始まりのチャンクは最終回答から除外）の抜け穴**。terminal-runner.ts が
   `` `\n⏳ [${elapsedSec}s 経過] ...\n` `` と**先頭に `\n` を付けて**送出するため、チャンク単位の
   `startsWith('⏳')` 判定を素通りして `Message.content` に混入する（`Project.terminalMode` の
   プロジェクトでのみ発生）。Agent 側の根治（各機 `u` が必要）は本サイクルではやらず、サーバー側の
   返却時整形で行単位（`/^⏳\s/u`）に吸収する方針にした。**別課題として残っている**（Agent 側で
   チャンク送出時に `\n` を付けずに送るか、受信側判定を `TrimStart` してから見るかのどちらかで
   根治できるはず）。
3. **`📊`/`📝` 判定は `Rate Limit:` 込みの厳密一致のみを採用**し、既存の
   `thread-label-source.ts` の `/^[📊📝].+$/` は採用しなかった。理由: 本文中に正当に現れうる
   `📊 集計結果は以下のとおり` や `📝 メモ` のような行まで消してしまうため
   （「本文中にある通常の絵文字行や見出しを誤って消さないこと」という要件と衝突する）。
   `📊 Context: 45K / 200K tokens (22%)`（`output-parser.ts` の `formatContextUsage()`）は
   `console.log` のみで本文には混入しないため対象外。
4. **既存の `progress-markers.ts`（`isProgressMarkerLine`/`stripProgressMarkers`）を拡張**し、
   `isContextInfoLine`/`isEphemeralProgressLine`/`stripAiProgressNoise`/`sanitizeAiAnswer` を追加した。
   `stripProgressMarkers()` の既存挙動・既存呼び出し元（`build-summarizer.ts`/`agent-manager.ts`）は
   一切変えていない（内部実装を `stripLines(text, predicate)` 共通化しただけ）。
5. **除去結果が空になる場合（進捗表示しか無い場合）は元テキストの trim を返す**。
   `state === 'answered'` で `answer: ""` を返すと MCP のツール説明
   （"answer has the full response"）と矛盾し、音声クライアントが無言になるため。
   既存慣行（`agents/linux/src/services/connection.ts` の
   `stripProgressMarkers(responseText).trim() || responseText.trim()`）に揃えた。
6. **`packages/shared` へ定数を共有する案は見送った**。(A) の生成元は `agents/*` で、
   サーバーから import できない（別 workspace・別ランタイム）。`packages/shared` に移すと
   Agent 側の変更が必要になり各機 `u` が発生するため、既存の `progress-markers.ts`/
   `thread-label-source.ts` と同じ「定数を複製し、生成元ソースを `readFileSync` して実際に
   突き合わせるガードテストで一致を保証する」方式を踏襲した。
7. **キルスイッチ `DEVRELAY_MCP_ANSWER_RAW=1`** で整形前の原文へ戻せる（既定は整形有効 `0`）。
   `get_build_status.tail`/`progressTail`（経過確認用、意図的に進捗込み）、
   `get_conversation_history`/`search_project_context`（会話ログ閲覧用）、WebUI の会話ログ表示、
   DB の `Message.content` 自体は一切変更していない（MCP 返却直前の整形のみ）。

---

## Devin 料金可視化: コスト解決の優先順位と単価管理方針（2026-09-29）

「devinの料金可視化」調査・実装サイクルで確定した設計判断。詳細は
`doc/devlog/2026-09-29_devin_cost_visualization.md`。

1. **`Session.aiTool` はコスト帰属の判定に使ってはいけない**。`command-handler.ts` の
   `l` コマンドがセッション横断で `aiTool` を上書きするため、`aiTool='devin'` の
   セッションに過去の Claude ターンの行が混入する（実 DB で混在セッションを確認済み）。
   コスト解決は必ず `Message.usageData.tool`（メッセージ単位で明示保存される新フィールド）
   のみを見て判定する。この値が無い旧データ（本サイクルの Agent 更新前に記録されたターン）は
   `Session.aiTool` へのフォールバックをせず常に「単価不明」として扱う——
   Devin の古い壊れたゼロ値データを Devin 単価で計算してしまう事故より、
   「Agent 更新まで一時的に表示が空白」の方が安全だと判断した。
2. **コスト解決の優先順位は「SDK 実額 → 推定 → 不明」の3段階固定、`0` へのフォールバックは
   禁止**（`resolveMessageCost()`、`packages/shared/src/model-pricing.ts`）。
   ① Claude Agent SDK が返す `modelUsage[model].costUSD` が最優先（実額）。
   ② `usageData.tool==='devin'` かつ単価が判明しているモデルのみ推定値
   （トークン数 × 公開単価）。③ それ以外は `usd: null`（**`0` にしない**）。
   単価不明・データ欠落を `0` 円として表示すると「タダで使えた」という誤解を招くため、
   UI 側も `null` と `0`（無料モデル `swe-2` 等）を明確に書き分ける
   （`-` vs `$0.00`）。
3. **未知モデルへの単価 fallback は一切禁止**。DB 実測で確認された
   `kimi-k2-7`/`swe-1-7-*`/`MODEL_PRIVATE_11` 等、`AI_MODEL_CATALOG.devin` に無いモデルは
   常に単価不明（`undefined`）として扱い、近い価格帯のモデルの単価を代用しない。
   同様に `-fast` サフィックス付きモデルも、専用の fast 単価が判明していなければ
   非 fast 単価を流用しない（`-fast` は通常より高額と判明しているため、流用は
   常に過小評価になる）。
4. **単価の正は `AI_MODEL_CATALOG` の description、構造化テーブルは複製**。
   `packages/shared/src/model-pricing.ts` の `DEVIN_MODEL_PRICING` は
   `AI_MODEL_CATALOG.devin` の description に埋め込まれた `$a/$b/$c per MTok` 表記の
   複製であり、`AI_MODEL_CATALOG` 自体の構造・件数・順序は変更しない
   （`model-catalog.test.mjs` の順序固定 `deepEqual` を壊さないため）。
   二重管理はテスト（`model-pricing.test.mjs`）が description との数値一致を検査することで
   防止する。新モデル追加時は両方を同時に更新すること。
5. **キャッシュ書き込み（cache-creation）単価は仮定値**: Devin の公開単価表には
   cache-write 用の列が無い。Claude の実データ（`modelUsage[model].costUSD`）を
   1メッセージぶん逆算した結果、入力単価 × 1.25 と一致することを確認し
   （実例: `costUSD=1.5069985` の in/cacheRead/out 3項合計を差し引いた残差が
   cache-write 220,462 トークン分 ≒ $6.25/MTok = 入力単価 $5 × 1.25）、この倍率を
   Devin モデルにも初期値として適用した。**Anthropic 公式のドキュメントで裏付けたものではなく
   1サンプルからの逆算**であり、UI では推定値であることを明示する
   （`~$0.42` のようにチルダを付ける）。より正確な値が判明したら差し替えること。
   **【2026-11-09 追記】Devin の請求照合で確定**: Devin の `input_tokens` はキャッシュ読み込みを
   内包する総入力であり、Devin は「総入力 − 読み込み」を全量 cache-write 単価（入力単価 × 1.25）で
   課金している（`devinUsageToTokenCounts()`。sa-makino $9.58・300z0285 $3.43 の 2 件で 1 セント一致）。
   Devin 行で `input_tokens` をそのまま通常入力単価に掛けてはいけない（二重計上で約 5 倍になる）。
   Devin の請求サイクル・日付の境界は米国太平洋時間 0 時。照合は `devin-cost-report` CLI で行う。
6. **Devin の実額（ACU）取得は自前実装を諦め、Enterprise API 連携を将来課題として
   分離した**。ACU 取得系エンドポイント（`GET /v3/enterprise/consumption/daily` 等）は
   全て Enterprise 契約 + service user token が必要で、self-serve/Team プランでは
   構造的に取得不可能（ローカル CLI にも金額 API は無い）。`CostSource` 型に
   `'enterprise'` を先んじて予約し、将来 Enterprise 連携を追加する際に UI 側の分岐追加が
   不要になるようにした。

---

## サーバー起動シーケンス: `app.listen()` より前でネットワーク I/O を await しない（2026-10-18）

2026-10-18 の起動ハング障害（`app.listen()` より前で Discord/Telegram bot の起動を await し、
外部ネットワーク未開通時にサーバー全体が約 6.5 時間止まった）を受けて確定した設計判断。
詳細は `doc/server_listen_hang_20261018.md`、検討経緯は `doc/plans/server-startup-hang-countermeasures.md`。

1. **不変条件は「bot を後回しにする」ではなく「`app.listen()` より前の処理をすべて非致命・
   時間制限付きにする」**。`main()` に `.catch()` を足すだけでは、外部 bot の起動失敗が
   DB 未起動時の失敗に置き換わるだけで同じクラッシュループが再発する（原因候補はマシン
   再起動直後に PostgreSQL が未起動、社内プロキシ環境でのネットワーク遅延など複数あり得る）。
   `app.listen()` より前に置いてよい処理は「非致命かつタイムアウト付き」のものだけに限定する。
2. **外部サービス（bot 等）の起動は `app.listen()` 成功後に fire-and-forget で開始する**。
   listen 前ではなく後にするのは、HTTP/Agent WebSocket が上がる前に Discord 等のメッセージを
   処理して「マシンオフライン」のような不整合な応答を返す事故を避けるため。
3. **1 試行ごとにタイムアウトを付け、失敗時は指数バックオフで無制限リトライする**
   （`services/bot-supervisor.ts`）。`maxAttempts` で打ち切ると、ネットワーク復旧後も
   手動再起動が必要になる（今回の障害の復旧が長引いた一因）。ただし無効トークン等の
   fatal なエラーは打ち切る（無制限リトライで外部サービスを叩き続ける事故を避ける）。
4. **`Promise.race` によるタイムアウトは下層の接続処理をキャンセルしない**ため、遅れて
   解決した旧試行が新しい状態を書き換える事故を防ぐ必要がある。この対策はプラットフォーム
   モジュール（`platforms/discord.ts` / `platforms/telegram.ts`）側に世代カウンタ
   （`generation`）を持たせて行う。監督ループ側は「`connect()` の解決＝使用可能」という
   契約だけを信じればよく、プラットフォームから監督ループへの逆方向の状態書き戻しは発生しない
   設計にした（上書き経路そのものを無くす）。
5. **起動順序の不具合修正自体にはキルスイッチを置かない**。CLAUDE.md の既存キルスイッチは
   すべて「ユーザー可視の新機能」を止めるためのものであり、「`app.listen()` を先に行う」は
   それに該当しない——無効化は今回の障害の再導入そのものであり、死んだコード経路を
   残す価値がない。緊急時の無効化手段としては `git revert` が適切。一方、監督ループの
   リトライ挙動自体（無制限リトライが問題を起こした場合に止める用途）にはキルスイッチ
   （`DEVRELAY_BOT_SUPERVISOR`）を付けた。

---

## testflight ポート採番: 「賢くする」のではなくレンジを分離する（2026-10-18）

2026-10-18、`testflight` コマンドが手動作成済みの Caddy サイト（`gentei-janken-viewer`、
ポート 9027）と同じポートを払い出し、衝突させた事故を受けて確定した設計判断。

1. **原因は採番ロジックが `TestflightService` テーブルの `max(port) + 1` しか見ていなかったこと**
   （`testflight-manager.ts` の旧 `getNextPort()`）。Caddy 設定（`/etc/caddy/sites.d`）や実際の
   LISTEN 状態は一切見ておらず、DB に行が無い手動作成サイトとは原理的に衝突し得た。
2. **「DB に加えて Caddy Admin API や `ss` も見て賢く判定する」方向は採らなかった**。
   手動作成サイトは今後も増え続け、判定ロジックが複雑になるほど「見落とし」の余地が残る
   （Caddy Admin API 未到達時のフォールバック、`ss` の uid 混在など）。実機調査の結果
   9100-9999 が LISTEN・Caddy 設定ともに完全に空いていたため、**採番を賢くするより
   「testflight 専用レンジ（9300-9499）を手動プロジェクト用レンジ（9001-9299）と分離する」
   方が恒久的で検証しやすい**と判断した。
3. ただし **レンジ分離だけでは「将来誰かが 9300 番台に手動で Caddy サイトを作る」事故を
   防げない**ため、保険として `net.createServer().listen(port, '0.0.0.0')` による実 bind 確認
   （`probeBindable()`）を採番の最終ゲートに残した。コストの小さい局所的な防御であり、
   レンジ分離という主対策を置き換えるものではない。
4. **既存 27 サービス（9001-9029 で稼働中）は移設しない**。Caddy reload + pm2 再起動 +
   `.env` 書き換えを全件行うリスクに対して、レンジ分離だけで新規衝突は防げるため得られる
   利益が小さい。レンジ規約は「新規採番のみ 9300+」とし、`CLAUDE.md` に明文化した。

---

## 既読状態（seenAt）はサーバー側が「現在値」を書く、クライアントの値は信用しない（2026-10-22）

会話既読状態のサーバー管理化（`Session.lastSeenAiAt`）で確定した設計判断。複数端末（WebUI /
Flutter）で共有する「既読マーカー」系の機能を今後追加する際の雛形として残す。

1. **「既読にする」API はクライアントから既読時刻の値を受け取らない**。
   `POST /api/sessions/:id/seen` は body 不要にし、サーバー側で「対象リソースの現在の最新状態
   （ここでは role='ai' の最新 `Message.createdAt`）」を読んで書く設計にした。クライアントの
   時刻を受け取る形にすると、古い値を送られて既読が巻き戻る事故が構造的にあり得るため。
2. **SELECT と UPDATE を分けず、相関サブクエリで1クエリにまとめる**
   （`UPDATE "Session" s SET "lastSeenAiAt" = (SELECT MAX(...) WHERE ...) WHERE s.id = ...`）。
   これにより「既読 API を叩いている最中に新しい応答が届く」というありふれたレースでも
   常に最新値を拾い、「開いている間に届いた応答も自動的に既読になる」という直感的な挙動に
   構造的になる（アプリケーション層で SELECT→UPDATE を分けるとこの保証が崩れる）。
3. **新フィールドの採用可否はキルスイッチ付きの既存フィールドに揃える**。`seenAt` は
   `GET /api/threads` の `running`/`lastAiAt`（`DEVRELAY_CONVERSATION_RAIL`）と同じキーに
   同居させ、キルスイッチ OFF 時は3つとも揃ってキー自体を省略する（個別にON/OFFを持たせない）。
   同じレスポンスに生える「同じ機能群に属する付加フィールド」は、専用のキルスイッチを
   新設せず既存のものに乗せるほうが、キルスイッチの組み合わせ爆発を防げる。
4. **クライアント側の「楽観的反映」はサーバー値と対等にマージし、永続化しない**。
   ポーリング間隔中のつなぎとして `localSeenOverrides`（`useConversationFeed.ts`）を持つが、
   localStorage には書かない。サーバーが複数端末間の唯一の真実の情報源であるという前提を
   崩すと、以前の「localStorage 管理のため端末間で同期しない」という元の不具合に逆戻りする。

---

## 読取PATのサーバー配布: 「サーバーに送らない」方針を env に限って覆した判断（2026-10-24）

前サイクル（会社 private リポジトリ clone 対応、commit `fa62645`）は「PAT はサーバー・DB・WS に
一切送らない」設計だった。本サイクルでこれを **サーバー env（`.env`）に限って**意図的に覆し、
認証済み Agent への自動配布に変えた。判断の経緯と、なぜ WS を「要求ドリブン」にしたかを残す。

1. **前提の見直しは「DB には送らない」を残したまま行った**。`Machine.token` が DB に平文保存
   されている事実（検証済み）から、「サーバー env に PAT を置く」＝「DB 侵害時に配布中の PAT も
   奪われる」という新しいリスクを負う。これは人間判断で明示的に受容した
   （前提として Fine-grained・対象リポジトリ 1 つのみ・`Contents: Read-only`・有効期限必須を
   厳守することが条件。`doc/company-repo-sync.md` §9.1 に明記）。**「DB には保存しない」は
   本サイクルでも不変**——PAT が触れるのは `.env`（プロセス env）→ HTTP/WS 応答 → Agent ローカル
   `.git/config` の 3 点のみで、Prisma 経由の永続化は一度も挟まない。
2. **WS 配布は「サーバーが push する」ではなく「Agent が要求する」形にした**。
   `server:agent:update`（既存、payload 空）に PAT を同梱する案は、**PAT が不要な機体（public
   clone 運用）にも毎回秘密を送る**ことになり露出面が不必要に広がる。要求ドリブン
   （`agent:repo:auth:request` → `server:repo:auth`）なら、private repo を使っている機体が
   必要な瞬間（`u` 実行前）だけ能動的に取りに行く形になり、「送らなくていい機体には一度も
   送らない」が構造的に保証される（`shouldRequestServerRepoAuth()` が origin を見て判定）。
3. **HTTP エンドポイントを `/api/public/*` には置かなかった**。既存の `/api/public/validate-token`
   は「認証不要」が定義そのものであり、無効トークンでも 200 を返す・レート制限が無い・
   `--force` 時はスキップされる等、秘密配布の前提（認証必須・失敗を隠す・常にレート制限）と
   正面衝突する。新設 `POST /api/agent/repo-auth` は既存の `/api/agent/*` 慣習
   （`authenticateByMachineTokenFull` + Bearer 認証）にそのまま乗せた。
4. **サーバーは生 PAT ではなく `Authorization: Basic <base64>` を返す**。クライアント側に
   base64 化や `x-access-token:` 規約を再実装させないための選択であり、同時に既存の
   `redactSecrets()`（`Authorization:\s*Basic\s+\S+` を伏せ字化）が万一のログ漏れにも
   そのまま効く形を保てる。
5. **サーバーから配布された `repoUrl` が origin と 1 バイトでも違えば書き込まない**。
   `git config --get-urlmatch` は URL 完全一致（末尾 `.git` の有無も区別）でしかマッチしない
   という前サイクルの制約がそのまま効くため、ここで曖昧な正規化（`.git` の補完/除去等）を
   行うと「書いたつもりの extraHeader が効かない」事故になる。一致しない場合は warn のみで
   何もしない（安全側）。
6. **origin の張り替え（`git remote set-url`）は runtime では一切行わない**。
   サーバー配布は PAT（`authHeader`）と参考情報としての `repoUrl` を返すだけで、Agent 側は
   `repoUrl` が自分の origin と一致するときだけ使う。env の設定ミス一つで全社内機の clone 先が
   黙って変わる事故を防ぐため、origin の切替は今後も人間が明示的に行うインストーラー
   `--repo`/`$env:DEVRELAY_REPO_URL` の責務のままにした。
7. **macOS の `u` を本サイクルで Linux（fa62645）と同等の exit code チェック + pre-flight
   チェックに揃えた**（人間判断、要件に追加）。サーバー配布導入後は「配布は効いたが
   macOS だけ exit code を見ずに古いコードで静かに restart する」という非対称な故障モードが
   新たに起きやすくなるため、本サイクルの範囲に含めて先に解消した。

## busy 判定は「自分の行」を踏まない — 観測対象と観測記録の分離（2026-10-24）

`u`（Agent 自己更新）の busy 判定が、WebUI のコマンド永続化（2026-10-18 `59a55a4`）導入後、
`u` 自身が保存した `Message` 行を踏んで busy と誤判定し続ける「自家中毒」を起こしていた
（WebUI からの `u` が永久に通らない）。再発防止のため、判定の仕様をここに記録する。

1. **「直近 N 分に活動があったか」は、活動の証拠を厳密に選ぶ**。`Message` テーブルは
   `role='user'`（人間/コマンド入力）・`role='system'`（コマンド応答）・`role='ai'`（AI 出力）が
   混在する。busy 判定の「作業中か」は **AI が実際に動いた証拠（`role='ai'`）だけ**を見る。
   コマンドの入出力（`u` 自身の往復を含む）は「作業している証拠」ではなく「作業を尋ねた記録」
   でしかなく、これを証拠に混ぜると判定対象が自分自身の観測行為を観測してしまう
   （`buildRecentAiActivityWhere()` にこの限定を一箇所に固定し、呼び出し側が role 指定を
   書き忘れても安全になるようにしている）。
2. **「tracker が張られているか」ではなく「最後に動いた証拠からの経過時間」で判定する**。
   `progressTrackers`（`session-manager.ts`）は `finalizeProgress()` の配信失敗や Agent 切断時の
   回収漏れで残留しうる（2026-10-18 の会話履歴レール根治で既知の事故クラス）。tracker の
   **有無**で busy を決めると、残留した瞬間から busy が恒久的に true になる。`getProgressTrackerAgeMs()`
   + 鮮度 TTL（`RUNNING_FRESHNESS_MS`、10分）で「有無」ではなく「鮮度」を見ることで、
   回収漏れが起きても TTL で自己回復する構造にする。本物の長時間ターン（無出力のビルド等）は
   別経路（`inFlightTurns`、TTL 6時間）が捕捉するため、この鮮度判定を短くしても判定力は落ちない。
3. **件数は「数えた値」だけを表示する**。busy の理由には「in-flight turn: N 件」のように実数を
   持つものと、「session running」「recent AI output」のように件数という概念が無いものがある。
   後者を一律「1件」に丸めて表示すると、AI が全く動いていなくても「AI 実行中（1件）」という
   誤った確信をユーザーに与える。`BusyState { kind, count: number | null }` で「数えていない」を
   型で表現し、`count: null` のときは件数を文言に出さない。
4. **実行中ターン台帳（`inFlightTurns`）の掃除は、両方の順序で必ず通る点に置く**。
   Agent の再接続は「旧 close が先に発火」「新 connect が先で旧 close が stale 判定で早期 return」
   の両方の順序が起こりうる。`handleAgentDisconnect()` の早期 return 経路は通らない可能性がある
   ため、`handleAgentConnect()`（新接続の登録直後）側にも同じ掃除（`clearMachine()`）を置く。
   二重実行（disconnect 側・connect 側の両方で呼ばれる）は no-op のため安全。

## チャット Markdown 表示: 外部ライブラリを入れず自前トークナイザにする理由（2026-10-25）

WebUI のチャット本文に Markdown レンダリング（テーブル対応等）を足すにあたり、
`react-markdown` 等の外部ライブラリを使わず `apps/web/src/lib/markdown-rules.ts` の自前
トークナイザ + `components/MarkdownBody.tsx` の薄い React レンダラで実装した。再発防止のため
判断根拠をここに記録する。

1. **ライブラリ追加は CJS 混入事故の面を広げる**。#309→#310 で `packages/shared` を Vite から
   使うだけで CJS が混入し白画面になった前例がある。`react-markdown` は unified/remark/micromark
   系で transitive 依存が 20 以上増え、同種の事故面が広がる。`grep -c 'require(' dist/assets/index-*.js`
   が 0 であることをビルドごとに確認する運用（既存ルール）は変わらないが、確認対象を増やさない
   方が安全。
2. **サーバーが本文を「素のまま連結」して配信するため、厳密な GFM パーサだと実配信形で壊れる**。
   `agent-manager.ts` は AI 本文の先頭に `📊 Rate Limit: …` 行を連結してから配信する（WebUI 向けの
   除去はしていない）。GFM 標準は「段落の直後に空行なしで続くテーブル」を認識しないため、厳密な
   GFM 実装を入れると `📊` 行の直後に表が来るケースで表が出ない。行ベースで「ヘッダ行＋区切り行が
   揃っていればその場でテーブル」と判定する自前実装なら、この事故が構造的に起きない。
3. **斜体（`*text*`/`_text_`）は実装しない**（ユーザー承認の最終決定）。`*.ts`/`agents/*` の
   ような glob や `foo_bar_baz`/`DEVRELAY_AGENT_REPO_TOKEN` のようなスネークケース識別子を誤って
   装飾する事故がほぼすべて斜体の誤爆に由来する一方、AI が強調に斜体を使うことはまず無く得られる
   価値がほぼ無いため、実装しないことで誤爆のバグクラスを丸ごと避ける。将来必要になったら
   `MdInline` に `italic` を 1 ケース追加するだけで戻せる設計にしてある。
4. **再帰するインライン解析では、モジュール共有の `RegExp.lastIndex` 手動管理を使わない**。
   `tokenizeInline()` は link/bold/strike の中身を自分自身で再解析するため、共有 `RegExp` の
   `exec()` + `lastIndex` で反復すると、再帰呼び出しが親フレームの `lastIndex` を書き換えて
   無限ループ→ OOM になる（実装中に `node --test` の SIGABRT で検出）。`String.prototype.matchAll()`
   は呼び出しごとに正規表現を複製する（spec 上の挙動）ため、再帰呼び出しがあるインライン解析では
   必ず `matchAll` を使う。

## スレッド引継ぎ `n`: 元スレッドの AI に書かせ、ファイルと DB の二重で持つ（2026-10-31）

仕様は `doc/thread-management-spec.md` §11。設計判断の要点:

1. **引継ぎ書は元スレッドの AI 自身に書かせ、作るのは元スレッドの `n make`**（2026-10-31 改訂。初版は新スレッドの
   `n 1` の時点で元スレッドに裏ターンを走らせていた）。全文脈（resume 中のセッション・触ったファイル）を知っているのは
   元スレッドの AI だけで、追加の API キーも要らない。作る操作を元スレッドに置くことで、ユーザーは書かれた本文を
   その場で読めるし、新スレッドの `n 1` は AI を呼ばずに即座に終わる。ターンは `pendingCrossQueries` 方式で、
   スレッドの `agentScopeId` で `server:session:start` してから送る。
2. **ターンは project 単位の副作用を止める**: Agent は毎ターン `.devrelay-output/` を消すため `handoverTurn: true` で
   抑止する。通知は抑止しない（今いるスレッドでの操作なので、他の AI 返答と同じく完了を通知する）。
3. **保存は `doc/handover/`（git 管理）＋ DB（`handoverNote` / `handoverDoc`）＋ scope dir の `handover.json`**。
   ファイルは人が読み `w` でコミットされる履歴、DB は一覧・最新判定と控え、`handover.json` は Agent が毎ターン
   注入に使う控えと pending 印。ファイルが消されても注入は続く。
4. **注入は conversation.json に混ぜない**。exec マーカーで履歴が切られても引継ぎは残る。条件は
   「履歴を注入する条件」または pending（引継ぎ・差し替え直後の 1 回。resume 中の Claude にも確実に届けるため）。
5. **「作成後に会話が進んだか」は `Session.lastActiveAt` で判定する**（Message の時刻ではない）。`n make` 自身の
   コマンド行（WebUI の永続化）と AI 応答行は作成後に保存されるため、Message で判定すると常に「会話あり」になる。
   `lastActiveAt` はプロンプト送信時（`touchSessionActivity`）にしか動かず、`n make` のターンでは更新されない。
6. **Windows Electron Agent は capability `thread-handover` / `thread-handover-make` を申告しない**（未実装を申告しない。raw-completion と同じ流儀）。

## 添付ファイルのパスは「AI が代用できない形」で渡す（2026-10-31）

Windows の Devin が空白入りの xlsx 名を開けず、`Get-ChildItem .devrelay-files -Filter *.xlsx | Select -First 1` で
古い別ファイルを読んだ事故の対策（`agents/{linux,macos,windows}/src/services/file-handler.ts`）。

- 保存名の空白（全角含む）は `_` に置換する（日本語は残す）。シェルの引用漏れで開けなくなる余地を減らす
- `buildPromptWithFiles` はパスを `"…"` で囲みサイズを併記し、「このフルパスだけを使う・ワイルドカードや別ファイルで
  代用しない・開けなければ報告する・PowerShell は -LiteralPath」を明記する。`.devrelay-files/` には過去の添付が
  残るため、AI が「それらしいファイル」で代用すると静かに誤答する（#325 静かなフォールバック禁止と同じ考え方）

## Content-Disposition は必ず `contentDisposition()` で組み立てる（2026-10-31）

Node.js の HTTP ヘッダーは Latin-1 範囲外の文字を受け付けず、`filename="社内….docx"` を生で入れると
`ERR_INVALID_CHAR` で 500 になる（WebUI で日本語名の添付がダウンロードできなかった原因）。
ファイル名を含む `Content-Disposition` は `apps/server/src/services/content-disposition.ts` の
`contentDisposition(type, filename)` を使い、ASCII フォールバックの `filename` と RFC 5987 の
`filename*=UTF-8''…` を併記する（`/api/files/:id`・エージェントドキュメント配信・履歴 ZIP で適用済み）。
新しいダウンロード系エンドポイントを足すときもテンプレート文字列で直接組み立てないこと。

## Usage（コスト集計）: 金額は都度計算・案件タグは compartment と分ける（2026-11-19）

- 金額は保存せず、`Message.usageData` から会話履歴と同じ `resolveMessageCost()` で毎回計算する（計算式の修正が過去分にもそのまま効く。二重管理しない）。集計の純関数は `packages/shared/src/usage-aggregate.ts` に置き、サーバー（API・サイネージ）と WebUI（小計・CSV）で共用する。
- 月は日本時間の暦月。Devin の請求期間（4日〜・太平洋時間）とは一致しないことを画面に明記し、合わせない。
- グループ（人）は 1 人 1 つ。複数を許すとグループ集計で同じ人のコストが二重に入るため。
- 案件（スレッド）はナレッジの `compartment` を流用しない。`compartment` は閲覧制限の壁なので、集計用に付け替えると見える範囲まで変わる。`Session.usageCase` を別に持つ。
- 金額不明（`resolveMessageCost` が null）のターンは 0 円で足し、件数を併記する（「-」を $0.00 と誤解させない方針の延長）。
- サイネージはログイン不要なので、URL の token（`Organization.usageSignageToken`、`randomBytes(24)`）で守り、返すのは名前・タグ・金額・回数だけ（スレッド名・メール・本文は返さない）。形式不正な token は DB を引かずに 404。

## Devin の usage は「このターン分」を記録する — ATIF final_metrics は累計になりうる（2026-11-19）

- resume で `--export` が過去ターンを含む全トラジェクトリを書き直す環境では、`final_metrics` はセッション累計になる。そのまま記録すると合算が実請求の十数倍になる（PC45/exuser59: $1,090 vs $83.06）。
- 補正は「ATIF が過去ターンを含むと言えるとき（resume かつ `0 < stepOffset < totalSteps`）」だけ行う。ターン分が来る機体（大半）を誤って差し引かないため、単調増加だけでは判定しない（ターン分でも約半分は偶然増える）。
- 優先順位: ステップ metrics の全合計が `final_metrics` と一致するとき → offset 以降の合計 ／ 前ターン累計以上 → 差分 ／ それ以外 → そのまま。前ターン累計は step offset と同じ寿命のファイルに保存する。
- 記録済み行の補正は自動判定せず、機体を人が選んで CLI で行う（dry-run で機体ごとの単調増加率と補正後金額を見てから）。元の累計は `cumulativeUsage` に残し、再実行しても結果が変わらないようにする。
- Devin のフルシート利用者は請求画面（オンデマンドコスト）に定額分が出ないため、DevRelay の金額の方が大きくなる。これは不具合ではないので補正しない。

## 案件必須はクライアント（WebUI）だけで止める・コマンド判定は shared で共用（2026-11-19）

- 「案件（`Session.usageCase`）が空なら AI プロンプトを送らせない」は WebUI（ChatPage・Lite）の送信前判定（`lib/usage-case-rules.ts` `decideCaseGuard()`）だけで行う。サーバーで拒否すると、入力欄の無い Discord / Telegram / MCP から一切送れなくなるため。
- 止めるのは AI プロンプトだけ。コマンドかどうかはサーバーと同じ `isTraditionalCommand()` で判定するため、本体を `packages/shared/src/command-classify.ts` に移し、サーバーは再エクスポートにした（基準が二重管理でずれると、WebUI では止まるのにサーバーではコマンド扱い、のような食い違いが起きる）。
- 案件の状態がまだ読めていない（スレッド未確定）ときは止める側に倒す。案件の取得自体に失敗した（Usage 無効・旧サーバー）ときは欄を出さず止めない。
- 必須モード `DEVRELAY_USAGE_CASE_REQUIRED` は既定 OFF（同じコードを使う他環境の挙動を変えないため）。会社環境だけ `.env` で ON にする。

## 案件タグを組織単位で「使わない／任意／必須」から選べるようにする（案件タグ組織設定サイクル、2026-12-05）

- ユーザー要望「案件表示するしないって設定でわけれない？」「組織設定に入れたい」への対応。上記の `DEVRELAY_USAGE_CASE_REQUIRED` はサーバー全体の環境変数 1 個しかなく、組織ごとに変えられなかった。
- 表示の有無と必須の有無を別トグルにせず、`'hidden' / 'optional' / 'required'` の3択ひとつにまとめた（`Organization.usageCaseMode`、DB 0041）。UI・判定が2系統に分かれると食い違いが起きやすいため。
- 優先順位は 組織設定 → 新環境変数 `DEVRELAY_USAGE_CASE_MODE` → 旧環境変数 `DEVRELAY_USAGE_CASE_REQUIRED=1`（'required' 読み替え） → 既定 'optional'。1 つの純関数 `decideUsageCaseMode()`（`services/usage-rules.ts`）に一本化し、組織未所属ユーザーは組織設定が届かず環境変数側がそのまま効く（`org-ai-defaults.ts` の `resolveOrgAiContext()` と同じ「未所属=制約なし」の設計原則を踏襲）。
- 旧環境変数は削除せず最下段のフォールバックとして残した（会社環境が既に使用中のため、組織設定を導入しても無指定なら挙動を変えない）。
- `CaseTagBar`（チャット入力欄の上の「🏷 案件」欄）が `mode === 'hidden'` のとき自分で `null` を返して消える設計にし、`ChatPage.tsx`/`LitePage.tsx` 側は無改造で済ませた（既存コンポーネントが自律的に状態を見て消える形の方が、呼び出し側に条件分岐を足すより壊れにくい）。

## プランモードの Bash ゲートが SDK 0.3 系で無言に崩れた問題の根治（サイクルS1、2026-11-12）

2026-09-12 の「プランモード書き込みゲート穴の根治（chat 経路）」（上記セクション、`#332`/`#333`）
で導入した `decidePlanPermission()` は、2026-09-20 の SDK `0.2.80 → 0.3.278` バンプ
（`d87d003`）以降、**Bash について一度も呼ばれなくなっていた**（実装・テストは無傷のまま、
SDK の内部動作が変わったことで到達経路が失われた）。原因・修正の詳細な調査記録は
`doc/plan-gate-hook-plan.md` に全文を保存している。ここには再発防止のための設計判断だけを残す。

1. **`permissionMode:'plan'` は SDK 0.3 系の CLI 内部で `'auto'` モードに変換される**
   （機能ゲート `useAutoModeDuringPlan` が有効な場合。バイナリ内 minified 関数名で
   `function UKt(e){ if(!zEn()) return null; return VR(!0), L1(e) }` のような形。`zEn()`/`VR()`
   はいずれも非公開の内部実装）。変換後は auto-mode classifier（モデル自身の判断）が
   `canUseTool`/フックより前に allow/deny を確定させる経路に入り、DevRelay 側のどの防御
   （`allowedTools`・`decidePlanPermission`）も素通りする。この経路は **SDK の公開ドキュメントに
   記載が無く、バージョンや機能フラグの状態で黙って挙動が変わり得る**。
2. **教訓: SDK のバージョンバンプ（0.2→0.3 系のような major 相当の変更）では、権限
   （`permissionMode`/`allowedTools`/`canUseTool`）の意味変更を明示的に検証対象に入れること。**
   0.3 移行時の調査サイクル（SDK-0/SDK-1/SDK-2、`doc/sdk-0.3-migration-findings.md`）は型定義差分と
   実行ファイル検出だけを検証し、権限層の実機動作検証を行わなかったため、2 ヶ月近く気づかれなかった
   （deny 記録の断絶は `d87d003` の約2時間後から）。SDK バンプのたびに「plan モードで
   book-keeping 用の非許可コマンド（例: `python3 -c "print(1)"`）が実際に deny されるか」を
   実機で 1 回確認する運用を次回以降のバンプ手順に加える。
3. **対策は『SDK の挙動には依存しない』防御層を置くこと**: `permissionMode` の意味解釈が
   SDK 側で変わっても影響されない唯一の層が `hooks.PreToolUse`（SDK の型定義が「PreToolUse
   hook denies は canUseTool より前に解決する」と明記する、ドキュメント化された契約）。
   `agents/{linux,macos}/src/services/ai-runner.ts` の plan 分岐では、この PreToolUse フックを
   唯一の権威とし、既存の `decidePlanPermission()`（ロジックは変更していない）をそのまま呼ぶ。
   `canUseTool` は「フックが判定を返さなかった場合」（`AskUserQuestion` 等）の第 2 防衛線として
   残すが、Bash の実効防御としては当てにしない。
4. **実機確認の方法**: 一時ディレクトリ・読み取り専用コマンドのみで実 SDK を起動し、
   PreToolUse フックの呼び出し回数と `canUseTool` の呼び出し回数を記録するプローブ
   （`agents/{linux,macos}/tests/plan-gate-live.test.mjs`、既定 skip・
   `DEVRELAY_PLAN_GATE_LIVE=1` で実行）を用意した。フック呼び出し 0 件のまま Bash が
   実行されたターンは `agent.log` に `🚨 PLAN GATE REGRESSION` を出す（`ai-runner.ts` の
   `finally` ブロック）。
5. **`agents/windows`（Electron GUI 版）は `claude` CLI を直接 spawn する構造のため
   in-process フックを実装できない**。DevRelay のプランモード書き込みゲート自体は windows でも
   `--permission-mode plan` + `--disallowedTools ExitPlanMode` で一定機能するが、Bash の
   allowlist 強制（本サイクルの対象）は未対応のまま。サーバー側は `'plan-gate-hook'` capability
   の有無でこれを見分け、未申告 Agent へのクロスユーザー ask を fail-closed で断る
   （`cross-ask-isolation-rules.ts`）。CLI フック配布（windows 対応）は次サイクル候補。

## Agent 再接続ロジックの設計判断（2026-11-14）

自宅PC（fwjg2507-FMVD34003）が pong タイムアウト切断後、DNS エラーの再接続を約13回くり返した末に
`Connecting...` を最後に3日間沈黙した事故の根治（`doc/devlog/2026-11-14_072449.md`）で、
`agents/{linux,macos,windows}/src/services/connection.ts` の再接続ロジックに2つの設計判断を入れた。
将来の改修でこの判断の理由を忘れて「シンプルに戻す」方向のリファクタをしないよう、ここに残す。

1. **安定判定は「open で即リセット」ではなく「60秒 OPEN を維持できたらリセット」にした。**
   windows の旧実装は `ws.on('open')` で無条件に `reconnectAttempts = 0` していたが、これを
   linux/macos にもそのまま揃えると、本ドキュメント冒頭の警告（Agent を pm2 に登録すると
   同一 machineId で二重起動し、サーバーが新接続のたびに旧 WebSocket を切断するため無限
   再接続ループになる。`doc/agent_noresponse_20260814.md`）の状況で **2秒間隔の接続嵐が
   無期限に続く**。open は毎回成功するため、open 即リセットは「毎回 attempt 1 の2秒固定」を
   固定化してしまう。そのため `connectToServer()` の `open` ハンドラで `stableConnectionTimer`
   （`DEFAULTS.reconnectStableThreshold`=60000ms）を張り、**60秒 OPEN を維持できたときだけ**
   `reconnectAttempts = 0` にする方式にした。長時間安定していた接続が切れた直後はまだ 0 のままなので
   正しくバックオフが効き、フラップ（open 直後に close）時は 60 秒に届かず効かないためホットループを
   起こさない。旧 `scheduleReconnect()` 内の「`lastConnectedAt` からの経過時間で判定」方式
   （長時間安定後の切断で**毎回**真になりバックオフが無効化されていた、本サイクルの直接原因）は
   削除した。
2. **`maxAttempts` による打ち切りは撤廃し、無期限リトライ＋`maxDelay`（30秒）の遅延上限のみにした。**
   旧実装は 30 回到達でログを出して `return` するだけで `process.exit` もせず、プロセスが生きたまま
   永久に沈黙していた。`process.exit` を主軸にしなかったのは、crontab `@reboot` の nohup 起動機
   （pm2 に登録できない運用、本ドキュメント冒頭参照）では終了すると自動復帰しないため。
   代わりに `computeReconnectDelay()`（`packages/shared/src/reconnect.ts`）で指数部を 30 で clamp
   し、attempt が無限に増えても `maxDelay` で頭打ちになり Infinity/NaN にならないようにした。
   加えて60秒間隔の常駐監視（`startReconnectSupervisor()`）を新設し、「ws が生きていないのに
   `reconnectTimer` も無い」状態を検出したら復帰させる保険を置いた（通常の
   `close`→`scheduleReconnect`、watchdog タイムアウト→`terminate()`→`close` の経路で必ず
   戻るはずだが、将来の改修でその経路が壊れた場合の二重の保険）。`disconnect()`（SIGINT 等の
   意図した終了）では `shuttingDown` フラグで supervisor 自身を止める。

## チャット履歴の alt+tab 復帰リフレッシュ: 「取り直す」ではなく「取り直さない」を既定にした判断（2026-11-17）

WebUI チャットで上にスクロールして過去を読んでいる最中に alt+tab で離脱→復帰すると、表示が
最下部へスナップし読んでいた過去メッセージ自体が消える既存バグ（`doc/changelog.md` 2026-11-17
参照）の根治で、`ChatPage.tsx` の `visibilitychange`/WS 再接続ハンドラに入れた判断を残す。
将来の改修で「取りこぼし対策なら素直に毎回取り直せばいい」と単純化したくなった時のための記録。

1. **「visible かつ WS 生存中」は refresh 自体を行わない（鮮度より位置保持を優先）。**
   既存のタブ復帰 refresh は「iOS Safari 等で WS ごと切られた場合の取りこぼし保険」として
   書かれていたが、実装は WS の生死を見ずに常に `loadHistory('refresh')`（`limit: 10`）を呼んでいた。
   WS が生きている限り hidden 中の新着は WS 経由で `addMessageToTab()` が既に state に入れているため、
   この条件下での refresh は「取りこぼしの無い状態を、わざわざ最新10件に縮めてから作り直す」だけの
   有害な操作になっていた。`decideHistoryRefresh()`（`apps/web/src/lib/chat-scroll-rules.ts`）は
   この場合 `skip` を返し、呼び出し側は本当に何もしない。「何もしない」を選んだのは、DOM を
   一切触らなければ `scrollTop` は再描画無しでブラウザがそのまま保持してくれるため、スクロール
   位置復元ロジックより確実だから（復元は「ズレの発生源を無くす」より一段弱い対策）。
2. **WS が切れていた場合（`reconnect` トリガ、または `visible` だが `wsConnected=false`）は
   refresh を続行するが、位置は保持する（`scrollPolicy: 'keep-position'`）。** この経路では
   実際に取りこぼしが起こり得るので鮮度を諦めるわけにはいかない。その代わり `loadHistory` 側で
   `setTabs` 直前に `scrollTop`/`scrollHeight` を記録し、更新後に `resolveRestoredScrollTop()`
   （`scrollHeight` の変化分を差し引くだけ。`loadOlderMessages` の既存手法と同じ）で復元する。
   既存の `stick-bottom` 経路（4連 `scrollToBottom` + `shouldAutoScrollRef=true`）とは完全に
   分岐させ、`keep-position` では `shouldAutoScrollRef`/`historyJustLoadedRef` を一切変更しない
   （「今ユーザーが下端にいるか」という既存の状態を、位置保持のための一時的な処理で壊さないため）。
3. **`atBottom` の計測は「今測る」を優先し、「離脱時点の記憶」（`wasAtBottomOnHideRef`）は
   フォールバックに留めた。** 復帰直後は環境によって `scrollHeight`/`clientHeight` の DOM 計測が
   一瞬不安定なことがある（既存コメント「iOS Safari 等でタブがバックグラウンドから戻った際に対応」
   が示す経験則）。今測った値が取れればそれを信じ、コンテナ未マウント等で測れない場合のみ
   離脱時点の記憶で代替する（両方失敗した場合は `null` → `decideHistoryRefresh` が安全側
   （`stick-bottom`）にフォールバックする）。
4. **`handleScroll` の `shouldAutoScrollRef` 判定を片方向から双方向に変えた。** 従来は「下端から
   離れたら無効化」のみで、手動で下端まで戻しても新着受信（`addMessageToTab`）まで有効化されな
   かった。`keep-position` の導入で「無効化されている時間」が延びる方向の変更をする以上、ユーザーが
   自分で下端に戻した操作には即座に応答すべきと判断し対称化した（`addMessageToTab` 側の「新着受信で
   無条件に有効化」は今回は対象外。Agent 実行中に上を読んでいると新着で引き戻される別問題のため）。

## Backlog 連携の設計判断（2026-11-21）

1. **API キーは人ごと、使ってよいプロジェクトも本人が選ぶ。** Backlog の API キーは発行者と同じ権限で動くため、
   組織共通キーにすると「本人が見られない課題に AI が触れる」「更新履歴が共通アカウントになる」。人ごとのキー＋
   DevRelay 側の許可リスト（一覧・閲覧・状態変更のすべてに適用）の二重で絞る。
2. **状態は「段階（start/test/done）→ プロジェクトごとの状態 ID」の対応で扱う。** 状態は ID も名前もプロジェクトごとに
   違うため、名前から自動推測（`guessPhaseMap`）し設定画面で直せるようにした。「なし」にした段階は推測で埋め戻さない。
   並び順で前に戻す変更は AI からは `--force` 必須（取り違え防止）、画面からの人間の変更は許可。
3. **1 人で複数スペースを持てる「接続」形式。** devrelay.io ではお客様ごとにスペースが違い、1 人が複数スペースを使うこともあるため、
   スペースは環境変数ではなく個人設定（`backlog_connections`、JSON 全体を暗号化）に置く。課題キーのプロジェクトキーから接続を
   自動判定し、同じキーが 2 スペースで有効なときだけ 409 で人に解消させる。`DEVRELAY_BACKLOG_SPACE` は追加時の初期値のみ。
4. **スレッドと課題のひも付けは既存の案件欄（`Session.usageCase`）に課題キーを入れるだけ。** DB 変更なしで、利用料の案件別集計が
   そのまま課題別になる。AI の着手（start）では、案件が空か課題キーのときだけ上書きする（人が付けた案件名は残す）。
5. **スキルはプランモードでも使える（`isBacklogSkillInvocation`）。** 「この課題をやろう → 処理中」の会話はプランモード中に起きるため。
   スクリプトはサーバー API を呼ぶだけでリポジトリを書き換えない。判定はパス末尾一致＋絶対パス限定、複合・リダイレクトは従来どおり拒否。
6. **スキルのスクリプトは jq を使わず、値は一時ファイル経由で curl に渡す。** Windows の Git bash 版 curl（mingw）は引数の日本語を
   Shift_JIS に変えてしまい、さらに `/tmp/…` を読めないため `cygpath -m` で変換する。サーバーは `format=text` で平文を返す。
   値は `-G` で URL に載せるので POST の本文は空になり、curl は Content-Length を付けない → 前段の IIS が 411 を返すため、
   POST のときだけ `Content-Length: 0` を明示する（ローカルの素の HTTP サーバーでは再現しないので、前段込みで確認すること）。
7. **課題一覧の既定は「自分＋担当なし」。** 「まだ誰も持っていない課題」を拾って着手する流れを想定。Backlog API に
   「担当者なし」の指定が無いため、`mine` 以外は担当者を指定せず最大 100 件（更新順）取ってサーバー側で絞る（漏れるのは古いものだけ、
   と割り切った）。設定欄は外部サービス連携なので「🔗 連携」タブに置く（AI タブではない）。
8. **状態変更の経過は本文ではなくコメントに積む（`*AI自動追記 YYYY/MM/DD HH:mm:ss：やったこと`）。** 本文＝依頼、コメント＝経過、という
   課題管理の一般的な分担に合わせた。本文の「状況：」欄に追記する案は、テンプレートがプロジェクト依存・同時編集で他人の変更を消す恐れ・
   本文が長くなるため撤回。状態・担当者・コメントを 1 回の PATCH で送り、Backlog 上で状態変更と同じ記録に並べる。画面からの変更は
   `*DevRelay` で区別。着手時の担当者は「空なら自分（API キーの持ち主）」のみ自動で入れ、他人の担当は上書きしない。
9. **自動で埋めるのは「空なら入れる」項目だけ（開始日・担当者）。** 期限日・予定時間は人が決めるもの、実績時間は経過時間と実作業が
   ずれるため自動では入れない。完了報告のコメントには「このスレッドでの AI 作業回数」だけを添え、**利用料は書かない**
   （Backlog はお客様側の人も見るため。ユーザー決定）。回数はスキルが応答途中で呼ばれる都合で保存済みの AI 応答数 + 1。
10. **スレッド一覧の Backlog 状態は「控え」を出すだけで、一覧表示のたびに Backlog へ問い合わせない。** 一覧取得のたびに外部 API を
    叩くとスレッド数に比例して遅くなり API 上限にも近づく（ユーザー指摘で一括問い合わせ案を撤回）。DevRelay が Backlog とやり取りした
    ついで（課題表示・状態変更・スキルの show/move・プロンプト 1 行）に UserSettings `backlog_status_cache` へ控え、一覧はそれを読む。
    Backlog 側で直接変えた分はスレッドを開くまで古いまま、ホバーで「○○時点」を出して鮮度を明示する。DB 変更は避けた。

## 進捗表示を消す手段は「単一経路＋関門の直列」にしない（ゴースト進捗ボックス根治サイクル、2026-12-03）

WebUI の進捗ボックス（`Tab.progress`）が、サーバー側は正常完了していてもブラウザ側だけ残り続ける
既存バグの根治で得た教訓。真因は「消す手段が `web:response` 受信時の `clearProgressOnTab` 1つだけで、
かつそれが `sessionParticipants` 登録・`shouldRouteToTab`・`suppressConnectRef` という 3 つの関門を
**全部直列で**通らないと効かず、どれか 1 つで落ちても復旧手段が無かった」こと。以後、同種の「ある状態を
消す／終わらせる」設計をするときは次を踏む。

1. **状態を終わらせる通知は、その状態を始めた経路の参加者管理（`sessionParticipants` のような購読リスト）に
   依存しない独立したシグナルを別に持つ。** 購読リストは再接続で自動復帰しない・疑似クライアント（MCP 等）は
   そもそも登録されない、といった欠落が起きやすい。`broadcastWebRawMessageToUser()`（ユーザー単位・登録不問の
   配信、サイクルO1 で導入済み）のような「ユーザー全タブへ無条件」の経路を終了シグナル専用に使う
   （`turn-end-signal.ts`）。
2. **ルーティング用の厳密一致フィルタ（sessionId 不一致で drop 等）は、終了シグナルには適用しない。**
   終了シグナル自身が持つ ID との一致だけで判定し、`shouldRouteToTab` のような汎用ルーティングを通さない。
3. **「抑止フラグ」は本文の種類を見ずに無条件で効かせない。** `suppressConnectRef` が「`//connect` 送信中は
   クリアを一切止める」という無条件抑止だったため、割り込んできた本物の回答まで抑止されていた。抑止は
   「抑止したい本文の種類か」を見てから効かせる（`isConnectAckMessage()` のような判別を挟む）。
4. **復旧手段ゼロを許さない: スレッド切替・再接続時の negative ack ＋ 時間切れの自己修復を両方持つ。**
   `POST /…/switch` やソケット再接続のタイミングで「今は実行中でない」を明示的に伝える negative ack と、
   それも効かなかった場合に備えた一定時間（サーバーの更新間隔の 10 倍程度）での自己失効ウォッチドッグを
   両方用意する。片方だけでは「新しい関門がもう一つ増えるだけ」になる。

## 「外部 import ゼロ」規約のファイルから別の規約ファイルのロジックを使いたいときはコールバック注入する（共用調査モードサイクル, 2026-12-05）

`cross-ask-scope-rules.ts`（クロス ask の Bash/パス制限）と `plan-permission.ts`（通常のプランモードの
Bash 判定）はどちらも「外部 import ゼロ」規約（`node --test` から `dist/` を直接 import してテストする
ため）を持つ。両方に同じ規約があっても、**一方から他方を import してはいけない**——規約の目的が
「このファイル単体が他の変更に引きずられない」ことである以上、規約ファイル同士が依存し合うと
その保証が崩れる。

解決策は既存の `isPathAllowed`（`cross-ask-path-guard.ts` の fs 依存処理を呼び出し元から注入する
パターン）と同じ**コールバック注入**。`decideCrossAskToolPermission()` に `isBashCommandAllowed`
という関数型パラメータを足し、実装（`plan-permission.ts` の `decideBashCommand()` を呼ぶ処理）は
両方を import できる `ai-runner.ts` 側に置いた。規約ファイル自身は「判定の型」だけを知り、
「判定の中身」は呼び出し元が選べる——新しいロジックを追加するたびに規約ファイルへの import を
増やしたくなったら、まずこの形で解決できないか考える。

## 既存の監査経路が新機能にそのまま効くか、実装前に確認する（共用調査モードサイクル, 2026-12-05）

クロスユーザー ask で Bash を許可する機能を作る際、「実行されたコマンドの監査ログをどう残すか」を
新規実装すべきか検討した。調べた結果、クロス ask の PreToolUse フック分岐は Bash 対応の**前から**
無条件で `options.onAutoApproved?.()`/`options.onPolicyDenied?.()` を呼んでおり、サーバー側は
これを `ToolApproval` テーブルにコマンド全文付きで記録していた（Bash 専用の分岐ではなく、
あらゆるツール呼び出しに効く既存の仕組み）。新しい監査テーブル・新しい WS メッセージ・新しい
サーバーハンドラは一切不要だった。

教訓: 「新機能に監査が必要そう」と思ったら、まず**既存のツール承認・ツール呼び出しの通知経路が
対象の分岐を既に通っているか**を先に確認する。本サイクルでは該当分岐（PreToolUse フックの allow/deny
両方の return 直前）に既にコールバック呼び出しがあったため、Bash を許可リストに追加しただけで
既存の記録経路がそのまま拾った。逆に、もし新しい分岐（フックを通らない経路）を作っていたら、
同じ理由で見落としていた可能性がある。

## 新規スレッドの AI は `Project.defaultAi` を単一情報源にする・一時的な変更は別コマンドに分ける（プロジェクト AI 選択サイクル, 2026-12-06）

新規スレッド作成時に使う AI の決め方が入口ごとに食い違っていた（`//connect`/`p` だけ「直近スレッドの
`aiTool` → 無ければ `Project.defaultAi`」という継承ロジックを持ち、`POST /api/threads`・MCP
`submit_instruction`/`ask_project` は `Project.defaultAi` を直読みしていた）。原因は、継承ロジックが
「Agent 切断→再接続後も `a` で選んだツールを引き継ぐ」(#307) という別の目的のために書かれ、
その副作用として「新規スレッドの既定 AI」という別概念まで決めてしまっていたこと。

- **「プロジェクトの既定 AI（＝ユーザーの意思）」と「実行時の差し替え（＝Agent の都合）」を
  混ぜない。** Agent が要求 AI を別ツールへ無断で差し替えた報告（`agent:session:aiTool`）を受けて
  `Project.defaultAi` まで書き換える実装（#307 時点）があったが、実行時の差し替え自体は
  `pickAvailableAiTool()`（フォールバックリスト方式）が毎回やり直すため、席を動かす必要が無い。
  「実態に合わせて設定を書き換える」という判断は、一見親切でも「次回以降もその設定で動く」という
  別の意味を持ってしまうことに注意する。
- **常設の切り替えと一時的な切り替えは、同じコマンドの暗黙の副作用ではなく別コマンドにする。**
  `a` は「プロジェクトの既定も変える」という副作用を持つため、「このスレッドだけ試す」ができない。
  既存コマンドの意味を変えず（既存ユーザーの操作を壊さない）、副作用の有無だけが違う姉妹コマンド
  （`a!`）を足す方が、オプション引数で分岐を増やすより呼び出し側の見通しが良い。

## 設定の上書きは「対象を決めたときの条件」と一緒に効かせる（プロジェクトモデル固定サイクル, 2026-12-07）

モデル ID は AI ツールに依存する値なので、`Project.aiModel` / `Session.aiModel` は
**それを決めた AI（`Project.defaultAi` / `Session.aiTool`）で実際に動くターンにだけ**使う。
`a!` や Agent の無断差し替えで別の AI が動くときに、他社のモデル ID を CLI へ渡さないため。
AI が実際に変わる書き込み（`a`・`a!`・WebUI の「AI」列・差し替え報告）では固定も一緒に消す。

- モデルを解決する場所は `sendPromptToAgent()` / `execConversation()` の 2 か所だけに保つ。
  ここに挟めば ask・teamexec・MCP・引継ぎを個別に配線せず全経路に効く。入口ごとに `model` 引数を足さない。
- モデル一覧との一致は条件にしない（一覧に載る前の新モデルも固定できるように）。打ち間違いは設定時の警告で拾う。
- コマンドの範囲は対で揃える: `a`/`l` = プロジェクト、`a!`/`l!` = このスレッド。個人設定は `l me:`。
- チャット系コマンドで `UserSettings` を読み書きするときは `context.userId` を直接使わない。
  Discord/Telegram ではチャット側の ID なので `resolveDbUserId()` を通す。

## 環境変数の機能スイッチを組織設定にするときは、発行側と閲覧側を同じ判定にする（機能設定の組織単位化, 2026-12-08）

`DEVRELAY_RESPONSE_SHARE` を組織単位にする際、「リンク発行時だけ組織を見れば足りる」と考えたが、
閲覧ルート（無認証の公開ページ）と履歴 API が環境変数だけを見ていると、組織 ON・env OFF の環境で
**発行したリンクが 404 になる**。1 つのスイッチを読む場所を全部列挙し、発行・表示・閲覧の
すべてで同じ解決（組織 → env）を使うこと。組織レイヤーは `DEVRELAY_ORG_FEATURE_DEFAULTS=0` で
丸ごと外せるようにし、組織設定の読み取り失敗は env のみへフォールバックする。

## `modelUsage` はセッション累計。そのターンの値として読まない（2026-12-23）

Claude の `usageData.modelUsage`（`costUSD`・`outputTokens`）はスレッド開始からの累計。
コストは 2026-11-26 に前ターンとの差分にしたが、使用モデルの判定は累計の最大キーのままで、
モデルを切り替えた直後のターンが旧モデルで表示された。使用モデルは Agent が記録した
`usageData.model` を優先し、記録が当てにならない場合（Haiku・欠落）だけ前ターンとの差分で補う。
`modelUsage` を新しく読むコードを書くときは、前の AI ターンの `usageData` を一緒に渡すこと。

## Bash コマンドの可否は 1 つの解析器で判定し、解釈できない入力は拒否する（2026-12-27）

- コマンド文字列の解析は `parseShellCommand()`（shared）だけで行う。Agent 側で独自の分割や引用符の
  処理を書き足さない。解析失敗は拒否（自動承認の判定では人に確認）。
- 読み取り専用として許可するコマンドを増やすときは、そのコマンドの引数で書き込み・実行・送信が
  できないかを確認し、必要なら `checkCommandArguments()` に足す。
- 入力例は `packages/shared/tests/fixtures/shell-command-cases.mjs` に足し、shared・linux・macos の
  テストで同じ表を使う。
- `plan-permission.ts` は linux と macos で同一に保つ（テストで固定）。

## タスク（定期実行）は専用の実行経路を持たず、既存の実行に相乗りする（2026-12-28、指示書 v0.4）

- 時刻が来た指示は `execConversation()` に送る。Agent に専用の受信処理や許可ゲートを足さない
  （ツールの承認は機体の「全ツール自動許可」に従い、OFF の機体には送らない）。
- 成否はサーバーが `handleAiOutput()` の完了報告から読む。`turnId`（`task-<runId>`）で同じ会話の
  人の発言と区別する。`k` は完了報告より先に届く取消の通知で記録する。
- タスクの記録は実行中ターンの台帳を操作しない。台帳を消すと、まだ動いているターンに次の回が重なる。
  消すのは送信に失敗したときだけ。
- 実行の会話は通常のスレッドとして扱う（一覧・ナレッジ・管理者の閲覧の決まりに従う）。

## アカウントに紐づくブラウザ保存値は `storageKey()` を通す（2026-12-28）

localStorage はオリジン単位で共有されるため、別パスに置いた DevRelay が同じ名前を上書きし合う。
ログイン情報やアカウントに紐づく値を新しく保存するときは `lib/base.ts` の `storageKey()` を使う
（ルート配信では名前が変わらない）。テーマ・言語などの表示設定は共有のままでよい。
旧い名前の値は、どの DevRelay のものか判別できないので引き継がず削除もしない。
これは上書き防止であって隔離ではない。
