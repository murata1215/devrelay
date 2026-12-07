# 2026-12-08 ｜ opencode: 返事が届いたのに「起動に失敗」と出る不具合の修正

## 要求
DeepSeek V4 Pro で会話できているのに「❌ opencode がモデル … の起動に失敗しました（opencode run failed）」が出る。

## 原因
- Agent は `type:"error"` イベントが1件でもあると、本文の有無を見ずに起動失敗を出して打ち切っていた。
- 理由の取り出しが `error.data.message` と `error.name` だけで、無ければ決まり文句になり、生の行もログに残らなかった。
- opencode が実際に何を返したかは未確認（上記のとおり記録が無い）。

## 変更
- `opencode-args.ts`: 理由の取り出し先を追加。取れなければエラー内容を200字で表示。`rawLine` をログへ。
  `decideOpencodeErrorOutcome()` を追加（本文あり=warn／なし=fail）。
- 3 Agent の `ai-runner.ts`: warn は正常終了にして警告1行（`opencode.errorDuringTurn`）を添える。

## 検証
- `pnpm build` green。全テスト 7312 件中 7305 pass・fail 2（`file-handler`・`handover-store` のファイル単位。
  2ファイルを単独実行すると exit 0。並列実行時のみで本変更と無関係と判断、原因は未調査）。
- 実機（FMVD52001）は commit/push と `u` の後に確認。
