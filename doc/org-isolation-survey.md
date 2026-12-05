# 組織ごとのデータ隔離 — 現状調査（サイクルO0、2026-12-01）

本ドキュメントは「組織ごとにデータを分け、組織外のデータは見せない・見えない」仕組みを入れる
ための現状調査（read-only）の記録。コード変更・DB 変更は行っていない。

## 人間の決定事項（2026-12-01）

- **1ユーザー1組織（`OrganizationMember.userId @unique`）は今後も維持する。** 複数組織所属は導入しない。
- **組織未所属ユーザーは「個人組織」を自動作成して必ずどこかの組織に所属させる方針（案B）。**
  これにより段階1 の `organizationId` は **NOT NULL を目指す**。
  必要な作業: (a) 既存の未所属ユーザー向けの個人組織作成・埋め戻し、(b) ユーザー登録時の個人組織自動作成。
  案Bの影響は本ドキュメント末尾「案Bでの段階1への影響」に記載。
- **着手順は 段階0（確認済みの越境5件を塞ぐ）→ 段階1 → 段階3 → 段階2。**

---

## 0. 最重要の前提

| # | 事実 | 根拠 |
|---|---|---|
| 1 | `OrganizationMember.userId` が `@unique` ＝ 1ユーザー1組織。複数組織所属は現状 DB レベルで不可能 | `schema.prisma:63`（コメント58行）。`User.organizationMember` も `OrganizationMember?`（34行） |
| 2 | `organizationId` を持つのは35モデル中7つだけ。うち4つは「監査用スナップショット、認可は実行時に `OrganizationMember` を再検証」とコメントで明記された非権威列 | `schema.prisma` の `organizationId` 全出現 = 61,76,267,293,312,343,461 |
| 3 | 現在の実質的な隔離軸は `userId`。組織は `userId` の関数として毎回 JOIN で後から解決される | 組織解決は全箇所が `findUnique({where:{userId}})` |
| 4 | ゆえに `$extends` で組織条件を自動付与しても、既に `userId` で絞っている大多数のクエリには防御価値がゼロ | 下記8節 |
| 5 | `$extends` の query 拡張は `$queryRawUnsafe` に効かない。組織横断の可視判定そのもの（ナレッジ検索）と pgvector 検索が射程外 | Prisma 仕様 + `knowledge-service.ts:611,694` |
| 6 | `AsyncLocalStorage` / `node:async_hooks` / `$extends` / `$use(` はリポジトリ全体で0件 | grep 検証済み |
| 7 | 調査中に、実在する組織越境経路を5件確認した（カラムでは塞がらないものが中心） | 下記3-B |

---

## 1. 現状の組織モデル

### 1-1. Prisma モデル

| モデル | 行 | 要点 |
|---|---|---|
| `Organization` | 41-56 | `orgCode @unique` / `allowedIpRanges`（#285 IP制限）/ `aiModelDefaults`（#372 JSON文字列）/ `usageSignageToken @unique` |
| `OrganizationMember` | 58-70 | `organizationId` + `userId @unique`(63) + `role`（`'admin'\|'manager'\|'member'`、String） + `canOverrideAiSettings` |
| `ManagerAssignment` | 74-88 | `organizationId` 直持ち。manager/member 双方の実所属との一致は**アプリ側の責務**（DB制約なし） |
| `CrossTeamInvite` | 261-281 | `organizationId`(267)＝招待時点のスナップショット |
| `CrossTeamGrant` | 285-304 | `organizationId`(293)＝承認時点のスナップショット。認可の根拠は「行の存在＋`revokedAt IS NULL`」 |
| `CrossTeamAuditLog` | 308-331 | `organizationId **String?**`(312)。null は「組織不一致・組織未所属による deny」(310-312のコメント) |
| `TeamSubscription` | 338-352 | `organizationId`(343)＝購読時点のスナップショット |
| `SupervisionAuditLog` | 459-470 | 非null・FKなし・`@@index([organizationId, createdAt])` |

### 1-2. 1ユーザーが複数組織に属せるか → 否（現状）

コード側は全面的に依存。約50箇所がインラインで `prisma.organizationMember.findUnique({where:{userId}})` を直書き。
代表: `routes/organization.ts:73-78` `getMembership()`（唯一の export ヘルパー）/ `knowledge-service.ts:93` / `usage-service.ts:23,28,37` / `org-control.ts:33,79,83,252,294` / `cross-team-authz.ts:182,186,239,309,317` / `org-ai-defaults.ts:165` / `knowledge-admin-api.ts:45,81,115,158` / `usage-api.ts:102,154,187,207` / `api.ts:3362,3452,3530,4011,4049,4108`。

**`routes/organization.ts:266, 569` は `organizationMember.delete/update({where:{userId}})` ＝ userId を主キー代わりに使用** → 多組織化で型レベルで壊れる（本サイクルで多組織化しない決定のため実害なし）。

汎用ヘルパー（`resolveOrganizationId` 的なもの）は存在しない。

### 1-3. ロール・管理者判定

`routes/organization.ts` に集約（専用authzモジュールなし）: `getMembership()`73-78 / `requireOrgAdmin()`86-97（未所属404・非admin403）/ `requireOrgManagerOrAdmin()`106-117。他に `org-control.ts:31-55` `checkCommandPermission()`、`:69-115` `canViewMemberHistory()`、`system-admin.ts:96` `requireSystemAdmin()`（env allowlist、組織の外側）。`isOrgAdmin` は関数ではなく `KnowledgeViewer` のフィールド（`knowledge-access.ts:42`）。

### 1-4. WebUI の `OrganizationProvider` → 組織の選択・切替は存在しない

`apps/web/src/contexts/OrganizationContext.tsx`（全57行）
- `GET /api/org/me` をログイン後1回だけ取得（31行、`lib/api.ts:1354-1358`）
- Context値は `{organization, loading, refresh}`（11-15行）— setter/switchなし
- 返る型 `OrgInfo = {name, role, hasLogo, orgCode?}` — **`id` すら含まれない**（`organization.ts:134-141` が返さない）
- localStorageにも保持しない

→ **クライアントから組織を指定する経路が無い。組織は常にサーバー側で `Bearer token → userId → OrganizationMember` の一本道で決まる**（`$extends` 方式には好都合）。

### 1-5. `search_knowledge` の「同じ組織の他メンバー」可視判定 — 3層構造

**① 純関数の中核** `services/knowledge-access.ts:77-95` `isTurnVisible()`:
```ts
if (turn.ownerUserId === viewer.userId) return true;                     // 78  本人は常に可視
if (viewer.organizationId === null ||
    turn.ownerOrganizationId !== viewer.organizationId) return false;    // 81-83 ★組織一致
if (turn.effectiveLevel > viewer.readLevel) return false;                // 84-86
if (turn.effectiveCompartment !== null) { /* '*' or 完全一致 */ }        // 87-93
```
**② SQL述語** `knowledge-access.ts:125-169` `buildVisibilityPredicate()`:
```ts
if (scope === 'mine' || viewer.organizationId === null)                  // 130
  return { sql: `kc."userId" = $${startIndex}`, ... };                   // 132  自分だけ
const sql = `(kc."userId" = $${startIndex}`
  + ` OR (om."organizationId" = $${orgIdIndex}`                          // 163  ★組織一致
  + ` AND COALESCE(s."level", p."defaultLevel", 0) <= $${readLevelIndex}` // 164
  + compartmentClause + `))`;
```
**③ 実行** `knowledge-service.ts:598-614`（ILIKE）/ `:683-697`（`<=>`）。FROM句共通:
```sql
FROM "KnowledgeChunk" kc
JOIN "Session" s ON s.id = kc."sessionId"
JOIN "Project" p ON p.id = s."projectId"
LEFT JOIN "OrganizationMember" om ON om."userId" = kc."userId"   -- ★組織をここで後付け解決
```
SQL通過後に `isTurnVisible()` で再評価する fail-closed 二重化（`:709-714, 838-847`）。

- `scope` は `'all' | 'mine'` の2値のみ。既定 `'all'`＝他メンバー込み（`knowledge-rank.ts:131-138`）
- `UserClearance` は `knowledge-service.ts:91-107` で `OrganizationMember` と並列取得。行が無ければ `organizationId: null`（＝他人は一切見えない）
- **RAG側（`POST /api/knowledge/answer` / `ask_knowledge`）は独自判定ゼロ・検索側に完全委譲**（`knowledge-answer.ts:8-11`）

---

## 2. 全 Prisma モデルの分類（35モデル、`grep -c '^model'`=35で検証）

**(a)** organizationId直持ち / **(b)** 親を辿れば決まる / **(c)** グローバル / **(d)** 判断が必要

| # | モデル | 行 | 分類 | 組織の決まり方（ホップ・null） | 直接持たせるべきか（意見） |
|---|---|---|---|---|---|
|1|`User`|13|(b)|`organizationMember`（1、**null許容**＝未所属が正規に存在）<br>※案B採用後は未所属ゼロを目指す|不要。OMが実質1:1で冗長|
|2|`Organization`|41|(a)|自身|—|
|3|`OrganizationMember`|58|(a)|直持ち|済|
|4|`ManagerAssignment`|74|(a)|直持ち|済（2者整合はDBでは担保されない）|
|5|`AuthSession`|91|(b)|userId→OM(2)|不要（常に`token @unique`単一行）|
|6|`PersonalAccessToken`|101|(b)|userId→OM(2)|要検討（組織PAT棚卸し要件が出れば）|
|7|`PlatformLink`|115|(b)|userId→OM(2)。`lastProjectId`は生String・FKなし(123)|不要|
|8|`PlatformLinkCode`|133|**(d)**|**決定不能**（userIdを持たない、5分の一時コード）|**持たせられない**|
|9|`Machine`|145|(b)|userId→OM(2)|**有力**。組織インベントリで常に巨大INかJOIN|
|10|`Project`|194|(b)|Machine→userId→OM(**3**)|**最有力**。所有権確認で毎回`include:{machine:true}`|
|11|`Team`|224|**(d)**|オーナーuserId→OM(2)。`visibility='organization'`(235)の公開範囲が**オーナーの現在の所属に暗黙依存**|**持たせるべき**（スナップショット）|
|12|`TeamMember`|242|**(d)**|**経路2本**（teamId→Team.userId / projectId→Project→Machine.userId）。クロスTeamでは**別人**(252-254)|単純直持ちは危険|
|13|`CrossTeamInvite`|261|(a)|直持ち（snapshot）|済|
|14|`CrossTeamGrant`|285|(a)+(d)|直持ちだがrequester/granteeの**2者にまたがる**|済。実行時再検証（既にそう）|
|15|`CrossTeamAuditLog`|308|(a)+(d)|直持ちだが**null許容**（実測98/110がnull、下記参照）|済。**既知の穴**: 組織別監査から「最も見たいdeny行」が消える|
|16|`TeamSubscription`|338|(a)|直持ち|済|
|17|`CrossAskReset`|359|**(d)**|**2系統**（requester2/project4ホップ、**FKなし**）|曖昧|
|18|`Session`|372|(b)+(d)|`userId`→OM(2)。`requestedByUserId`(438、**FKなし**)が別人になり得る|**最有力**。level/compartment COALESCEの起点|
|19|`SupervisionAuditLog`|459|(a)|直持ち・非null・FKなし|済|
|20|`KnowledgeChunk`|475|(b)+(d)|userId→OM(2)だが**FKを一切張らない**(472-474)|**最有力**。HNSWの後段に3テーブルJOIN|
|21|`UserClearance`|502|(b)|userId→OM(2)|要検討|
|22|`UserUsageGroup`|515|(b)+(d)|userId→OM(2)|**持たせるべき**。`groupName`が組織固有文字列|
|23|`PortalTodo`|525|(b)|userId→OM(2)|不要|
|24|`Message`|538|(b)+(d)|sessionId→Session.userId→OM(**3**)。`shareToken`(557)は**無認証公開経路**|要検討（段階3）|
|25|`MessageFile`|568|(b)|messageId→Message→Session→userId→OM(**4、最深**)|**最有力**。3連JOIN実在|
|26|`UserSettings`|586|(b)|userId→OM(2)|不要|
|27|`ChannelSession`|600|**(d)**|**決定不能**（userIdなし）|持たせにくい|
|28|`BuildLog`|616|(b)+(d)|userId直持ち→OM(2)|**持たせるべき**。`@@unique([projectName,buildNumber])`が**全組織グローバル一意**（実測：下記⑨で衝突確認済み）|
|29|`TestflightService`|639|**(d)**|userId→OM(2)|**判断が必要**。3連グローバル`@unique`|
|30|`AgentDocument`|658|(b)|machineId→Machine.userId→OM(**3**)|候補|
|31|`DevReport`|676|(b)+(d)|userId→OM(2)。`projectName`がFKなし文字列|要検討|
|32|`DevReportEntry`|695|(b)|reportId→DevReport.userId→OM(3)|不要|
|33|`ToolApproval`|708|(b)|3経路（session2/machine2/project3）|候補|
|34|`Notification`|730|(b)+(d)|userId→OM(2)。**`projectId`がnull許容**(735-737)|不要。罠はprojectId経由の実装|
|35|`DbChange`|759|**(c)**|**組織に属さない**|**持たせてはいけない**|

**ホップ数分布**: 0ホップ8 / 1ホップ1 / 2ホップ14 / 3ホップ5 / **4ホップ2** / **決定不能2**

### 組織が曖昧になる具体ケース（抜粋）
1. `CrossTeamGrant`(291-293): 2者にまたがる
2. `CrossTeamAuditLog`(310-312): null行こそ「組織不一致deny」＝組織別監査から消える（実測: 98/110がnull）
3. `KnowledgeChunk`(472-474): FKゼロ → `LEFT JOIN OrganizationMember` の手書きに依存
4. `Notification`(735-739): projectId null行の脱落
5. `Session`(433-438): 「このスレッドの組織」が依頼者側か実行者側かが用途で変わる
6. `BuildLog`(614-615,633) / `TestflightService`(643-645): **グローバル名前空間と組織分離の衝突**（実測で確認、下記⑨）
7. 全(b)モデル共通: `userId @unique`が外れた瞬間に2〜4ホップの全モデルが一斉に曖昧化する（本サイクルの決定でこのリスクは排除）

---

## 3. 既存の絞り込み

認証ヘルパーは4種のみ（`@fastify/auth`等は未使用）:

| ヘルパー | ファイル:行 | 主体 |
|---|---|---|
| `authenticate` | `routes/auth.ts:48-86` | WebUI。85行で`request.user = session.user`（`@ts-ignore`） |
| `authenticateByMachineToken`/`...Full` | `routes/document-api.ts:233`/`:256` | Agent（マシントークン→`machine.userId`） |
| `authenticateMcp` | `mcp/auth.ts:42-108` | MCP。`userId: string`を返すだけ |
| `requireSystemAdmin` | `services/system-admin.ts:96` | ホスト運用者（組織の外側） |

### 3-A. ルート別の絞り込み

| ルートファイル | 認証 | 絞り込み |
|---|---|---|
|`routes/api.ts`(約100EP)|`authenticate`|**userId**|
|`routes/organization.ts`(23EP)|+orgロール|**organizationId**|
|`routes/knowledge-admin-api.ts`(9EP)|+`requireOrgAdmin`|**organizationId**+clearance|
|`routes/knowledge-api.ts`(2EP)|`authenticate`|userId **OR** organizationId（SQL述語）|
|`routes/usage-api.ts`(8EP)|`authenticate`|**organizationId**。公開EPはトークン|
|`routes/portal-api.ts`(8EP)|公開4本**無認証**/TODO4本userId|**ファイル系は絞っていない**|
|`routes/public-api.ts`(1EP)|**無認証**|マシントークンの値そのもの|
|`routes/response-share-api.ts`(1EP)|**無認証**|`Message.shareToken`のみ|
|`routes/sites-api.ts`(5EP)|+`requireSystemAdmin`|**絞っていない**（意図的）|
|`routes/document-api.ts`(8EP)|マシントークン|userId(+TeamMember/`CrossTeamGrant`)|
|`routes/agent-document-api.ts`(6EP)|`authenticate`+machine所有|userId+machineId|
|`routes/backlog-api.ts`(15EP)|user系/agent系|userId|
|`routes/raw-completion-api.ts`(1EP)|マシントークン|userId|
|`routes/agent-repo-auth-api.ts`(1EP)|マシントークン|**絞っていない**（env PATを全マシン同一配布）|
|`mcp/tools.ts`(15ツール)|`authenticateMcp`|userId（ナレッジ3ツールのみorganizationId）|

### 3-B. ID指定の取得で所有者・組織チェックが無い箇所（＝実在する越境経路）

| # | 場所 | 状態 | 内容 |
|---|---|---|---|
|**1**|`mcp/tools.ts:398-401`（`get_build_status`）|**穴**|`session.findUnique({where:{id:submissionId}, select:{approvedAt:true}})` に**userIdが無い**。他11ツールは全て`session.userId !== userId`を見ているのにここだけ抜けている|
|**2**|`platforms/web.ts:482-490`（`web:tool:approval:response`）|**穴**|`handleToolApprovalUserResponse(msg.payload.requestId,…)`を**所有者検証ゼロ**で呼ぶ → 他人のツール実行をallow/approveAll/alwaysAllowできる|
|**3**|`services/agent-manager.ts:322-460`|**穴**|`agent:connect`(337)だけがトークン検証し、認証済み`machineId`を以降一切照合しない。`/ws/agent`は**接続自体に認証が無い**ため、他人のmachineIdを知る者がoffline化・プロジェクト一覧上書き・**Message偽造・添付注入**を行える|
|**4**|`services/bot-supervisor.ts:92`|**穴（クロス組織）**|`userSettings.findFirst({where:{key}})`にuserIdが無い。bot トークンを**DB内の誰か1人（任意の組織）**の設定から拾う|
|**5**|`routes/agent-repo-auth-api.ts:71` + `agent-manager.ts:245`|**設計上の穴**|env由来の単一読取PATを**全ユーザー・全組織のAgent**へ同一配布|
|6|`api.ts:1020,1095,1870,3909`|軽微|ページネーションカーソルが所有者不問。返るのは時刻のみ|
|—|多数の他箇所（`api.ts:1682-1695`等）|**検証あり**|所有者/組織チェック済み|

### 3-C. WS（`web:*`）フレームごとの認可

| フレーム | 検証 |
|---|---|
|`web:command`（`//connect`）|**あり**|
|`web:command`（`payload.sessionId`宣言）|**あり**|
|`web:cross:ask`|**あり**|
|**`web:tool:approval:response`**|**なし**（3-B #2）|
|`web:assist`|あり|

過去の修正は履歴コメントで記録。**残る未検証フレームは`web:tool:approval:response`のみ。**

---

## 4. Prisma を通らない箇所（raw SQL 全13箇所、すべて`apps/server/src/`配下）

`$executeRaw`0件 / `$executeRawUnsafe`3 / `$queryRaw`7 / `$queryRawUnsafe`3。

| # | ファイル:行 | 内容 | WHERE の絞り込み |
|---|---|---|---|
|1|`embedding-service.ts:195`|`UPDATE "MessageFile"…WHERE id=$2`|idのみ（書込）|
|2|`embedding-service.ts:283`|`UPDATE "AgentDocument"…WHERE id=$2`|idのみ（書込）|
|**3**|`embedding-service.ts:332-387`|**pgvector類似検索**|**`s."userId"=$2`/`mc."userId"=$2`。組織条件なし**|
|4|`turn-recovery.ts:45-55`|起動時復元|**なし（全ユーザー横断）**|
|5|`index.ts:185-189`|起動時stale列挙|**なし（全ユーザー横断）**|
|**6**|`inflight-busy-detail.ts:61-66`|未命名スレッド見出し|sessionId INのみ。**サーバー全体の実行中セッション**→他ユーザー分が混ざり得る|
|7|`knowledge-service.ts:144-150`|`UPDATE "KnowledgeChunk"`|idのみ（書込）|
|**8**|`knowledge-service.ts:598-614`|ナレッジキーワード検索|**あり**（`om."organizationId"=$n`含む）|
|**9**|`knowledge-service.ts:683-697`|ナレッジベクトル検索|**あり**（#8と同一述語）|
|10|`usage-service.ts:125-130`|未命名スレッド見出し|上流で組織メンバーに絞り済み|
|11|`api.ts:2016-2029`|スレッド一覧見出し|上流でuserId絞り済み|
|12|`api.ts:2068-2073`|未読判定|同上|
|13|`api.ts:2322-2329`|UPDATE+RETURNING|アプリ側で所有権確認済み|

**その他のDBアクセス**: `pg`/Sequelize/Knex/TypeORM の直叩きは**0件**。全箇所が単一Prismaインスタンス。`prisma/bootstrap.sql`と`db/changes/*.sql`はアプリから一切実行されない（人間がpsql適用）。例外は `testflight-manager.ts` の`sudo -u postgres psql`（testflight専用の別DB）だが、`scripts/setup-testflight.sh:51`の sudoers が `NOPASSWD: /usr/bin/psql *` ＝**ワイルドカードで任意のpsql**→段階2（RLS）では素通し経路になる。

---

## 5. リクエストの外で動く処理

全組織横断でテーブル全体をスキャンしている箇所（絞り込みゼロ）: `index.ts:102,178,185,203,217,226` / `response-share.ts:58` / `agent-manager.ts:2574` / `sites/site-inventory-service.ts:83,84` / `inflight-busy-detail.ts:114` / `auto-updater.ts:257` / `db-change-index.ts:46` / `bot-supervisor.ts:92` / `scripts/knowledge-backfill.ts:105,154` — **計14系統**。

主な処理と「どの組織か」の材料:

| 処理 | 材料 |
|---|---|
|Agent自動更新/capability sweep|machineIdのみ、全組織横断|
|Agent報告（`agent:*` WS）|`payload.machineId`の自己申告のみ（3-B #3）|
|起動時DBメンテ・AuthSession/共有トークン掃除|全組織横断（意図的）|
|heartbeat monitor / sites health / sites access log|全組織横断|
|inflight state writer|全組織横断。`DEVRELAY_INFLIGHT_DETAIL=label`でスレッド見出し（会話内容）を書き出す|
|bot supervisor|組織もユーザーも見ない（3-B #4）|
|knowledge backfill|手動CLI、全組織横断|

→ `$extends`で組織条件を自動付与するなら、この14系統は全部「意図的な全組織処理」として明示bypassを書かないと動かなくなる（段階1最大の作業量）。

---

## 6. DB以外の経路

### 6-1. WS配信
**全クライアントブロードキャスト**（`web.ts:605` `broadcastWebRawMessage()`）の呼び出し元の1つ、`agent-manager.ts:3089-3093`:
```ts
} else {
  // 参加者なし → 全 Web クライアントにフォールバック（参加者管理の不整合を回避）
  const sent = broadcastWebRawMessage(message);
```
`sessionParticipants`が空のとき`web:tool:approval`（toolInput全文含む）が**ログイン中の全ユーザー・全組織へ配送される**。3-B #2と連鎖し、他組織ユーザーが他人のツール実行を承認できる。

### 6-2. 添付ファイル
保存場所はDBのbytea。`GET /api/files/:id`等は全て`file.message.session.userId !== userId`で検証済み。`.devrelay-output/`経路は3-B #3の対象（偽の`agent:ai:output`で他人のセッションに添付注入可）。

### 6-3. 公開エンドポイント
`/api/public/validate-token`（無認証）/ `/api/public/response/:token`（既定OFF）/ `/api/public/usage-signage?token=`（単一トークンで組織全員のコスト集計）/ `portal-api.ts`の4本（**無認証・組織絞り込みゼロ**、env1ディレクトリ共有）。

### 6-4. 監査ログ
`SupervisionAuditLog`は読み取りAPIあり（`GET /api/org/audit-log`、organizationId絞り込み）。`CrossTeamAuditLog`は**読み取りAPIが無い**（DB直読み専用）。

---

## 7. 組織をまたぐ既存機能

### 7-1. クロスユーザーTeam → 組織を越えられない（同一組織内限定）
```ts
// cross-team-guard.ts:198-203
if (!input.callerOrganizationId || !input.targetOwnerOrganizationId) {
  return { allowed: false, denyReason: 'noOrganization' };
}
if (input.callerOrganizationId !== input.targetOwnerOrganizationId) {
  return { allowed: false, denyReason: 'orgMismatch' };
}
```
→ 既存のクロスTeamは組織隔離とぶつからない。「スナップショット列＋実行時再検証」という確立済みパターンの手本。

### 7-2. 「組織内で全員に見せる」設計＝隔離とぶつかるのはこちら

| 機能 | 衝突点 |
|---|---|
|`search_knowledge`/`ask_knowledge` scope='all'（既定）|`KnowledgeChunk`にorganizationIdが無く毎回JOIN依存。組織移動で過去チャンクの可視性が遡って変わる|
|**Usage `GET /api/usage`**|組織の全メンバーのコストが**ロール不問**で見える。仕様そのものが衝突|
|**Usageサイネージ**|単一トークンで組織全員のコストが露出。**隔離強化時の最弱点**|
|**ポータル**|無認証・絞り込みゼロ。設計変更が必要|
|**sites（システム管理者）**|ホスト全体横断。隔離後は「組織を越える唯一の正規ルート」として明示的に残す判断になる|

---

## 8. `$extends` 方式の適合性

| 項目 | 値 |
|---|---|
|`@prisma/client`/`prisma` specifier|`^5.8.0`|
|実解決バージョン|**5.22.0**|
|previewFeatures|未設定|
|シングルトン|全3行（`apps/server/src/db/client.ts`）。`$extends`/`$use`**未使用**|
|`AsyncLocalStorage`等|**0件**|

**良い点**: Client Extensionsは5.22.0でGA。Prismaインスタンスが単一・無改造で差し込み口は1箇所。クライアントから組織を指定する経路が無い。

**難点**:
1. raw SQLに効かない（最も守りたいナレッジ検索・pgvectorが射程外）
2. リクエスト文脈が4経路（HTTP/MCP/WS-web/WS-agent）に分散、合流点が1つも無い
3. 文脈を持たない処理が14系統ある
4. `where:{userId}`を主キー代わりに使う箇所に注入すると型が壊れる

**最大の論点**: 組織は`userId`の関数（1ユーザー1組織、本サイクルで維持決定）。`$extends`で足す条件は実質`organizationId = f(userId)`なので、**すでにuserIdで絞っている大多数のクエリには防御価値がゼロ**。価値が出るのは (i) userIdでも絞っていない箇所（3-Bの5件・5節の14系統）、(ii) 意図的な組織内共有機能の境界明示（7-2）の2つに限られる（案B採用により「将来の多組織化」は論点から外れた）。

---

## SELECT実行結果（2026-12-01、apps/server/.env の DATABASE_URL、アプリロールで実行、全てSELECT・読み取りのみ）

### ① 組織の数と所属状況

```
組織数: 2
メンバー数: 10（組織数2）

 orgCode    | name                            | members
ORG-3LSERH | TOYOTA INFOMATION SYSTEM AICHI | 8
ORG-8S7J2W | fwjg2507@gmail.com              | 2
```

### ② 複数組織に属するユーザー数
**0行**（期待値どおり。`userId @unique`が健全に機能している）

### ③ 組織未所属ユーザー
```
users_total: 29
users_without_org: 19
```
**29人中19人（約65%）が組織未所属。** 案Bでは、この19人それぞれに個人組織を自動作成する必要がある。

### ④ 各テーブルの行数

| テーブル | 行数 |
|---|---|
|ToolApproval|92012|
|Message|45054|
|KnowledgeChunk|18438|
|Session|13262|
|Notification|10776|
|MessageFile|8039|
|BuildLog|4817|
|Project|448|
|UserSettings|81|
|Machine|72|
|TeamMember|42|
|TestflightService|33|
|Team|8|
|ChannelSession|4|
|DevReport|1|
|UserUsageGroup|0|
|UserClearance|0|
|AgentDocument|0|

### ⑤ 既存organizationId列のNULL件数

```
CrossTeamAuditLog: null_org=98, total=110  ← 89%がnull（組織不一致/未所属deny）
OrganizationMember/ManagerAssignment/CrossTeamInvite/CrossTeamGrant/TeamSubscription/SupervisionAuditLog: 全て0
```
`CrossTeamAuditLog`のnull率が想定より高い（89%）。組織別監査一覧を作る場合、ほとんどのdeny行が最初から対象外になる実態が確認された。

### ⑥ スナップショット列のズレ
**0行**（`CrossTeamGrant`のorganizationIdスナップショットと現在の実所属に食い違いなし。実行時再検証の設計が正しく機能）

### ⑦ 埋め戻しで組織が決まらない行（orphan件数）

| モデル | orphan件数 |
|---|---|
|Machine|12|
|Project|19|
|Session|220|
|Message|921|
|MessageFile|150|
|KnowledgeChunk|461|

いずれも「19人の組織未所属ユーザー」が所有する行であり、ユーザー自体が存在しない・FKが壊れているケースではない（Machine/Project/Session等のuserIdは必ず実在するUserを指す）。**案B（個人組織の自動作成）を適用すれば、この19人全員が組織を持つことになり、上記orphan件数は全て0になる見込み。**

### ⑧ Sessionのrequester組織ズレ
**0件**（`requestedByUserId`を持つSessionで、依頼者と実行者が別組織になっている行は無かった）

### ⑨ グローバル名前空間の衝突実測

**同名Projectを複数ユーザーが所有（上位抜粋、26件中）**:
```
agent: 17ユーザー, 28プロジェクト
test: 7ユーザー, 8プロジェクト
Lafit: 6ユーザー, 8プロジェクト
devrelay: 2ユーザー, 10プロジェクト
（他22件、省略）
```

**BuildLog採番空間を複数ユーザーが共有している実例（9件）**:
```
projectName              | users | logs | min | max
Lafit                    |   5   | 210  |  1  | 210
test                     |   5   |  11  |  1  |  11
agent                    |   2   |  38  |  1  |  38
aisignage                |   2   |  67  |  1  |  67
signage-client           |   2   |  27  |  1  |  27
signage-client-android   |   2   |  88  |  1  |  88
signage-server           |   2   |  11  |  1  |  11
signage-server-windows   |   2   |  109 |  1  | 109
Workshop                 |   2   |  23  |  1  | 23
```
**`BuildLog.@@unique([projectName, buildNumber])`の採番空間共有は理論上の懸念ではなく実際に発生している。** 例えば`Lafit`は5人のユーザーがビルド番号1〜210を共有し、`signage-server-windows`は2人が1〜109を共有している。段階1でカラムを足すだけでは解決せず、unique制約の再設計（`[organizationId, projectName, buildNumber]`等）が必須と確定した。

**UserUsageGroupの組織横断**: 0行（④で0件のため該当なし）

**ChannelSession**: `channel_sessions=4, with_session=0`（4件とも`currentSessionId`が未設定。所有者不明リスクは現時点では実害が小さい）

### ⑩ 公開経路の実データ量

```
有効な共有リンク（shareToken未期限切れ）: 160件
サイネージトークン発行組織数: 0
TestflightService: 33件
```
共有リンクが160件と無視できない規模で存在している（既定OFFのはずの機能だが、有効化しているプロジェクトが実在する）。サイネージは未使用（0組織）。

---

## 案Bでの段階1への影響

人間の決定「組織未所属ユーザーに個人組織を自動作成する（案B）」を前提に整理する。

### 必要な個人組織作成数
**19件**（③の組織未所属ユーザー数と一致）。既存の2組織（TOYOTA / fwjg2507@gmail.com個人）とは独立に、19人それぞれへ1つの個人組織（`OrganizationMember`行）を新規作成する。

### 作業内容
1. **既存データの埋め戻し**: 19人の未所属ユーザーそれぞれに `Organization`（個人組織、1人1組織）+ `OrganizationMember`（role='admin'、本人のみ）を作成する一回限りのバックフィルスクリプト。
2. **登録時の自動作成**: `routes/auth.ts`のユーザー登録処理（`/api/auth/register`、Google登録含む）に、`OrganizationMember`が存在しない新規ユーザーへ個人組織を自動作成する処理を追加（登録フロー内で同一トランザクションが望ましい）。
3. 個人組織の`orgCode`命名規則、既存の「組織に入る」フロー（招待制・パスワード参加）との整合（個人組織からTOYOTA等の組織に後から招待された場合に個人組織をどう扱うかは別途仕様判断——本サイクルのスコープ外）。

### 案B適用後にNOT NULL化できるテーブル
⑦のorphan件数は全てこの19人由来であり、ユーザー不在やFK破損によるものではないことを確認済み。案Bにより全ユーザーが必ず`OrganizationMember`を持つため、以下のモデルは`organizationId`を**NOT NULLで導入できる**:

- `Machine`（userId直接・2ホップ）
- `Project`（Machine経由・3ホップ）
- `Session`（userId直接・2ホップ、`requestedByUserId`経由のズレも⑧で0件確認済み）
- `Message`（Session経由・3ホップ）
- `MessageFile`（Session経由・4ホップ）
- `KnowledgeChunk`（userId直接・FKなし・2ホップ相当）
- `BuildLog`（userId直接・2ホップ。ただし`@@unique([projectName,buildNumber])`の再設計が別途必須、⑨で実衝突を確認）
- 第2波候補（`AgentDocument`/`ToolApproval`/`Team`/`UserUsageGroup`/`DevReport`/`PersonalAccessToken`/`UserClearance`）も同様にNOT NULL化可能

**NOT NULLにできない、または別途判断が必要なモデル**:
- `DbChange`（組織に属さないグローバル台帳、対象外）
- `PlatformLinkCode` / `ChannelSession`（userIdを持たず決定不能。個人組織導入でも解決しない）
- `CrossTeamAuditLog`のorganizationId（既にnullable運用で、89%がnull＝「組織不一致deny」の記録として意味がある。NOT NULL化すると監査の意味が変わるため維持すべき）

### 案B適用の副次効果
- ⑨で確認した「同名Project」「BuildLog採番空間の共有」は、個人組織導入後も**組織をまたいだ同名衝突として残る**（TOYOTA社員同士の同名は同一組織内なので問題ないが、Lafit/test等は複数の個人組織ユーザー間で共有されている可能性が高い）。段階1のスキーマ変更と同時に、`BuildLog`のunique制約を`[organizationId, projectName, buildNumber]`へ変更し、既存データの番号再採番（または組織別の新しい連番列追加）が必要。

---

## 段階案

### 段階0 — 確認済みの越境経路を先に塞ぐ（最優先） — **実施済み（サイクルO1、2026-12-01）**

| 対象 | 変更 | 状態 |
|---|---|---|
|`mcp/tools.ts:398`|`get_build_status`に`userId`チェックを追加|実施済み|
|`platforms/web.ts:482`+`agent-manager.ts:3006`|`handleToolApprovalUserResponse()`に`actorUserId`検証（`decideApprovalActor()`）を追加|実施済み|
|`agent-manager.ts:3089-3093`|フォールバックブロードキャストをセッション所有者（`ownerUserId`）のchatIdに限定（`decideApprovalFallbackTargets()`）。所有者不明時は送らない|実施済み|
|`agent-manager.ts:332-460`|認証済み`machineId`を各フレームで照合（`decideAgentFrame()`）。未認証は拒否、不一致は既定`normalize`（上書き）、`DEVRELAY_AGENT_FRAME_MISMATCH=reject`で厳格化可|実施済み（既定は reject ではなく normalize、理由は下記「段階0 実施記録」参照）|
|`services/bot-supervisor.ts:92`|botトークンの所有者を`DEVRELAY_BOT_OWNER_EMAIL`で明示（未設定時は`decideBotTokenSource()`で候補1人までは従来どおり・2人以上はDB不使用）|実施済み|
|`inflight-busy-detail.ts:61-66`|スレッド見出しを`DEVRELAY_SYSTEM_ADMIN_EMAILS`一致ユーザーに限定（`decideLabelVisible()`）|実施済み|

キルスイッチ`DEVRELAY_ORG_ISOLATION_FIXES`（既定`1`）。詳細は`doc/devlog/2026-12-01_080435.md`、新設モジュールは
`apps/server/src/services/org-isolation-guard.ts`。テストは`tests/org-isolation-guard.test.mjs`（純関数、59件）・
`tests/org-isolation-wiring.test.mjs`（配線の静的ガード）。DB変更なし・Agent（`agents/*`）無改造。

#### 段階0 実施記録・残穴（段階0b候補）

- **項目2（Agent WSなりすまし）の既定をreject化しなかった理由**: 実装前に`agents/{linux,macos,windows}/src/services/connection.ts`を
  調査した結果、インストーラ提供機は`config.machineId`が常に空文字（`install-agent.sh`/`.ps1`が`machineId: ""`を書き、
  以後誰も更新しない）、`devrelay setup`提供機はローカル生成nanoid（DBに存在しない値）を送り続けており、
  `agent:ai:output`を含む多数のフレームが認証済みmachineIdと異なる値を自己申告している実態を確認した。
  これを`reject`既定にすると該当機のAI応答が届かなくなるため、既定は「信用せず認証済み値で上書き」
  （`normalize`）とした。`DEVRELAY_AGENT_FRAME_MISMATCH=reject`でいつでも厳格化できる。
- **段階0b（未実装・次サイクル候補）**: `requestId`/`sessionId`だけで解決する`agent:*`フレーム
  （例: `agent:ai:output`に他ユーザーのsessionIdを入れる等）はmachineId照合では止まらない構造的な残穴。
  `handleAiOutput`等で`session.machineId === 認証済みmachineId`を検証する案を次サイクルで検討する。
- **PAT配布（`agent-repo-auth-api.ts:71`+`agent-manager.ts:245`、3-B #5）は対象外・現状維持（案A）を選択**。
  組織で絞る案Bはmachine.userId→OrganizationMember.organizationIdが新env（例`DEVRELAY_AGENT_REPO_ORG`）と
  一致する場合のみ配布する設計で段階1以降に先送り可能（会社サーバー側で絞りたくなった場合の選択肢として記録）。
- 承認ブロードキャストの所有者限定化により「参加者0件・所有者不明」のケースは配信されなくなった
  （従来の全体配信フォールバックより狭い）。実機確認で再起動直後の承認ダイアログが本人に届くことを確認すること
  （`pending.userId`はmachine所有者から解決されるため、マシンが削除されていない限り常に解決できる）。

### 段階1 — `organizationId`追加（NOT NULL、案B前提） ＋ 埋め戻し ＋ `$extends`自動絞り込み

- **0-a. 前提作業**: 個人組織バックフィル（19件）+ 登録時自動作成（「案Bでの段階1への影響」参照）を段階1着手前に完了させる
- 優先7モデル: `Machine`/`Project`/`Session`/`Message`/`MessageFile`/`KnowledgeChunk`/`BuildLog`（**NOT NULL**、案B後は埋め戻し100%保証）
- `BuildLog`は同時に`@@unique([organizationId, projectName, buildNumber])`へ変更（⑨の実衝突9件への対応必須）
- `AsyncLocalStorage`による文脈持ち回り（`services/org-context.ts`新設）、4認証経路（HTTP/MCP/WS-web/WS-agent）をラップ
- 5節の14系統の定期処理に明示bypassを実装
- raw SQL 13箇所のうち組織条件が必要な箇所（#3,#6,#8,#9）を手書きで対応（`$extends`は効かないため）

変更ファイル数: 約32〜35。難所: 文脈なしアクセスの既定値設計（fail-closedで起動時メンテが落ちないよう段階的に）、`BuildLog`のunique再設計に伴うデータ移行。

### 段階3 — DB以外の経路
WS配信のフォールバック廃止（段階0で先行）、Usageサイネージの失効管理、ポータルの組織別分離（設計変更）、`CrossTeamAuditLog`の読み取りAPI新設。変更ファイル数: 約10〜12。

### 段階2 — PostgreSQL RLS（保険、最後に着手）
`SET LOCAL`のトランザクション必須化という大きな前提変更を伴うため、段階1が本番で安定してから。`scripts/setup-testflight.sh`のsudoers（`NOPASSWD: /usr/bin/psql *`）の限定も前提。変更ファイル数: 約5。

---

## テストの置き場所
既存house pattern（`apps/server/tests/`、`*-rules.test.mjs`＝純関数単体、`*-wiring.test.mjs`＝配線の静的ガード）に揃える。新規: `tests/org-scope-rules.test.mjs`、`tests/org-isolation-wiring.test.mjs`、DB依存のe2eは`tests/e2e/`に分離し`pnpm test`の既存契約を壊さない。

---

## 本サイクルで実施したこと・していないこと
- 実施: コードベースのread-only調査、SELECT文①〜⑩の実行（apps/server/.envのDATABASE_URL、アプリロール、全てSELECT）
- 実施していない: コード変更・DB変更（ALTER/CREATE等）・`pnpm build`
