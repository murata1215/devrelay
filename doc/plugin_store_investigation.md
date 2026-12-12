# プラグインストア read-only 調査（サイクル PL-0）

調査日: 2026-12-13 / コード変更なし（調査のみ）

## 0. 背景と設計原則

devrelay.io（本家）をプラグイン／スキルのストア運営側にする。他組織の DevRelay は利用側で、本家の公開索引（`murata1215/devrelay-plugins`）を読んで機体ごとに選ぶだけにする。既存の Capability 配布基盤・索引リポ・Plan/Exec ゲートを最大限流用する。

作る順（3社レビュー後）:
- **PL-1**: 人間が URL を 1 件入れる → 機械検査つきの Plan → 承認 → 取り込み（vendoring、commit 固定、検査結果の記録）
- **PL-2**: 「プラグイン」タブ。取り込み済み × 機体のチェック表と撤回操作
- **PL-3**: 候補フィード（固定の情報源を定期調査。事実表示が中心で AI のおすすめは参考表示。本家のみ有効）

設計原則:
- AI の所見（安全・おすすめ）を承認の関門にしない。関門は機械的に抜き出した事実と人間の承認
- 外部から取得した文章（README 等）は非信頼データとして扱う

## 1. 調査で分かった事実

- **サーバー内から使える投入経路が無い**: 投入→プラン→承認の処理は MCP ツールのハンドラ内に直接書かれており（`apps/server/src/mcp/tools.ts:895-1109` submit_instruction、`:1114-1292` approve_implementation）、別の場所から呼べる関数が無い
- **承認の関門**: `Session.approvedAt` の原子的な claim（`tools.ts:1196-1203`）と `evaluateApproveGuard`（`submission-guard.ts:54-114`）。`planReadyAt`/`execCompletedAt` はバッジ表示用で承認判定には使われない。人が WebUI の `e` で exec する経路（`command-handler.ts:1313`）は `approvedAt` を通らない
- **サーバーは GitHub に一切アクセスしていない**: marketplace.json を読むのは Agent だけ。agent-skills は自前の浅い clone（`marketplace-clone.ts:35-72`）、claude は CLI が `~/.claude/plugins/marketplaces/<name>` に clone
- **capabilityConfig は機体（同一 hostname）単位の JSON**（`schema.prisma:182-183`）。project スコープは存在しない。候補は自由入力でカタログ無し。検証は形式のみ（`capability-config-rules.ts:30-86`）
- **claude:plugin は撤去されない**: adapter に `hasManagedState` が無く、クリーンアップに入らない（`capability-sync.ts:164`、spec `doc/devrelay_capability_spec_v2.md:319,347`）。チップを外しても Claude 側に残る
- **agent-skills:standard は撤去する**: `decideRemovals`（`agent-skills-adapter.ts:610-617`）。索引の取得・解析が成功したときだけ実行する安全装置付き。索引からエントリを消すと、チップが残っていても `notAllowed` 扱いになり撤去される
- **devin:plugin** も撤去する（`devin plugins remove`）が、Web 側の配線（Phase 2）と実機検証は未実施
- **版の固定・更新保留の手段は無い**: items は `{provider, kind, id}` のみで他キーはサーバーが落とす（`capability-config-rules.ts:81`）。索引は常に HEAD を読む（`marketplace-clone.ts:57-59`）。間接的な手段は `~/.claude/plugins/blocklist.json`（Claude のみ）、同名の非管理ディレクトリ（上書きされない）、fork の指定、索引リポ自体のバージョン管理
- **更新判定**: claude は plugin.json の version → エントリの version → SHA の順（SHA だけの変更では更新されない場合がある）。agent-skills は marker の sourceCommit が索引 HEAD と同じなら present、違えば version 不一致か content hash 差で更新。devin:plugin は commit のみで判定
- **配布の届き方**: main への push は、接続時・設定変更時・idle sweep（初回 5 分後、以降 30 分ごと、`capability-sweep.ts:21-23,68-75`）・AI 起動前の再調整（claude のみ、5 分キャッシュ）で届く。sweep に env キルスイッチは無い（機体の capabilityConfig を null にするのが唯一の停止手段）
- **Agent 側の対象**: capability-sync は `agents/linux` のみ（`connection.ts:145-147`）。macOS Agent には無い
- **索引リポの現状**（`/home/devrelay/devrelay-plugins`、origin `git@github.com:murata1215/devrelay-plugins.git`）: vendoring 済み 6 件（commit-commands / pr-review-toolkit / devrelay-hello / context7 / typescript-lsp / access-migration）。skills を持つのは access-migration のみ。取り込み元 SHA は marketplace.json の description に手書き。更新キーは plugin.json の version。変更ごとに CHANGELOG に 1 行
- **プランモードでの上流取得**（本セッションで実測）: `curl` は通る（`Bash(curl *)` が `constants.ts:370` の既定許可）。WebFetch/WebSearch も許可。`git clone`・`git ls-remote`・`gh`・`node` は拒否される。よって AI の取得結果を関門の事実にはせず、サーバー側で取得する方針とする
- **サーバーの外向き HTTP**: `proxy-dispatcher.ts` が undici のグローバル dispatcher を設定するため、素の `fetch()` が自動でプロキシを通る

## 2. (a) 流用できる箇所

| 用途 | ファイル:行 |
|---|---|
| 投入の部品 | `tools.ts:915`（checkCommandPermission）, `:984`（createSession）, `:992-993`（planTurnId）, `:1004-1005`（addParticipant）, `:1009-1012`（startAgentSession）, `:1041-1058`（Message 保存）, `:1067-1081`（sendPromptToAgent + `resolvePermissionPolicy('mcp')` + `fenceHumanText`） |
| 承認の部品 | `submission-guard.ts:54-114`, `tools.ts:1196-1203`, `:1244-1254`（execConversation + resumeSessionId）, `:1264-1276`（失敗時の巻き戻し） |
| プラン取得 | `tools.ts:460-502`（get_plan） |
| 非信頼テキストの囲い込み | `fenceHumanText`（拡張して流用） |
| 機体の設定保存 | `routes/api.ts:645-727`（GET/PUT capability-config, POST capability-sync）, `capability-config-rules.ts:30-86` |
| 機体の実際の状態 | `packages/shared/src/types.ts:143-170`, `agent-manager.ts:2173-2187`（capabilitySyncStatus 保存） |
| チップ UI | `apps/web/src/pages/MachinesPage.tsx:1286-1442`（インライン JSX。部品化が必要）, `apps/web/src/lib/capability-config-rules.ts:51/90-121/146` |
| AI ツール別対応の材料 | adapter 3 種（`connection.ts:145-147`）, `<id>:no-skills`, web `partitionPresentIds`（`:171-190`） |
| 撤去の安全装置 | `agent-skills-adapter.ts:610-617`, `canPerformRemoval` |
| 定期処理の雛形 | `services/sites/health-checker.ts:110-124`（started ガード・unref）, `access-aggregator.ts:272-283`（.catch）, `capability-sweep.ts:25-29`（envInt）, `response-share-rules.ts:17`（既定 OFF 判定 `=== '1'`） |
| 管理者限定 | `system-admin.ts:96`（requireSystemAdmin）, `Layout.tsx:59` |
| 画面・ナビ | `App.tsx:59-71`, `Layout.tsx:38-47/53-63`。`/lite` は別ルート（`App.tsx:211-229`）で影響なし |
| 外向き通信 | `proxy-dispatcher.ts` |
| 索引リポ | `/home/devrelay/devrelay-plugins`（ルールは同リポの `CLAUDE.md`） |

## 3. (b) 新規に必要なもの

1. **投入・承認のサービス層**: `services/submission-service.ts` に `submitInstructionCore()` / `approveSubmissionCore()` を切り出し、MCP ツールは委譲のみにする（挙動は同一）
2. **機械検査（AI を通さない）**: サーバーが上流を取得して検査する
   - 取得: GitHub API で ref を SHA に解決 → SHA 指定で tar.gz を取得。サイズ上限（例 20MB・5000 ファイル）・タイムアウト付き。展開せずメモリ内で走査
   - 純関数 `services/plugin-store/inspect-rules.ts`。入力は `{path, mode, size, text?}[]`、出力は JSON `{schemaVersion:1, source:{url,owner,repo,path,ref,sha}, files:{count,bytes}, components:{skills[],commands[],agents[],hooks[],mcpServers[],lspServers[]}, executables[], networkHosts[], license:{spdx,files[]}, aiCompat:{claude,agentSkills}, warnings[]}`
   - 抜き出し規則: hooks（hooks/hooks.json と plugin.json）／MCP（.mcp.json と plugin.json の mcpServers の type・command・url）／LSP／実行物（実行ビット・シバン・.sh/.py/.js/.mjs/.ps1・hooks/MCP の command）／外部通信先（全テキストの URL ホスト集計）／ライセンス（LICENSE* と plugin.json/package.json）／警告（シンボリックリンク・`..` を含むパス・バイナリ・巨大ファイル）
   - README・SKILL.md 等の説明文は長さを切り詰め、非信頼データとして囲って保存・表示するだけ。AI への指示としては扱わない
3. **記録**: 索引リポ直下に `provenance/<name>.json`（URL・path・SHA・ライセンス・検査結果・承認者・承認日時）。プラグインのディレクトリの外に置くので、claude の install 内容や agent-skills の content hash に影響しない。既存の description の SHA 表記と CHANGELOG の 1 行は残す
4. **承認後の中身のすり替え（TOCTOU）対策**: exec は `intake/<name>-<sha7>` ブランチに push（main ではないので配布されない）。サーバーがブランチの `plugins/<name>/` を上流 SHA のサブツリーと突き合わせる（許容する差分は plugin.json の version/description と provenance のみ）。一致したら人が main へマージ
5. **DB**: `PluginIntake`（url, sha, facts Json, sessionId, status, verifiedAt, mergedAt）。`apps/server/db/changes/` の 4 点セットに従う
6. **PL-2 用**: プラグイン×機体の一括切替 API（サーバー側で items を原子的に追加・削除する PATCH）、索引のキャッシュ取得、`revoked.json`
7. **Claude の撤去**: claude-plugin-adapter に管理状態（`<configDir>/capabilities/claude-plugins.json`、DevRelay が入れたものだけ）と `claude plugin uninstall` を追加。ユーザーが自分で入れたものは消さない。macOS Agent には capability-sync 自体が無い

## 4. 調査項目ごとの回答

1. **投入経路**: MCP と同じ部品を使い、サービス関数に切り出す（上記 b-1）。投入先 userId は devrelay-plugins の所有者。Plan/Exec ゲートは `resolvePermissionPolicy('mcp')`（常に strictReadonly）と `approvedAt` の claim を必ず通す
2. **機械検査**: サーバー側で行う（b-2）。プランモードの AI には curl/WebFetch があるが git clone は無く、AI の取得結果を関門の事実として使わない方針とも合わない
3. **記録**: `provenance/<name>.json` + CHANGELOG + description（b-3）
4. **版の固定と再審査**: 上記「配布の届き方」のとおり main への push はおおむね 30 分以内に全機体へ届く。他組織も同じ公開リポを指していればサーバーを介さず自動追従する。利用側で固定する手段は現状なし。案は (i) 索引リポにタグ（例 `stable-YYYYMMDD`）を打ち marketplaceSource に ref を持たせる（agent-skills の clone とサーバー検証の改修が必要）、(ii) 組織ごとの fork。再審査は、定期処理で上流 HEAD の SHA と provenance の SHA を比べ、差があれば「上流更新あり」の候補として PL-1 の流れに戻す（新旧の検査結果の差分を表示）。自動更新はしない
5. **索引の読み取り**: サーバー・web とも現状無し。PL-2 で raw.githubusercontent から marketplace.json と provenance/*.json を取得し 10 分キャッシュする案（Agent 経由より単純で、オフライン機体に左右されない）
6. **再利用**: PUT API は使える（ただし全置換で、同 hostname の兄弟機にも書く）。チップ UI は部品化が必要。project スコープは対象外
7. **撤回**: agent-skills は効く。claude:plugin は効かない（b-7 が必要）。特定プラグインを入れている機体の一覧は、capabilityConfig の JSONB 検索（設定上の状態）と capabilitySyncStatus（実際の状態。`installed`+`updated`+`present`）で出せる。ただし AI 起動前の報告は claude 分だけで全体を上書きする点に注意。ストアからの配布停止は、索引からエントリを削除（agent-skills は撤去される）＋ `revoked.json`（Claude adapter も従う）。本家ではさらにサーバー側で全機体のチップを外す
8. **タブ追加**: `App.tsx` に Route、`Layout.tsx` の navigation に追加、i18n キーも追加。取り込み画面は isSystemAdmin で表示し、API は requireSystemAdmin。/lite には影響なし
9. **「Claude 専用／他でも使える」表示**: 検査結果の aiCompat（skills があれば Devin/Codex でも可、hooks/MCP/commands/agents のみなら Claude 専用）と、実機の `<id>:no-skills`。現状の UI は 1 チップで claude:plugin と agent-skills:standard の両方を生成する（per-tool の選択は無い）
10. **PL-3（候補フィード）**: 載せられる。`health-checker.ts` を雛形に、既定 OFF の `DEVRELAY_PLUGIN_FEED=1` を本家だけで設定する（コードに「本家」の概念は無く、env が関門）。GitHub API は未認証だと 1 時間 60 回までなので、任意で `DEVRELAY_PLUGIN_FEED_GITHUB_TOKEN` を使う。純関数 `candidate-feed-rules.ts` と I/O の `candidate-feed.ts` に分ける

## 5. (c) 規模と PL-1 の最小構成

- **PL-1（中〜大、テスト込みで約 1,500〜2,500 行）**。キルスイッチ `DEVRELAY_PLUGIN_STORE`（既定 0）付きの最小構成:
  1. 管理者が URL を入れると、サーバーが SHA を決めて取得・検査し facts を保存
  2. facts を囲い込んだ指示を devrelay-plugins に投入（plan）。画面にはサーバー由来の facts と AI のプランを並べて表示
  3. 人が承認 → exec が intake ブランチに vendoring・provenance・CHANGELOG を書いて push
  4. サーバーがブランチを上流 SHA と突き合わせて結果を表示 → main へのマージは人が GitHub 上で手動実施
  - 最小構成から外すもの: 版の固定、再審査、Claude の撤去、チェック表
- **PL-1 は 1 サイクルには大きいので、実装時は分割を検討する**。例:
  - PL-1a: 投入・承認の関数切り出し（挙動不変のリファクタ）＋機械検査（inspect-rules）＋検査結果の表示
  - PL-1b: intake ブランチの突き合わせ＋ `PluginIntake` の DB 追加＋ provenance 記録
- **PL-2（中）**: チェック表、切替 API、索引キャッシュ、Claude の撤去（Agent linux）、revoked.json
- **PL-3（小〜中）**: 固定の情報源の定期取得、上流 SHA 差分、候補一覧（AI のおすすめは参考欄）

## 6. (d) 未決事項

- 取り込み対象を GitHub の公開リポだけにするか（現行の配布基盤も公開リポのみ）
- intake ブランチ→main のマージを、手動にするか 2 回目の exec にするか
- 版の固定方式（タグ + ref ／ fork）。利用側の組織にどこまで選ばせるか
- 検査結果を他組織にも見せるか（provenance を公開リポに置けば自動的に公開される）
- `PluginIntake` を DB に持つか、索引リポの provenance だけで済ませるか（推奨は DB あり）
- Claude の撤去を管理状態つきで入れる場合の、既存インストール（`context7@devrelay` 等、DevRelay が入れたと証明できないもの）の扱い

## 7. 別サイクル候補

- **プランモードで `curl -o file` によるファイル書き込みが検出されない**: `plan-permission.ts` はリダイレクト（`>`、`>>`、`<>`）とコマンド名しか見ておらず、`Bash(curl *)` が既定許可（`packages/shared/src/constants.ts:370`）のため、`curl -o <path> <url>` はプランモードの読み取り専用ポリシーをすり抜けて書き込める。PL の範囲外のため本サイクルでは直さず、別サイクルで `-o`/`--output`/`-O`/`--create-dirs` 等の書き込み系フラグの検出を検討する（`curl` の許可は `-o` 系を除く形に絞る、等）

## 8. exec Step 0 で確認する項目（プランモードでは実行できないもの）

- 機体の claude CLI で `claude plugin uninstall` が使えるか、`marketplace add owner/repo#ref` に対応しているか
- 索引からエントリを消したとき、インストール済みの claude:plugin が `plugin update` でどう振る舞うか
- 本番サーバーから GitHub の SHA 解決と tar.gz 取得が通るか（プロキシあり・なしの両方）
- `provenance/` を置いても `claude plugin marketplace update` が失敗しないか
- DB 上で devrelay-plugins の projectId が `cmtzl77ew02l9krskialm2k7m` であることと、その所有者
