#!/bin/sh
# Runs as root just long enough to make sure the data folder belongs to the
# app user, then drops to that user. NAS shares (TrueNAS, Unraid, Synology)
# are usually owned by root or a "apps" user, so a plain non-root container
# can't write there. PUID/PGID pick the user (TrueNAS apps use 568).
set -e
PUID="${PUID:-1000}"
PGID="${PGID:-1000}"

if [ "$(id -u)" = "0" ]; then
  for dir in "$DATA_DIR" "$CLIPS_DIR"; do
    mkdir -p "$dir"
    if [ "$(stat -c %u:%g "$dir")" != "$PUID:$PGID" ]; then
      echo "djarr: giving $dir to $PUID:$PGID"
      chown -R "$PUID:$PGID" "$dir" || echo "djarr: could not chown $dir, check the dataset permissions"
    fi
  done
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups "$@"
fi

if [ ! -w "$DATA_DIR" ]; then
  echo "djarr: $DATA_DIR is not writable by uid $(id -u). Give that folder to uid $(id -u), or run the container without a user: line so it can fix it." >&2
  exit 1
fi
exec "$@"
