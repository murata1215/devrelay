/**
 * Bash コマンド文字列の解析と、読み取り専用として扱うための引数判定。
 *
 * プランモード・共用調査・タスク・セッション内の自動承認が同じ解析結果を使う。
 * 方針: 解釈できない・あいまいな入力は「解析失敗」とし、呼び出し側は必ず拒否（または人に確認）する。
 * 外部 import ゼロの純粋関数（`node --test` から dist を直接読む）。
 */

/** 引用符を外した後の 1 語 */
export interface ShellWord {
  /** 引用符・エスケープを解釈した値（変数は `$NAME` のまま） */
  value: string;
  /** 変数展開を含む */
  expands: boolean;
  /** 引用符の外の `*` `?` `[` を含む */
  glob: boolean;
  /** 引用符の外のブレース展開を含む */
  brace: boolean;
  /** 最初の変数展開・ブレース・glob より前の固定部分（動的でなければ value と同じ） */
  prefix: string;
  /** 語の先頭が変数展開ならその変数名 */
  leadingVar: string | null;
  /** 引用符の外で `NAME=` / `NAME+=` から始まる場合の NAME */
  assignmentName: string | null;
}

/** リダイレクト 1 件 */
export interface ShellRedirect {
  op: string;
  target: ShellWord;
  /** ファイルへ書き込む（fd の複製は含まない） */
  write: boolean;
}

/** 区切り文字で分けた 1 コマンド */
export interface ShellCommand {
  words: ShellWord[];
  redirects: ShellRedirect[];
  /** 入力の該当部分（前後の空白を除く） */
  text: string;
}

export type ShellParseResult =
  | { ok: true; commands: ShellCommand[]; hasBackground: boolean }
  | { ok: false; reason: string };

/** 解析を打ち切るための内部例外 */
class ShellParseError extends Error {}

function fail(reason: string): never {
  throw new ShellParseError(reason);
}

const NAME_START = /[A-Za-z_]/;
const NAME_CHAR = /[A-Za-z0-9_]/;
const SPECIAL_PARAM = /[?$!#@*0-9-]/;
/** 語を終わらせる文字 */
const META = new Set([' ', '\t', '\n', ';', '&', '|', '<', '>', '(', ')']);
/** コメント内に現れた場合に拒否する文字（コメントとして扱わないシェルに備える） */
const UNSAFE_IN_COMMENT = /['"`$;&|<>()\\]/;

/**
 * コマンド文字列を解析する。解釈できない構文は `ok: false`。
 * 対応: `;` `&&` `||` `|` `|&` `&` 改行、引用符、`$'...'`、`$NAME` / `${NAME}`、リダイレクト、コメント。
 * 非対応（失敗扱い）: コマンド置換・プロセス置換・括弧・ヒアドキュメント・行末の `\`・複雑な変数展開。
 */
export function parseShellCommand(command: string): ShellParseResult {
  try {
    return parse(command);
  } catch (error) {
    if (error instanceof ShellParseError) return { ok: false, reason: error.message };
    throw error;
  }
}

function parse(source: string): ShellParseResult {
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a) || code === 0x7f) fail('制御文字を含んでいます');
  }

  const commands: ShellCommand[] = [];
  let words: ShellWord[] = [];
  let redirects: ShellRedirect[] = [];
  let start = -1;
  let end = -1;
  let hasBackground = false;
  /** `&&` `||` `|` の後ろのコマンドをまだ読んでいない */
  let awaiting = false;
  let pos = 0;

  /** 現在のコマンドを確定する。`required` の区切りは直前にコマンドが必要 */
  const flush = (required: boolean): void => {
    if (words.length === 0 && redirects.length === 0) {
      if (required) fail('区切り文字の前にコマンドがありません');
      return;
    }
    commands.push({ words, redirects, text: source.slice(start, end).trim() });
    words = [];
    redirects = [];
    start = -1;
  };
  const mark = (from: number, to: number): void => {
    awaiting = false;
    if (start === -1) start = from;
    end = to;
  };

  while (pos < source.length) {
    const ch = source[pos];
    const next = source[pos + 1];

    if (ch === ' ' || ch === '\t') {
      pos += 1;
      continue;
    }
    if (ch === '\n') {
      flush(false);
      pos += 1;
      continue;
    }
    if (ch === '#') {
      const newline = source.indexOf('\n', pos);
      const stop = newline === -1 ? source.length : newline;
      if (UNSAFE_IN_COMMENT.test(source.slice(pos + 1, stop))) fail('コメントに記号が含まれています');
      pos = stop;
      continue;
    }
    if (ch === ';') {
      if (next === ';' || next === '&') fail('対応していない区切り文字です');
      flush(false);
      pos += 1;
      continue;
    }
    if (ch === '&' && next === '&') {
      flush(true);
      awaiting = true;
      pos += 2;
      continue;
    }
    if (ch === '|') {
      flush(true);
      awaiting = true;
      pos += next === '|' || next === '&' ? 2 : 1;
      continue;
    }
    if (ch === '&' && next !== '>') {
      flush(true);
      hasBackground = true;
      pos += 1;
      continue;
    }
    if (ch === '(' || ch === ')') fail('括弧（サブシェル・関数定義・配列など）は使えません');

    if (ch === '<' || ch === '>' || ch === '&') {
      const redirect = readRedirect(source, pos);
      redirects.push(redirect.redirect);
      mark(pos, redirect.end);
      pos = redirect.end;
      continue;
    }

    const read = readWord(source, pos);
    const raw = source.slice(pos, read.end);
    // `2>file` の数字はリダイレクト元の fd であり引数ではない
    if (/^[0-9]+$/.test(raw) && (source[read.end] === '<' || source[read.end] === '>')) {
      mark(pos, read.end);
      pos = read.end;
      continue;
    }
    words.push(read.word);
    mark(pos, read.end);
    pos = read.end;
  }
  flush(false);
  if (awaiting) fail('区切り文字の後にコマンドがありません');

  return { ok: true, commands, hasBackground };
}

/** `<` `>` `&>` 系のリダイレクトを読む */
function readRedirect(source: string, pos: number): { redirect: ShellRedirect; end: number } {
  const rest = source.slice(pos, pos + 3);
  if (rest.startsWith('<<') && rest !== '<<<') fail('ヒアドキュメントは使えません');
  const op = ['&>>', '<<<', '&>', '>>', '>|', '>&', '<>', '<&', '>', '<'].find((o) => rest.startsWith(o));
  if (!op) fail('対応していないリダイレクトです');

  let i = pos + op.length;
  while (source[i] === ' ' || source[i] === '\t') i += 1;
  if (i >= source.length || META.has(source[i]) || source[i] === '#') fail('リダイレクト先がありません');
  // bash は `>&-x` を「fd を閉じる」と引数 `x` に分ける。紛らわしい形は受け付けない
  if ((op === '>&' || op === '<&') && source[i] === '-' && i + 1 < source.length && !META.has(source[i + 1])) {
    fail('対応していないリダイレクトです');
  }
  const read = readWord(source, i);
  const target = read.word;
  const isFd = /^([0-9]+|-)$/.test(target.value) && !target.expands;
  if (op === '<&' && !isFd) fail('対応していないリダイレクトです');
  const write = op === '>&' ? !isFd : op !== '<' && op !== '<<<' && op !== '<&';
  return { redirect: { op, target, write }, end: read.end };
}

/** 1 語を読む（引用符を解釈する） */
function readWord(source: string, from: number): { word: ShellWord; end: number } {
  let value = '';
  /** 引用符の外の文字はそのまま、引用された文字は `q` にした写し（展開の判定用） */
  let mask = '';
  let expands = false;
  let glob = false;
  let leadingVar: string | null = null;
  let dynamicAt = -1;
  let i = from;

  const literal = (text: string): void => {
    value += text;
    mask += 'q'.repeat(text.length);
  };
  const markDynamic = (): void => {
    if (dynamicAt === -1) dynamicAt = value.length;
  };
  /** `$` の位置から変数展開を読む。展開でなければ `$` をそのまま残す */
  const dollar = (quoted: boolean): void => {
    const next = source[i + 1];
    if (next === '(' || next === '[') fail('コマンド置換・算術展開は使えません');
    let name: string | null = null;
    let length = 0;
    if (next === '{') {
      const close = source.indexOf('}', i + 2);
      const inner = close === -1 ? '' : source.slice(i + 2, close);
      if (!/^([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[?$!#@*-])$/.test(inner)) fail('複雑な変数展開は使えません');
      name = inner;
      length = close - i + 1;
    } else if (next !== undefined && NAME_START.test(next)) {
      let j = i + 2;
      while (j < source.length && NAME_CHAR.test(source[j])) j += 1;
      name = source.slice(i + 1, j);
      length = j - i;
      if (source[j] === '[') fail('添字付きの変数展開は使えません');
    } else if (next !== undefined && SPECIAL_PARAM.test(next)) {
      name = next;
      length = 2;
    }
    if (name === null) {
      if (quoted) literal('$');
      else {
        value += '$';
        mask += '$';
      }
      i += 1;
      return;
    }
    if (value.length === 0) leadingVar = name;
    markDynamic();
    expands = true;
    literal(source.slice(i, i + length));
    i += length;
  };

  while (i < source.length && !META.has(source[i])) {
    const ch = source[i];
    if (ch === '\\') {
      const next = source[i + 1];
      if (next === undefined || next === '\n') fail('行末の \\ は使えません');
      literal(next);
      i += 2;
      continue;
    }
    if (ch === "'") {
      const close = source.indexOf("'", i + 1);
      if (close === -1) fail('引用符が閉じていません');
      literal(source.slice(i + 1, close));
      mask += 'q';
      i = close + 1;
      continue;
    }
    if (ch === '"') {
      i += 1;
      mask += 'q';
      for (;;) {
        if (i >= source.length) fail('引用符が閉じていません');
        const c = source[i];
        if (c === '"') break;
        if (c === '`') fail('コマンド置換は使えません');
        if (c === '\\') {
          const next = source[i + 1];
          if (next === '\n') fail('行末の \\ は使えません');
          if (next !== undefined && '$`"\\'.includes(next)) {
            literal(next);
            i += 2;
          } else {
            literal('\\');
            i += 1;
          }
          continue;
        }
        if (c === '$') {
          dollar(true);
          continue;
        }
        literal(c);
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === '`') fail('コマンド置換は使えません');
    if (ch === '$') {
      const next = source[i + 1];
      if (next === "'") {
        const ansi = readAnsiString(source, i + 2);
        literal(ansi.value);
        mask += 'q';
        i = ansi.end;
        continue;
      }
      if (next === '"') fail('$"..." は使えません');
      dollar(false);
      continue;
    }
    if (ch === '*' || ch === '?' || ch === '[') {
      glob = true;
      markDynamic();
    }
    if (ch === '{') markDynamic();
    value += ch;
    mask += ch;
    i += 1;
  }

  const brace = /\{.*(,|\.\.).*\}/.test(mask);
  const dynamic = expands || glob || brace;
  const assignment = /^([A-Za-z_][A-Za-z0-9_]*)\+?=/.exec(mask);
  return {
    word: {
      value,
      expands,
      glob,
      brace,
      prefix: dynamic ? value.slice(0, dynamicAt === -1 ? value.length : dynamicAt) : value,
      leadingVar,
      assignmentName: assignment ? assignment[1] : null,
    },
    end: i,
  };
}

/** `$'...'` を読む。意味が確定できるエスケープだけを受け付ける */
function readAnsiString(source: string, from: number): { value: string; end: number } {
  const escapes: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"' };
  let value = '';
  let i = from;
  for (;;) {
    if (i >= source.length) fail('引用符が閉じていません');
    const ch = source[i];
    if (ch === "'") return { value, end: i + 1 };
    if (ch === '\\') {
      const next = source[i + 1];
      if (next === undefined || !(next in escapes)) fail("対応していない $'...' のエスケープです");
      value += escapes[next];
      i += 2;
      continue;
    }
    value += ch;
    i += 1;
  }
}

/** ファイルを書かないリダイレクトか、捨て先（/dev/null）への出力だけかを判定する */
export function hasFileWriteRedirect(command: ShellCommand): boolean {
  return command.redirects.some(
    (r) => r.write && !(r.target.value === '/dev/null' && !r.target.expands && r.op !== '<>'),
  );
}

/** コマンドの前に置いてよい環境変数の指定か（表示言語・時刻帯・表示幅・ページャ無効化のみ） */
export function isSafeEnvAssignment(word: ShellWord): boolean {
  const name = word.assignmentName;
  if (!name) return false;
  if (/^(LANG|LANGUAGE|LC_[A-Z_]+|TZ|NO_COLOR|FORCE_COLOR|TERM|COLUMNS|LINES)$/.test(name)) return true;
  return (name === 'PAGER' || name === 'GIT_PAGER') && /^[A-Z_]+=(cat)?$/.test(word.value);
}

/** 値が固定のパス系変数（先頭にあってもオプションにはならない） */
const PATH_VARS = new Set(['HOME', 'PWD', 'OLDPWD', 'TMPDIR', 'USER']);

/** 展開後にオプションへ化け得る語か */
function couldBecomeOption(word: ShellWord): boolean {
  if (!word.expands && !word.brace && !word.glob) return false;
  if (word.prefix.startsWith('-')) return true;
  if (word.prefix !== '') return false;
  if (word.brace) return true;
  return word.expands && !(word.leadingVar !== null && PATH_VARS.has(word.leadingVar));
}

export type ArgumentCheck = { ok: true; nested: ShellWord[][] } | { ok: false; reason: string };

const OK: ArgumentCheck = { ok: true, nested: [] };

function deny(reason: string): ArgumentCheck {
  return { ok: false, reason };
}

/**
 * GNU 系の長いオプションは前方一致で省略できるため、`name` が危険な名前の省略形かを判定する。
 * `exact` は別の正当なオプション。
 */
function abbreviates(name: string, dangerous: string[], exact: string[] = [], minLength = 4): boolean {
  if (exact.includes(name)) return false;
  return name.length >= minLength && dangerous.some((d) => d.startsWith(name));
}

/**
 * 短いオプションの束（`-abc`）を順に調べる。
 * @returns 危険な文字があれば true。`withValue` の文字以降はその値なので調べない
 */
function clusterHas(arg: string, dangerous: string, withValue: string): boolean {
  if (arg.startsWith('--') || !arg.startsWith('-')) return false;
  for (const c of arg.slice(1)) {
    if (dangerous.includes(c)) return true;
    if (withValue.includes(c)) return false;
  }
  return false;
}

/**
 * 読み取り専用として許可する前に、引数で書き込み・実行・送信ができる形を拒否する。
 *
 * @param args コマンド名を含む語の一覧
 * @returns `nested` は中で実行される別のコマンド（`find -exec`）。呼び出し側で同じ判定にかける
 */
export function checkCommandArguments(args: ShellWord[]): ArgumentCheck {
  const name = (args[0]?.value ?? '').replace(/^.*[\\/]/, '');
  const rest = args.slice(1);
  switch (name) {
    case 'find':
      return checkFind(rest);
    case 'sort':
      return checkOptions(name, rest, (a) =>
        clusterHas(a, 'o', 'ktST') || abbreviates(a.split('=')[0], ['--output', '--compress-program']));
    case 'uniq':
      return checkUniq(rest);
    case 'rg':
      return checkOptions(name, rest, (a) => ['--pre', '--hostname-bin'].includes(a.split('=')[0]));
    case 'ss':
      return checkOptions(name, rest, (a) =>
        clusterHas(a, 'KD', 'fAF') || abbreviates(a.split('=')[0], ['--kill', '--diag'], [], 3));
    case 'file':
      return checkOptions(name, rest, (a) => clusterHas(a, 'C', 'mPFef') || abbreviates(a, ['--compile']));
    case 'lsof':
      return checkOptions(name, rest, (a) => a.startsWith('-D'));
    case 'date':
      return checkDate(rest);
    case 'hostname':
      return rest.every((w) => /^-[aAdfiIsy]+$|^--(all-fqdns|all-ip-addresses|domain|fqdn|ip-address|long|short|alias|yp|nis)$/.test(w.value))
        ? OK
        : deny('hostname は表示系のオプションだけ使えます');
    case 'git':
      return checkGit(rest);
    case 'curl':
      return checkCurl(rest);
    case 'caddy':
      return checkCaddy(rest);
    case 'journalctl':
      return checkOptions(name, rest, (a) => {
        const option = a.split('=')[0];
        return abbreviates(
          option,
          ['--vacuum-size', '--vacuum-time', '--vacuum-files', '--rotate', '--flush', '--sync', '--relinquish-var',
            '--smart-relinquish-var', '--update-catalog', '--setup-keys', '--cursor-file'],
          ['--cursor'],
        );
      });
    default:
      return OK;
  }
}

/** 危険なオプションを持つコマンドの共通判定 */
function checkOptions(name: string, rest: ShellWord[], isDangerous: (arg: string) => boolean): ArgumentCheck {
  for (const word of rest) {
    if (couldBecomeOption(word)) return deny(`${name}: 展開で内容が変わる引数は使えません`);
    if (isDangerous(word.value)) return deny(`${name}: 書き込み・実行につながるオプションは使えません: ${word.value}`);
  }
  return OK;
}

const FIND_DENIED = new Set(['-delete', '-fprint', '-fprint0', '-fprintf', '-fls', '-ok', '-okdir']);
const FIND_WITH_VALUE = new Set([
  '-name', '-iname', '-path', '-ipath', '-regex', '-iregex', '-type', '-size', '-mtime', '-mmin', '-newer',
  '-maxdepth', '-mindepth', '-user', '-group', '-perm', '-printf', '-wholename', '-lname', '-ilname', '-atime',
  '-ctime', '-amin', '-cmin', '-used', '-xtype', '-uid', '-gid', '-links', '-inum', '-samefile', '-fstype',
  '-regextype',
]);

function checkFind(rest: ShellWord[]): ArgumentCheck {
  const nested: ShellWord[][] = [];
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (couldBecomeOption(word)) return deny('find: 展開で内容が変わる引数は使えません');
    if (FIND_DENIED.has(word.value)) return deny(`find: ${word.value} は使えません`);
    if (word.value === '-exec' || word.value === '-execdir') {
      let end = i + 1;
      while (end < rest.length && rest[end].value !== ';' && rest[end].value !== '+') end += 1;
      const inner = rest.slice(i + 1, end);
      if (end >= rest.length || inner.length === 0) return deny('find: -exec の終端がありません');
      // `+` は多数のファイルを引数に並べるため、2 つ目の引数が出力先になるコマンドは使わせない
      if (rest[end].value === '+' && /(^|\/)uniq$/.test(inner[0].value)) return deny('find: uniq は -exec ... + で使えません');
      nested.push(inner);
      i = end;
      continue;
    }
    if (FIND_WITH_VALUE.has(word.value)) i += 1;
  }
  return { ok: true, nested };
}

function checkUniq(rest: ShellWord[]): ArgumentCheck {
  let positionals = 0;
  let optionsEnded = false;
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    const value = word.value;
    if (!optionsEnded && value === '--') {
      optionsEnded = true;
      continue;
    }
    if (!optionsEnded && value.length > 1 && value.startsWith('-')) {
      if (word.expands || word.brace || word.glob) return deny('uniq: 展開で内容が変わる引数は使えません');
      if (/^-[cdDiuz]*[fsw]$|^--(skip-fields|skip-chars|check-chars)$/.test(value)) i += 1;
      continue;
    }
    if (word.glob || word.brace || word.expands) return deny('uniq: 展開で内容が変わる引数は使えません');
    positionals += 1;
  }
  return positionals > 1 ? deny('uniq: 出力先ファイルは指定できません') : OK;
}

function checkDate(rest: ShellWord[]): ArgumentCheck {
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    const value = word.value;
    if (couldBecomeOption(word)) return deny('date: 展開で内容が変わる引数は使えません');
    if (clusterHas(value, 's', 'dfrI') || abbreviates(value.split('=')[0], ['--set'], [], 3)) return deny('date: 時刻の変更は使えません');
    if (/^-[uR]*[dfr]$|^--(date|file|reference)$/.test(value)) {
      i += 1;
      continue;
    }
    if (!value.startsWith('-') && !value.startsWith('+')) return deny('date: 時刻の変更は使えません');
  }
  return OK;
}

/** サブコマンドの前に置いてよい git のフラグ（作業場所や設定を変えないもの） */
export const SAFE_GIT_GLOBAL_FLAGS: readonly string[] = [
  '--no-pager', '-P', '--no-optional-locks', '--literal-pathspecs', '--no-replace-objects',
];

/** `git branch` の一覧表示に使うオプション */
const BRANCH_LIST_FLAG = /^-[arvli]+$|^--(all|remotes|verbose|list|show-current|no-color|ignore-case|no-column|color|column|abbrev|no-abbrev)(=.*)?$/;
/** 次の語を値として取る `git branch` の絞り込みオプション */
const BRANCH_FILTER_FLAG = /^--(contains|no-contains|merged|no-merged|points-at|sort|format)(=.*)?$/;

function checkGit(rest: ShellWord[]): ArgumentCheck {
  let i = 0;
  while (i < rest.length && SAFE_GIT_GLOBAL_FLAGS.includes(rest[i].value)) i += 1;
  const sub = rest[i]?.value;
  const subArgs = rest.slice(i + 1);
  for (const word of subArgs) {
    if (couldBecomeOption(word)) return deny('git: 展開で内容が変わる引数は使えません');
    const option = word.value.split('=')[0];
    if (abbreviates(option, ['--output'], [], 4) || abbreviates(option, ['--ext-diff'], [], 5)) {
      return deny(`git: ${option} は使えません`);
    }
    if (sub === 'grep' && (clusterHas(word.value, 'O', 'efABCm') || abbreviates(option, ['--open-files-in-pager']))) {
      return deny(`git: ${option} は使えません`);
    }
  }
  if (sub !== 'branch') return OK;

  const listing = subArgs.some((w) => w.value === '--list' || /^-[arvi]*l[arvli]*$/.test(w.value));
  for (let k = 0; k < subArgs.length; k++) {
    const value = subArgs[k].value;
    const filter = BRANCH_FILTER_FLAG.exec(value);
    if (filter) {
      if (filter[2] === undefined && subArgs[k + 1] && !subArgs[k + 1].value.startsWith('-')) k += 1;
      continue;
    }
    if (value.startsWith('-')) {
      if (!BRANCH_LIST_FLAG.test(value)) return deny(`git branch: ${value} は使えません`);
      continue;
    }
    if (!listing) return deny('git branch: ブランチの作成はできません');
  }
  return OK;
}

/** 値を取る curl の短いオプション */
const CURL_SHORT_WITH_VALUE = 'AbcCdDeEFHKmoPQrtTuUwxXyYz';
/** 使えない curl の長いオプション（ファイル保存・送信・設定読み込み） */
const CURL_DENIED_LONG = [
  '--remote-name', '--remote-name-all', '--remote-header-name', '--output-dir', '--upload-file', '--config',
  '--libcurl', '--etag-save', '--hsts', '--alt-svc',
];
/** 出力先が標準出力・/dev/null なら使える長いオプション */
const CURL_SINK_LONG = ['--output', '--dump-header', '--cookie-jar', '--trace', '--trace-ascii', '--stderr'];

function checkCurl(rest: ShellWord[]): ArgumentCheck {
  // `-w` の `%output{...}` はファイルを書くため、どの位置にあっても拒否する
  if (rest.some((w) => w.value.includes('%output'))) return deny('curl: %output は使えません');
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    const value = word.value;
    if (couldBecomeOption(word)) return deny('curl: 展開で内容が変わる引数は使えません');
    if (!value.startsWith('-') || value === '-') continue;

    /** オプションの値の可否。`attached` が無ければ次の語を値として読み飛ばす */
    const takeValue = (option: string, attached: string | undefined): string | null => {
      const operand = attached ?? rest[++i]?.value ?? '';
      if (['o', 'D', 'c'].includes(option) || CURL_SINK_LONG.includes(option)) {
        return operand === '-' || operand === '/dev/null' ? null : `curl: ファイルへの保存はできません: ${option}`;
      }
      if (option === 'F' || option === '--form') {
        return /=[@<]/.test(operand) ? 'curl: ファイルの送信はできません' : null;
      }
      if (option === 'd' || option === '--data' || option === '--data-binary' || option === '--data-ascii' || option === '--json') {
        return operand.startsWith('@') ? 'curl: ファイルの送信はできません' : null;
      }
      if (option === '--data-urlencode') {
        return /^[^=]*@/.test(operand) ? 'curl: ファイルの送信はできません' : null;
      }
      return null;
    };

    if (value.startsWith('--')) {
      const eq = value.indexOf('=');
      const option = eq === -1 ? value : value.slice(0, eq);
      const attached = eq === -1 ? undefined : value.slice(eq + 1);
      const known = [...CURL_SINK_LONG, '--form', '--data', '--data-binary', '--data-ascii', '--data-urlencode', '--json'];
      if (known.includes(option)) {
        const reason = takeValue(option, attached);
        if (reason) return deny(reason);
        continue;
      }
      if (CURL_DENIED_LONG.includes(option) || abbreviates(option, [...CURL_DENIED_LONG, ...CURL_SINK_LONG], ['--cookie', '--remote-time'])) {
        return deny(`curl: ${option} は使えません`);
      }
      continue;
    }

    for (let k = 1; k < value.length; k++) {
      const c = value[k];
      if ('OJTK'.includes(c)) return deny(`curl: -${c} は使えません`);
      if (CURL_SHORT_WITH_VALUE.includes(c)) {
        const reason = takeValue(c, k + 1 < value.length ? value.slice(k + 1) : undefined);
        if (reason) return deny(reason);
        break;
      }
    }
  }
  return OK;
}

/** 確認だけを行う caddy のサブコマンド */
const CADDY_READ_SUBCOMMANDS = new Set([
  'version', 'list-modules', 'validate', 'adapt', 'environ', 'help', 'fmt', 'build-info', '--help', '-h', '-v', '--version',
]);

function checkCaddy(rest: ShellWord[]): ArgumentCheck {
  if (rest.length === 0) return OK;
  if (rest.some(couldBecomeOption)) return deny('caddy: 展開で内容が変わる引数は使えません');
  const sub = rest[0].value;
  if (!CADDY_READ_SUBCOMMANDS.has(sub)) return deny(`caddy: ${sub} は使えません`);
  if (sub === 'fmt' && rest.some((w) => w.value.startsWith('--overwrite') || /^-[a-z]*w/.test(w.value))) {
    return deny('caddy: fmt の上書きは使えません');
  }
  return OK;
}

/**
 * 共用調査（他人がプロジェクトを借りて実行する Bash）で、コマンドがプロジェクトの外や
 * 貸さないパスを指していないかを確認する。
 *
 * @param command コマンド文字列
 * @param isDeniedRelativePath プロジェクト内の相対パスが貸さない一覧に当たるか
 */
export function isShellCommandWithinProject(
  command: string,
  isDeniedRelativePath: (path: string) => boolean,
): boolean {
  const parsed = parseShellCommand(command);
  if (!parsed.ok) return false;

  const isUnsafePath = (path: string): boolean =>
    path.startsWith('/') || path.startsWith('~') || path.includes('..') || /^[A-Za-z]:[\\/]/.test(path)
    || isDeniedRelativePath(path);

  const isSafeWord = (word: ShellWord): boolean => {
    if (word.expands || word.brace) return false;
    // `.*` 形式の glob は親ディレクトリに一致し得る
    if (word.glob && /(^|\/)\./.test(word.value)) return false;
    const candidates = [word.value];
    const eq = word.value.indexOf('=');
    if (eq !== -1) candidates.push(word.value.slice(eq + 1));
    // `-f/etc/x` のように短いオプションに値が続く形
    if (/^-[A-Za-z]./.test(word.value)) candidates.push(word.value.slice(2));
    return !candidates.some(isUnsafePath);
  };

  return parsed.commands.every((c) =>
    c.words.every(isSafeWord)
    && c.redirects.every((r) => (r.target.value === '/dev/null' && !r.target.expands) || isSafeWord(r.target)));
}
