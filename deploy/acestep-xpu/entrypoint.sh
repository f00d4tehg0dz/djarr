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
exec python -m acestep.api_server --host "${ACESTEP_API_HOST}" --port "${ACESTEP_API_PORT}" ${ACESTEP_EXTRA_ARGS:-}
