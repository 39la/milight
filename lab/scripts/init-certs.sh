#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Generates a local CA and a server certificate for milight.test /
# misskey.test under lab/.state/certs. Idempotent; pass --force to reissue.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
certs="$here/.state/certs"
force="${1:-}"

# Runtime directories. Misskey runs as uid 991 inside the container and writes
# uploads to /misskey/files, so the host bind mount must be world-writable.
mkdir -p "$here/.state" "$here/.state/misskey-files" "$here/.state/sink"
chmod 0777 "$here/.state/misskey-files"

if [[ -f "$certs/rootCA.crt" && "$force" != "--force" ]]; then
  echo "certificates already exist in $certs (use --force to regenerate)"
  exit 0
fi

mkdir -p "$certs"
cd "$certs"

# Root CA
openssl genrsa -out rootCA.key 3072 2>/dev/null
openssl req -x509 -new -nodes -key rootCA.key -sha256 -days 3650 \
  -subj "/CN=milight lab root CA" -out rootCA.crt 2>/dev/null

# Server certificate with SANs for every lab hostname.
cat > server.ext <<'EOF'
basicConstraints=CA:FALSE
keyUsage=digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:milight.test,DNS:misskey.test,DNS:sink.test,DNS:localhost,IP:127.0.0.1
EOF

openssl req -new -newkey rsa:2048 -nodes -keyout server.key \
  -subj "/CN=milight.test" -out server.csr 2>/dev/null
openssl x509 -req -in server.csr -CA rootCA.crt -CAkey rootCA.key \
  -CAcreateserial -out server.crt -days 825 -sha256 -extfile server.ext 2>/dev/null

chmod 600 rootCA.key server.key
echo "certificates written to $certs"
