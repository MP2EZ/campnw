"""scripts/fly_sftp_get.sh retries `flyctl ssh sftp get` (INFRA-2).

A stub flyctl on PATH stands in for Fly. Like the real one, it refuses to
overwrite an existing local file, so a partial download must be cleared
before the next attempt.
"""

import os
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).parent.parent / "scripts" / "fly_sftp_get.sh"

STUB = """#!/usr/bin/env bash
echo "$*" >> "$STUB_DIR/calls"
n=$(wc -l < "$STUB_DIR/calls")
dest="$5"
if [ -e "$dest" ]; then echo "file already exists" >&2; exit 1; fi
if [ "$n" -le "$STUB_FAILURES" ]; then
  if [ -n "${STUB_HANG:-}" ]; then exec sleep 20; fi
  if [ -n "${STUB_PARTIAL:-}" ]; then printf partial > "$dest"; fi
  echo "Error: server returned a non-200 status code: 503" >&2
  exit 1
fi
printf complete > "$dest"
"""


@pytest.fixture
def run(tmp_path):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    stub = bin_dir / "flyctl"
    stub.write_text(STUB)
    stub.chmod(0o755)
    dest = tmp_path / "watches.db"

    def _run(failures, **env):
        result = subprocess.run(
            ["bash", str(SCRIPT), "/app/data/watches.db", str(dest)],
            env={
                **os.environ,
                "PATH": f"{bin_dir}:{os.environ['PATH']}",
                "STUB_DIR": str(tmp_path),
                "STUB_FAILURES": str(failures),
                "RETRY_DELAY": "0",
                **env,
            },
            capture_output=True,
            text=True,
            timeout=30,
        )
        calls = tmp_path / "calls"
        attempts = calls.read_text().splitlines() if calls.exists() else []
        return result, attempts, dest

    return _run


def test_first_attempt_success_does_not_retry(run):
    result, attempts, dest = run(failures=0)
    assert result.returncode == 0
    assert attempts == [f"ssh sftp get /app/data/watches.db {dest}"]
    assert dest.read_text() == "complete"


def test_one_failure_is_retried(run):
    result, attempts, dest = run(failures=1)
    assert result.returncode == 0
    assert len(attempts) == 2
    assert dest.read_text() == "complete"
    assert "::warning::" in result.stdout


def test_partial_file_is_cleared_before_retry(run):
    result, attempts, dest = run(failures=1, STUB_PARTIAL="1")
    assert result.returncode == 0
    assert len(attempts) == 2
    assert dest.read_text() == "complete"


def test_persistent_failure_exits_nonzero_and_leaves_no_file(run):
    result, attempts, dest = run(failures=99, STUB_PARTIAL="1")
    assert result.returncode != 0
    assert len(attempts) == 4
    assert not dest.exists()
    assert "::error::" in result.stdout
    assert "503" in result.stderr


def test_hung_download_is_stopped_and_retried(run):
    result, attempts, dest = run(failures=1, STUB_HANG="1", ATTEMPT_TIMEOUT="1")
    assert result.returncode == 0
    assert len(attempts) == 2
    assert dest.read_text() == "complete"
