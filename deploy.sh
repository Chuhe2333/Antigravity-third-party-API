#!/usr/bin/env bash
set -euo pipefail

# Antigravity Third-Party API - One-Click Installer (macOS / Linux)
# Supports both local execution (./deploy.sh [args]) and remote one-liner:
#   curl -fsSL https://raw.githubusercontent.com/Chuhe2333/Antigravity-third-party-API/main/deploy.sh | bash

REPO_URL="https://github.com/Chuhe2333/Antigravity-third-party-API.git"
REPO_BRANCH="main"
DEFAULT_INSTALL_DIR="${HOME}/.antigravity-third-party-api"

SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
SCRIPT_DIR=""
if [ -n "$SCRIPT_SOURCE" ] && [ -f "$SCRIPT_SOURCE" ]; then
  SCRIPT_DIR="$(cd -- "$(dirname -- "$SCRIPT_SOURCE")" && pwd)"
fi

get_sudo_cmd() {
  if [ "$(id -u)" -eq 0 ]; then
    echo ""
  elif command -v sudo >/dev/null 2>&1; then
    echo "sudo"
  else
    echo ""
  fi
}

ensure_git_installed() {
  if command -v git >/dev/null 2>&1; then
    return 0
  fi
  echo "[INFO] 未检测到 Git，正在尝试自动安装..."
  local os_name sudo_cmd
  os_name="$(uname -s)"
  sudo_cmd="$(get_sudo_cmd)"

  if [ "$os_name" = "Darwin" ]; then
    if command -v brew >/dev/null 2>&1; then
      brew install git || true
    fi
    if ! command -v git >/dev/null 2>&1; then
      echo "[ERROR] 请先安装 Xcode Command Line Tools（xcode-select --install）或 Homebrew 后重试。" >&2
      exit 1
    fi
  elif [ "$os_name" = "Linux" ]; then
    if command -v apt-get >/dev/null 2>&1; then
      $sudo_cmd apt-get update -y && $sudo_cmd apt-get install -y git || true
    elif command -v dnf >/dev/null 2>&1; then
      $sudo_cmd dnf install -y git || true
    elif command -v pacman >/dev/null 2>&1; then
      $sudo_cmd pacman -Sy --noconfirm git || true
    elif command -v apk >/dev/null 2>&1; then
      $sudo_cmd apk add --no-cache git || true
    fi
  fi

  if ! command -v git >/dev/null 2>&1; then
    echo "[ERROR] 自动安装 Git 失败，请手动安装 Git 后重试。" >&2
    exit 1
  fi
}

resolve_project_dir() {
  # 1. Running from local repo clone
  if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/scripts/deploy.mjs" ]; then
    echo "$SCRIPT_DIR"
    return 0
  fi
  # 2. Current directory is already the repo
  if [ -f "./package.json" ] && [ -f "./scripts/deploy.mjs" ]; then
    pwd
    return 0
  fi
  # 3. Remote curl | bash execution: clone or update repository
  ensure_git_installed
  if [ -d "$DEFAULT_INSTALL_DIR/.git" ]; then
    echo "[INFO] 正在更新现有仓库：$DEFAULT_INSTALL_DIR ..." >&2
    git -C "$DEFAULT_INSTALL_DIR" pull --ff-only origin "$REPO_BRANCH" || \
      echo "[WARN] git pull --ff-only 失败，继续使用本地现有版本。" >&2
  else
    echo "[INFO] 正在克隆仓库 $REPO_URL 到 $DEFAULT_INSTALL_DIR ..." >&2
    git clone --depth 1 --branch "$REPO_BRANCH" "$REPO_URL" "$DEFAULT_INSTALL_DIR"
  fi
  echo "$DEFAULT_INSTALL_DIR"
}

get_min_node_version() {
  local project_dir="$1"
  local pkg="$project_dir/package.json"
  local raw=""
  if [ -f "$pkg" ]; then
    raw="$(grep -E '"node"[[:space:]]*:' "$pkg" | head -n1 | sed -E 's/.*"node"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/' || true)"
  fi
  if [[ "$raw" =~ ([0-9]+)\.([0-9]+)\.([0-9]+) ]]; then
    echo "${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.${BASH_REMATCH[3]}"
  elif [[ "$raw" =~ ([0-9]+)\.([0-9]+) ]]; then
    echo "${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.0"
  elif [[ "$raw" =~ ([0-9]+) ]]; then
    echo "${BASH_REMATCH[1]}.0.0"
  else
    echo "20.0.0"
  fi
}

version_ge() {
  local cur="${1#v}"
  local req="${2#v}"
  local c1 c2 c3 r1 r2 r3
  IFS='.' read -r c1 c2 c3 <<< "$cur"
  IFS='.' read -r r1 r2 r3 <<< "$req"
  c1="${c1:-0}"; c2="${c2:-0}"; c3="${c3:-0}"
  r1="${r1:-0}"; r2="${r2:-0}"; r3="${r3:-0}"
  if (( c1 != r1 )); then
    (( c1 > r1 ))
    return
  fi
  if (( c2 != r2 )); then
    (( c2 > r2 ))
    return
  fi
  (( c3 >= r3 ))
}

get_node_version() {
  if ! command -v node >/dev/null 2>&1; then
    return 1
  fi
  local ver
  ver="$(node -v 2>/dev/null || true)"
  ver="${ver#v}"
  if [[ "$ver" =~ ^[0-9]+(\.[0-9]+){0,2} ]]; then
    echo "${BASH_REMATCH[0]}"
    return 0
  fi
  return 1
}

node_satisfied() {
  local min_ver="$1"
  command -v node >/dev/null 2>&1 || return 1
  command -v npm >/dev/null 2>&1 || return 1
  local cur
  cur="$(get_node_version)" || return 1
  version_ge "$cur" "$min_ver"
}

load_existing_nvm() {
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    # shellcheck source=/dev/null
    . "$NVM_DIR/nvm.sh"
  fi
}

install_with_nvm() {
  echo "[INFO] 正在通过 nvm 安装 Node.js LTS..."
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [ ! -s "$NVM_DIR/nvm.sh" ]; then
    if ! command -v curl >/dev/null 2>&1; then
      echo "[ERROR] 缺少 curl，无法自动下载 nvm。" >&2
      return 1
    fi
    curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
  fi
  load_existing_nvm
  if command -v nvm >/dev/null 2>&1; then
    nvm install --lts
    nvm use --lts
    return 0
  fi
  return 1
}

ensure_node_installed() {
  local project_dir="$1"
  local min_ver
  min_ver="$(get_min_node_version "$project_dir")"

  if node_satisfied "$min_ver"; then
    return 0
  fi

  load_existing_nvm
  if node_satisfied "$min_ver"; then
    return 0
  fi

  local cur_ver=""
  cur_ver="$(get_node_version 2>/dev/null || true)"
  if [ -n "$cur_ver" ]; then
    echo "[INFO] 检测到 Node.js v${cur_ver}，但要求 >= v${min_ver}（含 npm），正在自动安装 Node.js LTS..."
  else
    echo "[INFO] 未检测到 Node.js / npm（要求 >= v${min_ver}），正在自动安装 Node.js LTS..."
  fi

  local min_major="${min_ver%%.*}"
  local target_major=22
  if (( min_major > target_major )); then
    target_major="$min_major"
  fi

  local os_name sudo_cmd
  os_name="$(uname -s)"
  sudo_cmd="$(get_sudo_cmd)"

  if [ "$os_name" = "Darwin" ]; then
    if command -v brew >/dev/null 2>&1; then
      echo "[INFO] 检测到 Homebrew，正在安装 node@${target_major}..."
      if brew install "node@${target_major}"; then
        local brew_prefix
        brew_prefix="$(brew --prefix "node@${target_major}" 2>/dev/null || true)"
        if [ -n "$brew_prefix" ] && [ -d "$brew_prefix/bin" ]; then
          export PATH="$brew_prefix/bin:$PATH"
        fi
      fi
      if ! node_satisfied "$min_ver"; then
        echo "[INFO] 尝试通过 Homebrew 安装/升级默认 node..."
        brew install node || brew upgrade node || true
      fi
    fi
    if ! node_satisfied "$min_ver"; then
      install_with_nvm || true
    fi
  elif [ "$os_name" = "Linux" ]; then
    if command -v apt-get >/dev/null 2>&1 && command -v curl >/dev/null 2>&1; then
      echo "[INFO] 检测到 apt-get，正在通过 NodeSource 安装 Node.js ${target_major}.x LTS..."
      if curl -fsSL "https://deb.nodesource.com/setup_${target_major}.x" | $sudo_cmd -E bash -; then
        $sudo_cmd apt-get install -y nodejs || true
      fi
    elif command -v dnf >/dev/null 2>&1; then
      echo "[INFO] 检测到 dnf，正在安装 Node.js ${target_major}.x LTS..."
      if command -v curl >/dev/null 2>&1; then
        curl -fsSL "https://rpm.nodesource.com/setup_${target_major}.x" | $sudo_cmd bash - || true
      fi
      $sudo_cmd dnf install -y nodejs || true
    elif command -v pacman >/dev/null 2>&1; then
      echo "[INFO] 检测到 pacman，正在安装 nodejs 和 npm..."
      $sudo_cmd pacman -Sy --noconfirm nodejs npm || true
    elif command -v apk >/dev/null 2>&1; then
      echo "[INFO] 检测到 apk，正在安装 nodejs 和 npm..."
      $sudo_cmd apk add --no-cache nodejs npm || true
    fi

    if ! node_satisfied "$min_ver"; then
      install_with_nvm || true
    fi
  else
    echo "[WARN] 未识别的操作系统: ${os_name}，尝试使用 nvm 安装..."
    install_with_nvm || true
  fi

  if node_satisfied "$min_ver"; then
    echo "[OK] Node.js v$(get_node_version) 已就绪。"
    return 0
  fi

  echo "[ERROR] 自动安装 Node.js >= v${min_ver}（含 npm）失败。" >&2
  echo "[ERROR] 请前往 https://nodejs.org/ 手动安装 Node.js LTS 后重新运行本脚本。" >&2
  exit 1
}

echo "========================================================"
echo "  Antigravity Third-Party API - 一键部署"
echo "========================================================"

PROJECT_DIR="$(resolve_project_dir)"
cd "$PROJECT_DIR"

ensure_node_installed "$PROJECT_DIR"

IS_HELP_OR_RESTORE=0
for arg in "$@"; do
  case "$arg" in
    --restore|--help|-h)
      IS_HELP_OR_RESTORE=1
      ;;
  esac
done

if [ ! -x "node_modules/.bin/tsc" ] || [ ! -d "node_modules/@electron/asar" ]; then
  echo "[INFO] 正在安装项目依赖（npm ci --ignore-scripts）..."
  if ! npm ci --ignore-scripts; then
    echo "[WARN] npm ci 失败，回退为 npm install --ignore-scripts..."
    npm install --ignore-scripts
  fi
fi

if [ "$IS_HELP_OR_RESTORE" -eq 0 ] && [ ! -f "dist/desktop.js" ]; then
  echo "[INFO] 正在构建 TypeScript 引擎（npm run build）..."
  npm run build
fi

if [ "$#" -gt 0 ]; then
  exec node "$PROJECT_DIR/scripts/deploy.mjs" "$@"
else
  exec node "$PROJECT_DIR/scripts/deploy.mjs" --patch-language-server
fi
