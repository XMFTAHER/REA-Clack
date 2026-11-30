#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

DEV_CERT_NAME="REA Clack Pet Dev"
TRUSTED_LIST="$(security find-identity -v -p codesigning 2>/dev/null || true)"
ALL_LIST="$(security find-identity -p codesigning 2>/dev/null || true)"

pick_identity() {
  if [ -n "${APPLE_SIGNING_IDENTITY:-}" ]; then
    echo "$APPLE_SIGNING_IDENTITY"
    return
  fi

  local line
  line="$(printf '%s\n' "$TRUSTED_LIST" | grep -m1 'Developer ID Application:' || true)"
  if [ -n "$line" ]; then
    printf '%s\n' "$line" | sed -E 's/.*"([^"]+)".*/\1/'
    return
  fi

  line="$(printf '%s\n' "$TRUSTED_LIST" | grep -m1 'Apple Development:' || true)"
  if [ -n "$line" ]; then
    printf '%s\n' "$line" | sed -E 's/.*"([^"]+)".*/\1/'
    return
  fi

  if printf '%s\n' "$TRUSTED_LIST" | grep -Fq "\"$DEV_CERT_NAME\""; then
    echo "$DEV_CERT_NAME"
    return
  fi

  if printf '%s\n' "$ALL_LIST" | grep -Fq "\"$DEV_CERT_NAME\""; then
    echo "$DEV_CERT_NAME"
    return
  fi

  echo "-"
}

IDENTITY="$(pick_identity)"
echo "==> 使用 macOS 代码签名身份: $IDENTITY"

if [ "$IDENTITY" = "-" ]; then
  echo "⚠ 警告：当前使用 ad-hoc（临时）签名，每次重编都会改变 cdhash 导致 macOS 输入监控权限失效！" >&2
  echo "  建议先运行一次: cd app && npm run setup:macos-signing" >&2
elif [ "$IDENTITY" = "$DEV_CERT_NAME" ] && ! printf '%s\n' "$TRUSTED_LIST" | grep -Fq "\"$DEV_CERT_NAME\""; then
  echo "ℹ 注意：证书 \"$DEV_CERT_NAME\" 存在但尚未设为「始终信任（代码签名）」。若打包签名失败，请先运行: npm run setup:macos-signing"
fi

export APPLE_SIGNING_IDENTITY="$IDENTITY"
npm run tauri build -- --config src-tauri/tauri.macos.conf.json --bundles app "$@"

APP_BUNDLE="src-tauri/target/release/bundle/macos/REA Clack Pet.app"
if [ -d "$APP_BUNDLE" ]; then
  echo "==> 校验代码签名与 Designated Requirement:"
  REQ_OUT="$(codesign -dv -r- "$APP_BUNDLE" 2>&1 || true)"
  printf '%s\n' "$REQ_OUT"
  if printf '%s\n' "$REQ_OUT" | grep -q 'designated => cdhash'; then
    echo "⚠ Designated Requirement 仍绑定到 cdhash，覆盖升级后会丢失 TCC 输入监控权限。"
  else
    echo "✓ Designated Requirement 已绑定到固定证书身份，覆盖升级后将保留 TCC 输入监控权限。"
  fi
fi
