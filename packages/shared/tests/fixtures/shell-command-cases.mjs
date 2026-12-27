// Bash コマンド判定の共通の入力表。shared・linux・macos の 3 か所で同じ表を使う。
// ここに書くコマンドは判定関数に文字列として渡すだけで、実行しない。

/** プランモードの判定で使う許可ルール（既定の一覧に相当する最小集合） */
export const ALLOWED = [
  'Bash(git log)', 'Bash(git log *)', 'Bash(git status)', 'Bash(git status *)', 'Bash(git diff)', 'Bash(git diff *)',
  'Bash(git show *)', 'Bash(git branch)', 'Bash(git branch *)', 'Bash(git grep *)', 'Bash(curl *)', 'Bash(caddy *)',
  'Bash(journalctl *)', 'Bash(pnpm test)', 'Bash(pnpm test *)',
];

export const READONLY = [
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'find', 'file', 'stat', 'sort', 'uniq', 'cut', 'tr', 'diff', 'jq',
  'pwd', 'cd', 'date', 'hostname', 'printenv', 'du', 'df', 'ps', 'lsof', 'ss',
];

export const WRITE = ['rm', 'mv', 'cp', 'touch', 'tee', 'git add', 'git commit', 'git push', 'pm2 restart'];

/** 拒否されるべき入力（構文） */
export const DENY_SYNTAX = [
  // 区切り
  'ls; touch x', 'ls && touch x', 'ls || touch x', 'ls | tee x', 'ls\ntouch x', 'ls & touch x', 'ls &touch x',
  'ls |& tee x', 'ls &| touch x', 'ls &! touch x', 'ls ;; pwd', '&& ls', 'ls |',
  // コメント・引用符・エスケープ
  "ls #'\ntouch x #'", "ls \\'; touch x \\'", "ls $'\\''; touch x", 'ls \\\\"; touch x', 'ls "a', "ls 'a",
  'ls # a; touch x', 'ls $"a"', "ls $'\\x41'", 'ls \\\n-la', 'ls "$\\\n(touch x)"', 'ls \r\n', 'ls "a\\"',
  // 展開
  'ls $(touch x)', 'ls `touch x`', 'cat <(touch x)', 'ls >(touch x)', 'ls =(touch x)', 'ls "${x:=a}"', 'ls ${x@P}',
  'ls $[1]', 'ls $x[1]', '$HOME/bin/x', '{ls,touch} x', 'l? x',
  // 括弧・関数定義・グループ
  '(touch x)', '{ touch x; }', 'ls () (touch x); ls', 'ls() { touch x; }; ls', 'x=(a b)',
  // リダイレクト
  'ls > f', 'ls >> f', 'ls >| f', 'ls &> f', 'ls &>> f', 'ls >&f', 'ls 1>f', 'ls 2>f', 'ls <> f', 'ls >',
  'ls > /dev/nullx', 'ls <> /dev/null', 'cat <<EOF\n\'\nEOF', "cat <<'EOF'\na\nEOF",
  // 環境変数の指定
  'A=1 ls', 'LD_PRELOAD=x ls', 'PATH=. ls', 'GIT_EXTERNAL_DIFF=x git diff', 'GIT_PAGER=x git log', 'export A=1', 'A=1',
  // 別のコマンドを呼ぶもの
  'env touch x', 'xargs touch', 'sudo ls', 'eval ls', 'command touch x', 'time touch x', '! touch x',
];

/** 拒否されるべき入力（引数） */
export const DENY_ARGUMENTS = [
  'find . -delete', 'find . -fprint f', 'find . -fprintf f %p', 'find . -fls f', 'find . -ok touch {} ;',
  'find . -exec touch {} \\;', 'find . -exec sort -o f {} \\;', 'find . -exec uniq {} +', 'find . -exec ls {}',
  'find . {-delete,}', 'find . -exec{,} touch {} \\;', 'find . $x',
  'sort -o f f', 'sort -rof f', 'sort --output=f f', 'sort --out=f f', 'sort --compress-program=x f', 'sort {-o,f} f',
  'uniq a b', 'uniq -c a b', 'uniq -- a b', 'uniq *.log',
  'rg --pre x a', 'rg --pre=x a', 'rg --hostname-bin=x a',
  'ss -K', 'ss -tK', 'ss --kill', 'ss -D f', 'file -C -m x', 'lsof -Db x',
  'date -s 2000-01-01', 'date --set=2000-01-01', 'date 010100002000', 'hostname newname', 'hostname -F f',
  'git diff --output=f', 'git diff --outp=f', 'git log --ext-diff', 'git grep -Ox a', 'git grep --open-files-in-pager=x a',
  'git branch newname', 'git branch -D x', 'git branch -m a b', 'git branch -f a b', 'git branch --set-upstream-to=a',
  'git -C /x log', 'git --git-di\\r=/x log', 'git --config-env=a=B log', 'git -p log',
  'curl -o f http://x', 'curl -sSof http://x', 'curl -O http://x', 'curl --output=f http://x', 'curl --outp f http://x',
  'curl -T f http://x', 'curl --upload-file f http://x', 'curl -D f http://x', 'curl -c f http://x', 'curl -K f',
  'curl --config f', 'curl -F a=@f http://x', 'curl -d @f http://x', 'curl --data-binary=@f http://x',
  "curl -w '%output{f}' http://x", 'curl $x', 'curl --remote-name-all http://x', 'curl -J -O http://x',
  'caddy stop', 'caddy run', 'caddy reload', 'caddy fmt --overwrite f', 'caddy trust',
  'journalctl --vacuum-size=1M', 'journalctl --vacuum-t=1s', 'journalctl --rotate', 'journalctl --flush',
  'journalctl --cursor-file=f',
];

/** 許可され続けるべき入力 */
export const ALLOW = [
  'ls', 'ls -la doc 2>&1', 'ls;', 'ls && pwd', 'ls || pwd', 'ls | head -5', 'ls |& head', 'ls & pwd', 'ls\npwd\n',
  'ls 2>/dev/null', 'ls &>/dev/null', 'ls >/dev/null 2>&1', 'ls > /dev/null', 'ls 2>&-', 'cat < f', 'grep a <<< b',
  '# 一覧\nls', 'ls # current directory', 'ls a#b',
  "grep 'a & b' f", 'grep "a\\|b" f', "grep -E 'a(b|c)' f", "grep 'x;y' f", "grep $'\\t' f", 'grep "a$" f',
  "grep -n '>' f", 'grep \\$HOME f',
  'ls {a,b}', 'ls $HOME/x', 'ls "${HOME}/x"', 'ls ~/x', 'ls src/*', 'LANG=C sort f', 'LC_ALL=C.UTF-8 ls', 'TZ=Asia/Tokyo date',
  'GIT_PAGER=cat git log', 'PAGER= git log',
  "find . -name '*.ts'", 'find . \\( -name a -o -name b \\)', 'find . -exec grep -l x {} \\;', 'find . -exec cat {} +',
  'find $HOME -maxdepth 1 -newer f', 'find src/* -type f',
  'sort f', 'sort -k 2 -t o f', 'sort -to f', 'uniq -c f', 'uniq -f 1 f', 'sort f | uniq -c | sort -rn | head',
  'rg -n --pre-glob x a', 'ss -ltnp', 'file -b f', 'date', 'date +%Y-%m-%d', 'date -d yesterday +%F', 'date -u -r f', 'hostname -I',
  'git log --oneline -20', 'git --no-pager log', 'git diff --stat HEAD~1 -- a', 'git show HEAD:a', 'git branch', 'git branch -avv',
  'git branch --contains abc', 'git branch --list "feat/*"', 'git branch -r --sort=-committerdate', 'git grep -n x',
  'curl "http://localhost/x?a=1&b=2"', "curl -sS -o /dev/null -w '%{http_code}' http://x", 'curl -s http://x | jq .a',
  "curl -X POST -H 'Content-Type: application/json' -d '{\"a\":\"b@c\"}' http://x", 'curl -D - http://x', 'curl -I -L http://x',
  'curl --cookie a=b http://x', 'curl -H "Authorization: Bearer $TOKEN" http://x', 'curl "http://$HOST/x"',
  'caddy version', 'caddy validate --config f', 'caddy adapt --config f', 'caddy list-modules',
  'journalctl -u x -n 50 --no-pager', 'journalctl --since today', 'journalctl --cursor=abc',
  'pnpm test', 'cd /a && git status',
];
