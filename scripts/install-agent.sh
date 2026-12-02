#!/bin/bash

# =============================================================================
# DevRelay Agent ワンライナーインストーラー（Linux / macOS 対応）
# =============================================================================
#
# 使い方:
#   curl -fsSL https://raw.githubusercontent.com/murata1215/devrelay/main/scripts/install-agent.sh | bash -s -- --token YOUR_TOKEN
#
# プロキシ環境:
#   curl -fsSL ... | bash -s -- --token YOUR_TOKEN --proxy http://proxy:8080
#
# 会社 private リポジトリから clone する場合（詳細: doc/company-repo-sync.md）:
#   DEVRELAY_REPO_TOKEN=<PAT> curl -fsSL ... | bash -s -- --token YOUR_TOKEN --repo https://github.com/ORG/REPO.git
#   PAT だけ差し替える場合: curl -fsSL ... | bash -s -- --repo-auth-only --repo https://github.com/ORG/REPO.git
#   社内サーバーが PAT を配布している場合は $DEVRELAY_REPO_TOKEN/対話入力ともに省略可（サーバーの
#   .env に DEVRELAY_AGENT_REPO_TOKEN が設定済みなら、マシントークン認証つきで自動取得される）
#
# 前提条件:
#   - git
#   - AI CLI（claude / gemini / codex / aider / devin のいずれか。任意・後からでも可）
#   - curl, tar（ワンライナー実行時点で存在）
#   ※ Node.js 20+ と pnpm は未インストールなら自動でダウンロード・インストール
#   ※ AI CLI が 1 つも無くても Agent はインストール・起動できる（起動時の自動検出が拾う）
#
# 処理内容:
#   1. 依存ツールの確認（Node.js 20+, git, pnpm。AI CLI は任意）
#   2. リポジトリを ~/.devrelay/agent/ に clone（既存なら git pull）
#   3. shared + agent をビルド
#   4. config.yaml を自動生成（machineName = hostname/username）
#   5. devrelay-claude シンボリックリンク作成（claude があれば）
#   6. サービス登録・起動（Linux: systemd/nohup, macOS: launchd/nohup）
# =============================================================================

set -e

# --- 色定義 ---
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

# --- OS 検出 ---
OS_TYPE=$(uname -s)  # Linux or Darwin

# --- OS 別の変数設定 ---
if [ "$OS_TYPE" = "Darwin" ]; then
  AGENT_PKG="@devrelay/agent-macos"
  AGENT_SUBDIR="agents/macos"
else
  AGENT_PKG="@devrelay/agent"
  AGENT_SUBDIR="agents/linux"
fi

# --- 定数 ---
# 会社 private リポジトリ clone 対応サイクル: clone 先は既定で public murata1215/devrelay のまま、
# --repo / $DEVRELAY_REPO_URL で上書きできる（後方互換: どちらも未指定なら従来と同じ URL）。
REPO_URL_DEFAULT="https://github.com/murata1215/devrelay.git"
AGENT_DIR="$HOME/.devrelay/agent"
CONFIG_DIR="$HOME/.devrelay"
CONFIG_FILE="$CONFIG_DIR/config.yaml"
SERVICE_NAME="devrelay-agent"

# 非対話 git を強制する（private リポジトリの PAT 失効時に認証プロンプトでハングする事故を防ぐ。
# agents/linux/src/services/capabilities/git-cli.ts の既存パターンと同趣旨。全 git 呼び出しより前に設定）
export GIT_TERMINAL_PROMPT=0

# --- macOS 互換の sed インプレース編集関数 ---
# GNU sed (Linux) は `sed -i "..."` だが、BSD sed (macOS) は `sed -i '' "..."` が必要
sed_inplace() {
  if [ "$OS_TYPE" = "Darwin" ]; then
    sed -i '' "$@"
  else
    sed -i "$@"
  fi
}

# =============================================================================
# 会社 private リポジトリ clone 対応サイクル: repo URL / PAT 関連のヘルパー関数
# =============================================================================

# stderr 文字列が認証失敗らしいかを判定する（PAT 期限切れ・権限不足・repo 名違いの典型メッセージ）
is_repo_auth_failure() {
  echo "$1" | grep -qiE "authentication failed|could not read username|could not read password|terminal prompts disabled|repository not found|access denied|403|bad credentials"
}

# --repo が明示指定され、PAT が未指定で tty が使える場合のみ対話入力する（画面にも履歴にも残さない）
prompt_repo_token() {
  if [ -n "$REPO_TOKEN" ]; then
    return
  fi
  if [ -r /dev/tty ]; then
    echo -n -e "🔑 リポジトリ用 PAT を入力してください（不要な場合は Enter）: "
    read -rs REPO_TOKEN < /dev/tty 2>/dev/null || REPO_TOKEN=""
    echo ""
  fi
}

# 既存 clone の origin が $REPO_URL と異なる場合だけ張り替える
# （.git の有無だけで「流用」判定していた既存ロジックでは、--repo を渡しても古い origin から
#   pull し続けてしまう穴があったため、ここで必ず揃える）
reconcile_remote() {
  local current_url
  current_url=$(git -C "$AGENT_DIR" remote get-url origin 2>/dev/null || echo "")
  if [ -n "$current_url" ] && [ "$current_url" != "$REPO_URL" ]; then
    echo -e "  ${YELLOW}⚠️ origin を更新: $current_url → $REPO_URL${NC}"
    git -C "$AGENT_DIR" remote set-url origin "$REPO_URL"
  fi
}

# repo ローカル・URL スコープの http.<repoUrl>.extraHeader を .git/config に書き込む（冪等）。
# credential.helper を一度も経由しないため GCM/keyring の対話プロンプトが起動する余地がなく、
# 開発者本人の github.com 資格情報にも一切干渉しない。
# $1 = repo URL, $2 = header 値（"Authorization: Basic <b64>" 形式。空文字なら既存セクションを
#      除去するだけで追記しない）
#
# 読取PATのサーバー配布サイクル: 従来の `write_repo_auth(repo_url, pat)`（PAT を受け取り自前で
# base64 化する版）は下に残し、本関数はヘッダ値を既に受け取っている前提に切り出した
# （サーバーから取得した `authHeader` はこの形式で返るため、ここでは base64 化不要）。
write_repo_auth_header() {
  local repo_url="$1"
  local header_value="$2"
  local git_config="$AGENT_DIR/.git/config"
  [ -f "$git_config" ] || return 0

  # 既存の [http "<repo_url>"] セクション（前回の PAT 設定）を除去してから書き直す（冪等）。
  # 行の完全一致で判定するため、repo_url に正規表現の特殊文字が含まれても安全。
  local section_line="[http \"$repo_url\"]"
  awk -v want="$section_line" '
    BEGIN { skip = 0 }
    {
      if ($0 == want) { skip = 1; next }
      if (skip == 1 && $0 ~ /^\[/) { skip = 0 }
      if (skip == 1) { next }
      print
    }
  ' "$git_config" > "${git_config}.tmp" && mv "${git_config}.tmp" "$git_config"

  if [ -n "$header_value" ]; then
    {
      printf '[http "%s"]\n' "$repo_url"
      printf '\textraHeader = %s\n' "$header_value"
    } >> "$git_config"
  fi

  chmod 600 "$git_config" 2>/dev/null || true
}

# PAT は argv ではなくファイル追記で渡す（argv は /proc/<pid>/cmdline が world-readable なため、
# PAT は絶対に `git config <value>` のコマンドライン引数として渡さない）。
# $1 = repo URL, $2 = PAT（空文字なら既存セクションを除去するだけで追記しない）
write_repo_auth() {
  local repo_url="$1"
  local pat="$2"
  local header_value=""
  if [ -n "$pat" ]; then
    header_value="Authorization: Basic $(printf 'x-access-token:%s' "$pat" | base64 | tr -d '\n')"
  fi
  write_repo_auth_header "$repo_url" "$header_value"
}

# =============================================================================
# 読取PATのサーバー配布サイクル: サーバーから読取PATを取得する（インストール時のみ、HTTP）
# =============================================================================
#
# $1 = API ベース URL（https:// のみ許可。http/SSH 等は何もせず無言で return）
# $2 = DevRelay マシントークン（Bearer 認証に使う。空なら無言で return）
#
# 成否にかかわらずグローバル変数 SERVER_REPO_URL / SERVER_REPO_HEADER にセットする
# （失敗・未設定・非 https のいずれも空文字のまま＝呼び出し側は空文字を「サーバー配布なし」
# として手入力フローにフォールバックする）。レスポンス本文は一切 echo/ログ出力しない
# （authHeader が画面・履歴に出る経路を作らないため）。
#
# インストーラのサーバー配布PAT取得が IIS 経由で 415 になる不具合の修正サイクル:
# IIS(ARR) 等のリバースプロキシは Content-Type 無しの POST にもボディ framing ヘッダを
# 付けて転送することがあり、Fastify 側が 415 を返していた（実測確認済み）。
# `-H 'Content-Type: application/json' -d '{}'` を付けて本文ありの JSON POST として送る。
# また失敗時は「無言」をやめ、**ステータスコードだけ** を 1 行表示する（応答本文は
# パース用途以外で一切 echo しない。PAT を含みうるため）。
SERVER_REPO_URL=""
SERVER_REPO_HEADER=""
fetch_server_repo_auth() {
  SERVER_REPO_URL=""
  SERVER_REPO_HEADER=""

  # HTTPS 以外（http/SSH 等）では送らない
  case "$1" in
    https://*) ;;
    *) return 0 ;;
  esac
  [ -z "$2" ] && return 0

  local raw code response
  raw=$(curl -s -w '\n%{http_code}' --connect-timeout 10 --max-time 20 -X POST "$1/api/agent/repo-auth" \
    -H "Authorization: Bearer $2" \
    -H 'Content-Type: application/json' \
    -d '{}' 2>/dev/null) || true
  code=$(printf '%s' "$raw" | tail -n1)
  response=$(printf '%s' "$raw" | sed '$d')

  if [ "$code" != "200" ]; then
    if [ -z "$code" ] || [ "$code" = "000" ]; then
      echo "  ⚠ サーバーからの読取PAT取得に失敗しました（HTTP 応答なし: 接続失敗またはタイムアウト）。手入力にフォールバックします"
    else
      echo "  ⚠ サーバーからの読取PAT取得に失敗しました（HTTP $code）。手入力にフォールバックします"
    fi
    return 0
  fi

  SERVER_REPO_URL=$(echo "$response" | grep -o '"repoUrl":"[^"]*"' | cut -d'"' -f4)
  SERVER_REPO_HEADER=$(echo "$response" | grep -o '"authHeader":"[^"]*"' | cut -d'"' -f4)
  if [ -n "$SERVER_REPO_URL" ] && [ -z "$SERVER_REPO_HEADER" ]; then
    echo "  ⚠ サーバー側に読取PATが設定されていません（DEVRELAY_AGENT_REPO_TOKEN 未設定または無効）。手入力にフォールバックします"
  fi
  return 0
}

# --- 引数パース ---
TOKEN=""
SERVER_URL="wss://devrelay.io/ws/agent"
SERVER_URL_EXPLICIT=false
PROXY_URL=""
FORCE=false
# 会社 private リポジトリ clone 対応サイクル: repo/PAT 関連のデフォルトは env から読む
# （DEVRELAY_TOKEN 等が無い sh 版では --flag が正、PAT は画面履歴に残さないため env or 対話入力のみ）
REPO_URL="${DEVRELAY_REPO_URL:-$REPO_URL_DEFAULT}"
REPO_URL_EXPLICIT=false
[ -n "$DEVRELAY_REPO_URL" ] && REPO_URL_EXPLICIT=true
REPO_TOKEN="${DEVRELAY_REPO_TOKEN:-}"
REPO_AUTH_ONLY=false
[ "$DEVRELAY_REPO_AUTH_ONLY" = "1" ] && REPO_AUTH_ONLY=true

while [[ $# -gt 0 ]]; do
  case $1 in
    --token)
      TOKEN="$2"
      shift 2
      ;;
    --server)
      SERVER_URL="$2"
      SERVER_URL_EXPLICIT=true
      shift 2
      ;;
    --proxy)
      PROXY_URL="$2"
      shift 2
      ;;
    --repo)
      REPO_URL="$2"
      REPO_URL_EXPLICIT=true
      shift 2
      ;;
    --repo-auth-only)
      REPO_AUTH_ONLY=true
      shift 1
      ;;
    --force)
      FORCE=true
      shift 1
      ;;
    --help|-h)
      echo "Usage: $0 --token YOUR_TOKEN [--server SERVER_URL] [--proxy PROXY_URL] [--repo REPO_URL] [--repo-auth-only] [--force]"
      echo ""
      echo "Options:"
      echo "  --token           (必須。--repo-auth-only 指定時は不要) WebUI で生成したエージェントトークン"
      echo "  --server          サーバーURL (指定時はトークン埋め込みURLより優先。未指定時はトークンから抽出、旧形式トークンは wss://devrelay.io/ws/agent)"
      echo "  --proxy           プロキシURL (例: http://proxy:8080, socks5://proxy:1080)"
      echo "  --repo            会社 private リポジトリ等への clone 先 URL (省略時は $REPO_URL_DEFAULT)"
      echo "                    PAT は \$DEVRELAY_REPO_TOKEN または対話入力で渡す（画面・ログには出ません）"
      echo "  --repo-auth-only  Node/pnpm/ビルド/サービス登録を行わず、既存インストールの PAT だけ差し替える"
      echo "                    （サーバーが PAT を配布していれば --token か既存 config.yaml から自動取得）"
      echo "  --force           トークン検証をスキップ（意図的なトークン再利用時に使用）"
      exit 0
      ;;
    *)
      echo -e "${RED}不明な引数: $1${NC}"
      exit 1
      ;;
  esac
done

# =============================================================================
# 会社 private リポジトリ clone 対応サイクル: --repo-auth-only は既存インストールの
# PAT だけを差し替えるための軽量経路（Node/pnpm チェック・ビルド・サービス登録・トークン検証は行わない）
# =============================================================================
if [ "$REPO_AUTH_ONLY" = true ]; then
  if [ ! -d "$AGENT_DIR/.git" ]; then
    echo -e "${RED}エラー: $AGENT_DIR が見つかりません。先に通常インストールを実行してください${NC}"
    exit 1
  fi

  # 読取PATのサーバー配布サイクル: 手入力 PAT が無ければ、まずサーバーからの取得を試みる
  # （--token 未指定なら既存 config.yaml の token/serverUrl を使う。取得できなければ
  # 無言で従来の対話入力にフォールバックする＝後方互換）
  if [ -z "$REPO_TOKEN" ]; then
    REPO_AUTH_TOKEN="$TOKEN"
    REPO_AUTH_SERVER_URL="$SERVER_URL"
    if [ -z "$REPO_AUTH_TOKEN" ] && [ -f "$CONFIG_FILE" ]; then
      REPO_AUTH_TOKEN=$(grep '^token:' "$CONFIG_FILE" | sed -E 's/^token: *"?([^"]*)"?.*$/\1/')
      REPO_AUTH_CFG_SERVER_URL=$(grep '^serverUrl:' "$CONFIG_FILE" | sed -E 's/^serverUrl: *"?([^"]*)"?.*$/\1/')
      [ -n "$REPO_AUTH_CFG_SERVER_URL" ] && REPO_AUTH_SERVER_URL="$REPO_AUTH_CFG_SERVER_URL"
    fi
    if [ -n "$REPO_AUTH_TOKEN" ]; then
      REPO_AUTH_API_BASE=$(echo "$REPO_AUTH_SERVER_URL" | sed 's|^wss://|https://|; s|^ws://|http://|; s|/ws/agent$||')
      fetch_server_repo_auth "$REPO_AUTH_API_BASE" "$REPO_AUTH_TOKEN"
      [ -n "$SERVER_REPO_HEADER" ] && echo "  🔑 サーバーから読取PATを取得しました（手入力不要）"
    fi
  fi
  [ -z "$SERVER_REPO_HEADER" ] && prompt_repo_token

  echo "  既存リポジトリの remote / 認証情報を更新中..."
  reconcile_remote
  if [ -n "$SERVER_REPO_HEADER" ]; then
    write_repo_auth_header "$REPO_URL" "$SERVER_REPO_HEADER"
  else
    write_repo_auth "$REPO_URL" "$REPO_TOKEN"
  fi
  echo "  🔍 接続を確認中..."
  if git -C "$AGENT_DIR" ls-remote --exit-code origin HEAD > /dev/null 2>&1; then
    echo -e "${GREEN}✅ リポジトリ認証 OK（$REPO_URL）${NC}"
    exit 0
  else
    echo -e "${RED}❌ リポジトリへの接続に失敗しました（PAT の期限切れ・権限不足の可能性）${NC}"
    exit 1
  fi
fi

# --- トークン必須チェック ---
if [ -z "$TOKEN" ]; then
  echo -e "${RED}エラー: --token が必要です${NC}"
  echo ""
  echo "使い方:"
  echo "  curl -fsSL https://raw.githubusercontent.com/murata1215/devrelay/main/scripts/install-agent.sh | bash -s -- --token YOUR_TOKEN"
  echo ""
  echo "トークンは WebUI のエージェント作成画面で取得できます。"
  exit 1
fi

# --- 新形式トークン（drl_）からサーバーURL自動抽出 ---
# トークン形式: drl_<base64url エンコードされたサーバーURL>_<ランダム hex>
# --server が明示指定されていない場合のみ、トークンからURLを抽出する
if [ "$SERVER_URL_EXPLICIT" = false ] && [[ "$TOKEN" == drl_* ]]; then
  # drl_ プレフィックスを除去し、最後の _<hex> 部分を除去して base64url 部分を取得
  TOKEN_BODY="${TOKEN#drl_}"
  B64_PART="${TOKEN_BODY%_*}"
  if [ -n "$B64_PART" ]; then
    # Base64URL → 標準 Base64 に変換（- → +, _ → /）
    STD_B64=$(echo "$B64_PART" | tr '_-' '/+')
    # トークンは '=' パディングを除去して発行される（packages/shared/src/token.ts）。
    # macOS の base64 -D はパディング無しの末尾グループを黙って捨てるため、URL 長が
    # 3 の倍数でないと末尾 1〜2 文字が欠ける（例: .../ws/agent → .../ws/agen）。補完してからデコードする。
    case $(( ${#STD_B64} % 4 )) in
      2) STD_B64="${STD_B64}==" ;;
      3) STD_B64="${STD_B64}=" ;;
    esac
    # macOS は base64 -D、Linux は base64 -d
    if [ "$OS_TYPE" = "Darwin" ]; then
      DECODED_URL=$(echo "$STD_B64" | base64 -D 2>/dev/null || true)
    else
      DECODED_URL=$(echo "$STD_B64" | base64 -d 2>/dev/null || true)
    fi
    if [[ "$DECODED_URL" == ws://* || "$DECODED_URL" == wss://* ]]; then
      SERVER_URL="$DECODED_URL"
    fi
  fi
fi

# --- ヘッダー表示 ---
echo ""
echo -e "${BLUE}┌─────────────────────────────────────────────────┐${NC}"
if [ "$OS_TYPE" = "Darwin" ]; then
  echo -e "${BLUE}│  DevRelay Agent Installer (macOS)                │${NC}"
else
  echo -e "${BLUE}│  DevRelay Agent Installer                       │${NC}"
fi
echo -e "${BLUE}└─────────────────────────────────────────────────┘${NC}"
echo ""

# --- プロキシ設定プロンプト ---
# --proxy 引数が未指定の場合、対話的にプロキシ使用の有無を確認する
# curl | bash でも /dev/tty から読み取ることで対話入力が可能
# ※ 依存ツールチェック（Node.js/pnpm 自動インストール）より前に実行する必要がある
if [ -z "$PROXY_URL" ]; then
  echo -n -e "🔌 プロキシを使用しますか？ (y/N): "
  read USE_PROXY < /dev/tty 2>/dev/null || USE_PROXY="n"
  if [[ "$USE_PROXY" =~ ^[Yy] ]]; then
    echo -n -e "   プロキシURL (例: http://proxy:8080): "
    read PROXY_URL < /dev/tty 2>/dev/null || PROXY_URL=""
    if [ -n "$PROXY_URL" ]; then
      echo -e "  ${GREEN}✅ プロキシ: $PROXY_URL${NC}"
    fi
  fi
  echo ""
fi

# プロキシが設定されている場合、git/pnpm/npm/curl でもプロキシを使うよう環境変数をセット
if [ -n "$PROXY_URL" ]; then
  export HTTP_PROXY="$PROXY_URL"
  export HTTPS_PROXY="$PROXY_URL"
fi

# =============================================================================
# Step 1: 依存ツール確認・自動インストール
# =============================================================================
# git のみハード依存。Node.js と pnpm は未インストールなら自動でインストールする。
echo -e "[1/6] 依存ツールを確認中..."

# --- git チェック（唯一の必須前提条件）---
if ! command -v git &> /dev/null; then
  echo -e "${RED}❌ git が必要です${NC}"
  if [ "$OS_TYPE" = "Darwin" ]; then
    echo -e "   インストール: ${YELLOW}xcode-select --install${NC}  または  ${YELLOW}brew install git${NC}"
  else
    echo -e "   インストール: ${YELLOW}sudo apt install git${NC}  または  ${YELLOW}sudo yum install git${NC}"
  fi
  echo ""
  echo -e "${RED}git をインストールしてから再実行してください。${NC}"
  exit 1
else
  echo -e "  ✅ git $(git --version | cut -d' ' -f3)"
fi

# --- Node.js チェック・自動インストール ---
# 未インストール or バージョン < 20 の場合、公式バイナリを ~/.devrelay/node/ にダウンロード
NEED_NODE_INSTALL=false

if ! command -v node &> /dev/null; then
  NEED_NODE_INSTALL=true
else
  EXISTING_NODE_MAJOR=$(node -v | cut -d'v' -f2 | cut -d'.' -f1)
  if [ "$EXISTING_NODE_MAJOR" -lt 20 ]; then
    echo -e "${YELLOW}  ⚠️ Node.js $(node -v) は古いバージョンです（20+ が必要）${NC}"
    NEED_NODE_INSTALL=true
  else
    echo -e "  ✅ Node.js $(node -v)"
  fi
fi

if [ "$NEED_NODE_INSTALL" = true ]; then
  echo -e "  📦 Node.js v20 をインストール中..."

  # アーキテクチャ検出（macOS Apple Silicon は arm64 を返す）
  ARCH=$(uname -m)
  case "$ARCH" in
    x86_64)       NODE_ARCH="x64" ;;
    aarch64|arm64) NODE_ARCH="arm64" ;;
    armv7l)       NODE_ARCH="armv7l" ;;
    *)
      echo -e "${RED}❌ 未対応アーキテクチャ: $ARCH${NC}"
      echo -e "   手動で Node.js 20+ をインストールしてください: ${YELLOW}https://nodejs.org${NC}"
      exit 1
      ;;
  esac

  # OS 別の Node.js ダウンロード URL
  if [ "$OS_TYPE" = "Darwin" ]; then
    NODE_OS="darwin"
  else
    NODE_OS="linux"
  fi

  # ~/.devrelay/ ディレクトリを事前に作成（CONFIG_DIR は後の Step でも使用）
  mkdir -p "$CONFIG_DIR"

  # Node.js 20 LTS バイナリをダウンロード・展開
  NODE_DL_VERSION="v20.20.0"
  NODE_DIR="$CONFIG_DIR/node"
  NODE_URL="https://nodejs.org/dist/${NODE_DL_VERSION}/node-${NODE_DL_VERSION}-${NODE_OS}-${NODE_ARCH}.tar.xz"

  mkdir -p "$NODE_DIR"
  echo -e "     ダウンロード: ${NODE_URL}"
  curl -fsSL "$NODE_URL" | tar -xJ -C "$NODE_DIR" --strip-components=1

  if [ -x "$NODE_DIR/bin/node" ]; then
    # PATH の先頭に追加（この後の pnpm install / ビルドでも使われる）
    export PATH="$NODE_DIR/bin:$PATH"
    echo -e "  ${GREEN}✅ Node.js $(node -v) をインストールしました ($NODE_DIR)${NC}"
  else
    echo -e "${RED}❌ Node.js のインストールに失敗しました${NC}"
    echo -e "   手動でインストールしてください: ${YELLOW}https://nodejs.org${NC}"
    exit 1
  fi
fi

# プロキシ指定時、npm にも proxy 設定を投入（HTTP_PROXY/HTTPS_PROXY 環境変数だけでは
# `npm install -g pnpm` が通らない環境向け）。Node.js セットアップ完了後、pnpm 自動
# インストール前のここで実行する。
if [ -n "$PROXY_URL" ] && command -v npm &> /dev/null; then
  echo -e "  🔧 npm に proxy 設定を投入..."
  npm config set proxy "$PROXY_URL" 2>/dev/null || echo -e "  ${YELLOW}⚠️  npm proxy 設定に失敗（続行）${NC}"
  npm config set https-proxy "$PROXY_URL" 2>/dev/null || true
fi

# --- pnpm チェック・自動インストール ---
# npm は Node.js に同梱されているため、追加依存なし
# グローバルインストールは権限不足の場合 sudo でフォールバック
if ! command -v pnpm &> /dev/null; then
  echo -e "  📦 pnpm をインストール中..."
  if npm install -g pnpm 2>/dev/null; then
    echo -e "  ${GREEN}✅ pnpm $(pnpm -v) をインストールしました${NC}"
  elif sudo npm install -g pnpm 2>/dev/null; then
    echo -e "  ${GREEN}✅ pnpm $(pnpm -v) をインストールしました (sudo)${NC}"
  else
    echo -e "${RED}❌ pnpm のインストールに失敗しました${NC}"
    echo -e "   手動でインストールしてください: ${YELLOW}sudo npm install -g pnpm${NC}"
    exit 1
  fi
else
  echo -e "  ✅ pnpm $(pnpm -v)"
fi

# プロキシ指定時、pnpm にも proxy 設定を投入（環境変数だけでは `pnpm install` が拾わない
# 環境への対策。pnpm 検出/インストール完了直後に実行する）。
if [ -n "$PROXY_URL" ] && command -v pnpm &> /dev/null; then
  echo -e "  🔧 pnpm に proxy 設定を投入..."
  pnpm config set proxy "$PROXY_URL" 2>/dev/null || echo -e "  ${YELLOW}⚠️  pnpm proxy 設定に失敗（続行）${NC}"
  pnpm config set https-proxy "$PROXY_URL" 2>/dev/null || true
fi

# --- AI CLI チェック（任意）---
# DevRelay Agent は Claude Code / Gemini / Codex / Aider / Devin のいずれかで
# AI タスクを実行する。Claude Code は必須ではなく、いずれか 1 つあれば動作する
# （どれも無くても Agent 自体は起動でき、後からインストールすれば起動時の
#  自動検出が config に追加する）。
# ~/.local/bin（claude / devin 等の一般的なインストール先）が PATH に無ければ先に足す。
# 従来は claude だけ特別扱いしていたため、~/.local/bin/devin しか無い Devin 専用端末で
# AI CLI 未検出 → config.yaml に `default: claude` が書かれ、`a 1` しないと devin が選ばれなかった。
if [ -d "$HOME/.local/bin" ] && [[ ":$PATH:" != *":$HOME/.local/bin:"* ]]; then
  export PATH="$HOME/.local/bin:$PATH"
fi
if ! command -v claude &> /dev/null; then
  # ~/.local/bin にインストール済みだが PATH に入っていない場合のフォールバック
  if [ -x "$HOME/.local/bin/claude" ]; then
    export PATH="$HOME/.local/bin:$PATH"
    echo -e "  ✅ Claude Code (PATH に追加: ~/.local/bin)"
  else
    # Claude Code が無くても他の AI CLI があれば続行する
    OTHER_AI_TOOLS=""
    for tool in gemini codex aider devin opencode; do
      if command -v "$tool" &> /dev/null; then
        OTHER_AI_TOOLS="$OTHER_AI_TOOLS $tool"
      fi
    done
    if [ -n "$OTHER_AI_TOOLS" ]; then
      echo -e "  ${YELLOW}⚠️ Claude Code 未検出（検出された AI ツール:${OTHER_AI_TOOLS} ）${NC}"
      echo -e "     Claude Code が必要な場合は後から: ${YELLOW}curl -fsSL https://claude.ai/install.sh | bash${NC}"
    else
      echo -e "  ${YELLOW}⚠️ AI CLI が見つかりません（claude / gemini / codex / aider / devin / opencode）${NC}"
      echo -e "     Agent はインストールしますが、AI ツールを後からインストールしてください。"
      echo -e "     例: ${YELLOW}curl -fsSL https://claude.ai/install.sh | bash${NC}"
      echo -e "     ※ Agent 起動時の自動検出が、後からインストールした AI CLI を config に追加します。"
    fi
  fi
else
  echo -e "  ✅ Claude Code"
fi

echo -e "${GREEN}✅ 依存ツール OK${NC}"
echo ""

# =============================================================================
# プロキシのバイパス対象（noProxy）の決定
# =============================================================================
# config.yaml に proxy.url を書くと、AI CLI の外向き通信だけでなく **Server への
# WebSocket 接続もプロキシ経由になる**（agents/*/src/services/connection.ts）。
# 社内に Server を立てている場合、社内プロキシは社内アドレスへ到達できないのが通常なので、
# プロキシを指定した途端に Agent が Server に接続できなくなる。
# サーバーへ直結できるなら Server 宛だけバイパスする。
# DEVRELAY_NO_PROXY で明示指定も可能（カンマ区切り。NO_PROXY 記法）。
#
# ※ トークン事前検証より **前** に行うこと（install-agent.ps1 と同順）。上で HTTPS_PROXY を
#   export しているため、ここで NO_PROXY を立てないと検証の curl まで社内プロキシ経由になり、
#   社内サーバーに届かず数分ハング → 「サーバーに接続できません」で中断する（macOS 実測）。
NO_PROXY_LIST="${DEVRELAY_NO_PROXY:-}"
if [ -n "$PROXY_URL" ] && [ -z "$NO_PROXY_LIST" ]; then
  SERVER_HOST=$(echo "$SERVER_URL" | sed -E 's|^[a-zA-Z0-9+.-]+://||; s|/.*$||; s|^.*@||; s|:[0-9]+$||')
  HEALTH_PROBE_URL="$(echo "$SERVER_URL" | sed -E 's|^wss://|https://|; s|^ws://|http://|; s|/ws/agent$||')/health"
  if [ -n "$SERVER_HOST" ] && curl -fsS --noproxy '*' --connect-timeout 5 --max-time 10 -o /dev/null "$HEALTH_PROBE_URL" 2>/dev/null; then
    NO_PROXY_LIST="$SERVER_HOST"
    echo -e "  ${GREEN}✅ サーバーに直結できるため $SERVER_HOST はプロキシをバイパスします${NC}"
  else
    echo -e "${YELLOW}  ⚠️ サーバーへ直結できないため、サーバー宛もプロキシ経由にします${NC}"
  fi
fi
# 以降の curl / git / pnpm でも Server 宛は直結させる
if [ -n "$NO_PROXY_LIST" ]; then
  export NO_PROXY="$NO_PROXY_LIST"
  export no_proxy="$NO_PROXY_LIST"
fi

# =============================================================================
# トークン事前検証
# =============================================================================
# サーバーに問い合わせて、トークンが別のマシンに割り当て済みでないか確認する
# 仮名（agent-*）でないマシン名が登録されていて、現在のマシンと異なる場合は中断
if [ "$FORCE" = false ]; then
  # WebSocket URL → HTTP URL に変換して API ベース URL を構築
  API_BASE_URL=$(echo "$SERVER_URL" | sed 's|^wss://|https://|; s|^ws://|http://|; s|/ws/agent$||')

  echo -e "🔍 トークンを検証中..."

  # タイムアウト必須: 届かない経路（例: 社内プロキシ経由の社内ホスト）で数分ハングさせない
  VALIDATE_STATUS=0
  VALIDATE_RESPONSE=$(curl -s -f --connect-timeout 10 --max-time 30 -X POST "${API_BASE_URL}/api/public/validate-token" \
    -H "Content-Type: application/json" \
    -d "{\"token\": \"$TOKEN\"}" 2>/dev/null) || VALIDATE_STATUS=$?
  if [ "$VALIDATE_STATUS" -ne 0 ]; then
    # サーバーに接続できない場合はインストールを中断
    echo -e "${RED}❌ エラー: サーバーに接続できません${NC}"
    echo -e ""
    echo -e "   サーバー: ${YELLOW}${API_BASE_URL}${NC}"
    case "$VALIDATE_STATUS" in
      22) echo -e "   詳細: サーバーがエラー応答を返しました（curl exit 22 = HTTP 4xx/5xx）" ;;
      28) echo -e "   詳細: タイムアウトしました（curl exit 28）" ;;
      *)  echo -e "   詳細: curl exit ${VALIDATE_STATUS}" ;;
    esac
    if [ -n "$NO_PROXY_LIST" ]; then
      echo -e "   経路: 直結（noProxy: ${NO_PROXY_LIST}）"
    elif [ -n "$PROXY_URL" ]; then
      echo -e "   経路: プロキシ経由"
    fi
    if [ -n "$PROXY_URL" ]; then
      echo -e "   プロキシ: ${YELLOW}${PROXY_URL}${NC}"
      echo -e ""
      echo -e "   プロキシURLが正しいか確認してください。"
    fi
    echo -e ""
    echo -e "   強制インストールする場合は ${GREEN}--force${NC} オプションを使用してください。"
    exit 1
  fi

  if [ -n "$VALIDATE_RESPONSE" ]; then
    # レスポンスを解析（jq が無い環境でも動作するよう grep + cut で処理）
    VALID=$(echo "$VALIDATE_RESPONSE" | grep -o '"valid":[a-z]*' | cut -d: -f2)
    PROVISIONAL=$(echo "$VALIDATE_RESPONSE" | grep -o '"provisional":[a-z]*' | cut -d: -f2)
    MACHINE_NAME_FROM_SERVER=$(echo "$VALIDATE_RESPONSE" | grep -o '"machineName":"[^"]*"' | cut -d'"' -f4)

    if [ "$VALID" = "false" ]; then
      echo -e "${RED}❌ エラー: 無効なトークンです${NC}"
      echo -e "   WebUI で正しいトークンを確認してください。"
      exit 1
    fi

    if [ "$VALID" = "true" ] && [ "$PROVISIONAL" = "false" ]; then
      # 仮名でないマシン名が登録されている場合、現在のマシンと比較
      CURRENT_MACHINE_NAME="$(hostname)/$(whoami)"
      if [ "$MACHINE_NAME_FROM_SERVER" != "$CURRENT_MACHINE_NAME" ]; then
        echo -e "${RED}❌ エラー: このトークンは別のエージェントに割り当て済みです${NC}"
        echo -e ""
        echo -e "   トークンのエージェント名:  ${YELLOW}$MACHINE_NAME_FROM_SERVER${NC}"
        echo -e "   このマシンの名前:          ${YELLOW}$CURRENT_MACHINE_NAME${NC}"
        echo -e ""
        echo -e "   WebUI で新しいエージェントを作成するか、"
        echo -e "   強制インストールする場合は ${GREEN}--force${NC} オプションを使用してください。"
        echo -e ""
        echo -e "   例: curl -fsSL ... | bash -s -- --token YOUR_TOKEN ${GREEN}--force${NC}"
        exit 1
      fi
    fi

    echo -e "${GREEN}  ✅ トークン検証OK${NC}"
  fi
fi
echo ""

# =============================================================================
# Step 2: リポジトリ取得
# =============================================================================
echo -e "[2/6] リポジトリを取得中..."

mkdir -p "$CONFIG_DIR"
mkdir -p "$CONFIG_DIR/logs"
mkdir -p "$CONFIG_DIR/bin"

if [ "$REPO_URL_EXPLICIT" = true ] && [ -z "$REPO_TOKEN" ]; then
  # 読取PATのサーバー配布サイクル: 手入力 PAT が無ければ、まずサーバーからの取得を試みる
  # （$API_BASE_URL は --force 時は未設定のことがあるため、ここで改めて算出する。この時点で
  # $TOKEN は必須チェック済みなので非空が保証されている）
  REPO_AUTH_API_BASE=$(echo "$SERVER_URL" | sed 's|^wss://|https://|; s|^ws://|http://|; s|/ws/agent$||')
  fetch_server_repo_auth "$REPO_AUTH_API_BASE" "$TOKEN"
  if [ -n "$SERVER_REPO_HEADER" ]; then
    echo "  🔑 サーバーから読取PATを取得しました（手入力不要）"
  else
    prompt_repo_token
  fi
fi

if [ -d "$AGENT_DIR/.git" ]; then
  # 既存なら最新に更新
  echo "  既存のリポジトリを更新中..."
  cd "$AGENT_DIR"
  # 会社 private リポジトリ clone 対応サイクル: --repo で clone 先が変わっていれば
  # origin を張り替え、PAT も .git/config に反映する（.git の存在だけで「流用」判定していた
  # 従来ロジックのままだと、既存機で --repo を渡しても古い origin から pull し続けてしまう）
  reconcile_remote
  if [ -n "$SERVER_REPO_HEADER" ]; then
    write_repo_auth_header "$REPO_URL" "$SERVER_REPO_HEADER"
  else
    write_repo_auth "$REPO_URL" "$REPO_TOKEN"
  fi
  # 前回の install が lockfile を書き換えている場合、その変更は git pull では
  # 復元されない（取り込むコミット側が lockfile を変更していなければ競合せず、
  # ローカルの改変がそのまま残る）。設定（overrides 等）と不一致になると
  # --frozen-lockfile が ERR_PNPM_LOCKFILE_CONFIG_MISMATCH で落ち続けるため、
  # 毎回コミット済みの状態へ戻す。lockfile はリポジトリが唯一の情報源。
  git checkout -- pnpm-lock.yaml 2>/dev/null || true
  PULL_ERR=$(git pull --quiet 2>&1) || {
    echo -e "${YELLOW}  ⚠️ git pull に失敗。既存のコードで続行します${NC}"
    if is_repo_auth_failure "$PULL_ERR"; then
      echo -e "${YELLOW}  ℹ️ PAT の期限切れ・権限不足の可能性があります。--repo-auth-only で PAT を再設定してください${NC}"
    fi
  }
else
  # 新規 clone
  echo "  クローン中... (初回は時間がかかります)"
  if [ -n "$REPO_TOKEN" ]; then
    # PAT を argv に載せないため、git clone には env 経由（GIT_CONFIG_COUNT/KEY/VALUE）で
    # 一時的に渡す。これは clone 先リポジトリの .git/config には自動で永続化されないため、
    # clone 成功後に write_repo_auth で明示的に書き込む。
    HEADER_B64=$(printf 'x-access-token:%s' "$REPO_TOKEN" | base64 | tr -d '\n')
    GIT_CONFIG_COUNT=1 \
    GIT_CONFIG_KEY_0="http.${REPO_URL}.extraHeader" \
    GIT_CONFIG_VALUE_0="Authorization: Basic ${HEADER_B64}" \
    git clone --quiet --depth 1 "$REPO_URL" "$AGENT_DIR"
    unset HEADER_B64
  elif [ -n "$SERVER_REPO_HEADER" ]; then
    # 読取PATのサーバー配布サイクル: サーバーから取得した header 値（すでに "Authorization:
    # Basic ..." 形式）をそのまま env 経由で一時注入する
    GIT_CONFIG_COUNT=1 \
    GIT_CONFIG_KEY_0="http.${REPO_URL}.extraHeader" \
    GIT_CONFIG_VALUE_0="${SERVER_REPO_HEADER}" \
    git clone --quiet --depth 1 "$REPO_URL" "$AGENT_DIR"
  else
    git clone --quiet --depth 1 "$REPO_URL" "$AGENT_DIR"
  fi
  if [ -n "$SERVER_REPO_HEADER" ]; then
    write_repo_auth_header "$REPO_URL" "$SERVER_REPO_HEADER"
  else
    write_repo_auth "$REPO_URL" "$REPO_TOKEN"
  fi
fi

echo -e "${GREEN}✅ リポジトリ取得完了${NC}"
echo ""

# 読取PATのサーバー配布サイクル: 以降のステップでは PAT 関連の値を使わないため、
# プロセス env から消す（念のための保険。この env は子プロセスにしか継承されず、呼び出し元の
# シェルには元から残らない）
unset REPO_TOKEN SERVER_REPO_HEADER SERVER_REPO_URL

# =============================================================================
# Step 3: ビルド
# =============================================================================
echo -e "[3/6] ビルド中..."

cd "$AGENT_DIR"

# モノレポの依存関係をインストール・ビルド
echo "  依存関係をインストール中..."
# --ignore-scripts: Electron 等の postinstall をスキップ（CLI Agent には不要）
# 企業ネットワークで Electron バイナリ取得が ECONNRESET で失敗する問題を回避
# --filter "$AGENT_PKG...": Agent パッケージ + その依存のみに絞る（pkg... は pkg 自身とその依存の
# 集合、pkg に依存する側は含まない）。モノレポ全体を対象にした素の install は Electron/Prisma/Vite/
# React まで取得してしまう（実測: 全体 1073MiB に対し agent+shared 相当は 304MiB・258/1153 パッケージ）。
# フォールバック側も filter を外さない（外すと失敗時にだけ全部入りに戻り、絞り込みの効果が消える）。
pnpm install --filter "${AGENT_PKG}..." --frozen-lockfile --ignore-scripts 2>/dev/null \
  || pnpm install --filter "${AGENT_PKG}..." --ignore-scripts

# 端末インタフェースモード用に PTY のプリビルドバイナリをダウンロード
# @homebridge/node-pty-prebuilt-multiarch は Linux/macOS/Windows のプリビルドを同梱しており、
# prebuild-install が GitHub Releases から該当 ABI のバイナリを取得する（ビルドツール不要）
# 失敗しても fatal にしない（端末モードのみ無効化、他機能は動作継続）
echo "  PTY prebuilt binary を取得中..."
pnpm rebuild @homebridge/node-pty-prebuilt-multiarch 2>/dev/null || \
  echo -e "${YELLOW}  ⚠️ prebuild ダウンロード失敗（端末モードは無効になります。ネットワーク確認後 'pnpm rebuild @homebridge/node-pty-prebuilt-multiarch' を実行）${NC}"

echo "  shared パッケージをビルド中..."
pnpm --filter @devrelay/shared build

echo "  Agent をビルド中..."
pnpm --filter "$AGENT_PKG" build

echo -e "${GREEN}✅ ビルド完了${NC}"
echo ""

# =============================================================================
# Step 4: config.yaml 生成
# =============================================================================
echo -e "[4/6] 設定ファイルを生成中..."

MACHINE_NAME="$(hostname)/$(whoami)"

# macOS ではデフォルトの projectsDirs に /opt を含めない
if [ "$OS_TYPE" = "Darwin" ]; then
  PROJECTS_DIRS_YAML="  - $HOME"
else
  PROJECTS_DIRS_YAML="  - $HOME\n  - /opt"
fi

# config.yaml の proxy セクションを組み立てる（noProxy は YAML 配列で出力）
build_proxy_yaml() {
  printf 'proxy:\n  url: "%s"\n' "$PROXY_URL"
  if [ -n "$NO_PROXY_LIST" ]; then
    printf '  noProxy:\n'
    for entry in $(echo "$NO_PROXY_LIST" | tr ',' ' '); do
      [ -n "$entry" ] && printf '    - "%s"\n' "$entry"
    done
  fi
}

if [ -f "$CONFIG_FILE" ]; then
  echo -e "${YELLOW}  ⚠️ config.yaml が既に存在します。トークン・サーバーURL・マシン名を更新します${NC}"
  # 既存ファイルのトークンを更新（sed_inplace で macOS/Linux 互換）
  if grep -q "^token:" "$CONFIG_FILE"; then
    sed_inplace "s|^token:.*|token: \"$TOKEN\"|" "$CONFIG_FILE"
  else
    echo "token: \"$TOKEN\"" >> "$CONFIG_FILE"
  fi
  # serverUrl も更新（トークンから抽出した URL、またはデフォルト wss://devrelay.io/ws/agent）
  if grep -q "^serverUrl:" "$CONFIG_FILE"; then
    sed_inplace "s|^serverUrl:.*|serverUrl: \"$SERVER_URL\"|" "$CONFIG_FILE"
  else
    echo "serverUrl: \"$SERVER_URL\"" >> "$CONFIG_FILE"
  fi
  # machineName も更新（旧形式 hostname のみ → 新形式 hostname/username への移行対応）
  if grep -q "^machineName:" "$CONFIG_FILE"; then
    sed_inplace "s|^machineName:.*|machineName: \"$MACHINE_NAME\"|" "$CONFIG_FILE"
  else
    echo "machineName: \"$MACHINE_NAME\"" >> "$CONFIG_FILE"
  fi

  # プロキシが指定されている場合、既存設定を書き直す
  if [ -n "$PROXY_URL" ]; then
    # 既存の proxy ブロック（proxy: とそれに続くインデント行）をまとめて除去してから
    # 書き直す。noProxy を含むと複数行になるため、url 行だけの置換では不整合になる。
    awk '/^proxy:/{skip=1; next} skip==1 && /^[ \t]+[^ \t]/{next} {skip=0; print}' \
      "$CONFIG_FILE" > "${CONFIG_FILE}.tmp" && mv "${CONFIG_FILE}.tmp" "$CONFIG_FILE"
    printf '\n' >> "$CONFIG_FILE"
    build_proxy_yaml >> "$CONFIG_FILE"
    echo -e "  プロキシ設定を更新しました"
  fi
else
  # --- 検出された AI CLI から aiTools セクションを動的生成 ---
  # 優先順（claude > devin > gemini > codex > opencode > aider）で最初に検出されたものを default にする
  # （ai-tool-presence.ts の AI_TOOL_PRIORITY と同じ並び、opencode CLI 統合サイクルで追加）。
  # 1 つも無ければ従来どおり claude を default（後からインストールされたら起動時自動検出が拾う）。
  AI_DEFAULT=""
  AI_TOOLS_YAML=""
  # 2026-10-27 `chatgpt-user` 障害の根治: 従来は検出できても素のコマンド名（`command: codex` 等）を
  # 書いていたため、systemd user service の PATH が対話シェルと異なる環境（nvm/npm グローバル等）で
  # 検出直後から spawn ENOENT になっていた。ここで解決した絶対パスをそのまま書き込む。
  for tool in claude devin gemini codex opencode aider; do
    TOOL_PATH=""
    if command -v "$tool" &> /dev/null; then
      TOOL_PATH="$(command -v "$tool")"
    elif [ "$tool" = "claude" ] && [ -x "$HOME/.local/bin/claude" ]; then
      TOOL_PATH="$HOME/.local/bin/claude"
    fi
    if [ -n "$TOOL_PATH" ]; then
      if [ -z "$AI_DEFAULT" ]; then
        AI_DEFAULT="$tool"
      fi
      AI_TOOLS_YAML="${AI_TOOLS_YAML}  ${tool}:\n    command: ${TOOL_PATH}\n"
    fi
  done
  # AI CLI が 1 つも無い場合は claude を既定エントリとして書いておく（従来互換。絶対パスは
  # まだ無いので素の名前のまま。インストール後に detectAndUpdateAiTools() が解決する）
  if [ -z "$AI_DEFAULT" ]; then
    AI_DEFAULT="claude"
    AI_TOOLS_YAML="  claude:\n    command: claude\n"
  fi

  cat > "$CONFIG_FILE" << EOF
# DevRelay Agent 設定ファイル
# 詳細: https://github.com/murata1215/devrelay

machineName: "$MACHINE_NAME"
machineId: ""
serverUrl: "$SERVER_URL"
token: "$TOKEN"
projectsDirs:
$(echo -e "$PROJECTS_DIRS_YAML")
aiTools:
  default: $AI_DEFAULT
$(echo -e "$AI_TOOLS_YAML")
logLevel: info
EOF

  # プロキシ設定がある場合は config.yaml に追記
  if [ -n "$PROXY_URL" ]; then
    build_proxy_yaml >> "$CONFIG_FILE"
  fi

  echo -e "  作成: $CONFIG_FILE"
fi

echo -e "  エージェント名: ${GREEN}$MACHINE_NAME${NC}"
echo -e "${GREEN}✅ 設定完了${NC}"
echo ""

# =============================================================================
# Step 5: devrelay-claude シンボリックリンク
# =============================================================================
echo -e "[5/6] シンボリックリンクを作成中..."

if command -v claude &> /dev/null; then
  CLAUDE_PATH=$(which claude)
  DEVRELAY_CLAUDE="$CONFIG_DIR/bin/devrelay-claude"
  ln -sf "$CLAUDE_PATH" "$DEVRELAY_CLAUDE" 2>/dev/null && {
    echo -e "  ✅ devrelay-claude -> $CLAUDE_PATH"
  } || {
    echo -e "${YELLOW}  ⚠️ シンボリックリンクの作成に失敗${NC}"
  }
else
  echo -e "  ⚪ Claude Code 未インストール（後からインストール可能）"
fi

echo ""

# =============================================================================
# Step 6: Agent 起動・自動起動設定
# =============================================================================
echo -e "[6/6] Agent を起動中..."

AGENT_ENTRY="$AGENT_DIR/$AGENT_SUBDIR/dist/index.js"

# --- サービス用 PATH を構築 ---
# systemd / launchd / crontab は .bashrc を読まないため、PATH を明示指定する
SERVICE_PATH="/usr/local/bin:/usr/bin:/bin"
# Node.js のディレクトリ
NODE_BIN_DIR=$(dirname "$(which node)")
SERVICE_PATH="${NODE_BIN_DIR}:${SERVICE_PATH}"
# ~/.local/bin（claude/codex 等の npm グローバルインストール先として一般的）。
# 2026-10-27 `chatgpt-user` 障害の根治: 従来はインストール時点で存在する場合のみ含めていたが、
# 「AI CLI をインストールする前に Agent をインストールする」順序だと欠落し、後から CLI を
# 入れても検出した CLI を spawn できない（ENOENT）事故になっていた。存在しないディレクトリが
# PATH に含まれていても無害なため、無条件で含める。
SERVICE_PATH="$HOME/.local/bin:${SERVICE_PATH}"
# ~/.devrelay/bin（devrelay-claude シンボリックリンク）
SERVICE_PATH="$CONFIG_DIR/bin:${SERVICE_PATH}"

# --- サービス用プロキシ環境変数行を構築 ---
# プロキシが設定されている場合のみ、サービスファイルに環境変数行を追加する
# 大文字・小文字の両方を設定（ツールによって参照する変数名が異なるため）
SYSTEMD_PROXY_LINES=""
if [ -n "$PROXY_URL" ]; then
  SYSTEMD_PROXY_LINES="Environment=HTTP_PROXY=${PROXY_URL}
Environment=HTTPS_PROXY=${PROXY_URL}
Environment=http_proxy=${PROXY_URL}
Environment=https_proxy=${PROXY_URL}"
  # Server 宛の直結指定（noProxy）も子プロセス・Agent 内 HTTP に引き継ぐ
  if [ -n "$NO_PROXY_LIST" ]; then
    SYSTEMD_PROXY_LINES="${SYSTEMD_PROXY_LINES}
Environment=NO_PROXY=${NO_PROXY_LIST}
Environment=no_proxy=${NO_PROXY_LIST}"
  fi
fi

if [ "$OS_TYPE" = "Darwin" ]; then
  # =========================================================================
  # macOS: LaunchAgent で起動
  # =========================================================================
  PLIST_LABEL="io.devrelay.agent"
  PLIST_DIR="$HOME/Library/LaunchAgents"
  PLIST_FILE="$PLIST_DIR/${PLIST_LABEL}.plist"
  NODE_PATH=$(which node)

  mkdir -p "$PLIST_DIR"

  # 既存の LaunchAgent があれば先にアンロード
  launchctl unload "$PLIST_FILE" 2>/dev/null || true

  # plist 内の EnvironmentVariables に動的にプロキシ項目を追加
  PLIST_PROXY_ENTRIES=""
  if [ -n "$PROXY_URL" ]; then
    PLIST_PROXY_ENTRIES="    <key>HTTP_PROXY</key>
    <string>${PROXY_URL}</string>
    <key>HTTPS_PROXY</key>
    <string>${PROXY_URL}</string>
    <key>http_proxy</key>
    <string>${PROXY_URL}</string>
    <key>https_proxy</key>
    <string>${PROXY_URL}</string>"
    if [ -n "$NO_PROXY_LIST" ]; then
      PLIST_PROXY_ENTRIES="${PLIST_PROXY_ENTRIES}
    <key>NO_PROXY</key>
    <string>${NO_PROXY_LIST}</string>
    <key>no_proxy</key>
    <string>${NO_PROXY_LIST}</string>"
    fi
  fi

  cat > "$PLIST_FILE" << PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${PLIST_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_PATH}</string>
    <string>${AGENT_ENTRY}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${AGENT_DIR}/${AGENT_SUBDIR}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${CONFIG_DIR}/logs/agent.log</string>
  <key>StandardErrorPath</key>
  <string>${CONFIG_DIR}/logs/agent.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NODE_ENV</key>
    <string>production</string>
    <key>PATH</key>
    <string>${HOME}/.local/bin:${CONFIG_DIR}/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:${NODE_PATH%/*}</string>
${PLIST_PROXY_ENTRIES}
  </dict>
</dict>
</plist>
PLIST_EOF

  # LaunchAgent を登録・起動
  launchctl load -w "$PLIST_FILE"

  LAUNCHD_REGISTERED=true
  echo -e "  ✅ LaunchAgent 登録・起動完了"
  echo -e "  ステータス確認: ${YELLOW}launchctl list ${PLIST_LABEL}${NC}"
  echo -e "  ログ確認: ${YELLOW}tail -f $CONFIG_DIR/logs/agent.log${NC}"

else
  # =========================================================================
  # Linux: systemd / nohup で起動
  # =========================================================================

  # systemd ユーザーサービスが利用可能かチェック
  # D-Bus セッションバスに接続できない環境（一部の SSH セッション、コンテナ等）では
  # systemctl --user が使えないため、事前にテストする
  SYSTEMD_USER_AVAILABLE=false
  if command -v systemctl &> /dev/null; then
    if systemctl --user list-units &> /dev/null; then
      SYSTEMD_USER_AVAILABLE=true
    fi
  fi

  if [ "$SYSTEMD_USER_AVAILABLE" = true ]; then
    SERVICE_DIR="$HOME/.config/systemd/user"
    SERVICE_FILE="$SERVICE_DIR/$SERVICE_NAME.service"
    NODE_PATH=$(which node)

    mkdir -p "$SERVICE_DIR"

    cat > "$SERVICE_FILE" << EOF
[Unit]
Description=DevRelay Agent ($MACHINE_NAME)
After=network.target

[Service]
Type=simple
WorkingDirectory=$AGENT_DIR/$AGENT_SUBDIR
ExecStart=$NODE_PATH $AGENT_ENTRY
Restart=always
RestartSec=10
Environment=NODE_ENV=production
Environment=PATH=${SERVICE_PATH}
${SYSTEMD_PROXY_LINES}

[Install]
WantedBy=default.target
EOF

    # サービス有効化・起動
    systemctl --user daemon-reload
    systemctl --user enable "$SERVICE_NAME" 2>/dev/null
    systemctl --user restart "$SERVICE_NAME"

    # linger 有効化（ログアウト後もサービスを維持）
    loginctl enable-linger "$(whoami)" 2>/dev/null || true

    SYSTEMD_REGISTERED=true
    echo -e "  ✅ サービス登録・起動完了"
    echo -e "  ステータス確認: ${YELLOW}systemctl --user status $SERVICE_NAME${NC}"
    echo -e "  ログ確認: ${YELLOW}journalctl --user -u $SERVICE_NAME -f${NC}"
  else
    SYSTEMD_REGISTERED=false
    NOHUP_STARTED=false
    echo -e "  ${GREEN}ℹ${NC} nohup + crontab で起動します"
    echo ""

    # node の絶対パスを取得（nohup・crontab で PATH に依存しないため）
    NODE_ABS_PATH=$(which node)

    # 既存の Agent プロセスを停止（再インストール対応）
    EXISTING_PID=$(pgrep -u "$(whoami)" -f "\.devrelay.*index\.js" 2>/dev/null || true)
    if [ -n "$EXISTING_PID" ]; then
      kill $EXISTING_PID 2>/dev/null || true
      echo -e "  ${YELLOW}既存の Agent プロセスを停止しました (PID: $EXISTING_PID)${NC}"
      sleep 2
    fi

    echo -e "  Agent をバックグラウンドで起動中..."
    cd "$AGENT_DIR/$AGENT_SUBDIR"
    nohup "$NODE_ABS_PATH" "$AGENT_ENTRY" < /dev/null > "$CONFIG_DIR/logs/agent.log" 2>&1 &
    AGENT_PID=$!
    sleep 3

    # プロセス生存確認
    if kill -0 $AGENT_PID 2>/dev/null; then
      NOHUP_STARTED=true
      echo -e "  ${GREEN}✅ Agent 起動成功 (PID: $AGENT_PID)${NC}"
      echo -e "  ログ: ${YELLOW}tail -f $CONFIG_DIR/logs/agent.log${NC}"

      # crontab @reboot で OS 再起動時の自動起動を設定
      # crontab は .bashrc を読まないため、PATH とプロキシを環境変数として埋め込む
      CRONTAB_ENV="PATH=${SERVICE_PATH}"
      if [ -n "$PROXY_URL" ]; then
        CRONTAB_ENV="${CRONTAB_ENV} HTTP_PROXY=${PROXY_URL} HTTPS_PROXY=${PROXY_URL} http_proxy=${PROXY_URL} https_proxy=${PROXY_URL}"
        if [ -n "$NO_PROXY_LIST" ]; then
          CRONTAB_ENV="${CRONTAB_ENV} NO_PROXY=${NO_PROXY_LIST} no_proxy=${NO_PROXY_LIST}"
        fi
      fi
      CRONTAB_CMD="@reboot export ${CRONTAB_ENV}; cd $AGENT_DIR/$AGENT_SUBDIR && $NODE_ABS_PATH $AGENT_ENTRY > $CONFIG_DIR/logs/agent.log 2>&1"
      # 既存の devrelay エントリを除去してから新しいエントリを追加（重複防止）
      ( crontab -l 2>/dev/null | grep -v "devrelay" ; echo "$CRONTAB_CMD" ) | crontab - 2>/dev/null && {
        CRONTAB_REGISTERED=true
        echo -e "  ${GREEN}✅ crontab @reboot 登録済み（OS 再起動時に自動起動）${NC}"
      } || {
        CRONTAB_REGISTERED=false
        echo -e "${YELLOW}  ⚠️ crontab の登録に失敗しました${NC}"
      }
    else
      echo -e "  ${RED}❌ Agent 起動に失敗しました${NC}"
      echo -e "  ログを確認: ${YELLOW}cat $CONFIG_DIR/logs/agent.log${NC}"
    fi
  fi
fi

echo ""

# =============================================================================
# 完了
# =============================================================================
echo -e "${GREEN}┌─────────────────────────────────────────────────┐${NC}"
echo -e "${GREEN}│  🎉 インストール完了！                            │${NC}"
echo -e "${GREEN}└─────────────────────────────────────────────────┘${NC}"
echo ""
echo -e "  エージェント名:  ${GREEN}$MACHINE_NAME${NC}"
echo -e "  設定ファイル:    ${GREEN}$CONFIG_FILE${NC}"
echo -e "  サーバーURL:     ${GREEN}$SERVER_URL${NC}"
if [ -n "$PROXY_URL" ]; then
  echo -e "  プロキシ:        ${GREEN}$PROXY_URL${NC}"
  echo -e "  プロキシ削除:    ${GREEN}pnpm config delete proxy && pnpm config delete https-proxy${NC}"
fi
echo ""

if [ "$OS_TYPE" = "Darwin" ] && [ "${LAUNCHD_REGISTERED:-false}" = true ]; then
  echo -e "管理コマンド:"
  echo -e "  ${GREEN}launchctl kickstart -k gui/\$(id -u)/${PLIST_LABEL}${NC}  - 再起動"
  echo -e "  ${GREEN}launchctl kill SIGTERM gui/\$(id -u)/${PLIST_LABEL}${NC}  - 停止"
  echo -e "  ${GREEN}tail -f $CONFIG_DIR/logs/agent.log${NC}                 - ログ"
elif [ "${SYSTEMD_REGISTERED:-false}" = true ]; then
  echo -e "管理コマンド:"
  echo -e "  ${GREEN}systemctl --user restart $SERVICE_NAME${NC}  - 再起動"
  echo -e "  ${GREEN}systemctl --user stop $SERVICE_NAME${NC}     - 停止"
  echo -e "  ${GREEN}journalctl --user -u $SERVICE_NAME -f${NC}   - ログ"
elif [ "${NOHUP_STARTED:-false}" = true ]; then
  echo -e "  Agent は nohup で起動済みです (PID: $AGENT_PID)"
  if [ "${CRONTAB_REGISTERED:-false}" = true ]; then
    echo -e "  ${GREEN}✅ OS 再起動時も自動起動します（crontab @reboot）${NC}"
  fi
  echo ""
  echo -e "管理コマンド:"
  echo -e "  ログ確認:   ${GREEN}tail -f $CONFIG_DIR/logs/agent.log${NC}"
  echo -e "  停止:       ${GREEN}kill $AGENT_PID${NC}"
  echo -e "  再起動:     ${GREEN}nohup $NODE_ABS_PATH $AGENT_ENTRY < /dev/null > $CONFIG_DIR/logs/agent.log 2>&1 &${NC}"
  echo -e "  crontab:    ${GREEN}crontab -l | grep devrelay${NC}"
else
  echo -e "手動起動:"
  NODE_ABS_PATH=${NODE_ABS_PATH:-$(which node)}
  echo -e "  ${GREEN}nohup $NODE_ABS_PATH $AGENT_ENTRY < /dev/null > $CONFIG_DIR/logs/agent.log 2>&1 &${NC}"
fi
echo ""
