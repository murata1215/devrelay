# 2026-12-03 04:48 JST ｜ opencode モデルカタログ拡張サイクル

## 要求
ユーザーが opencode CLI の設定画面モデル候補を見て「deepseekとかないの？」と指摘。opencode のモデル
カタログ（6件）に DeepSeek が無いことを確認し、実機疎通確認を経た上でカタログを拡張する。

## 実行
1. `opencode` メンバーに保存済み調査ファイル（`doc/opencode-agent/opencode-models-{opencode-go,free}-verbose.json`、
   実機 39 モデル分）の参照を依頼。DeepSeek 3件・その他候補18件・無料枠10件の単価・context・variants・status を
   取得（全て `status: active`、カタログに課金段階を持つものもあることを確認）。
2. 実測データから11件を候補に選定（DeepSeek 2件 + 価格帯/系統を埋める6件 + 無料枠2件）し、opencode
   メンバーに `opencode run "1+1は？数字だけ答えて" -m <id> --format json` の実機疎通確認を exec 依頼。
3. 結果: **11件中8件成功・3件失敗**。失敗3件（`opencode-go/deepseek-v4.1-flash`・`opencode-go/deepseek-v4-pro`・
   `opencode-go/longcat-2.5`）は認証エラーでもモデル不在エラーでもなく、`APIError`（statusCode 400、
   `This OpenCode Go model is hosted outside Europe and the United States. Select Global at
   https://opencode.ai/console/.../settings/privacy#regions to use it.`）。opencode.ai コンソールの組織設定
   （プライバシー/リージョン）起因でローカルの config/認証ファイルとは無関係と判断し、この3件は追加せず。
4. `packages/shared/src/constants.ts` の `AI_MODEL_CATALOG.opencode` に成功8件を追加（既存6件 + 新規8件 = 14件）。
   先頭コメントを「無料枠は contributor 限定等の制約があり不向き」（前サイクルの未検証の推測）から、実機で
   問題なく動作することを確認した旨 + リージョン制限の発見内容に訂正。
5. `packages/shared/tests/model-catalog.test.mjs`: 期待値リストを14件に更新、ID プレフィックス判定を
   `opencode-go/` 単独から `opencode-go/` または `opencode/` に緩和、リージョン制限3件が誤って再追加
   されないことを固定する回帰テストを新設。
6. `rules/project.md` の opencode 節にモデル件数とリージョン制限の発見を追記。

## 検証
- `pnpm --filter @devrelay/shared build`: green
- `node --test packages/shared/tests/`: 202/202 pass（`model-catalog.test.mjs` 単体で 25/25 pass、新規3件含む）
- Agent（`agents/linux,macos,windows`）は `AI_MODEL_CATALOG` を一切参照しないため無改造・`u` 不要
- 実機 E2E（設定画面に14件表示・追加モデルでのプランターン実行）は未実施（人間側確認を推奨）

## 発見
- opencode の無料枠（`opencode/` プレフィックス）は有料枠（`opencode-go/`）と別エンドポイントだが、
  **同一認証でそのまま疎通する**ことを実機確認（前サイクルの「contributor 限定で不向き」という記述は
  実機で試さずに書いた推測で誤りだった）。
- opencode.ai には**モデルごとのリージョンホスティング制限**があり、組織のプライバシー設定（既定で
  EU/US 外ホストモデルをブロック）次第で特定モデル（DeepSeek 有料版・LongCat 等）が使えなくなる。
  このエラーは `statusCode 400` の `APIError` として返り、DevRelay の NDJSON パーサ
  （`parseOpencodeEventLine()` の `error` ケース）で正しく分類できることも副次的に確認できた。

## 影響
- DB変更なし。サーバー再起動のみで反映可能（`pnpm build` → `pnpm --filter @devrelay/server restart:when-idle`）。
- DeepSeek を使いたい場合: 無料版 `opencode/deepseek-v4.1-flash-free`（200K ctx）はそのまま使える。有料版
  （1M ctx）を使いたい場合はユーザーが opencode.ai コンソールでリージョン設定を Global に変更する必要が
  あり、DevRelay 側では対応していない（アカウント設定の問題のため）。
