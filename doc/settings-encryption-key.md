# SETTINGS_ENCRYPTION_KEY を稼働中の環境に設定する

起動ログに「SETTINGS_ENCRYPTION_KEY が未設定です」が出る環境は、利用者の API キー・Bot トークンが
公開リポジトリに載っている鍵で暗号化されている。次の順で切り替える（順序を変えないこと）。

前提: この機能を含む版を `pnpm build` して再起動済み。

```bash
cd /opt/devrelay

# 1. バックアップ（UserSettings。pg_dump は ?schema= を解さないので外す）
umask 077
DB_URL=$(grep '^DATABASE_URL=' apps/server/.env | cut -d= -f2- | tr -d '"' | cut -d'?' -f1)
pg_dump "$DB_URL" --data-only -t '"UserSettings"' > ~/usersettings-before-rekey.sql

# 2. 鍵を追記し、.env を所有者だけが読めるようにする
printf '\nSETTINGS_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 32)" >> apps/server/.env
chmod 600 apps/server/.env

# 3. 再起動（鍵を読み込ませる）
pnpm restart:server

# 4. 確認だけ → 書き直し
pnpm settings:rekey
pnpm settings:rekey --apply
```

- 4 の確認で「読めない」が 0 件であること。`--apply` 後にもう一度実行すると全件が「新形式(v2)済み」になる
- **鍵は DB とは別の場所にも控える**。失うと保存済みの設定は復号できない（利用者が入れ直すことになる）
- 一度設定した鍵は変更・削除しない
- バックアップファイルは公開鍵で復号できるので、問題が無いと確認できたら削除する
- 公開鍵で暗号化されていた期間の DB バックアップは残っている。漏えいの心当たりがあれば各 API キーを再発行する
