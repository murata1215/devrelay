# 2026-12-07 ｜ opencode モデルカタログ拡張（14→25件）

## 要求
「opencodeのモデル一覧を更新してほしい。30ぐらいあるけど追加できる？」（Go プラン画面の貼り付け付き）

## 実行
- `https://opencode.ai/zen/go/v1/models`（36件＝会話用30＋decision/embedding 6）が画面と一致。未登録の会話用は18件。
- ユーザーが `opencode`（FMVD52001/fwjg2）を Team に登録。18件を `opencode run -m opencode-go/<id> --agent plan --format json`
  で確認（opencode v2.4.5）。成功11件・失敗7件。
- `AI_MODEL_CATALOG.opencode` に11件追加。単価・ctx・variants は models.dev より。テストの期待値を更新。

## 失敗した7件（opencode.ai コンソールの設定で解消する見込み）
- リージョン（Global の選択が必要）: deepseek-v4-pro / deepseek-v4.1-flash / longcat-2.5
- 学習データ利用の許可が必要: muse-spark-1.2-contributor / muse-spark-1.3-contributor / beam-contributor / iceman-contributor-free

## 検証
- `pnpm build` green、`node --test packages/shared/tests/*.test.mjs` 230/230 pass
- DB・Agent 変更なし（`u` 不要）。サーバー再起動で反映。設定画面での表示は未確認

## 追補: Global regions を ON にして再確認
ユーザーが opencode.ai の「Global regions」を ON にしたため、リージョン制限の3件を再確認し全て成功。
`deepseek-v4-pro` / `deepseek-v4.1-flash` / `longcat-2.5` を追加して **28件**。未登録は学習データ許可が必要な4件のみ。
