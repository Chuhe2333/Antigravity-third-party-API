#!/usr/bin/env bash
set -euo pipefail

# 1. Clear Electron / Antigravity variables that can hijack Node.js execution.
unset ELECTRON_RUN_AS_NODE ELECTRON_NO_ASAR || true
while IFS='=' read -r var_name _; do
  case "${var_name}" in
    ANTIGRAVITY_*) unset "${var_name}" || true ;;
  esac
done < <(env)

REPO_URL="https://github.com/Chuhe2333/Antigravity-third-party-API.git"
TAR_URL="https://github.com/Chuhe2333/Antigravity-third-party-API/archive/refs/heads/main.tar.gz"
INSTALL_DIR="${HOME}/.antigravity-third-party-api"

# 2. Verify Node.js >= 22.12.0.
if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js >= 22.12.0 is required but 'node' was not found. Install Node.js LTS and re-run." >&2
  exit 1
fi

if ! node -e '
const [maj, min, pat] = process.versions.node.split(".").map(Number);
const ok = maj > 22 || (maj === 22 && (min > 12 || (min === 12 && pat >= 0)));
if (!ok) {
  console.error(`[ERROR] Node.js >= 22.12.0 is required (found v${process.versions.node}).`);
  process.exit(1);
}
'; then
  exit 1
fi

echo "[OK] Node.js $(node -v)"

# 3. Clone or update repository into ~/.antigravity-third-party-api.
#    Never touches ~/.gemini/antigravity/hermes_models.yaml or .env.
if command -v git >/dev/null 2>&1; then
  if [ -d "${INSTALL_DIR}/.git" ]; then
    echo "[*] Updating repository in ${INSTALL_DIR}..."
    git -C "${INSTALL_DIR}" fetch origin main
    git -C "${INSTALL_DIR}" checkout main
    git -C "${INSTALL_DIR}" pull --ff-only origin main
  else
    rm -rf "${INSTALL_DIR}"
    echo "[*] Cloning repository into ${INSTALL_DIR}..."
    git clone --depth 1 --branch main "${REPO_URL}" "${INSTALL_DIR}"
  fi
else
  echo "[*] git not found; downloading main.tar.gz..."
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "${TMP_DIR}"' EXIT
  curl -fsSL "${TAR_URL}" -o "${TMP_DIR}/main.tar.gz"
  mkdir -p "${TMP_DIR}/extract"
  tar -xzf "${TMP_DIR}/main.tar.gz" -C "${TMP_DIR}/extract" --strip-components=1
  mkdir -p "${INSTALL_DIR}"
  cp -a "${TMP_DIR}/extract/." "${INSTALL_DIR}/"
  rm -rf "${TMP_DIR}"
  trap - EXIT
fi

# 4. Install dependencies, build, preflight check, patch, and copy plugin.
cd "${INSTALL_DIR}"

echo "[*] Running npm ci --ignore-scripts..."
npm ci --ignore-scripts

echo "[*] Running npm run build..."
npm run build

echo "[*] Running compatibility preflight check..."
node scripts/deploy.mjs --check --patch-language-server

echo "[*] Applying patch..."
node scripts/deploy.mjs --patch-language-server

if [ -f "scripts/install-plugin.mjs" ]; then
  echo "[*] Installing native sidecar plugin (--copy)..."
  node scripts/install-plugin.mjs --copy
fi

echo "[OK] Antigravity Third-Party API installed successfully in ${INSTALL_DIR}."
echo "[OK] Existing ~/.gemini/antigravity/hermes_models.yaml and .env were not modified."
echo "[*] Please restart Antigravity Desktop to apply the changes."
