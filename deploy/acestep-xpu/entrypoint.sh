#!/usr/bin/env bash
# Say which device we got before starting, so a missing /dev/dri is obvious in the logs.
set -e
python - <<'PY'
import torch
if hasattr(torch, "xpu") and torch.xpu.is_available():
    p = torch.xpu.get_device_properties(0)
    print(f"Intel GPU: {p.name}, {p.total_memory / 1024**3:.1f} GB")
else:
    print("No Intel GPU visible: running on CPU (slow). Pass /dev/dri into the container "
          "and add the container to the render group.")
PY
# ACE-Step saves every song it makes under its tmp folder and never deletes
# them. djarr downloads each one within seconds, so anything older than a few
# hours is dead weight that otherwise piles up inside the container (about
# 2-3 GB a month at the default settings). ACESTEP_KEEP_HOURS=0 turns this off.
KEEP_HOURS="${ACESTEP_KEEP_HOURS:-6}"
AUDIO_DIR="${ACESTEP_TMPDIR:-${ACESTEP_PROJECT_ROOT:-$PWD}/.cache/acestep/tmp}/api_audio"
if [ "$KEEP_HOURS" -gt 0 ] 2>/dev/null; then
  (
    while :; do
      sleep 1800
      [ -d "$AUDIO_DIR" ] && find "$AUDIO_DIR" -type f -mmin +$((KEEP_HOURS * 60)) -delete 2>/dev/null
    done
  ) &
fi

exec python -m acestep.api_server --host "${ACESTEP_API_HOST}" --port "${ACESTEP_API_PORT}" ${ACESTEP_EXTRA_ARGS:-}
