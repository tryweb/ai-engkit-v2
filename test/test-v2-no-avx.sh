#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# Isolate hardware probes while retaining realistic non-AVX CPU flags.
mkdir -p "$tmp/bin"
cat > "$tmp/bin/nproc" <<'EOF'
#!/usr/bin/env bash
echo 4
EOF
cat > "$tmp/bin/df" <<'EOF'
#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/mock 104857600 0 104857600 0%% /\n'
EOF
cat > "$tmp/bin/grep" <<'EOF'
#!/usr/bin/env bash
if [[ "$*" == *"/proc/cpuinfo"* ]]; then
    printf 'flags : fpu sse sse2\n'
else
    exec /usr/bin/grep "$@"
fi
EOF
chmod +x "$tmp/bin/"*

# Source scripts without running main, then invoke their real hardware checks.
for entry in "install-v2.sh:check_system" "upgrade-v2.sh:check_system"; do
    script="${entry%%:*}"
    check="${entry#*:}"
    awk '/^main "\$@"$/ { exit } { print }' "$repo_root/$script" > "$tmp/$script"
    PATH="$tmp/bin:$PATH" bash -c '
        set -euo pipefail
        source "$1"
        "$2"
    ' _ "$tmp/$script" "$check"
done

echo "PASS: installer and upgrader accept CPU without AVX/AVX2"
