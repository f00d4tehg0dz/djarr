#!/bin/sh
# Same idea as the controller: fix ownership of the models folder, then drop
# to the app user (PUID/PGID, default 1000).
set -e
PUID="${PUID:-1000}"
PGID="${PGID:-1000}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$MODELS_DIR"
  if [ "$(stat -c %u:%g "$MODELS_DIR")" != "$PUID:$PGID" ]; then
    echo "djarr-voice: giving $MODELS_DIR to $PUID:$PGID"
    chown -R "$PUID:$PGID" "$MODELS_DIR" || echo "djarr-voice: could not chown $MODELS_DIR, check the dataset permissions"
  fi
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups env HOME=/home/djarr "$@"
fi

if [ ! -w "$MODELS_DIR" ]; then
  echo "djarr-voice: $MODELS_DIR is not writable by uid $(id -u). Give that folder to uid $(id -u)." >&2
  exit 1
fi
exec "$@"
