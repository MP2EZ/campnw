#!/usr/bin/env bash
# Download one file from the prod Fly machine, retrying with backoff so a
# transient Fly API error doesn't cost a whole weekly backup (INFRA-2).
#
# Usage: fly_sftp_get.sh <remote-path> <local-path>
# RETRY_DELAY: seconds before the first retry, doubled each time (default 30).
# ATTEMPT_TIMEOUT: seconds before a hung attempt is stopped (default 300).
set -euo pipefail

remote=$1
dest=$2
attempts=4
delay=${RETRY_DELAY:-30}

for ((i = 1; i <= attempts; i++)); do
  if timeout -k 10 "${ATTEMPT_TIMEOUT:-300}" flyctl ssh sftp get "$remote" "$dest"; then
    exit 0
  fi
  # flyctl refuses to overwrite, so a partial file would fail every retry.
  rm -f "$dest"
  if ((i < attempts)); then
    echo "::warning::Download of $remote failed (attempt $i/$attempts), retrying in ${delay}s"
    sleep "$delay"
    delay=$((delay * 2))
  fi
done

echo "::error::Download of $remote failed after $attempts attempts"
exit 1
