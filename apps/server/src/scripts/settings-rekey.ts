/**
 * UserSettings の暗号化済みの値を、SETTINGS_ENCRYPTION_KEY（v2 形式）へ書き直す CLI。
 *
 * 実行方法（リポジトリのルートで。事前に `pnpm build`）:
 *   pnpm settings:rekey            確認だけ（何も書き換えない）
 *   pnpm settings:rekey --apply    書き直す
 *
 * 順序: DB をバックアップ → .env に鍵を追記 → **サーバーを再起動** → 本 CLI。
 * 再起動前に --apply すると、稼働中のサーバーが書き直した値を読めない。
 * 値そのものは一切表示しない。
 */
import { config as loadDotenv } from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prisma } from '../db/client.js';
import { encryptValue, decryptValue, inspectValue, type KeySource } from '../services/settings-crypto.js';

// ルートから実行すると cwd に .env が無い環境があるため、apps/server/.env を明示して読む
loadDotenv({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.env') });

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const secret = process.env.SETTINGS_ENCRYPTION_KEY;
  if (!secret) {
    console.error('SETTINGS_ENCRYPTION_KEY が未設定です。.env に追記してから実行してください。');
    process.exitCode = 1;
    return;
  }

  const rows = await prisma.userSettings.findMany({ where: { encrypted: true } });
  const counts: Record<KeySource | 'unreadable', number> = {
    v2: 0, 'legacy-secret': 0, 'legacy-default': 0, unreadable: 0,
  };
  let rewritten = 0;
  let skipped = 0;

  for (const row of rows) {
    let found: { text: string; source: KeySource };
    try {
      found = inspectValue(row.value, secret);
    } catch {
      counts.unreadable++;
      console.warn(`読めない値: userId=${row.userId} key=${row.key}（そのまま残します）`);
      continue;
    }
    counts[found.source]++;
    if (!apply || found.source === 'v2') continue;

    const next = encryptValue(found.text, secret);
    if (decryptValue(next, secret) !== found.text) throw new Error(`検証に失敗: key=${row.key}`);
    // 実行中に利用者が保存し直した行は上書きしない
    const result = await prisma.userSettings.updateMany({
      where: { id: row.id, value: row.value },
      data: { value: next },
    });
    if (result.count === 1) rewritten++;
    else skipped++;
  }

  console.log(`対象 ${rows.length} 件`);
  console.log(`  新形式(v2)済み: ${counts.v2}`);
  console.log(`  旧形式・公開既定鍵: ${counts['legacy-default']}`);
  console.log(`  旧形式・設定鍵: ${counts['legacy-secret']}`);
  console.log(`  読めない: ${counts.unreadable}`);
  if (apply) console.log(`書き直し ${rewritten} 件（実行中に更新されたため見送り ${skipped} 件）`);
  else console.log('確認のみです。書き直すには --apply を付けてください。');
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
