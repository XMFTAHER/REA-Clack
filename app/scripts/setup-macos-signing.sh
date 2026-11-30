#!/usr/bin/env bash
set -euo pipefail

CERT_NAME="${CERT_NAME:-REA Clack Pet Dev}"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"
NO_TRUST_PROMPT=0

for arg in "$@"; do
  case "$arg" in
    --no-trust-prompt) NO_TRUST_PROMPT=1 ;;
    *)
      echo "未知参数: $arg" >&2
      exit 1
      ;;
  esac
done

TMPDIR="$(mktemp -d)"
trap 'rm -rf "$TMPDIR"' EXIT

if ! security find-certificate -c "$CERT_NAME" "$KEYCHAIN" >/dev/null 2>&1; then
  echo "正在生成 10 年期本地代码签名证书: $CERT_NAME ..."
  cat > "$TMPDIR/openssl.cnf" <<EOF
[req]
prompt = no
distinguished_name = dn
x509_extensions = v3_codesign

[dn]
CN = $CERT_NAME

[v3_codesign]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = codeSigning
EOF

  openssl req -x509 -newkey rsa:2048 -days 3650 -nodes \
    -keyout "$TMPDIR/dev.key" -out "$TMPDIR/dev.crt" \
    -config "$TMPDIR/openssl.cnf"

  PKCS12_ARGS=()
  if openssl pkcs12 -help 2>&1 | grep -q -- "-legacy"; then
    PKCS12_ARGS+=("-legacy")
  fi

  openssl pkcs12 -export "${PKCS12_ARGS[@]}" \
    -in "$TMPDIR/dev.crt" -inkey "$TMPDIR/dev.key" \
    -out "$TMPDIR/dev.p12" -passout pass:reaclack

  security import "$TMPDIR/dev.p12" -k "$KEYCHAIN" -P reaclack -T /usr/bin/codesign
  echo "已将证书 \"$CERT_NAME\" 导入至 $KEYCHAIN"
else
  echo "证书 \"$CERT_NAME\" 已存在于 $KEYCHAIN"
fi

if security find-identity -v -p codesigning "$KEYCHAIN" 2>/dev/null | grep -Fq "\"$CERT_NAME\""; then
  echo "✓ 代码签名身份 \"$CERT_NAME\" 已就绪且已受信任。"
  exit 0
fi

if [ "$NO_TRUST_PROMPT" -eq 1 ]; then
  echo "⚠ 证书已导入但尚需在钥匙串设置为「始终信任（代码签名）」："
  echo "  请运行: cd app && npm run setup:macos-signing"
  echo "  或在「钥匙串访问」→ 登录 → 我的证书 → 双击 \"$CERT_NAME\" → 信任 → 代码签名 = 始终信任。"
  exit 0
fi

security find-certificate -c "$CERT_NAME" -p "$KEYCHAIN" > "$TMPDIR/dev-export.crt"
echo "正在请求将 \"$CERT_NAME\" 设为当前用户的「代码签名」始终信任（可能需要输入 macOS 登录密码）..."
security add-trusted-cert -r trustRoot -p codeSign -k "$KEYCHAIN" "$TMPDIR/dev-export.crt"

if security find-identity -v -p codesigning "$KEYCHAIN" 2>/dev/null | grep -Fq "\"$CERT_NAME\""; then
  echo "✓ 固定代码签名身份 \"$CERT_NAME\" 配置完成，后续覆盖构建不再重置 TCC 输入监控权限。"
else
  echo "⚠ 尚未检测到有效签名身份，请在「钥匙串访问」检查 \"$CERT_NAME\" 的代码签名信任设置。"
fi
