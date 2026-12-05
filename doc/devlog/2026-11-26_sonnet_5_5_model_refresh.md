# 2026-11-26 ｜ Claude モデル名洗い替え（Sonnet 5.5 / Haiku 5.5 / Fable 5.2 追加）

## 背景

ユーザーがチャットに AI Model Settings のスクリーンショットを添付し「Sonnet5.5とか出たと思う、モデル名の洗い替えできますか？」と依頼。公式ドキュメント（platform.claude.com、2026-11-26 時点）を実測したところ、Sonnet 5.5 だけでなく Haiku 5.5・Fable 5.2 も既に Active と判明したため、3 モデルまとめて追加した。

## 公式実測結果

[Models overview](https://platform.claude.com/docs/en/about-claude/models/overview) と [Model deprecations](https://platform.claude.com/docs/en/about-claude/model-deprecations) を WebFetch で確認。

| モデル | API ID | 価格（入力/出力 per MTok） | 公開日 | Retirement |
|---|---|---|---|---|
| Claude Fable 5.2 | `claude-fable-5-2` | $8/$40 | 2026-11-09 | 2027-11-09 以降 |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | $2/$10（Sonnet 5 と同額） | 2026-09-28 | 2027-09-28 以降 |
| Claude Haiku 5.5 | `claude-haiku-5-5` | $0.10/$0.50（10万トークン超は$0.50/$2.50） | 2026-10-07 | 2027-10-07 以降 |

旧モデル（Fable 5.1/5・Opus 5・Opus 4.8・Sonnet 5・Haiku 4.5）はいずれも deprecation table で Active のままのため削除は0件（#353/Opus 5.5 追加サイクルと同じ判断）。

## 実機検証

### 1. SDK バンプの要否（`AI_MODEL_CATALOG` 冒頭 JSDoc の鉄則どおり）

同梱 Claude Code 2.1.282（SDK 0.3.282、バンプ前）の実バイナリに対し `claude -p "..." --model claude-sonnet-5-5` を直接実行したところ、Opus 5.5 追加サイクルのような **hard 400 ではなく soft warning** だった:

```
"claude-sonnet-5-5" isn't described by this version's model catalog; update Claude Code...
[claude-code:unrecognized_model] {"model":"claude-sonnet-5-5","query_source":"sdk"}
OK
```

応答自体は返るが、コンテキスト窓を 200k 前提で auto-compact するなど実害があるため、standalone `claude` CLI（別インストール、2.1.330）で警告が出ないことを確認した上で SDK を **0.3.332（同梱 CC 2.1.332）** へバンプした。3 モデルとも新 SDK 配下の `claude` CLI で短いプロンプトが通ることを確認済み。

対象は `package.json`（ルート）・`agents/linux/package.json`・`agents/macos/package.json`。`agents/windows` は SDK を使わず `claude` CLI を直接 spawn する実装のため対象外（この Windows 機の standalone Claude Code は 2.1.330 で既に新モデルに対応済みと確認）。

`agents/{linux,macos}/tests/sdk-version.test.mjs` の `MIN_CLAUDE_CODE_VERSION` を `2.1.280` → `2.1.330`（実測で warning が出ないと確認した最小値）に更新。

### 2. Devin カタログ

`devin models list --format json` を実機（このマシン、devin CLI インストール済み）で再実測し、Claude 系ファミリーを確認:

```
claude-fable-5.2   (aliases: [])          $8/$0.2/$40 per MTok（-fast: $16/$0.4/$80）
claude-opus-5.5    (aliases: ["opus"])    変化なし
claude-sonnet-5.5  (aliases: ["claude","sonnet"])  $2/$0.1/$10 per MTok
claude-haiku-5.5   (aliases: ["haiku"])   $0.1/$0.01/$0.5 per MTok
```

`sonnet`/`haiku` エイリアスの解決先が無警告で Sonnet 5.5/Haiku 5.5 に移動済みと判明（`opus` は変化なし）。該当2件の description のみ更新。

**今回あえて手を付けていない発見**: 同じ実測で `gpt`/`gemini`/`swe` エイリアスも無警告で移動済み（`gpt`→GPT-6.2 Sol、`gemini`→Gemini 4 Neon、`swe`→SWE-2.1）、さらに `codex` エイリアスと `gpt-5.3-codex` ファミリー自体が devin のカタログから完全に消滅していた（Codex 系統が廃止された可能性）。Claude 以外のベンダーの全面的な再調査は #310（codex、2026-08-18）・2026-10-27（gemini）のような専用サイクルが必要なスコープのため、本サイクルでは意図的に未対応。`AI_MODEL_CATALOG.devin` の `gpt`/`gemini`/`swe`/`codex`/`gpt-5.3-codex` は 2026-09-28 時点の値のまま残置した。

## 変更内容

- `packages/shared/src/constants.ts`
  - `AI_MODEL_CATALOG.claude`: `claude-fable-5-2`/`claude-sonnet-5-5`/`claude-haiku-5-5` を追加。並びを Fable 5.2 → Opus 5.5 → Sonnet 5.5 → Haiku 5.5 → 旧世代 → CLI 版に変更。旧エントリの description から「最新」を外し「旧世代」を明記
  - `AI_MODEL_CATALOG.devin`: `claude-fable-5.2`/`claude-sonnet-5.5`/`claude-haiku-5.5` を追加（24件→27件、削除0件）。`sonnet`/`haiku` エイリアスの description を実測結果に更新
- `packages/shared/src/model-pricing.ts`: `DEVIN_MODEL_PRICING` に3モデル分（Fable 5.2 は `-fast` 込み）を追加
- `package.json` / `agents/linux/package.json` / `agents/macos/package.json`: `@anthropic-ai/claude-agent-sdk` を `0.3.282` → `0.3.332` にバンプ（`pnpm install` 済み）
- `agents/{linux,macos}/tests/sdk-version.test.mjs`: `MIN_CLAUDE_CODE_VERSION` を `2.1.280` → `2.1.330` に更新（byte-for-byte 同一を維持）
- テスト追加: `packages/shared/tests/model-catalog.test.mjs`（新3モデルの存在・削除0件・devin 27件・alias 解決先）、`packages/shared/tests/model-pricing.test.mjs`（Fable 5.2 の -fast 単価、Sonnet 5.5/Haiku 5.5 の単価解決）

## 今回やっていないこと

- **保存済みの個人/組織デフォルト設定は書き換えていない。** スクリーンショットにあった組織デフォルト（Exec = Claude Sonnet 5）は、カタログ更新後に設定画面で Sonnet 5.5 を選び直してもらう運用（DB 一括置換はユーザーの指示があれば別途対応）
- **`UTILITY_MODEL_ANTHROPIC`（内部要約用、現在 `claude-haiku-4-5-20251001`）は変更していない。** 呼び出し元7箇所が `temperature` を渡しており Opus/Sonnet 系スナップショットでは 400 エラーになるため、Haiku 5.5 へ差し替える場合は別サイクルで `temperature` 除去とセットで対応する必要がある（#353 時点の注意点を踏襲）
- Devin の `gpt`/`gemini`/`swe`/`codex` 系の再同期（上記「今回あえて手を付けていない発見」参照）

## 検証

- `pnpm install` → `pnpm build`（全6 workspace green）
- `node --test packages/shared/tests/*.test.mjs` 185/185 green（新規・既存とも）
- `node --test agents/linux/tests/sdk-version.test.mjs` / `agents/macos/tests/sdk-version.test.mjs` 3/3 green（新 MIN_CLAUDE_CODE_VERSION で実機 SDK バージョンが条件を満たすことを確認）
- `apps/server`・`apps/web`・`agents/{linux,macos,windows}` の全テストを実行。失敗した約20〜30件はいずれも本サイクル以前からの既知の環境依存の失敗（Linux 専用パス前提のテストを Windows 機で実行・`codex` fake バイナリ依存のテスト等、`testflight`/`sites-uu-secret`/`service-path-rules`/`raw-codex` 系）で、モデルカタログ・SDK バージョン関連の回帰は無し

## 反映

- `pnpm build` 実行済み（ソース変更 + ビルドのため、ユーザーに再起動案内が必要）
- サーバー再起動（`C:\tools\devrelay-restart.cmd`）
- WebUI の IIS 配置（`C:\tools\devrelay-build.cmd`）
- **各機で `u`（Agent 更新）が必要**: linux/macos は SDK バンプ（0.3.282→0.3.332）が含まれるため必須。windows は SDK を使わないため `u` 不要だが、standalone Claude Code が古い機では新モデル指定時に soft warning が出る可能性がある
- DB 変更なし
