# Codex モデル候補に GPT-6.3 Astra / 6.2 / 6.1 世代5件を追加（2026-12-21）

## 発端

2026-12-12 に `AI_MODEL_CATALOG.codex` へ `gpt-6.3-astra` / `gpt-6.2-sol` / `gpt-6.2-astra` /
`gpt-6.1-terra` / `gpt-6.1-sol` を追加したが未コミットのまま残り、apps/server のテスト
「validateRawCodexModel: gpt-6.1-sol は未追加なので NG」が1件落ちていた
（2026-10-23 に「gpt-6.1-sol は意図的に未追加」と固定したテスト）。

## 変更内容

- `packages/shared/src/constants.ts`: codex の先頭に5件追加（既存9件は無変更、計14件）。
  根拠は FMVD52001 の codex（更新後）の `models_cache.json`（`visibility==='list'`）。
- `packages/shared/tests/model-catalog.test.mjs`: 並び順テストと「5件が存在する」テストに更新。
- `apps/server/tests/raw-completion-ai.test.mjs`: 落ちていたテストを削除せず2つに置換。
  - 実カタログで5件が `ok` になること。
  - 実カタログに無い `gpt-6.9-unknown` が `Unknown Codex model` で NG になること
    （「未追加モデルは弾く」確認は別の存在しないモデル名で維持）。
- `README.md` raw-completion 節の件数を 9 → 14 に訂正し5件を追記。

## 注意

codex-cli 0.163.0 の機体では 6.2 以降が `model_not_found`（ChatGPT アカウントでは非対応）になる。
古い CLI の機体では codex を更新しないと選んでも動かない。

## 残作業

- サーバー再起動が必要（`cd /opt/devrelay && pnpm restart:server`）。
- DB 変更なし。Agent 変更なし（`u` 不要）。
