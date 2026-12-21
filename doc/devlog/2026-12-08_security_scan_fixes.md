# devrelay.io 脆弱性診断対応 (2026-12-08)

## 背景
外部の簡易診断（中4・低4・情報6）。照合の結果、D-04 は実際に該当していた
（本番の `.env` に `SETTINGS_ENCRYPTION_KEY` が無い）。

## 変更
- `services/settings-crypto.ts` 新設: 鍵ありは `v2:`（AES-256-GCM）、鍵なしは従来形式。旧形式は
  設定鍵 → 公開既定鍵の順に復号。`scripts/settings-rekey.ts`（`pnpm settings:rekey`）
- `services/login-rate-limit-rules.ts`: 検証前に数える固定窓カウンタ（IP・メール、15 分 10 回）
- `services/client-ip-rules.ts`: `X-Forwarded-For` は末尾だけを信じる（`request.ip` は先頭で偽装可能な経路がある）
- `/health` の詳細は社内 IP のみ、未定義ルートの 404 本文を統一

## 判断
- メール単位の制限は、第三者が他人のメールでわざと失敗して 15 分ログインを止められる副作用がある
  （Google ログインは影響なし）
- D-05（クエリのトークン）は `/api/*` が `log_skip` 済み、D-06/D-09 は呼び出し元を壊す恐れ、
  D-11 はメジャー更新を含むため見送り。CSP は別サイクル

## 人の作業
- 鍵の設定と rekey（`doc/settings-encryption-key.md`）
- Caddy ヘッダの適用（`~/caddy-backups/apply-devrelay-headers.sh`、本体 Caddyfile は要 sudo パスワード）
- DNS: SPF 追加・DMARC 引き上げ・CAA、manager.devrelay.io の扱い

## 検証
`pnpm build` 成功、server テスト 2705 件 green。実機（再起動後）は未確認。
