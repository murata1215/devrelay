# =============================================================================
# DevRelay Agent Windows ワンライナーインストーラー
# =============================================================================
#
# 使い方:
#   $env:DEVRELAY_TOKEN="YOUR_TOKEN"; irm https://raw.githubusercontent.com/murata1215/devrelay/main/scripts/install-agent.ps1 | iex
#
# プロキシ環境:
#   $env:DEVRELAY_TOKEN="YOUR_TOKEN"; $env:DEVRELAY_PROXY="http://proxy:8080"; irm ... | iex
#
# 会社 private リポジトリから clone する場合（詳細: doc/company-repo-sync.md）:
#   $env:DEVRELAY_TOKEN="YOUR_TOKEN"; $env:DEVRELAY_REPO_URL="https://github.com/ORG/REPO.git"; $env:DEVRELAY_REPO_TOKEN="<PAT>"; irm ... | iex
#   PAT だけ差し替える場合:
#   $env:DEVRELAY_REPO_URL="https://github.com/ORG/REPO.git"; $env:DEVRELAY_REPO_AUTH_ONLY="1"; irm ... | iex
#   社内サーバーが PAT を配布している場合は $env:DEVRELAY_REPO_TOKEN/対話入力ともに省略可（サーバーの
#   .env に DEVRELAY_AGENT_REPO_TOKEN が設定済みなら、マシントークン認証つきで自動取得される）
#
# 前提条件:
#   - Node.js 20+
#   - git
#   - Claude Code（claude コマンド）
#   - pnpm（未インストールなら自動インストール）
#
# 処理内容:
#   1. 依存ツールの確認（Node.js 20+, git, pnpm）
#   2. リポジトリを %APPDATA%\devrelay\agent\ に clone（既存なら git pull）
#   3. shared + agent をビルド
#   4. config.yaml を自動生成（machineName = COMPUTERNAME/USERNAME）
#   5. devrelay-claude.cmd ラッパー作成（claude があれば）
#   6. タスクスケジューラでログオン時自動起動を登録・即時起動
# =============================================================================

$ErrorActionPreference = "Stop"
# `irm | iex` 実行時、この値の変更は呼び出し元の対話セッションにも残留してしまうため、
# 元の値を退避しておき、スクリプト終了時（正常/異常問わず）に復元する。
$PrevEAP = $ErrorActionPreference

# --- ExecutionPolicy 自動設定 ---
# Windows デフォルトの Restricted ポリシーでは npm.ps1/pnpm.ps1 等の
# PowerShell ラッパースクリプトがブロックされるため、RemoteSigned に変更
# -Scope CurrentUser: 管理者権限不要、現在のユーザーにのみ適用
try {
    $currentPolicy = Get-ExecutionPolicy -Scope CurrentUser
    if ($currentPolicy -eq "Restricted" -or $currentPolicy -eq "Undefined") {
        Set-ExecutionPolicy RemoteSigned -Scope CurrentUser -Force
        Write-Host "ExecutionPolicy を RemoteSigned に設定しました" -ForegroundColor Green
    }
} catch {
    # 失敗しても続行（既に適切なポリシーが設定されている場合など）
}

# --- 定数 ---
# 会社 private リポジトリ clone 対応サイクル: clone 先は既定で public murata1215/devrelay のまま、
# $env:DEVRELAY_REPO_URL で上書きできる（後方互換: 未設定なら従来と同じ URL）。
$RepoUrlDefault = "https://github.com/murata1215/devrelay.git"
$ConfigDir = Join-Path $env:APPDATA "devrelay"
$AgentDir = Join-Path $ConfigDir "agent"
$ConfigFile = Join-Path $ConfigDir "config.yaml"
$LogDir = Join-Path $ConfigDir "logs"
$BinDir = Join-Path $ConfigDir "bin"
$TaskName = "DevRelay Agent"
# Windows は agents/linux の Agent（@devrelay/agent）をそのまま実行する（agents/windows の
# Electron 版はこのインストーラーでは使わない）。pnpm install の --filter と build の --filter を
# 単一ソース化する（従来はビルド行にのみハードコードされていた）。
$AgentPkg = "@devrelay/agent"
# "<pkg>..." は pkg 自身 + pkg が依存するパッケージのみを選択する（pkg に依存する側は含まない）。
# モノレポ全体を対象にした素の install は Electron/Prisma/Vite/React まで取得してしまう
# （実測: 全体 1073MiB に対し agent+shared 相当は 304MiB・258/1153 パッケージ）。
$AgentFilter = "$AgentPkg..."
# ビルド成果物のパス。Step 3 の成果物検証（#328）と Step 6 のランチャー生成の両方で使うため
# 先頭で定義する（従来は Step 6 で初めて定義していた）。
$AgentEntry = Join-Path $AgentDir "agents\linux\dist\index.js"
$SharedEntry = Join-Path $AgentDir "packages\shared\dist\index.js"
# インストール時のビルドログ（#328: install/build が失敗しても握りつぶさず、後から原因を追えるようにする）
$BuildLog = Join-Path $LogDir "install-build.log"

# --- トークン・プロキシ取得 ---
$Token = $env:DEVRELAY_TOKEN
$ProxyUrl = $env:DEVRELAY_PROXY
$Force = $env:DEVRELAY_FORCE -eq "true" -or $env:DEVRELAY_FORCE -eq "1"
$ServerUrl = "wss://devrelay.io/ws/agent"

# 会社 private リポジトリ clone 対応サイクル: repo/PAT 関連も同じ $env:DEVRELAY_* の並びで読む
# （ps1 には param() が無く irm | iex 経由のため、CLI 引数ではなく env 経由のみサポートする）
$RepoUrl = if ($env:DEVRELAY_REPO_URL) { $env:DEVRELAY_REPO_URL } else { $RepoUrlDefault }
$RepoUrlExplicit = [bool]$env:DEVRELAY_REPO_URL
$RepoToken = $env:DEVRELAY_REPO_TOKEN
$RepoAuthOnly = ($env:DEVRELAY_REPO_AUTH_ONLY -eq "1") -or ($env:DEVRELAY_REPO_AUTH_ONLY -eq "true")

# 非対話 git を強制する（private リポジトリの PAT 失効時に認証プロンプトでハングする事故を防ぐ。
# agents/linux/src/services/capabilities/git-cli.ts の既存パターンと同趣旨。全 git 呼び出しより前に設定）
$env:GIT_TERMINAL_PROMPT = "0"
$env:GCM_INTERACTIVE = "never"

# リポジトリ URL に万一 userinfo（PAT 埋め込み等）が混入していた場合の表示用マスク
# （本設計の通常経路では URL に秘密は入らないが、画面表示直前の最後の防御として適用する）
function Format-RepoUrlForDisplay {
    param([string]$Url)
    if ($Url -match "^(https?://)[^/@]*@(.*)$") {
        return "$($Matches[1])***@$($Matches[2])"
    }
    return $Url
}

# git の出力/エラーメッセージが認証失敗らしいかを判定する（PAT 期限切れ・権限不足・repo 名違いの典型）
function Test-RepoAuthFailure {
    param([string]$Text)
    if (-not $Text) { return $false }
    return $Text -match "(?i)authentication failed|could not read username|could not read password|terminal prompts disabled|repository not found|access denied|403|bad credentials"
}

# ログ/画面に出す前に秘密情報を伏せ字にする最後の防御線（通常経路では PAT は出力に現れない設計だが保険）
function Redact-Secrets {
    param([string]$Text)
    if (-not $Text) { return $Text }
    $Text = $Text -replace "(?i)Authorization:\s*Basic\s+\S+", "Authorization: Basic ***"
    $Text = $Text -replace "(?i)(https?://)[^/\s@]+@", '$1***@'
    return $Text
}

# --repo 相当（$env:DEVRELAY_REPO_URL）が明示指定され、PAT が未指定のとき対話入力する
# （Read-Host -AsSecureString は画面にも履歴にも残らない。irm | iex のパイプライン中でもコンソールから読める）
function Read-RepoToken {
    if ($RepoToken) { return $RepoToken }
    $secure = Read-Host "リポジトリ用 PAT を入力してください（不要な場合は Enter）" -AsSecureString
    if ($secure.Length -eq 0) { return "" }
    $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {
        return [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    } finally {
        [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
}

# 既存 clone の origin が $RepoUrl と異なる場合だけ張り替える
# （.git の有無だけで「流用」判定していた既存ロジックでは、$env:DEVRELAY_REPO_URL を変えても
#   古い origin から pull し続けてしまう穴があったため、ここで必ず揃える）
function Reconcile-Remote {
    param([string]$RepoUrl, [string]$AgentDir)
    Push-Location $AgentDir
    try {
        $currentUrl = (git remote get-url origin 2>$null)
        if ($currentUrl) { $currentUrl = $currentUrl.Trim() }
        if ($currentUrl -and ($currentUrl -ne $RepoUrl)) {
            Write-Host "  WARNING: origin を更新: $currentUrl -> $RepoUrl" -ForegroundColor Yellow
            git remote set-url origin $RepoUrl
        }
    } finally {
        Pop-Location
    }
}

# repo ローカル・URL スコープの http.<repoUrl>.extraHeader を .git\config に書き込む（冪等）。
# credential.helper を一度も経由しないため GCM 等の対話プロンプトが起動する余地がなく、開発者本人の
# github.com 資格情報にも一切干渉しない。PAT は argv ではなくファイル追記で渡す
# （コマンドライン引数で渡すとプロセス一覧から見える可能性があるため、必ずファイルへの追記で設定する）。
function Write-RepoAuth {
    param(
        [string]$RepoUrl,
        [string]$Pat,
        [string]$AgentDir
    )
    $gitConfigPath = Join-Path $AgentDir ".git\config"
    if (-not (Test-Path $gitConfigPath)) { return }

    # 既存の [http "<RepoUrl>"] セクション（前回の PAT 設定）を除去してから書き直す（冪等）。
    # 行の完全一致で判定するため、RepoUrl に正規表現の特殊文字が含まれても安全。
    $sectionLine = "[http `"$RepoUrl`"]"
    $lines = @(Get-Content -LiteralPath $gitConfigPath -Encoding UTF8)
    $output = New-Object System.Collections.Generic.List[string]
    $skip = $false
    foreach ($line in $lines) {
        if ((-not $skip) -and ($line -eq $sectionLine)) { $skip = $true; continue }
        if ($skip -and ($line -match '^\[')) { $skip = $false }
        if ($skip) { continue }
        $output.Add($line)
    }
    Set-Content -LiteralPath $gitConfigPath -Value $output -Encoding UTF8

    if ($Pat) {
        $headerB64 = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes("x-access-token:$Pat"))
        Add-Content -LiteralPath $gitConfigPath -Value $sectionLine -Encoding UTF8
        Add-Content -LiteralPath $gitConfigPath -Value "`textraHeader = Authorization: Basic $headerB64" -Encoding UTF8
    }

    try {
        icacls $gitConfigPath /inheritance:r /grant:r "$env:USERDOMAIN\$($env:USERNAME):(R,W)" 2>&1 | Out-Null
    } catch {
        # ACL 設定失敗はインストール自体を止めない
    }
}

# 既存 Write-RepoAuth（PAT を受け取り自前で base64 化する版）と同じ書き込み処理だが、
# ヘッダ値（"Authorization: Basic <b64>" 形式）を既に受け取っている前提に切り出した版。
# 読取PATのサーバー配布サイクル: サーバーから取得した authHeader はこの形式で返るため、
# ここでは base64 化しない。
function Write-RepoAuthHeader {
    param(
        [string]$RepoUrl,
        [string]$HeaderValue,
        [string]$AgentDir
    )
    $gitConfigPath = Join-Path $AgentDir ".git\config"
    if (-not (Test-Path $gitConfigPath)) { return }

    $sectionLine = "[http `"$RepoUrl`"]"
    $lines = @(Get-Content -LiteralPath $gitConfigPath -Encoding UTF8)
    $output = New-Object System.Collections.Generic.List[string]
    $skip = $false
    foreach ($line in $lines) {
        if ((-not $skip) -and ($line -eq $sectionLine)) { $skip = $true; continue }
        if ($skip -and ($line -match '^\[')) { $skip = $false }
        if ($skip) { continue }
        $output.Add($line)
    }
    Set-Content -LiteralPath $gitConfigPath -Value $output -Encoding UTF8

    if ($HeaderValue) {
        Add-Content -LiteralPath $gitConfigPath -Value $sectionLine -Encoding UTF8
        Add-Content -LiteralPath $gitConfigPath -Value "`textraHeader = $HeaderValue" -Encoding UTF8
    }

    try {
        icacls $gitConfigPath /inheritance:r /grant:r "$env:USERDOMAIN\$($env:USERNAME):(R,W)" 2>&1 | Out-Null
    } catch {
        # ACL 設定失敗はインストール自体を止めない
    }
}

# =============================================================================
# 読取PATのサーバー配布サイクル: サーバーから読取PATを取得する（インストール時のみ、HTTP）
# =============================================================================
#
# 成否にかかわらず $script:ServerRepoUrl / $script:ServerRepoHeader にセットする
# （失敗・未設定・非 https のいずれも空文字のまま＝呼び出し側は空文字を「サーバー配布なし」として
# 手入力フローにフォールバックする）。レスポンス本文は一切 Write-Host しない
# （authHeader が画面・履歴に出る経路を作らないため）。
#
# インストーラのサーバー配布PAT取得が IIS 経由で 415 になる不具合の修正サイクル:
# IIS(ARR) 等のリバースプロキシは Content-Type 無しの POST にもボディ framing ヘッダを
# 付けて転送することがあり、Fastify 側が 415 を返していた（実測確認済み）。
# -ContentType/-Body を明示して本文ありの JSON POST として送る。また、失敗時は
# 「無言」をやめ、**ステータスコードだけ** を 1 行表示する（応答本文・例外メッセージ全文は
# PAT を含みうるため絶対に表示しない）。
$script:ServerRepoUrl = ""
$script:ServerRepoHeader = ""
function Get-ServerRepoAuth {
    param([string]$ApiBaseUrl, [string]$MachineToken)
    $script:ServerRepoUrl = ""
    $script:ServerRepoHeader = ""

    if (-not ($ApiBaseUrl -match "^https://")) { return }
    if (-not $MachineToken) { return }

    try {
        $response = Invoke-RestMethod -Uri "$ApiBaseUrl/api/agent/repo-auth" `
            -Method Post `
            -ContentType 'application/json' `
            -Body '{}' `
            -Headers @{ Authorization = "Bearer $MachineToken" } `
            -TimeoutSec 20 `
            -ErrorAction Stop
    } catch {
        # 失敗時はステータスコードだけ表示する（応答本文・例外メッセージ全文は一切表示しない）
        $statusCode = $null
        try { $statusCode = [int]$_.Exception.Response.StatusCode } catch { }
        if ($statusCode) {
            Write-Host "  ! サーバーからの読取PAT取得に失敗しました（HTTP $statusCode）。手入力にフォールバックします" -ForegroundColor Yellow
        } else {
            Write-Host "  ! サーバーからの読取PAT取得に失敗しました（HTTP 応答なし: 接続失敗またはタイムアウト）。手入力にフォールバックします" -ForegroundColor Yellow
        }
        return
    }

    if ($response.repoUrl) { $script:ServerRepoUrl = $response.repoUrl }
    if ($response.authHeader) { $script:ServerRepoHeader = $response.authHeader }
    if ($script:ServerRepoUrl -and (-not $script:ServerRepoHeader)) {
        Write-Host "  ! サーバー側に読取PATが設定されていません（DEVRELAY_AGENT_REPO_TOKEN 未設定または無効）。手入力にフォールバックします" -ForegroundColor Yellow
    }
}

# =============================================================================
# 会社 private リポジトリ clone 対応サイクル: $env:DEVRELAY_REPO_AUTH_ONLY は既存インストールの
# PAT だけを差し替えるための軽量経路（Node/pnpm チェック・ビルド・タスク登録・トークン検証は行わない）
# =============================================================================
if ($RepoAuthOnly) {
    if (-not (Test-Path (Join-Path $AgentDir ".git"))) {
        Write-Host "ERROR: $AgentDir が見つかりません。先に通常インストールを実行してください" -ForegroundColor Red
        $env:DEVRELAY_REPO_URL = $null
        $env:DEVRELAY_REPO_TOKEN = $null
        $env:DEVRELAY_REPO_AUTH_ONLY = $null
        $ErrorActionPreference = $PrevEAP
        return
    }

    # 読取PATのサーバー配布サイクル: 手入力 PAT が無ければ、まずサーバーからの取得を試みる
    # （$Token 未指定なら既存 config.yaml の token/serverUrl を使う。取得できなければ
    # 無言で従来の対話入力にフォールバックする＝後方互換）
    if (-not $RepoToken) {
        $RepoAuthToken = $Token
        $RepoAuthServerUrl = $ServerUrl
        if ((-not $RepoAuthToken) -and (Test-Path $ConfigFile)) {
            $cfgContent = Get-Content $ConfigFile -Raw
            if ($cfgContent -match '(?m)^token:\s*"?([^"\r\n]*)"?') { $RepoAuthToken = $Matches[1] }
            if ($cfgContent -match '(?m)^serverUrl:\s*"?([^"\r\n]*)"?') { $RepoAuthServerUrl = $Matches[1] }
        }
        if ($RepoAuthToken) {
            $RepoAuthApiBase = $RepoAuthServerUrl -replace '^wss://', 'https://' -replace '^ws://', 'http://' -replace '/ws/agent$', ''
            Get-ServerRepoAuth -ApiBaseUrl $RepoAuthApiBase -MachineToken $RepoAuthToken
            if ($script:ServerRepoHeader) { Write-Host "  サーバーから読取PATを取得しました（手入力不要）" -ForegroundColor Green }
        }
    }
    if (-not $script:ServerRepoHeader) { $RepoToken = Read-RepoToken }

    Write-Host "  既存リポジトリの remote / 認証情報を更新中..."
    Reconcile-Remote -RepoUrl $RepoUrl -AgentDir $AgentDir
    if ($script:ServerRepoHeader) {
        Write-RepoAuthHeader -RepoUrl $RepoUrl -HeaderValue $script:ServerRepoHeader -AgentDir $AgentDir
    } else {
        Write-RepoAuth -RepoUrl $RepoUrl -Pat $RepoToken -AgentDir $AgentDir
    }
    Write-Host "  接続を確認中..."
    Push-Location $AgentDir
    git ls-remote --exit-code origin HEAD 2>&1 | Out-Null
    $lsCode = $LASTEXITCODE
    Pop-Location
    if ($lsCode -eq 0) {
        Write-Host "OK リポジトリ認証 OK（$(Format-RepoUrlForDisplay $RepoUrl)）" -ForegroundColor Green
    } else {
        Write-Host "X リポジトリへの接続に失敗しました（PAT の期限切れ・権限不足の可能性）" -ForegroundColor Red
    }
    $RepoToken = $null
    $env:DEVRELAY_REPO_URL = $null
    $env:DEVRELAY_REPO_TOKEN = $null
    $env:DEVRELAY_REPO_AUTH_ONLY = $null
    $ErrorActionPreference = $PrevEAP
    return
}

if (-not $Token) {
    Write-Host ""
    Write-Host "ERROR: DEVRELAY_TOKEN が設定されていません" -ForegroundColor Red
    Write-Host ""
    Write-Host "使い方:" -ForegroundColor Yellow
    Write-Host '  $env:DEVRELAY_TOKEN="YOUR_TOKEN"; irm https://raw.githubusercontent.com/murata1215/devrelay/main/scripts/install-agent.ps1 | iex'
    Write-Host ""
    Write-Host "トークンは WebUI のエージェント作成画面で取得できます。"
    Write-Host ""
    Write-Host "インストールを中断しました。" -ForegroundColor Red
    # `irm | iex` 実行時、`exit` は呼び出し元の PowerShell ホストごと終了させてしまうため
    # `return` を使う（このスクリプトブロックだけを抜ける）。$ErrorActionPreference も復元。
    $ErrorActionPreference = $PrevEAP
    return
}

# --- 新形式トークン（drl_）からサーバーURL自動抽出 ---
# トークン形式: drl_<base64url エンコードされたサーバーURL>_<ランダム hex>
if ($Token -match "^drl_(.+)_[0-9a-f]+$") {
    $B64Part = $Matches[1]
    try {
        # Base64URL -> 標準 Base64 に変換（- → +, _ → /）
        $StdBase64 = $B64Part -replace '-', '+' -replace '_', '/'
        # パディング追加
        switch ($StdBase64.Length % 4) {
            2 { $StdBase64 += "==" }
            3 { $StdBase64 += "=" }
        }
        $DecodedUrl = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($StdBase64))
        if ($DecodedUrl -match "^wss?://") {
            $ServerUrl = $DecodedUrl
        }
    } catch {
        # デコード失敗時はデフォルトURL使用
    }
}

# --- ヘッダー表示 ---
Write-Host ""
Write-Host "+--------------------------------------------------+" -ForegroundColor Blue
Write-Host "|  DevRelay Agent Installer (Windows)               |" -ForegroundColor Blue
Write-Host "+--------------------------------------------------+" -ForegroundColor Blue
Write-Host ""

# --- プロキシ設定プロンプト ---
# $env:DEVRELAY_PROXY が未設定の場合、対話的にプロキシ使用の有無を確認する
# Read-Host はパイプライン（irm | iex）中でもコンソールから読み取れる
# ※ 依存ツールチェック（pnpm 自動インストール）より前に実行する必要がある
if (-not $ProxyUrl) {
    $UseProxy = Read-Host "プロキシを使用しますか？ (y/N)"
    if ($UseProxy -match "^[Yy]") {
        $ProxyUrl = Read-Host "プロキシURL (例: http://proxy:8080)"
        if ($ProxyUrl) {
            Write-Host "  OK プロキシ: $ProxyUrl" -ForegroundColor Green
        }
    }
    Write-Host ""
}

# プロキシが設定されている場合、git/pnpm/npm でもプロキシを使うよう環境変数をセット
if ($ProxyUrl) {
    $env:HTTP_PROXY = $ProxyUrl
    $env:HTTPS_PROXY = $ProxyUrl
}

# 外部ファイルのダウンロード共通処理。
#
# PowerShell 5.1 の Invoke-WebRequest は **HTTP_PROXY / HTTPS_PROXY 環境変数を見ない**
# （システム＝IE のプロキシ設定を使う）。上で環境変数をセットしても、この後の
# Node 本体や node-pty prebuilt のダウンロードには一切効かないため、`-Proxy` を
# 明示的に渡す必要がある。これが無いと「プロキシを指定したのに Node が落ちてこない」
# という分かりにくい失敗になる（システムプロキシ未設定の端末で再現）。
function Invoke-DownloadFile {
    param(
        [Parameter(Mandatory = $true)][string] $Uri,
        [Parameter(Mandatory = $true)][string] $OutFile
    )
    $params = @{ Uri = $Uri; OutFile = $OutFile; UseBasicParsing = $true; ErrorAction = 'Stop' }
    if ($ProxyUrl) { $params['Proxy'] = $ProxyUrl }
    Invoke-WebRequest @params
}

# =============================================================================
# Step 1: 依存ツール確認
# =============================================================================
Write-Host "[1/6] 依存ツールを確認中..."

$Missing = 0

# Node.js チェック（未検出/バージョン不足なら公式バイナリを自動インストールする。
# Linux/macOS の install-agent.sh と同じ設計。node 無し端末で「案内文を読む前に
# ウィンドウが閉じる」問題への対処として、なるべく自動で解決を試みる）
function Install-PortableNode {
    $NodeDlVersion = "v20.20.0"
    $NodeArch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
    $NodeDir = Join-Path $ConfigDir "node"
    $NodeZipUrl = "https://nodejs.org/dist/$NodeDlVersion/node-$NodeDlVersion-win-$NodeArch.zip"

    if (-not (Test-Path (Join-Path $NodeDir "node.exe"))) {
        try {
            New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null
            $tmpZip = Join-Path $env:TEMP "devrelay-node-$NodeDlVersion-$NodeArch.zip"
            $tmpExtract = Join-Path $env:TEMP "devrelay-node-extract-$NodeDlVersion-$NodeArch"
            Write-Host "     ダウンロード: $NodeZipUrl"
            Invoke-DownloadFile -Uri $NodeZipUrl -OutFile $tmpZip
            if (Test-Path $tmpExtract) { Remove-Item $tmpExtract -Recurse -Force }
            Expand-Archive -Path $tmpZip -DestinationPath $tmpExtract -Force
            # Windows 版 zip は node-v20.20.0-win-x64\ という単一フォルダ直下に node.exe があり、
            # tar --strip-components=1 相当の処理が必要（bin/ は存在しない）
            $extractedRoot = Get-ChildItem -Path $tmpExtract -Directory | Select-Object -First 1
            if ($extractedRoot) {
                if (Test-Path $NodeDir) { Remove-Item $NodeDir -Recurse -Force }
                Move-Item -Path $extractedRoot.FullName -Destination $NodeDir -Force
            }
            Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue
            Remove-Item $tmpExtract -Recurse -Force -ErrorAction SilentlyContinue
        } catch {
            Write-Host "  X Node.js の自動インストールに失敗しました: $($_.Exception.Message)" -ForegroundColor Red
            return $null
        }
    }

    if (Test-Path (Join-Path $NodeDir "node.exe")) {
        return $NodeDir
    }
    return $null
}

$PortableNodeDir = $null
$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
$NodeMajor = 0
if ($NodeCmd) {
    $NodeVersion = (node -v) -replace '^v', ''
    $NodeMajor = [int]($NodeVersion.Split('.')[0])
}

if (-not $NodeCmd -or $NodeMajor -lt 20) {
    if ($NodeCmd) {
        Write-Host "  ! Node.js v$NodeVersion は古いバージョンです（20+ が必要）。自動インストールを試みます..." -ForegroundColor Yellow
    } else {
        Write-Host "  ! Node.js が見つかりません。自動インストールを試みます..." -ForegroundColor Yellow
    }
    $PortableNodeDir = Install-PortableNode
    if ($PortableNodeDir) {
        # PATH 先頭に追加（この後の pnpm 自動インストール・ビルドでも使われる）
        $env:Path = "$PortableNodeDir;$env:Path"
        $NodeCmd = Get-Command node -ErrorAction SilentlyContinue
        if ($NodeCmd) {
            $NodeVersion = (node -v) -replace '^v', ''
            Write-Host "  OK Node.js v$NodeVersion をインストールしました ($PortableNodeDir)" -ForegroundColor Green
        }
    }
    if (-not $NodeCmd) {
        Write-Host "  X Node.js 20 以上が必要です" -ForegroundColor Red
        Write-Host "    インストール: winget install OpenJS.NodeJS.LTS" -ForegroundColor Yellow
        Write-Host "    または: https://nodejs.org" -ForegroundColor Yellow
        $Missing++
    }
} else {
    Write-Host "  OK Node.js v$NodeVersion" -ForegroundColor Green
}

# git チェック
$GitCmd = Get-Command git -ErrorAction SilentlyContinue
if (-not $GitCmd) {
    Write-Host "  X git が必要です" -ForegroundColor Red
    Write-Host "    インストール: winget install Git.Git" -ForegroundColor Yellow
    $Missing++
} else {
    $GitVersion = (git --version) -replace 'git version ', ''
    Write-Host "  OK git $GitVersion" -ForegroundColor Green
}

# プロキシ指定時、npm にも proxy 設定を投入（HTTP_PROXY/HTTPS_PROXY 環境変数だけでは
# `npm install -g pnpm` が通らない環境向け）。npm が無いタイミングでは skip。
if ($ProxyUrl -and (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Host "  npm に proxy 設定を投入..." -ForegroundColor Yellow
    try {
        cmd /c "npm config set proxy `"$ProxyUrl`"" 2>$null
        cmd /c "npm config set https-proxy `"$ProxyUrl`"" 2>$null
    } catch {
        Write-Host "  WARNING: npm proxy 設定に失敗（続行）" -ForegroundColor Yellow
    }
}

# =============================================================================
# pnpm 解決ヘルパー群
# =============================================================================
# 背景（実測: 既存 Node v24.18.0 端末で `npm install -g pnpm` 成功直後に
# 「X pnpm が必要です」で中断）:
#   真因A: 従来は PATH を
#            $env:Path = (Machine PATH) + ";" + (User PATH)
#          とレジストリ値で丸ごと置き換えていた。プロセス PATH にしか無い
#          エントリ（fnm/nvm-windows/volta の shim、ポータブル Node、親シェルが
#          注入した npm prefix）が消える。補償の `%APPDATA%\npm` 追加は
#          `if ($PortableNodeDir)` の中にあり、Node が既にインストール済みの
#          端末では実行されない。npm のグローバル bin は `npm prefix -g` で
#          決まり、社内 .npmrc / NPM_CONFIG_PREFIX で既定以外に変更されている
#          場合があるのに、その場所を一度も問い合わせていなかった。
#   真因B: `cmd /c "npm install -g pnpm" 2>$null` の `2>$null` は PowerShell 側の
#          リダイレクトであり、$ErrorActionPreference="Stop" 下では stderr 1 行
#          ごとに NativeCommandError（終了エラー）が送出される（本ファイル
#          Invoke-LoggedCommand の注記と同じ落とし穴）。npm は成功時でも notice
#          を stderr に出すため、PATH 再解決と Get-Command を丸ごと飛ばして
#          空の catch {} に落ち、同じ症状になる。

<#
.SYNOPSIS
  プロセス PATH を「マージ」で更新する（従来のように置き換えない）。
.DESCRIPTION
  優先順は $Prepend > 既存のプロセス PATH > Machine PATH > User PATH。
  大文字小文字を無視して重複排除するが、比較キーだけ末尾の \ を落とし、
  PATH に格納する値は元のまま使う（"C:\" を "C:" に壊さないため）。
#>
function Update-ProcessPathMerged {
    param([string[]]$Prepend = @())

    $ordered = @()
    $ordered += $Prepend
    $ordered += ($env:Path -split ';')
    $ordered += ([Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';')
    $ordered += ([Environment]::GetEnvironmentVariable('Path', 'User') -split ';')

    $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    $result = New-Object System.Collections.Generic.List[string]
    foreach ($entry in $ordered) {
        if ([string]::IsNullOrWhiteSpace($entry)) { continue }
        $value = $entry.Trim().Trim('"')
        if ([string]::IsNullOrWhiteSpace($value)) { continue }
        $key = $value.TrimEnd('\')
        if ([string]::IsNullOrWhiteSpace($key)) { $key = $value }
        if ($seen.Add($key)) { [void]$result.Add($value) }
    }
    $env:Path = ($result -join ';')
}

<#
.SYNOPSIS
  npm のグローバル bin ディレクトリ候補を、権威的な順に列挙する。
.DESCRIPTION
  stderr のリダイレクトは cmd.exe 内部（2>NUL）で完結させる。PowerShell 側の
  `2>$null` は EAP=Stop 下で NativeCommandError を誘発するため使わない（真因B）。
#>
function Get-NpmGlobalBinCandidates {
    param([string]$PortableNodeDir)

    $dirs = @()

    # (1) npm 自身が持つ prefix。社内 .npmrc / NPM_CONFIG_PREFIX で変更されている
    #     場合はここだけが真の値になる。2 系統とも試す（片方が失敗しても続行）。
    foreach ($probe in @('npm prefix -g', 'npm config get prefix')) {
        try {
            $out = cmd /c "$probe 2>NUL"
            $prefix = (@($out) | Where-Object { $_ -and $_.Trim() } | Select-Object -Last 1)
            if ($prefix) {
                $prefix = $prefix.Trim()
                $dirs += $prefix
                $dirs += (Join-Path $prefix 'bin')
            }
        } catch { }
    }

    # (2) 既定・準既定の置き場
    if ($env:APPDATA)      { $dirs += (Join-Path $env:APPDATA 'npm') }
    if ($env:LOCALAPPDATA) { $dirs += (Join-Path $env:LOCALAPPDATA 'npm') }
    if ($env:LOCALAPPDATA) { $dirs += (Join-Path $env:LOCALAPPDATA 'pnpm') }  # corepack / pnpm standalone

    # (3) ポータブル Node と、現在解決されている node の隣（corepack shim はここに出る）
    if ($PortableNodeDir) { $dirs += $PortableNodeDir }
    $nodeSrc = Get-Command node -ErrorAction SilentlyContinue
    if ($nodeSrc -and $nodeSrc.Source) { $dirs += (Split-Path -Parent $nodeSrc.Source) }

    $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    $result = @()
    foreach ($d in $dirs) {
        if ([string]::IsNullOrWhiteSpace($d)) { continue }
        $t = $d.Trim().TrimEnd('\')
        if ($seen.Add($t)) { $result += $t }
    }
    return $result
}

<#
.SYNOPSIS
  候補ディレクトリから pnpm の実行ファイル（.cmd / .exe / .bat）を実ファイルで探す。
.DESCRIPTION
  `.ps1` は決して選ばない。ExecutionPolicy の影響を受ける上、#352 の
  「起動するが無音・$LASTEXITCODE も更新しない」事故の直接原因だったため。
  探索方針は agents/linux/src/services/update-script.ts の
  buildExecutableResolver()（明示パス優先 → .cmd → .exe）と揃えてある。
#>
function Resolve-PnpmExecutable {
    param([string[]]$Dirs)

    foreach ($dir in $Dirs) {
        if ([string]::IsNullOrWhiteSpace($dir)) { continue }
        foreach ($leaf in @('pnpm.cmd', 'pnpm.exe', 'pnpm.bat')) {
            try {
                $p = Join-Path $dir $leaf
                if (Test-Path -LiteralPath $p -PathType Leaf) { return $p }
            } catch {
                # 不正な文字を含むパス等。EAP=Stop でも次の候補へ進む
            }
        }
    }
    return $null
}

<#
.SYNOPSIS
  pnpm のバージョン文字列を取得する（.ps1 経路を通さない）。
.DESCRIPTION
  cmd.exe は .ps1 を実行対象にしないため、`cmd /c` 経由の呼び出しは
  ExecutionPolicy と pnpm.ps1 の無音問題（#352）を構造的に回避できる。
  取得できない場合も中断せず '(unknown)' を返す（ビルドログのヘッダ用途）。
#>
function Get-PnpmVersionString {
    param([string]$PnpmExe)

    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        if ($PnpmExe) { $out = cmd /c "`"$PnpmExe`" -v 2>NUL" }
        else          { $out = cmd /c "pnpm -v 2>NUL" }
        $line = (@($out) | Where-Object { $_ -and $_.Trim() } | Select-Object -Last 1)
        if ($line) { return $line.Trim() }
        return '(unknown)'
    } catch {
        return '(unknown)'
    } finally {
        $ErrorActionPreference = $prevEap
    }
}

# =============================================================================
# pnpm チェック（未インストールなら自動インストール）
# =============================================================================
$PnpmCmd = Get-Command pnpm -ErrorAction SilentlyContinue
$PnpmExe = $null          # 解決できた実体パス（診断・バージョン取得用）
$PnpmSearchDirs = @()

if (-not $PnpmCmd) {
    # Node.js がある場合のみ自動インストールを試みる
    if ($NodeCmd) {
        Write-Host "  pnpm をインストール中..." -ForegroundColor Yellow
        # 真因B 対策:
        #   (a) リダイレクトを cmd.exe 内部（2>&1）で完結させ、PowerShell に
        #       ErrorRecord を一切渡さない
        #   (b) 念のため EAP も一時的に Continue に落とし、finally で必ず戻す
        #   (c) 出力を捨てず変数に取り、末尾数行を表示（従来は 2>$null で全部捨てていた）
        $PrevEapLocal = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $NpmInstallOut = ''
        try {
            $NpmInstallOut = (cmd /c "npm install -g pnpm 2>&1" | Out-String)
        } catch {
            $NpmInstallOut = "EXCEPTION: $($_.Exception.Message)"
        } finally {
            $ErrorActionPreference = $PrevEapLocal
        }
        if ($NpmInstallOut) {
            ($NpmInstallOut.TrimEnd() -split '\r?\n') | Select-Object -Last 5 | ForEach-Object {
                if ($_.Trim()) { Write-Host "    $_" -ForegroundColor DarkGray }
            }
        }

        # --- PATH 再解決（置き換えではなくマージ）---
        # 1) npm のグローバル bin を権威的に特定し、pnpm.cmd/.exe を実ファイルで探す
        # 2) 見つかったディレクトリを PATH 先頭に足す（既存のプロセス PATH は保持）
        # 以降のステップ（Step 3 の `pnpm install` 等）は裸の `pnpm` を呼ぶため、
        # ここで必ず「裸の pnpm が解決できる」状態にしておく必要がある。
        $PnpmSearchDirs = Get-NpmGlobalBinCandidates -PortableNodeDir $PortableNodeDir
        $PnpmExe = Resolve-PnpmExecutable -Dirs $PnpmSearchDirs

        $Prepend = @()
        if ($PortableNodeDir) { $Prepend += $PortableNodeDir }
        if ($PnpmExe)         { $Prepend += (Split-Path -Parent $PnpmExe) }
        Update-ProcessPathMerged -Prepend $Prepend

        # PATHEXT に .CMD が無い端末では、ディレクトリを PATH に足しても裸の `pnpm` は
        # 解決されない（pnpm の実体は pnpm.cmd）。欠けていれば補う。
        if ($env:PATHEXT -and ($env:PATHEXT -notmatch '(^|;)\.CMD(;|$)')) {
            $env:PATHEXT = "$env:PATHEXT;.CMD"
        }

        $PnpmCmd = Get-Command pnpm -ErrorAction SilentlyContinue
        if (-not $PnpmCmd -and $PnpmExe) {
            # 実ファイルはあるのに裸で解決できない病的な端末向けの最後の一手
            $PnpmCmd = Get-Command $PnpmExe -ErrorAction SilentlyContinue
        }
    }
    if (-not $PnpmCmd) {
        # --- 実行可能な診断（従来は「npm install -g pnpm」としか出さず、
        #     すでにインストールに成功しているユーザーを誤誘導していた）---
        $NpmPrefixShown = '(取得できませんでした)'
        try {
            $p = (cmd /c "npm prefix -g 2>NUL" | Where-Object { $_ -and $_.Trim() } | Select-Object -Last 1)
            if ($p) { $NpmPrefixShown = $p.Trim() }
        } catch { }

        Write-Host "  X pnpm を PATH 上で解決できませんでした" -ForegroundColor Red
        Write-Host "    npm グローバル prefix: $NpmPrefixShown" -ForegroundColor Yellow
        Write-Host "    探索したディレクトリ:" -ForegroundColor Yellow
        foreach ($d in $PnpmSearchDirs) {
            $mark = '(ディレクトリが存在しません)'
            try {
                if (Test-Path -LiteralPath $d) {
                    $mark = 'pnpm 無し'
                    foreach ($leaf in @('pnpm.cmd', 'pnpm.exe', 'pnpm.bat')) {
                        if (Test-Path -LiteralPath (Join-Path $d $leaf) -PathType Leaf) { $mark = "$leaf あり"; break }
                    }
                }
            } catch { $mark = '(確認失敗)' }
            Write-Host "      $d  [$mark]" -ForegroundColor DarkGray
        }
        Write-Host "    対処:" -ForegroundColor Yellow
        Write-Host "      1) 新しい PowerShell ウィンドウを開いて pnpm -v を確認し、通るならそのウィンドウで再実行" -ForegroundColor Green
        Write-Host "      2) 上の一覧に『pnpm.cmd あり』の行があれば、同じウィンドウで PATH に足して再実行:" -ForegroundColor Green
        Write-Host "         `$env:Path = `"<そのディレクトリ>;`$env:Path`"" -ForegroundColor Green
        Write-Host "      3) どこにも無い場合は npm install -g pnpm を手動実行し、出力に出た場所を確認してください" -ForegroundColor Green
        Write-Host "      ※ setx PATH `"%PATH%;...`" は 1024 文字で切り詰められ PATH を破壊するため使わないでください" -ForegroundColor Yellow
        $Missing++
    } else {
        if (-not $PnpmExe) { $PnpmExe = $PnpmCmd.Source }
        $PnpmVersion = Get-PnpmVersionString -PnpmExe $PnpmExe
        Write-Host "  OK pnpm $PnpmVersion (自動インストール: $PnpmExe)" -ForegroundColor Green
    }
} else {
    # 既に PATH 上で解決できている場合は PATH を一切触らない（最小変更・最小リスク）。
    # バージョン取得だけ .ps1 経路を避ける（#352）。
    $PnpmProbe = Get-Command pnpm.cmd -ErrorAction SilentlyContinue
    if (-not $PnpmProbe) { $PnpmProbe = Get-Command pnpm.exe -ErrorAction SilentlyContinue }
    if ($PnpmProbe) { $PnpmExe = $PnpmProbe.Source }
    $PnpmVersion = Get-PnpmVersionString -PnpmExe $PnpmExe
    Write-Host "  OK pnpm $PnpmVersion" -ForegroundColor Green
}

# プロキシ指定時、pnpm にも proxy 設定を投入（環境変数だけでは `pnpm install` が拾わない
# 環境への対策。pnpm 検出/インストール完了直後に実行する）。
if ($ProxyUrl -and $PnpmCmd) {
    Write-Host "  pnpm に proxy 設定を投入..." -ForegroundColor Yellow
    try {
        cmd /c "pnpm config set proxy `"$ProxyUrl`"" 2>$null
        cmd /c "pnpm config set https-proxy `"$ProxyUrl`"" 2>$null
    } catch {
        Write-Host "  WARNING: pnpm proxy 設定に失敗（続行）" -ForegroundColor Yellow
    }
}

# AI CLI チェック（任意）
# Claude Code は必須ではなく、claude / gemini / codex / aider / devin のいずれか
# 1 つあれば動作する（どれも無くても Agent 自体は起動でき、後からインストールすれば
# 起動時の自動検出が config に追加する）。
#
# 検出前に PATH をレジストリ（Machine + User）から読み直し、既知のインストール先も足す。
# devin / claude を入れた直後の同じ PowerShell でインストーラを実行すると、このプロセスの
# $env:Path には新しい PATH が反映されておらず Get-Command が失敗する → config.yaml に
# `default: claude` が書かれ、Devin 専用端末で `a 1` しないと devin が選ばれなかった。
$RegistryPath = @(
    [Environment]::GetEnvironmentVariable('Path', 'Machine'),
    [Environment]::GetEnvironmentVariable('Path', 'User')
) | Where-Object { $_ }
$KnownAiDirs = @()
if ($env:USERPROFILE)  { $KnownAiDirs += "$env:USERPROFILE\.local\bin" }
if ($env:APPDATA)      { $KnownAiDirs += "$env:APPDATA\npm" }
if ($env:LOCALAPPDATA) { $KnownAiDirs += "$env:LOCALAPPDATA\Programs\devin"; $KnownAiDirs += "$env:LOCALAPPDATA\Programs\claude" }
$KnownAiDirs = @($KnownAiDirs | Where-Object { Test-Path -LiteralPath $_ })
$PathParts = New-Object System.Collections.Generic.List[string]
foreach ($p in (@($env:Path) + $RegistryPath + $KnownAiDirs)) {
    foreach ($part in ($p -split ';')) {
        if ($part -and -not $PathParts.Contains($part)) { $PathParts.Add($part) }
    }
}
$env:Path = $PathParts -join ';'

$ClaudeCmd = Get-Command claude -ErrorAction SilentlyContinue
if (-not $ClaudeCmd) {
    # Claude Code が無くても他の AI CLI があれば続行する
    $OtherAiTools = @()
    foreach ($tool in @('gemini', 'codex', 'aider', 'devin', 'opencode')) {
        if (Get-Command $tool -ErrorAction SilentlyContinue) {
            $OtherAiTools += $tool
        }
    }
    if ($OtherAiTools.Count -gt 0) {
        Write-Host "  ! Claude Code 未検出（検出された AI ツール: $($OtherAiTools -join ', ')）" -ForegroundColor Yellow
        Write-Host "    Claude Code が必要な場合は後から: irm https://claude.ai/install.ps1 | iex" -ForegroundColor Yellow
    } else {
        Write-Host "  ! AI CLI が見つかりません（claude / gemini / codex / aider / devin / opencode）" -ForegroundColor Yellow
        Write-Host "    Agent はインストールしますが、AI ツールを後からインストールしてください。" -ForegroundColor Yellow
        Write-Host "    例: irm https://claude.ai/install.ps1 | iex" -ForegroundColor Yellow
        Write-Host "    ※ Agent 起動時の自動検出が、後からインストールした AI CLI を config に追加します。" -ForegroundColor Yellow
    }
} else {
    Write-Host "  OK Claude Code" -ForegroundColor Green
}

# 不足ツールがあれば終了
if ($Missing -gt 0) {
    Write-Host ""
    Write-Host "上記 $Missing 件のツールをインストールしてから再実行してください。" -ForegroundColor Red
    Write-Host "インストールを中断しました。" -ForegroundColor Red
    $ErrorActionPreference = $PrevEAP
    return
}

Write-Host "OK 依存ツール OK" -ForegroundColor Green
Write-Host ""

# =============================================================================
# プロキシのバイパス対象（noProxy）の決定
# =============================================================================
# config.yaml に proxy.url を書くと、AI CLI の外向き通信だけでなく **Server への
# WebSocket 接続もプロキシ経由になる**（agents/*/src/services/connection.ts）。
# 社内に Server を立てている場合、社内プロキシは社内アドレスへ到達できないのが通常なので、
# プロキシを指定した途端に Agent が Server に接続できなくなる。
# サーバーへ直結できるなら Server 宛だけバイパスする（直結できるなら常に直結が有利）。
# $env:DEVRELAY_NO_PROXY で明示指定も可能（カンマ区切り。NO_PROXY 記法）。
$NoProxyList = $env:DEVRELAY_NO_PROXY
if ($ProxyUrl -and -not $NoProxyList) {
    $ServerHostName = ""
    try { $ServerHostName = ([Uri]$ServerUrl).Host } catch { $ServerHostName = "" }
    if ($ServerHostName) {
        $HealthProbeUrl = ($ServerUrl -replace '^wss://', 'https://' -replace '^ws://', 'http://' -replace '/ws/agent$', '') + "/health"
        $PrevDefaultProxy = [System.Net.WebRequest]::DefaultWebProxy
        try {
            # Invoke-WebRequest は HTTP_PROXY 環境変数ではなくシステムプロキシを見るため、
            # 直結の可否を見るには DefaultWebProxy を一時的に外す必要がある
            [System.Net.WebRequest]::DefaultWebProxy = $null
            $null = Invoke-WebRequest -Uri $HealthProbeUrl -UseBasicParsing -TimeoutSec 10 -ErrorAction Stop
            $NoProxyList = $ServerHostName
            Write-Host "  OK サーバーに直結できるため $ServerHostName はプロキシをバイパスします" -ForegroundColor Green
        } catch {
            Write-Host "  ! サーバーへ直結できないため、サーバー宛もプロキシ経由にします" -ForegroundColor Yellow
        } finally {
            [System.Net.WebRequest]::DefaultWebProxy = $PrevDefaultProxy
        }
    }
}

# config.yaml の proxy セクションを組み立てる（noProxy は YAML 配列で出力）
function Get-ProxyYamlBlock {
    $lines = @("proxy:", "  url: `"$ProxyUrl`"")
    if ($NoProxyList) {
        $lines += "  noProxy:"
        foreach ($entry in ($NoProxyList -split '[,\s]+' | Where-Object { $_ })) {
            $lines += "    - `"$entry`""
        }
    }
    return ($lines -join "`n")
}

# =============================================================================
# トークン事前検証
# =============================================================================
# サーバーに問い合わせて、トークンが別のマシンに割り当て済みでないか確認する
# 仮名（agent-*）でないマシン名が登録されていて、現在のマシンと異なる場合は中断
if (-not $Force) {
    # WebSocket URL → HTTP URL に変換して API ベース URL を構築
    $ApiBaseUrl = $ServerUrl -replace '^wss://', 'https://' -replace '^ws://', 'http://' -replace '/ws/agent$', ''

    Write-Host "トークンを検証中..."

    try {
        $ValidateBody = @{ token = $Token } | ConvertTo-Json
        $ValidateResponse = Invoke-RestMethod -Uri "$ApiBaseUrl/api/public/validate-token" `
            -Method Post `
            -ContentType "application/json" `
            -Body $ValidateBody `
            -ErrorAction Stop

        if (-not $ValidateResponse.valid) {
            Write-Host ""
            Write-Host "X エラー: 無効なトークンです" -ForegroundColor Red
            Write-Host "  WebUI で正しいトークンを確認してください。"
            Write-Host "インストールを中断しました。" -ForegroundColor Red
            $ErrorActionPreference = $PrevEAP
            return
        }

        if ($ValidateResponse.valid -and -not $ValidateResponse.provisional) {
            # 仮名でないマシン名が登録されている場合、現在のマシンと比較
            $CurrentMachineName = "$env:COMPUTERNAME/$env:USERNAME"
            if ($ValidateResponse.machineName -ne $CurrentMachineName) {
                Write-Host ""
                Write-Host "X エラー: このトークンは別のエージェントに割り当て済みです" -ForegroundColor Red
                Write-Host ""
                Write-Host "  トークンのエージェント名:  $($ValidateResponse.machineName)" -ForegroundColor Yellow
                Write-Host "  このマシンの名前:          $CurrentMachineName" -ForegroundColor Yellow
                Write-Host ""
                Write-Host "  WebUI で新しいエージェントを作成するか、"
                Write-Host '  強制インストールする場合は $env:DEVRELAY_FORCE="true" を設定してください。'
                Write-Host ""
                Write-Host '  例: $env:DEVRELAY_TOKEN="..."; $env:DEVRELAY_FORCE="true"; irm ... | iex' -ForegroundColor Green
                Write-Host ""
                Write-Host "インストールを中断しました。" -ForegroundColor Red
                $ErrorActionPreference = $PrevEAP
                return
            }
        }

        Write-Host "  OK トークン検証OK" -ForegroundColor Green
    } catch {
        # サーバーに接続できない場合はインストールを中断
        Write-Host ""
        Write-Host "X エラー: サーバーに接続できません" -ForegroundColor Red
        Write-Host ""
        Write-Host "  サーバー: $ApiBaseUrl" -ForegroundColor Yellow
        if ($ProxyUrl) {
            Write-Host "  プロキシ: $ProxyUrl" -ForegroundColor Yellow
            Write-Host ""
            Write-Host "  プロキシURLが正しいか確認してください。"
        }
        Write-Host ""
        Write-Host '  強制インストールする場合は $env:DEVRELAY_FORCE="true" を設定してください。'
        Write-Host ""
        Write-Host "インストールを中断しました。" -ForegroundColor Red
        $ErrorActionPreference = $PrevEAP
        return
    }
}
Write-Host ""

# =============================================================================
# ネイティブコマンド実行ヘルパー（#328）
# =============================================================================
# PowerShell 固有の落とし穴 2 つに同時に対処する:
#  (1) ネイティブコマンド（pnpm/git/npm）は非ゼロ終了しても例外を投げない。
#      $ErrorActionPreference="Stop" でも try/catch では絶対に捕まらないため、
#      $LASTEXITCODE を戻り値として返し、呼び出し側で必ず判定する。
#  (2) $ErrorActionPreference="Stop" のままネイティブコマンドの stderr を
#      リダイレクト（2>&1 / 2>$null）すると、stderr 1 行ごとに NativeCommandError が
#      「終了エラー」として送出される（Windows PowerShell 5.1 / PowerShell 7.0-7.1）。
#      pnpm は進捗を stderr に出すため、成功していても catch に飛んでしまう。
#      実行中だけ Continue に落とし、finally で必ず元に戻す。
function Invoke-LoggedCommand {
    param(
        [Parameter(Mandatory = $true)][string]$Label,
        [Parameter(Mandatory = $true)][scriptblock]$Command,
        [Parameter(Mandatory = $true)][string]$LogFile
    )

    # `e は PowerShell 7 専用のエスケープなので 5.1 互換のため [char]27 を使う
    $esc = [char]27
    $prevEap = $ErrorActionPreference
    $writer = $null
    $code = 0

    try {
        # 1 コマンドにつきハンドル 1 本。AutoFlush でハング時も途中まで残る
        $writer = New-Object System.IO.StreamWriter($LogFile, $true)
        $writer.AutoFlush = $true
        $writer.WriteLine("")
        $writer.WriteLine("===== [$((Get-Date).ToString('yyyy-MM-dd HH:mm:ss'))] $Label =====")
    } catch {
        # ログが開けなくてもインストール自体は続行する
        $writer = $null
    }

    $ErrorActionPreference = "Continue"
    # コマンドが見つからない場合 $LASTEXITCODE は更新されず前回値が残るためリセット
    $global:LASTEXITCODE = 0
    try {
        & $Command 2>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.ErrorRecord]) {
                $line = $_.ToString()
            } else {
                $line = [string]$_
            }
            $line = $line -replace "$esc\[[0-9;?]*[A-Za-z]", ""
            # 会社 private リポジトリ clone 対応サイクル: install-build.log への保険（通常経路では
            # PAT はここに現れない設計だが、想定外の git メッセージに備えた最後の防御線）
            $line = Redact-Secrets $line
            Write-Host "    $line"
            if ($writer) { $writer.WriteLine($line) }
        }
        # $LASTEXITCODE はパイプラインを通しても cmdlet に上書きされない
        $code = $LASTEXITCODE
    } catch {
        $line = "EXCEPTION: $($_.Exception.Message)"
        Write-Host "    $line" -ForegroundColor Yellow
        if ($writer) { $writer.WriteLine($line) }
        $code = 1
    } finally {
        $ErrorActionPreference = $prevEap
    }

    if ($null -eq $code) { $code = 0 }
    if ($writer) {
        $writer.WriteLine("----- exit code: $code -----")
        $writer.Close()
    }
    return $code
}

# =============================================================================
# Step 2: リポジトリ取得
# =============================================================================
Write-Host "[2/6] リポジトリを取得中..."

# ディレクトリ作成
New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
New-Item -ItemType Directory -Path $BinDir -Force | Out-Null

# ビルドログを毎回作り直す（前回実行のログと混ざらないように、#328）
$BuildLogHeader = @(
    "DevRelay Agent install build log",
    "date      : $((Get-Date).ToString('yyyy-MM-dd HH:mm:ss'))",
    "machine   : $env:COMPUTERNAME/$env:USERNAME",
    "agentDir  : $AgentDir",
    "node      : $(if ($NodeCmd) { (node -v) } else { 'n/a' })",
    "pnpm      : $PnpmVersion",
    "proxy     : $(if ($ProxyUrl) { $ProxyUrl } else { '(none)' })",
    "psVersion : $($PSVersionTable.PSVersion)"
)
Set-Content -LiteralPath $BuildLog -Value $BuildLogHeader -Encoding UTF8

if ($RepoUrlExplicit -and (-not $RepoToken)) {
    # 読取PATのサーバー配布サイクル: 手入力 PAT が無ければ、まずサーバーからの取得を試みる
    # （$ApiBaseUrl は $Force 時は未定義のことがあるため、ここで改めて算出する。この時点で
    # $Token は必須チェック済みなので非空が保証されている）
    $RepoAuthApiBase = $ServerUrl -replace '^wss://', 'https://' -replace '^ws://', 'http://' -replace '/ws/agent$', ''
    Get-ServerRepoAuth -ApiBaseUrl $RepoAuthApiBase -MachineToken $Token
    if ($script:ServerRepoHeader) {
        Write-Host "  サーバーから読取PATを取得しました（手入力不要）" -ForegroundColor Green
    } else {
        $RepoToken = Read-RepoToken
    }
}

if (Test-Path (Join-Path $AgentDir ".git")) {
    # 既存なら最新に更新（失敗しても致命的ではないので警告のみ）
    Write-Host "  既存のリポジトリを更新中..."
    # 会社 private リポジトリ clone 対応サイクル: $env:DEVRELAY_REPO_URL で clone 先が変わっていれば
    # origin を張り替え、PAT も .git\config に反映する（.git の有無だけで「流用」判定していた従来
    # ロジックのままだと、既存機で URL を変えても古い origin から pull し続けてしまう）
    Reconcile-Remote -RepoUrl $RepoUrl -AgentDir $AgentDir
    if ($script:ServerRepoHeader) {
        Write-RepoAuthHeader -RepoUrl $RepoUrl -HeaderValue $script:ServerRepoHeader -AgentDir $AgentDir
    } else {
        Write-RepoAuth -RepoUrl $RepoUrl -Pat $RepoToken -AgentDir $AgentDir
    }
    Push-Location $AgentDir
    # 前回の install が lockfile を書き換えている場合、その変更は git pull では
    # 復元されない（取り込むコミット側が lockfile を変更していなければ競合せず、
    # ローカルの改変がそのまま残る）。設定（overrides 等）と不一致になると
    # --frozen-lockfile が ERR_PNPM_LOCKFILE_CONFIG_MISMATCH で落ち続けるため、
    # 毎回コミット済みの状態へ戻す。lockfile はリポジトリが唯一の情報源。
    $null = Invoke-LoggedCommand -Label "git checkout -- pnpm-lock.yaml" -Command { git checkout -- pnpm-lock.yaml } -LogFile $BuildLog
    $PullCode = Invoke-LoggedCommand -Label "git pull" -Command { git pull --quiet } -LogFile $BuildLog
    Pop-Location
    if ($PullCode -ne 0) {
        Write-Host "  WARNING: git pull に失敗しました (exit $PullCode)。既存のコードで続行します" -ForegroundColor Yellow
        $pullLogTail = (Get-Content -LiteralPath $BuildLog -Tail 20 -ErrorAction SilentlyContinue) -join "`n"
        if (Test-RepoAuthFailure $pullLogTail) {
            Write-Host '  INFO: PAT の期限切れ・権限不足の可能性があります。$env:DEVRELAY_REPO_AUTH_ONLY="1" で再実行して PAT を更新してください' -ForegroundColor Yellow
        }
    }
} else {
    # 新規 clone
    Write-Host "  クローン中... (初回は時間がかかります)"
    if ($RepoToken) {
        # PAT を argv に載せないため、git clone には env 経由（GIT_CONFIG_COUNT/KEY/VALUE）で
        # 一時的に渡す。これは clone 先リポジトリの .git\config には自動で永続化されないため、
        # clone 成功後に Write-RepoAuth で明示的に書き込む。
        $headerB64 = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes("x-access-token:$RepoToken"))
        $env:GIT_CONFIG_COUNT = "1"
        $env:GIT_CONFIG_KEY_0 = "http.$RepoUrl.extraHeader"
        $env:GIT_CONFIG_VALUE_0 = "Authorization: Basic $headerB64"
        $CloneCode = Invoke-LoggedCommand -Label "git clone" -Command { git clone --quiet --depth 1 $RepoUrl $AgentDir } -LogFile $BuildLog
        Remove-Item Env:GIT_CONFIG_COUNT -ErrorAction SilentlyContinue
        Remove-Item Env:GIT_CONFIG_KEY_0 -ErrorAction SilentlyContinue
        Remove-Item Env:GIT_CONFIG_VALUE_0 -ErrorAction SilentlyContinue
    } elseif ($script:ServerRepoHeader) {
        # 読取PATのサーバー配布サイクル: サーバーから取得した header 値（すでに "Authorization:
        # Basic ..." 形式）をそのまま env 経由で一時注入する
        $env:GIT_CONFIG_COUNT = "1"
        $env:GIT_CONFIG_KEY_0 = "http.$RepoUrl.extraHeader"
        $env:GIT_CONFIG_VALUE_0 = $script:ServerRepoHeader
        $CloneCode = Invoke-LoggedCommand -Label "git clone" -Command { git clone --quiet --depth 1 $RepoUrl $AgentDir } -LogFile $BuildLog
        Remove-Item Env:GIT_CONFIG_COUNT -ErrorAction SilentlyContinue
        Remove-Item Env:GIT_CONFIG_KEY_0 -ErrorAction SilentlyContinue
        Remove-Item Env:GIT_CONFIG_VALUE_0 -ErrorAction SilentlyContinue
    } else {
        $CloneCode = Invoke-LoggedCommand -Label "git clone" -Command { git clone --quiet --depth 1 $RepoUrl $AgentDir } -LogFile $BuildLog
    }
    if (($CloneCode -ne 0) -or (-not (Test-Path (Join-Path $AgentDir "package.json")))) {
        Write-Host ""
        Write-Host "X エラー: リポジトリの取得に失敗しました (git clone exit $CloneCode)" -ForegroundColor Red
        Write-Host "  URL:      $(Format-RepoUrlForDisplay $RepoUrl)" -ForegroundColor Yellow
        Write-Host "  ログ:     $BuildLog" -ForegroundColor Yellow
        if ($ProxyUrl) {
            Write-Host "  プロキシ: $ProxyUrl （URL が正しいか確認してください）" -ForegroundColor Yellow
        } else {
            Write-Host '  プロキシ環境の場合は $env:DEVRELAY_PROXY="http://proxy:8080" を指定して再実行してください。' -ForegroundColor Yellow
        }
        Write-Host "インストールを中断しました。" -ForegroundColor Red
        $RepoToken = $null
        $env:DEVRELAY_REPO_URL = $null
        $env:DEVRELAY_REPO_TOKEN = $null
        $ErrorActionPreference = $PrevEAP
        return
    }
    if ($script:ServerRepoHeader) {
        Write-RepoAuthHeader -RepoUrl $RepoUrl -HeaderValue $script:ServerRepoHeader -AgentDir $AgentDir
    } else {
        Write-RepoAuth -RepoUrl $RepoUrl -Pat $RepoToken -AgentDir $AgentDir
    }
}

Write-Host "OK リポジトリ取得完了" -ForegroundColor Green
Write-Host ""

# =============================================================================
# Step 3: ビルド
# =============================================================================
Write-Host "[3/6] ビルド中..."

Write-Host "  ビルドログ: $BuildLog" -ForegroundColor DarkGray
Push-Location $AgentDir

Write-Host "  依存関係をインストール中..."
# --ignore-scripts: Electron 等の postinstall をスキップ（CLI Agent には不要）
# 企業ネットワークで Electron バイナリ取得が ECONNRESET で失敗する問題を回避
# --filter "$AgentFilter": Agent パッケージ + その依存のみに絞る（#cmurfdjgu0b2rjhjhjqdo4zux 案2）。
# モノレポ全体を対象にした素の install は Electron/Prisma/Vite/React まで取得してしまう
# （実測: 全体 1073MiB に対し agent+shared 相当は 304MiB・258/1153 パッケージ）。
# 2 段階フォールバック（#328 の 3 段から filter 常時付与に変更。前段が非ゼロ終了したときだけ次に進む）:
#   1. lockfile 固定（従来の第一候補・成功すればここで終わる）
#   2. lockfile 固定なし（lockfile ズレ対策。従来 catch で走っていた方）
# どちらの段でも filter は外さない（外すと失敗時にだけ全部入りに戻り、絞り込みの効果が消える）。
# 旧 tier3「lockfile 固定なし + filter」は tier2 と同一コマンドになるため統合（3 段 → 2 段）。
$InstallOk = $false
$InstallTiers = @(
    @{ Label = "pnpm install --filter $AgentFilter --frozen-lockfile --ignore-scripts";
       Command = { pnpm install --filter "$AgentFilter" --frozen-lockfile --ignore-scripts } },
    @{ Label = "pnpm install --filter $AgentFilter --ignore-scripts";
       Command = { pnpm install --filter "$AgentFilter" --ignore-scripts } }
)
foreach ($tier in $InstallTiers) {
    Write-Host "  > $($tier.Label)" -ForegroundColor DarkGray
    $InstallCode = Invoke-LoggedCommand -Label $tier.Label -Command $tier.Command -LogFile $BuildLog
    if ($InstallCode -eq 0) { $InstallOk = $true; break }
    Write-Host "  ! 失敗 (exit $InstallCode) — 次の方法を試します" -ForegroundColor Yellow
}

if (-not $InstallOk) {
    Pop-Location
    Write-Host ""
    Write-Host "X エラー: 依存関係のインストールに失敗しました" -ForegroundColor Red
    Write-Host ""
    Write-Host "  ログ末尾 (最新 30 行):" -ForegroundColor Yellow
    Get-Content -LiteralPath $BuildLog -Tail 30 | ForEach-Object { Write-Host "    $_" -ForegroundColor DarkGray }
    Write-Host ""
    Write-Host "  全文ログ: $BuildLog" -ForegroundColor Yellow
    if ($ProxyUrl) {
        Write-Host "  プロキシ: $ProxyUrl （URL が正しいか確認してください）" -ForegroundColor Yellow
    } else {
        Write-Host '  プロキシ環境の場合は $env:DEVRELAY_PROXY="http://proxy:8080" を指定して再実行してください。' -ForegroundColor Yellow
    }
    Write-Host ""
    Write-Host "  手動で切り分ける場合:" -ForegroundColor Yellow
    Write-Host "    cd `"$AgentDir`"" -ForegroundColor Green
    Write-Host "    pnpm install --filter `"$AgentFilter`" --ignore-scripts" -ForegroundColor Green
    Write-Host "    # それでも通らない場合（filter 自体が壊れている可能性）:" -ForegroundColor DarkGray
    Write-Host "    pnpm install --ignore-scripts" -ForegroundColor Green
    Write-Host ""
    Write-Host "  ※ 自動起動の登録と Agent の起動は行っていません。" -ForegroundColor Yellow
    Write-Host "     解消後にワンライナーをもう一度実行してください。" -ForegroundColor Yellow
    Write-Host "インストールを中断しました。" -ForegroundColor Red
    $ErrorActionPreference = $PrevEAP
    return
}

# 端末インタフェースモード用に PTY プリビルドを取得
# @homebridge/node-pty-prebuilt-multiarch は Windows/macOS/Linux のプリビルドを同梱
# 失敗しても fatal にしない（端末モードのみ無効化、他機能は動作継続）
Write-Host "  PTY prebuilt binary を取得中..."
# 引数は引用符で囲む: PowerShell の `@homebridge` を splat operator として誤解釈されないように
$RebuildCode = Invoke-LoggedCommand -Label "pnpm rebuild @homebridge/node-pty-prebuilt-multiarch" `
    -Command { pnpm rebuild "@homebridge/node-pty-prebuilt-multiarch" } -LogFile $BuildLog
if ($RebuildCode -ne 0) {
    Write-Host "  WARNING: pnpm rebuild に失敗しました (exit $RebuildCode) — 端末モードのみ無効、続行します" -ForegroundColor Yellow
}

# pnpm rebuild が Windows で conpty.node を配置しない既知問題のフォールバック
# build/Release/conpty.node が無ければ GitHub Releases から ABI 別 tarball を手動展開
$ptyDirs = Get-ChildItem -Path "$AgentDir\node_modules\.pnpm" -Filter "@homebridge+node-pty-prebuilt-multiarch@*" -Directory -ErrorAction SilentlyContinue
foreach ($d in $ptyDirs) {
    $verMatch = [regex]::Match($d.Name, '@([0-9.]+)$')
    if (-not $verMatch.Success) { continue }
    $version = $verMatch.Groups[1].Value
    $ptyPkg = Join-Path $d.FullName "node_modules\@homebridge\node-pty-prebuilt-multiarch"
    if (-not (Test-Path "$ptyPkg\build\Release\conpty.node")) {
        $abi = & node -e "process.stdout.write(process.versions.modules)"
        $url = "https://github.com/homebridge/node-pty-prebuilt-multiarch/releases/download/v$version/node-pty-prebuilt-multiarch-v$version-node-v$abi-win32-x64.tar.gz"
        $tmp = "$env:TEMP\node-pty-prebuild-$abi.tar.gz"
        Write-Host "  conpty.node が見つかりません。手動 download: $url"
        try {
            Invoke-DownloadFile -Uri $url -OutFile $tmp
            # Windows 10+ 内蔵の tar コマンドで展開
            & tar -xzf $tmp -C $ptyPkg
            Remove-Item $tmp -Force
            if (Test-Path "$ptyPkg\build\Release\conpty.node") {
                Write-Host "  ✅ conpty.node 取得成功" -ForegroundColor Green
            } else {
                Write-Host "  ⚠️ conpty.node が展開後も見つかりません（端末モードは動作しません）" -ForegroundColor Yellow
            }
        } catch {
            Write-Host "  ⚠️ 手動 download 失敗: $($_.Exception.Message)（端末モードは動作しません）" -ForegroundColor Yellow
        }
    }
}

Write-Host "  shared パッケージをビルド中..."
$SharedBuildCode = Invoke-LoggedCommand -Label "pnpm --filter @devrelay/shared build" `
    -Command { pnpm --filter "@devrelay/shared" build } -LogFile $BuildLog

Write-Host "  Agent をビルド中..."
$AgentBuildCode = Invoke-LoggedCommand -Label "pnpm --filter $AgentPkg build" `
    -Command { pnpm --filter "$AgentPkg" build } -LogFile $BuildLog

Pop-Location

# --- ビルド成果物の検証（#328）---
# 終了コードだけでは拾えないケース（tsc が 0 を返したのに出力が無い、途中で
# プロセスが強制終了された等）に備えて実ファイルの存在を必ず確認する。
# ここを通過して初めて config.yaml 生成・自動起動登録・Agent 起動へ進む。
$SharedExists = Test-Path $SharedEntry
$AgentExists = Test-Path $AgentEntry
if (($SharedBuildCode -ne 0) -or ($AgentBuildCode -ne 0) -or (-not $SharedExists) -or (-not $AgentExists)) {
    Write-Host ""
    Write-Host "X エラー: ビルドに失敗しました（Agent の実行ファイルが生成されていません）" -ForegroundColor Red
    Write-Host ""
    Write-Host "  shared build 終了コード: $SharedBuildCode  (dist 存在: $SharedExists)" -ForegroundColor Yellow
    Write-Host "  agent  build 終了コード: $AgentBuildCode  (dist 存在: $AgentExists)" -ForegroundColor Yellow
    Write-Host "  期待するファイル: $AgentEntry" -ForegroundColor Yellow
    Write-Host ""
    Write-Host "  ログ末尾 (最新 30 行):" -ForegroundColor Yellow
    Get-Content -LiteralPath $BuildLog -Tail 30 | ForEach-Object { Write-Host "    $_" -ForegroundColor DarkGray }
    Write-Host ""
    Write-Host "  全文ログ: $BuildLog" -ForegroundColor Yellow
    Write-Host ""
    Write-Host "  手動で切り分ける場合:" -ForegroundColor Yellow
    Write-Host "    cd `"$AgentDir`"" -ForegroundColor Green
    Write-Host "    pnpm install --filter `"$AgentFilter`" --ignore-scripts" -ForegroundColor Green
    Write-Host "    pnpm --filter @devrelay/shared build" -ForegroundColor Green
    Write-Host "    pnpm --filter $AgentPkg build" -ForegroundColor Green
    Write-Host ""
    Write-Host "  ※ 自動起動の登録と Agent の起動は行っていません（起動しても即座に" -ForegroundColor Yellow
    Write-Host "     MODULE_NOT_FOUND で落ちるだけのため）。" -ForegroundColor Yellow
    Write-Host "     解消後にワンライナーをもう一度実行してください。" -ForegroundColor Yellow
    Write-Host "インストールを中断しました。" -ForegroundColor Red
    $ErrorActionPreference = $PrevEAP
    return
}

Write-Host "OK ビルド完了" -ForegroundColor Green
Write-Host ""

# =============================================================================
# Step 4: config.yaml 生成
# =============================================================================
Write-Host "[4/6] 設定ファイルを生成中..."

$MachineName = "$env:COMPUTERNAME/$env:USERNAME"

if (Test-Path $ConfigFile) {
    Write-Host "  WARNING: config.yaml が既に存在します。トークン・サーバーURL・マシン名を更新します" -ForegroundColor Yellow
    # 既存ファイルのトークンを更新
    $Content = Get-Content $ConfigFile -Raw
    if ($Content -match "(?m)^token:") {
        $Content = $Content -replace '(?m)^token:.*', "token: `"$Token`""
    } else {
        $Content += "`ntoken: `"$Token`""
    }
    # serverUrl も更新（トークンから抽出した URL、またはデフォルト wss://devrelay.io/ws/agent）
    if ($Content -match "(?m)^serverUrl:") {
        $Content = $Content -replace '(?m)^serverUrl:.*', "serverUrl: `"$ServerUrl`""
    } else {
        $Content += "`nserverUrl: `"$ServerUrl`""
    }
    # machineName も更新（旧形式 hostname のみ → 新形式 hostname/username への移行対応）
    if ($Content -match "(?m)^machineName:") {
        $Content = $Content -replace '(?m)^machineName:.*', "machineName: `"$MachineName`""
    } else {
        $Content += "`nmachineName: `"$MachineName`""
    }
    Set-Content -Path $ConfigFile -Value $Content -Encoding UTF8

    # プロキシが指定されている場合、既存設定を書き直す
    if ($ProxyUrl) {
        $Content = Get-Content $ConfigFile -Raw
        # 既存の proxy ブロック（proxy: とそれに続くインデント行）をまとめて除去してから
        # 書き直す。noProxy を含むと複数行になるため、url 行だけの置換では不整合になる。
        $Content = [regex]::Replace($Content, '(?m)^proxy:\r?\n(?:[ \t]+\S.*\r?\n?)*', '')
        $Content = $Content.TrimEnd() + "`n`n" + (Get-ProxyYamlBlock) + "`n"
        Set-Content -Path $ConfigFile -Value $Content -Encoding UTF8
        Write-Host "  プロキシ設定を更新しました"
    }
} else {
    # 新規作成: 基本設定
    # --- 検出された AI CLI から aiTools セクションを動的生成 ---
    # 優先順（claude > devin > gemini > codex > opencode > aider）で最初に検出されたものを default にする
    # （ai-tool-presence.ts の AI_TOOL_PRIORITY と同じ並び、opencode CLI 統合サイクルで追加）。
    # 1 つも無ければ従来どおり claude を default（後からインストールされたら起動時自動検出が拾う）。
    $AiDefault = ""
    $AiToolLines = @()
    # 2026-10-27 `chatgpt-user` 障害の根治（Linux/systemd 側）と揃え、検出できた場合は
    # 解決済みの絶対パスを書き込む（サービス実行環境の PATH が対話シェルと異なっても壊れないように）。
    foreach ($tool in @('claude', 'devin', 'gemini', 'codex', 'opencode', 'aider')) {
        $cmd = Get-Command $tool -ErrorAction SilentlyContinue
        if ($cmd) {
            if (-not $AiDefault) { $AiDefault = $tool }
            $AiToolLines += "  ${tool}:"
            $AiToolLines += "    command: $($cmd.Source)"
        }
    }
    if (-not $AiDefault) {
        $AiDefault = "claude"
        $AiToolLines = @("  claude:", "    command: claude")
    }
    $AiToolsYaml = $AiToolLines -join "`n"

    $ConfigContent = @"
# DevRelay Agent 設定ファイル
# 詳細: https://github.com/murata1215/devrelay

machineName: "$MachineName"
machineId: ""
serverUrl: "$ServerUrl"
token: "$Token"
projectsDirs:
  - $($env:USERPROFILE)
aiTools:
  default: $AiDefault
$AiToolsYaml
logLevel: info
"@

    # プロキシ設定がある場合は追記
    if ($ProxyUrl) {
        $ConfigContent += "`n" + (Get-ProxyYamlBlock)
    }

    Set-Content -Path $ConfigFile -Value $ConfigContent -Encoding UTF8
    Write-Host "  作成: $ConfigFile"
}

Write-Host "  エージェント名: $MachineName" -ForegroundColor Green
Write-Host "OK 設定完了" -ForegroundColor Green
Write-Host ""

# =============================================================================
# Step 5: devrelay-claude.cmd ラッパー作成
# =============================================================================
Write-Host "[5/6] Claude Code ラッパーを作成中..."

# --- Windows 用スクリプトを「Windows が読める文字コード」で書くための小物（2026-11-25）---
# ユーザー名が日本語（C:\Users\神野嘉高）の PC で、-Encoding ASCII だとパスが ? に化けて
# wscript が「指定されたファイルが見つかりません (80070002)」で落ち Agent が起動しなかった。
# - .cmd: パス先頭を %LOCALAPPDATA% / %APPDATA% / %USERPROFILE% に置き換えて ASCII だけにする
#         （それでも非 ASCII が残るときだけ chcp 65001 + UTF-8）
# - .vbs: UTF-16LE + BOM（wscript は BOM で Unicode と判別する）
# Agent 側の同じ処理: agents/linux/src/services/win-script-file.ts
function ConvertTo-CmdPath([string]$p) {
    $cands = @()
    foreach ($name in @('LOCALAPPDATA', 'APPDATA', 'USERPROFILE')) {
        $v = [Environment]::GetEnvironmentVariable($name)
        if ($v) { $cands += [pscustomobject]@{ Name = $name; Value = $v.TrimEnd('\', '/') } }
    }
    foreach ($c in ($cands | Sort-Object { $_.Value.Length } -Descending)) {
        if ($p -ieq $c.Value -or $p.StartsWith($c.Value + '\', [StringComparison]::OrdinalIgnoreCase)) {
            return "%$($c.Name)%" + $p.Substring($c.Value.Length)
        }
    }
    return $p
}
function Write-CmdFile([string]$Path, [string]$Body) {
    if ($Body -match '[^\x00-\x7F]') {
        $text = "@echo off`r`nchcp 65001 >nul`r`n$Body`r`n"
    } else {
        $text = "@echo off`r`n$Body`r`n"
    }
    [System.IO.File]::WriteAllText($Path, $text, (New-Object System.Text.UTF8Encoding($false)))
}
function Write-VbsFile([string]$Path, [string]$Content) {
    # UnicodeEncoding = UTF-16LE。WriteAllText は BOM（FF FE）を先頭に付ける
    [System.IO.File]::WriteAllText($Path, $Content, (New-Object System.Text.UnicodeEncoding($false, $true)))
}

$ClaudeCmd = Get-Command claude -ErrorAction SilentlyContinue
if ($ClaudeCmd) {
    $ClaudePath = $ClaudeCmd.Source
    $WrapperPath = Join-Path $BinDir "devrelay-claude.cmd"
    Write-CmdFile -Path $WrapperPath -Body "`"$(ConvertTo-CmdPath $ClaudePath)`" %*"
    Write-Host "  OK devrelay-claude.cmd -> $ClaudePath" -ForegroundColor Green
} else {
    Write-Host "  -- Claude Code 未インストール（後からインストール可能）" -ForegroundColor Gray
}

Write-Host ""

# =============================================================================
# Step 6: VBS ランチャー作成 + 自動起動登録 + 即時起動
# =============================================================================
Write-Host "[6/6] Agent を起動中..."

# $AgentEntry はファイル先頭の定数ブロックで定義済み（Step 3 の成果物検証と共用、#328）
$NodePath = (Get-Command node).Source
$LogFile = Join-Path $LogDir "agent.log"

# --- CMD バッチファイルを作成（node 実行 + ログリダイレクト担当）---
$CmdPath = Join-Path $BinDir "start-agent.cmd"
Write-CmdFile -Path $CmdPath -Body "`"$(ConvertTo-CmdPath $NodePath)`" `"$(ConvertTo-CmdPath $AgentEntry)`" >> `"$(ConvertTo-CmdPath $LogFile)`" 2>&1"
Write-Host "  OK バッチファイル作成: $CmdPath" -ForegroundColor Green

# --- VBS ランチャースクリプトを作成（CMD を非表示で起動するだけ）---
# VBS の """path""" は VBS側で "path" に展開される（VBSの文字列エスケープ）
$VbsPath = Join-Path $BinDir "start-agent.vbs"
$VbsContent = "Set WshShell = CreateObject(`"WScript.Shell`")`r`nWshShell.Run `"`"`"$CmdPath`"`"`", 0, False`r`n"
Write-VbsFile -Path $VbsPath -Content $VbsContent
Write-Host "  OK ランチャー作成: $VbsPath" -ForegroundColor Green

# --- 自動起動登録（Startup フォルダにコピー）---
$AutoStartRegistered = $false
try {
    $StartupDir = [Environment]::GetFolderPath("Startup")
    $StartupVbs = Join-Path $StartupDir "DevRelay Agent.vbs"
    Copy-Item -Path $VbsPath -Destination $StartupVbs -Force
    $AutoStartRegistered = $true
    Write-Host "  OK 自動起動登録完了（Startup フォルダ）" -ForegroundColor Green
} catch {
    # Startup フォルダ失敗時はタスクスケジューラをフォールバック
    try {
        $TaskAction = "`"wscript.exe`" `"$VbsPath`""
        schtasks /Delete /TN $TaskName /F 2>$null | Out-Null
        schtasks /Create /TN $TaskName /TR $TaskAction /SC ONLOGON /F /RL LIMITED | Out-Null
        $AutoStartRegistered = $true
        Write-Host "  OK 自動起動登録完了（タスクスケジューラ）" -ForegroundColor Green
    } catch {
        Write-Host "  WARNING: 自動起動の登録に失敗しました（手動起動は可能）" -ForegroundColor Yellow
    }
}

# --- 既存の Agent プロセスを停止（再インストール対応）---
# 方式1: PID ファイルから停止（Agent が起動時に書き込む agent.pid を参照）
# 方式2: フォールバック — Get-CimInstance をバックグラウンドジョブ + 5秒タイムアウトで実行
$PidFile = Join-Path $ConfigDir "agent.pid"
$KilledByPid = $false
if (Test-Path $PidFile) {
    try {
        $OldPid = [int](Get-Content $PidFile -ErrorAction Stop)
        $OldProc = Get-Process -Id $OldPid -ErrorAction SilentlyContinue
        if ($OldProc -and $OldProc.Name -eq "node") {
            Stop-Process -Id $OldPid -Force -ErrorAction SilentlyContinue
            $KilledByPid = $true
            Write-Host "  既存の Agent を停止しました (PID: $OldPid, PID ファイル)" -ForegroundColor Yellow
        }
    } catch {}
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
}

# PID ファイルで停止できなかった場合、WMI で検索（5秒タイムアウト付き）
if (-not $KilledByPid) {
    try {
        $AgentScript = $AgentEntry
        $job = Start-Job -ScriptBlock {
            param($scriptPath)
            Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop |
                Where-Object { $_.CommandLine -like "*$scriptPath*" -or $_.CommandLine -like "*devrelay*" } |
                ForEach-Object {
                    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
                    $_.ProcessId
                }
        } -ArgumentList $AgentScript
        $completed = Wait-Job $job -Timeout 5
        if ($completed) {
            $killedPids = Receive-Job $job
            if ($killedPids) {
                $killedPids | ForEach-Object { Write-Host "  既存の Agent を停止しました (PID: $_, WMI)" -ForegroundColor Yellow }
            }
        } else {
            Write-Host "  既存プロセス検索がタイムアウトしました（5秒）— スキップ" -ForegroundColor DarkGray
        }
        Remove-Job $job -Force -ErrorAction SilentlyContinue
    } catch {
        # 初回インストール時は既存プロセスなし — 無視
    }
}

# --- Agent をバックグラウンドで即時起動 ---
$AgentStarted = $false
try {
    # wscript.exe で VBS を実行（ウィンドウなしで node が起動する）
    Start-Process -FilePath "wscript.exe" -ArgumentList "`"$VbsPath`""
    Start-Sleep -Seconds 3

    # プロセス確認
    $NodeProcesses = Get-Process -Name "node" -ErrorAction SilentlyContinue
    if ($NodeProcesses) {
        $AgentStarted = $true
        Write-Host "  OK Agent をバックグラウンドで起動しました" -ForegroundColor Green
    } else {
        Write-Host "  WARNING: Agent プロセスの確認に失敗（起動中の可能性あり）" -ForegroundColor Yellow
    }
    Write-Host "  ログ: $LogFile" -ForegroundColor Yellow
} catch {
    Write-Host "  X Agent の起動に失敗しました" -ForegroundColor Red
    Write-Host "  手動起動: wscript.exe `"$VbsPath`"" -ForegroundColor Yellow
}

Write-Host ""

# =============================================================================
# 完了
# =============================================================================
Write-Host "+--------------------------------------------------+" -ForegroundColor Green
Write-Host "|  インストール完了！                                  |" -ForegroundColor Green
Write-Host "+--------------------------------------------------+" -ForegroundColor Green
Write-Host ""
Write-Host "  エージェント名:  $MachineName" -ForegroundColor Green
Write-Host "  設定ファイル:    $ConfigFile" -ForegroundColor Green
Write-Host "  サーバーURL:     $ServerUrl" -ForegroundColor Green
if ($ProxyUrl) {
    Write-Host "  プロキシ:        $ProxyUrl" -ForegroundColor Green
    Write-Host "  プロキシ削除:    pnpm config delete proxy && pnpm config delete https-proxy" -ForegroundColor Green
}
Write-Host ""

Write-Host "管理コマンド:" -ForegroundColor Cyan
Write-Host "  ログ確認:        Get-Content `"$LogFile`" -Tail 50 -Encoding UTF8" -ForegroundColor Green
Write-Host "  停止:            tasklist /FI `"IMAGENAME eq node.exe`" /FO CSV 2>`$null | Select-String 'devrelay' | ForEach-Object { if (`$_ -match '`"node\.exe`",`"(\d+)`"') { Stop-Process -Id `$Matches[1] -Force } }" -ForegroundColor Green
Write-Host "  手動起動:        wscript.exe `"$VbsPath`"" -ForegroundColor Green
if ($AutoStartRegistered) {
    $StartupVbsPath = Join-Path ([Environment]::GetFolderPath("Startup")) "DevRelay Agent.vbs"
    Write-Host "  自動起動解除:    Remove-Item `"$StartupVbsPath`"" -ForegroundColor Green
}
Write-Host ""

# 環境変数をクリア（セキュリティ）
$env:DEVRELAY_TOKEN = $null
$env:DEVRELAY_PROXY = $null
$env:DEVRELAY_FORCE = $null
$env:HTTP_PROXY = $null
$env:HTTPS_PROXY = $null
# 会社 private リポジトリ clone 対応サイクル: PAT を irm | iex した対話シェルに残さない
$env:DEVRELAY_REPO_URL = $null
$env:DEVRELAY_REPO_TOKEN = $null
$env:DEVRELAY_REPO_AUTH_ONLY = $null
$env:GIT_TERMINAL_PROMPT = $null
$env:GCM_INTERACTIVE = $null
# 読取PATのサーバー配布サイクル: サーバーから取得した値もスクリプト変数として残さない
$script:ServerRepoHeader = $null
$script:ServerRepoUrl = $null

# `irm | iex` 実行時、$ErrorActionPreference の変更が対話セッションに残留しないよう復元
$ErrorActionPreference = $PrevEAP
