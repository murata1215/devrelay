/**
 * #332: plan モードの canUseTool 判定を切り出した純関数群。
 * 依存は純関数のみの `@devrelay/shared`（node:test から直接 dist/ を import してテストするため）。
 * ai-runner.ts はこのモジュールをインポートして使用し、ロジックの重複を作らない。
 *
 * #333: strictReadonly の Bash 判定は「コマンドに分割し、コマンドごとに判定する」。
 * 解析は `@devrelay/shared` の `parseShellCommand()` が行い、解釈できない入力は拒否する。
 * matchesToolRule/isAllowedByRules は Bash 以外のツール判定にも使うため、
 * シグネチャ・挙動とも変更しない。
 */

import {
  parseShellCommand,
  hasFileWriteRedirect,
  isSafeEnvAssignment,
  checkCommandArguments,
  SAFE_GIT_GLOBAL_FLAGS,
  type ShellCommand,
  type ShellWord,
} from '@devrelay/shared';

/**
 * 単一のルール文字列がツール呼び出しにマッチするかを判定する。
 * ルール形式:
 * - "ToolName": ツール名完全一致（Edit, Read, Write, Glob, Grep 等）
 * - "Bash(cmd)": Bash コマンドの完全一致
 * - "Bash(cmd *)": Bash コマンドの前方一致（cmd 自体、または "cmd " で始まるコマンド）
 * @returns マッチした場合 true
 */
export function matchesToolRule(rule: string, toolName: string, input: Record<string, unknown>): boolean {
  // "ToolName" 形式: ツール名完全一致
  if (!rule.includes('(')) {
    return toolName === rule;
  }

  // "Bash(cmd *)" / "Bash(cmd)" 形式: Bash コマンドのパターンマッチ
  const match = rule.match(/^(\w+)\((.+)\)$/);
  if (!match) return false;
  const [, ruleToolName, rulePattern] = match;
  if (toolName !== ruleToolName) return false;

  if (toolName === 'Bash' && typeof input.command === 'string') {
    const command = input.command.trim();
    if (rulePattern.endsWith(' *')) {
      const prefix = rulePattern.slice(0, -2);
      return command === prefix || command.startsWith(prefix + ' ');
    }
    return command === rulePattern;
  }
  return false;
}

/**
 * ルール配列（plan モードの allowedTools 等）に対してツール呼び出しがマッチするかを判定する。
 * @returns マッチした場合 true
 */
export function isAllowedByRules(rules: string[] | undefined, toolName: string, input: Record<string, unknown>): boolean {
  if (!rules || rules.length === 0) return false;
  for (const rule of rules) {
    if (matchesToolRule(rule, toolName, input)) return true;
  }
  return false;
}

/**
 * コマンド置換（$(...) / `...` / <(...)）が含まれるかを判定する。
 * サブシェルの中身は静的に検査できないため、含まれていれば
 * 引用符の内外を問わず常に compoundCommand として deny する。
 */
export function hasCommandSubstitution(command: string): boolean {
  return /\$\(|`|<\(/.test(command);
}

/**
 * コマンド文字列を区切り文字（`;` `&&` `||` `|` `&` 改行）で分割する。
 * 解析できない入力は全体を 1 件として返す（判定は `decideBashCommand()` が先に拒否する）。
 */
export function splitShellSegments(command: string): string[] {
  const parsed = parseShellCommand(command);
  if (!parsed.ok) return command.trim() ? [command.trim()] : [];
  return parsed.commands.map((c) => c.text);
}

/** ファイルへ書き込むリダイレクトが含まれるかを判定する。解析できない入力は true。 */
export function hasWriteRedirect(segment: string): boolean {
  const parsed = parseShellCommand(segment);
  return !parsed.ok || parsed.commands.some(hasFileWriteRedirect);
}

/**
 * 引用符を外した語の一覧を返す（リダイレクト先は含まない）。
 * 解析できない入力（括弧を含むルール文字列など）は空白区切りにする。
 */
export function tokenizeSegment(segment: string): string[] {
  const parsed = parseShellCommand(segment);
  if (!parsed.ok) return segment.split(/\s+/).filter((t) => t.length > 0);
  return parsed.commands.flatMap((c) => c.words.map((w) => w.value));
}

/** 値を伴う git のグローバルフラグ（サブコマンドの前に置ける）。 */
const GIT_GLOBAL_FLAGS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']);

/**
 * `git -C <dir> log --oneline` のような git のグローバルフラグを読み飛ばし、
 * 先頭を `['git', <subcommand>, ...]` に正規化する。git 以外はそのまま返す。
 */
function normalizeGitTokens(tokens: string[]): string[] {
  if (tokens[0] !== 'git') return tokens;
  const result: string[] = ['git'];
  let i = 1;
  while (i < tokens.length) {
    const t = tokens[i];
    if (GIT_GLOBAL_FLAGS_WITH_VALUE.has(t)) {
      i += 2;
      continue;
    }
    if (t.startsWith('-')) {
      i += 1;
      continue;
    }
    break;
  }
  result.push(...tokens.slice(i));
  return result;
}

/**
 * サイクルS2b（2026-11-12、新発見②）: git のサブコマンドより前に、許可したフラグ
 * （`SAFE_GIT_GLOBAL_FLAGS`）以外があるかを判定する。`-C`/`-c`/`--git-dir`/`--work-tree`/
 * `--exec-path`/`--namespace` などは作業場所や設定を変える。
 *
 * `normalizeGitTokens()` はこれらのフラグを値ごと読み飛ばしてから `['git', <subcommand>, ...]`
 * に正規化するため、`matchesBashRuleByTokens()`（allowedTools ルール一致判定）に使うと
 * `git -C /home/other-user/project log -p` が `Bash(git log *)` に一致して **allow** されてしまう
 * （本サイクルの Step 0 で実機確認済み: この会話自身のプランモードで `git -C /opt/devrelay status`
 * が通った）。`-C`/`--git-dir`/`--work-tree` は「別の作業ツリー・別のリポジトリで git を実行する」
 * ための経路変更フラグで、allowedTools の `Bash(git log *)` 等が想定する「現在の作業ツリーへの
 * 読み取り」から逸脱する。`-c core.pager=...`/`-c alias.*` のような設定注入、`--exec-path` による
 * 実行パス差し替えも同様の理由で危険。
 *
 * 用途を分離する: `isWriteBashCommand()`（write 判定）はこれらのフラグを読み飛ばした正規化を
 * 使い続ける（`git -C foo commit` を書き込みと正しく判定するために必要）。一方 allowedTools の
 * **ルール一致判定**（`matchesBashRuleByTokens()`）はこの関数の結果を先にチェックし、フラグが
 * あれば allowedTools の内容に関わらず無条件 deny する（`decideSingleBashSegment()` 参照）。
 */
export function hasGitScopeEscapeFlag(tokens: string[]): boolean {
  if (tokens[0] !== 'git') return false;
  for (let i = 1; i < tokens.length && tokens[i].startsWith('-'); i++) {
    if (!SAFE_GIT_GLOBAL_FLAGS.includes(tokens[i])) return true;
  }
  return false;
}

/**
 * "Bash(cmd)" / "Bash(cmd *)" ルールをトークン列で判定する（#333）。
 * 文字列全体の前方一致ではなくトークン単位で比較するため、引数にグロブが
 * 含まれていても（グロブ自体は1トークンとして扱われるため）誤って不一致にならない。
 * git はサブコマンド前のグローバルフラグを読み飛ばしてから比較する。
 */
export function matchesBashRuleByTokens(rule: string, tokens: string[]): boolean {
  const match = rule.match(/^Bash\((.+)\)$/);
  if (!match) return false;
  const rulePattern = match[1];
  const normalizedTokens = normalizeGitTokens(tokens);

  if (rulePattern.endsWith(' *')) {
    const prefixTokens = tokenizeSegment(rulePattern.slice(0, -2));
    if (normalizedTokens.length < prefixTokens.length) return false;
    return prefixTokens.every((t, idx) => normalizedTokens[idx] === t);
  }
  const patternTokens = tokenizeSegment(rulePattern);
  if (patternTokens.length !== normalizedTokens.length) return false;
  return patternTokens.every((t, idx) => normalizedTokens[idx] === t);
}

/**
 * トークン列が書き込み系コマンドかどうかを判定する。
 * - `sudo` 経由は常に write 扱い（権限昇格を剥がして判定しない）
 * - `sed -i` は write 扱い
 * - それ以外は git のグローバルフラグを読み飛ばした上で、先頭 1 語 or 2 語が
 *   writeBashCommands（例: 'rm', 'git commit', 'pm2 restart'）に一致するかで判定
 */
function isWriteBashCommand(tokens: string[], writeBashCommands: string[]): boolean {
  if (tokens.length === 0) return false;
  if (tokens[0] === 'sudo') return true;
  if (tokens[0] === 'sed' && tokens.includes('-i')) return true;

  const normalized = normalizeGitTokens(tokens);
  const single = normalized[0];
  const double = normalized.length >= 2 ? `${normalized[0]} ${normalized[1]}` : undefined;
  if (double && writeBashCommands.includes(double)) return true;
  if (writeBashCommands.includes(single)) return true;
  return false;
}

/** ホームディレクトリを、シェルから指定し得る表記に展開する（Windows は WSL・Git bash 形も） */
function homeForms(homeDir: string): string[] {
  const home = homeDir.replace(/\\/g, '/').replace(/\/+$/, '');
  const drive = /^([A-Za-z]):(\/.*)$/.exec(home);
  if (!drive) return [home];
  const letter = drive[1].toLowerCase();
  return [home, `/mnt/${letter}${drive[2]}`, `/${letter}${drive[2]}`].map((h) => h.toLowerCase());
}

/**
 * `bash <ホーム>/.claude/skills/devrelay-backlog/scripts/backlog.sh …` の呼び出しか（Backlog 連携）。
 * 先頭は `bash` 固定。パスは `~/` か絶対パス（/mnt/c/…・/c/…・C:\…）で、相対パスや別名のファイルは不可。
 *
 * @param homeDir 指定した場合は、このホームディレクトリ直下のスキルだけを認める
 */
export function isBacklogSkillInvocation(tokens: string[], homeDir?: string): boolean {
  if (tokens.length < 2 || tokens[0] !== 'bash') return false;
  const p = tokens[1].replace(/\\/g, '/');
  if (!/^(~\/|\/|[A-Za-z]:\/)/.test(p)) return false;
  if (p.includes('/../') || p.includes('/./')) return false;
  const suffix = '/.claude/skills/devrelay-backlog/scripts/backlog.sh';
  if (!p.endsWith(suffix)) return false;
  if (homeDir === undefined) return true;
  const base = p.slice(0, -suffix.length);
  if (base === '~') return true;
  const forms = homeForms(homeDir);
  return forms.includes(base) || (/^[A-Za-z]:/.test(homeDir) && forms.includes(base.toLowerCase()));
}

/** decidePlanPermission / decideBashCommand の判定結果 */
export type PlanPermissionDecision =
  | { behavior: 'allow' }
  | { behavior: 'deny'; reason: string; detail?: string };

/** `decideSingleBashCommand()` に渡す判定条件 */
interface BashPolicy {
  allowedTools: string[] | undefined;
  readonlyBashCommands: string[];
  writeBashCommands: string[];
  allowBacklogSkill: boolean;
  applyArgumentRules: boolean;
  homeDir: string | undefined;
}

/**
 * コマンド 1 件を判定する（#333）。
 * 判定順: ①書き込みリダイレクト→②環境変数の指定→③コマンド名の確定→④書き込み系コマンド→
 * ⑤git のフラグ→⑥読み取り専用コマンド表・Backlog・allowedTools→⑦引数の判定。
 */
function decideSingleBashCommand(command: ShellCommand, policy: BashPolicy): PlanPermissionDecision {
  const notAllowed = (detail: string): PlanPermissionDecision => ({ behavior: 'deny', reason: 'planPolicy:notInAllowlist', detail });

  if (hasFileWriteRedirect(command)) {
    return { behavior: 'deny', reason: 'planPolicy:writeTool', detail: `書き込みリダイレクト: ${command.text}` };
  }

  let start = 0;
  while (start < command.words.length) {
    const word = command.words[start];
    if (word.value !== 'export') {
      if (!word.assignmentName) break;
      if (!isSafeEnvAssignment(word)) return notAllowed(`指定できない環境変数です: ${word.assignmentName}`);
    }
    start += 1;
  }
  const words = command.words.slice(start);
  if (words.length === 0) return notAllowed('空のセグメントです');
  return decideBashWords(words, command.text, policy);
}

/** 語の並び（コマンド名 + 引数）を判定する。`find -exec` の中のコマンドにも使う */
function decideBashWords(words: ShellWord[], text: string, policy: BashPolicy): PlanPermissionDecision {
  const notAllowed = (detail: string): PlanPermissionDecision => ({ behavior: 'deny', reason: 'planPolicy:notInAllowlist', detail });
  const name = words[0];
  const tokens = words.map((w) => w.value);

  if (name.expands || name.brace || (name.glob && name.value !== '[' && name.value !== '[[') || name.value === '{' || name.value === '}') {
    return notAllowed(`コマンド名が確定できません: ${name.value}`);
  }

  if (isWriteBashCommand(tokens, policy.writeBashCommands)) {
    return { behavior: 'deny', reason: 'planPolicy:writeTool', detail: `書き込み系コマンド: ${tokens[0]}` };
  }

  // サイクルS2b（新発見②）: git の経路またぎフラグは allowedTools ルールの内容に関わらず
  // 無条件 deny する（`matchesBashRuleByTokens()` に到達する前に落とす）。
  if (hasGitScopeEscapeFlag(tokens)) {
    return notAllowed(`git の経路変更フラグ（-C/-c/--git-dir/--work-tree/--exec-path/--namespace など）は使用できません: ${text}`);
  }

  // Backlog 連携（2026-11-21、ユーザー決定）: devrelay-backlog スキルはプランモードでも使える。
  // スクリプトはサーバー API を呼ぶだけでリポジトリを書き換えない。
  const allowed =
    policy.readonlyBashCommands.includes(normalizeGitTokens(tokens)[0])
    || (policy.allowBacklogSkill && isBacklogSkillInvocation(tokens, policy.homeDir))
    || (policy.allowedTools ?? []).some((rule) => matchesBashRuleByTokens(rule, tokens));
  if (!allowed) return notAllowed(`許可コマンド一覧にない: ${tokens[0]}`);

  if (policy.applyArgumentRules) {
    const checked = checkCommandArguments(words);
    if (!checked.ok) return { behavior: 'deny', reason: 'planPolicy:writeTool', detail: checked.reason };
    for (const inner of checked.nested) {
      const decision = decideBashWords(inner, text, policy);
      if (decision.behavior === 'deny') return decision;
    }
  }
  return { behavior: 'allow' };
}

/**
 * strictReadonly の Bash コマンド判定本体（#333）。
 * コマンド置換と解析できない入力は compoundCommand。
 * 複合コマンドは全コマンドが allow でなければ deny（reason は compoundCommand に丸める。
 * ただし detail には実際に失敗した最初のコマンドの理由を残す）。
 * `ls doc/* | head` のように読み取り専用コマンド同士のパイプは allow になる。
 */
export function decideBashCommand(params: {
  command: string;
  allowedTools?: string[];
  readonlyBashCommands: string[];
  writeBashCommands: string[];
  /** Backlog スキルを許可リスト外でも通すか（既定 true。タスク実行・共用調査は false） */
  allowBacklogSkill?: boolean;
  /** 許可したコマンドの引数も調べるか（既定 true。持ち主がコマンドを指定するタスクは false） */
  applyArgumentRules?: boolean;
  /** Backlog スキルを認めるホームディレクトリ */
  homeDir?: string;
}): PlanPermissionDecision {
  const { command, allowedTools, readonlyBashCommands, writeBashCommands, allowBacklogSkill = true, applyArgumentRules = true, homeDir } = params;

  if (hasCommandSubstitution(command)) {
    return {
      behavior: 'deny',
      reason: 'planPolicy:compoundCommand',
      detail: 'コマンド置換 $(...) / `...` / <(...) の中身は検査できません',
    };
  }

  const parsed = parseShellCommand(command);
  if (!parsed.ok) {
    return { behavior: 'deny', reason: 'planPolicy:compoundCommand', detail: `解釈できないコマンドです: ${parsed.reason}` };
  }
  if (parsed.commands.length === 0) {
    return { behavior: 'deny', reason: 'planPolicy:notInAllowlist', detail: '空のコマンドです' };
  }

  const policy: BashPolicy = { allowedTools, readonlyBashCommands, writeBashCommands, allowBacklogSkill, applyArgumentRules, homeDir };
  const decisions = parsed.commands.map((c) => decideSingleBashCommand(c, policy));
  if (decisions.length === 1) {
    return decisions[0];
  }

  const failing = decisions.find((d) => d.behavior === 'deny');
  if (failing && failing.behavior === 'deny') {
    return {
      behavior: 'deny',
      reason: 'planPolicy:compoundCommand',
      detail: `複合コマンドに許可されないセグメントを含む: ${failing.detail ?? ''}`,
    };
  }
  return { behavior: 'allow' };
}

/**
 * 「📌 常に許可」のルールだけで自動承認してよいコマンドか。
 * 全コマンドがルールに一致し、ファイルへの書き込みリダイレクトが無い場合だけ true。
 * false の場合は拒否ではなく、人に確認する。
 */
export function isBashAutoApprovedByRules(rules: string[], command: string): boolean {
  if (hasCommandSubstitution(command)) return false;
  const parsed = parseShellCommand(command);
  if (!parsed.ok || parsed.commands.length === 0) return false;
  return parsed.commands.every(
    (c) => !hasFileWriteRedirect(c) && isAllowedByRules(rules, 'Bash', { command: c.text }),
  );
}

/**
 * plan モードの canUseTool 相当の判定（AskUserQuestion / ExitPlanMode の特別扱いは
 * 呼び出し側で先に処理する前提。この関数はそれ以外の通常ツールのみを対象とする）。
 *
 * - strictReadonly=true:
 *   - writeTools（Write/Edit/MultiEdit/NotebookEdit 等）は常に deny（reason: 'planPolicy:writeTool'）
 *   - Bash は decideBashCommand に委譲（セグメント分割＋トークン判定、#333）
 *   - それ以外は readonlyTools（PLAN_READONLY_TOOLS 相当）または allowedTools にマッチしなければ
 *     deny（reason: 'planPolicy:notInAllowlist'）
 *   - allowedTools は「呼び出し元が渡した allowedTools（ユーザーカスタム含む） ∪ defaultAllowedTools
 *     （対象 OS の DEFAULT_ALLOWED_TOOLS_*）」の和集合で評価する（#333 人間承認時の追記）。
 *     ユーザーが独自保存した allowedTools は default より緩い方向の差分も含めてそのまま尊重し、
 *     default にあってカスタムに無い読み取り系ルールを欠落扱いにしない。この和集合は
 *     strictReadonly 判定専用であり、options.allowedTools 自体（interactive の SDK 事前承認や
 *     exec モードの isToolSessionApproved が参照する値）は書き換えない。
 * - strictReadonly=false: writeTools（Write/Edit/MultiEdit/NotebookEdit 等）は permissionPolicy の
 *   到達状況（キルスイッチ OFF・旧 server × 新 agent 等）に依存しない最終防衛線として常に deny する
 *   （プランモード書き込みゲート穴の根治サイクルで追加。理由・detail 文言は strictReadonly=true 時と同一）。
 *   Bash を含むそれ以外のツールは従来どおり allow（skipPermissions の値に関係なく plan モードのデフォルト動作。
 *   Bash の argv0 単位判定まで plan モードで常時強制すると未カバー経路の挙動変更が大きすぎるため、
 *   このサイクルでは write tool 限定のガードに留める）。
 */
export function decidePlanPermission(params: {
  toolName: string;
  input: Record<string, unknown>;
  strictReadonly: boolean;
  allowedTools?: string[];
  defaultAllowedTools?: string[];
  readonlyTools?: string[];
  readonlyBashCommands?: string[];
  writeBashCommands?: string[];
  writeTools?: string[];
  skipPermissions: boolean;
  /** Backlog スキルを認めるホームディレクトリ */
  homeDir?: string;
}): PlanPermissionDecision {
  // プランモード書き込みゲート穴の根治: permissionPolicy が strictReadonly を運ばない経路
  // （キルスイッチ OFF・旧 server 等）でも write tool だけは必ず deny する最終防衛線。
  // strictReadonly の有無にかかわらず判定するため、この文だけは早期 return より前に置く。
  if ((params.writeTools ?? []).includes(params.toolName)) {
    return { behavior: 'deny', reason: 'planPolicy:writeTool', detail: `書き込み系ツール: ${params.toolName}` };
  }

  if (!params.strictReadonly) {
    return { behavior: 'allow' };
  }

  // #333 人間承認時の追記: ユーザーカスタム allowedTools ∪ 対象 OS の DEFAULT_ALLOWED_TOOLS の和集合。
  const effectiveAllowedTools = Array.from(
    new Set([...(params.allowedTools ?? []), ...(params.defaultAllowedTools ?? [])]),
  );

  if (params.toolName === 'Bash' && typeof params.input.command === 'string') {
    return decideBashCommand({
      command: params.input.command,
      allowedTools: effectiveAllowedTools,
      readonlyBashCommands: params.readonlyBashCommands ?? [],
      writeBashCommands: params.writeBashCommands ?? [],
      homeDir: params.homeDir,
    });
  }

  const allowed =
    (params.readonlyTools ?? []).includes(params.toolName) ||
    isAllowedByRules(effectiveAllowedTools, params.toolName, params.input);
  return allowed
    ? { behavior: 'allow' }
    : { behavior: 'deny', reason: 'planPolicy:notInAllowlist', detail: `許可ツール一覧にない: ${params.toolName}` };
}
