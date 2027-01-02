#!/usr/bin/env bash
# set-workstation-label.sh — FALLBACK per-workstation label used by the
# scheduled-actions register / workstation schedule audit when AI-EngKit's
# WORKSTATION_NAME (legacy AGENT_ID) is not set. Prefer WORKSTATION_NAME.
#
# Usage: set-workstation-label.sh <label>
#   Label convention: the workstation's SSH private key filename (no path, no .pub),
#   e.g. emma / jade / samma / shawn / sales / design.
# Writes ~/.config/opencode/workstation.env (persisted opencode-config volume).
set -euo pipefail

LABEL="${1:-}"
if [[ -z "$LABEL" ]]; then
  echo "Usage: $0 <workstation-label>" >&2
  exit 1
fi
case "$LABEL" in
  *[!A-Za-z0-9_.-]*)
    echo "Error: label must match [A-Za-z0-9_.-]+ (got: $LABEL)" >&2
    exit 1
    ;;
esac

DEST="${HOME}/.config/opencode/workstation.env"
mkdir -p "$(dirname "$DEST")"
printf '# workstation label (AI-EngKit global; SSH private key filename, no path/.pub)\nWORKSTATION_LABEL=%s\n' "$LABEL" > "$DEST"
chmod 600 "$DEST"
echo "WORKSTATION_LABEL=$LABEL -> $DEST"
