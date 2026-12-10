#!/usr/bin/env bash
set -euo pipefail

# Automated Kioubit CA certificate renewal script for XYZ1024 DN42 internal HTTPS on skyhk.
#
# Why two certificates?
#   Kioubit's intermediate CA (kioubit.dn42 Trusted Certification Authority) carries X.509
#   Name Constraints permitting DNS:.dn42, IP:172.20.0.0/14, and IP:fd42::/16.
#   Because AS4242423367's IPv6 ULA prefix (fdb2:ccc1:c5d1::/48) lies outside fd42::/16,
#   embedding IP:fdb2:ccc1:c5d1:2::1 in the primary SAN list would cause RFC 5280
#   "permitted subtree violation" failures even for https://xyz1024.dn42 and https://172.20.17.67.
#   We therefore issue:
#     1. Primary cert (fullchain.pem / privkey.pem):
#          DNS:xyz1024.dn42, DNS:www.xyz1024.dn42, DNS:*.xyz1024.dn42, IP:172.20.17.67
#          -> Passes strict DN42 Root CA / Kioubit CA chain and Name Constraints verification.
#     2. IPv6 literal cert (ipv6-fullchain.pem / ipv6-privkey.pem):
#          CN=hk-v6.xyz1024.dn42, SAN=IP:fdb2:ccc1:c5d1:2::1
#          -> Bound exclusively to https://[fdb2:ccc1:c5d1:2::1] with zero SAN overlap.
#
# Kioubit CA issues 40-day leaf certificates by default; renewing when <= 15 days remain
# follows the standard ~1/3 lifetime renewal window without triggering CA rate limits.

umask 077

KIOUBIT_DIR="${KIOUBIT_DIR:-/etc/dn42-site/kioubit-ca}"
CLIENT_SH="${CLIENT_SH:-$KIOUBIT_DIR/client.sh}"
TOKEN_FILE="${TOKEN_FILE:-$KIOUBIT_DIR/token.txt}"
CA_PEM="${CA_PEM:-$KIOUBIT_DIR/ca.pem}"
CERT_DIR="${CERT_DIR:-/etc/caddy/certs/dn42}"
CERT_GROUP="${CERT_GROUP:-caddy}"
CADDYFILE="${CADDYFILE:-/etc/caddy/Caddyfile}"
RENEW_BEFORE_DAYS="${RENEW_BEFORE_DAYS:-15}"

PRIMARY_CN="${PRIMARY_CN:-xyz1024.dn42}"
PRIMARY_SAN="${PRIMARY_SAN:-DNS:xyz1024.dn42, DNS:www.xyz1024.dn42, DNS:*.xyz1024.dn42, IP:172.20.17.67}"

IPV6_CN="${IPV6_CN:-hk-v6.xyz1024.dn42}"
IPV6_SAN="${IPV6_SAN:-IP:fdb2:ccc1:c5d1:2::1}"

FORCE=0
CHECK_ONLY=0

usage() {
    cat <<'EOF'
Usage: dn42-renew-cert.sh [--force] [--check-only] [-h|--help]

Options:
  --force       Renew certificates regardless of remaining validity
  --check-only  Report certificate status without requesting renewal
  -h, --help    Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --force)
            FORCE=1
            shift
            ;;
        --check-only)
            CHECK_ONLY=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "[error] Unknown argument: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

for cmd in openssl curl install awk sha256sum date; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
        echo "[error] Required command not found: $cmd" >&2
        exit 1
    fi
done

if [ ! -x "$CLIENT_SH" ]; then
    echo "[error] Kioubit client script not executable: $CLIENT_SH" >&2
    exit 1
fi
if [ ! -s "$TOKEN_FILE" ]; then
    echo "[error] Kioubit API token file missing or empty: $TOKEN_FILE" >&2
    exit 1
fi
if [ ! -s "$CA_PEM" ]; then
    echo "[error] Kioubit CA PEM missing or empty: $CA_PEM" >&2
    exit 1
fi

TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/dn42-renew.XXXXXX")"
cleanup() {
    rm -rf -- "$TMP_ROOT"
}
trap cleanup EXIT

pubkey_hash_from_cert() {
    openssl x509 -in "$1" -pubkey -noout | openssl pkey -pubin -outform DER | sha256sum | awk '{print $1}'
}

pubkey_hash_from_key() {
    openssl pkey -in "$1" -pubout -outform DER | sha256sum | awk '{print $1}'
}

split_pem_chain() {
    local input_pem="$1"
    local leaf_out="$2"
    local chain_out="$3"
    awk -v leaf="$leaf_out" -v chain="$chain_out" '
        /-----BEGIN CERTIFICATE-----/ { idx++ }
        idx == 1 { print > leaf }
        idx >= 2 { print > chain }
    ' "$input_pem"
}

verify_strict_chain() {
    local fullchain="$1"
    local workdir="$2"
    local leaf="$workdir/verify-leaf.pem"
    local chain="$workdir/verify-chain.pem"
    rm -f "$leaf" "$chain"
    split_pem_chain "$fullchain" "$leaf" "$chain"
    [ -s "$leaf" ] || return 1
    if [ -s "$chain" ]; then
        openssl verify -partial_chain -CAfile "$CA_PEM" -untrusted "$chain" "$leaf" >/dev/null
    else
        openssl verify -partial_chain -CAfile "$CA_PEM" "$leaf" >/dev/null
    fi
}

remaining_days() {
    local cert_path="$1"
    local end_str end_epoch now_epoch
    end_str="$(openssl x509 -in "$cert_path" -noout -enddate | cut -d= -f2)"
    end_epoch="$(date -u -d "$end_str" +%s)"
    now_epoch="$(date -u +%s)"
    echo $(( (end_epoch - now_epoch) / 86400 ))
}

cert_is_healthy() {
    local cert_path="$1"
    local key_path="$2"
    local strict_verify="$3"
    local threshold_secs=$(( RENEW_BEFORE_DAYS * 86400 ))

    [ -s "$cert_path" ] && [ -s "$key_path" ] || return 1

    local c_hash k_hash
    c_hash="$(pubkey_hash_from_cert "$cert_path" 2>/dev/null)" || return 1
    k_hash="$(pubkey_hash_from_key "$key_path" 2>/dev/null)" || return 1
    [ "$c_hash" = "$k_hash" ] || return 1

    openssl x509 -in "$cert_path" -noout -checkend "$threshold_secs" >/dev/null 2>&1 || return 1

    if [ "$strict_verify" = "true" ]; then
        local vdir="$TMP_ROOT/check-$$-$RANDOM"
        mkdir -p "$vdir"
        verify_strict_chain "$cert_path" "$vdir" || return 1
    fi

    return 0
}

UPDATED=0
FAILED=0

renew_one() {
    local label="$1"
    local cn="$2"
    local san="$3"
    local cert_dest="$4"
    local key_dest="$5"
    local strict_verify="$6"

    if [ "$FORCE" -eq 0 ] && cert_is_healthy "$cert_dest" "$key_dest" "$strict_verify"; then
        local days_left
        days_left="$(remaining_days "$cert_dest")"
        echo "[skip] $label certificate valid (~${days_left}d remaining, threshold ${RENEW_BEFORE_DAYS}d): $cert_dest"
        return 0
    fi

    if [ "$CHECK_ONLY" -eq 1 ]; then
        echo "[needs-renewal] $label certificate requires renewal (or --force set): $cert_dest"
        return 0
    fi

    echo "[renew] Requesting new $label certificate from Kioubit CA (CN=$cn)..."
    local workdir="$TMP_ROOT/$label"
    mkdir -p "$workdir"

    openssl req -nodes -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
        -keyout "$workdir/server.key" \
        -out "$workdir/request.csr" \
        -subj "/CN=${cn}" \
        -addext "subjectAltName = ${san}" 2>/dev/null

    if ! (cd "$workdir" && TOKEN_FILE="$TOKEN_FILE" "$CLIENT_SH" sign_csr request.csr); then
        echo "[error] Kioubit CA signing failed for $label" >&2
        return 1
    fi

    if [ ! -s "$workdir/signed.crt" ]; then
        echo "[error] Signed certificate output missing for $label" >&2
        return 1
    fi

    local block_count
    block_count="$(grep -c 'BEGIN CERTIFICATE' "$workdir/signed.crt" || true)"
    if [ "$block_count" -lt 1 ]; then
        echo "[error] Signed output for $label contains no PEM certificates" >&2
        return 1
    fi

    if [ "$block_count" -eq 1 ]; then
        cat "$workdir/signed.crt" "$CA_PEM" > "$workdir/fullchain.pem"
    else
        cp "$workdir/signed.crt" "$workdir/fullchain.pem"
    fi

    local c_hash k_hash
    c_hash="$(pubkey_hash_from_cert "$workdir/fullchain.pem")"
    k_hash="$(pubkey_hash_from_key "$workdir/server.key")"
    if [ "$c_hash" != "$k_hash" ]; then
        echo "[error] Newly signed $label certificate public key does not match private key" >&2
        return 1
    fi

    if ! openssl x509 -in "$workdir/fullchain.pem" -noout -checkend 86400 >/dev/null 2>&1; then
        echo "[error] Newly signed $label certificate is already expired or expiring within 24h" >&2
        return 1
    fi

    if [ "$strict_verify" = "true" ]; then
        if ! verify_strict_chain "$workdir/fullchain.pem" "$workdir"; then
            echo "[error] Strict chain / Name Constraints verification failed for $label" >&2
            return 1
        fi
    fi

    install -d -m 0750 -o root -g "$CERT_GROUP" "$CERT_DIR"
    install -m 0644 -o root -g "$CERT_GROUP" "$workdir/fullchain.pem" "${cert_dest}.new"
    install -m 0640 -o root -g "$CERT_GROUP" "$workdir/server.key" "${key_dest}.new"
    mv -f "${cert_dest}.new" "$cert_dest"
    mv -f "${key_dest}.new" "$key_dest"

    local end_str
    end_str="$(openssl x509 -in "$cert_dest" -noout -enddate | cut -d= -f2)"
    echo "[ok] Installed renewed $label certificate (blocks=$block_count, notAfter=$end_str)"
    UPDATED=1
}

if ! renew_one "primary" "$PRIMARY_CN" "$PRIMARY_SAN" \
    "$CERT_DIR/fullchain.pem" "$CERT_DIR/privkey.pem" "true"; then
    FAILED=1
fi

if ! renew_one "ipv6" "$IPV6_CN" "$IPV6_SAN" \
    "$CERT_DIR/ipv6-fullchain.pem" "$CERT_DIR/ipv6-privkey.pem" "false"; then
    FAILED=1
fi

if [ "$UPDATED" -eq 1 ]; then
    if command -v caddy >/dev/null 2>&1 && [ -f "$CADDYFILE" ]; then
        caddy validate --config "$CADDYFILE" >/dev/null
    fi
    if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet caddy; then
        systemctl reload caddy
        echo "[ok] Reloaded caddy with renewed DN42 TLS certificate(s)"
    fi
elif [ "$FAILED" -eq 0 ]; then
    echo "[ok] No renewal required; caddy reload skipped"
fi

exit "$FAILED"
