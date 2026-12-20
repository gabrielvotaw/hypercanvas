#!/bin/sh
# Finder and terminal launchers can start outside the project directory.
set -e
CDPATH='' cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo 'hypercanvas needs Node.js 20 or newer. Get it from https://nodejs.org' >&2
  exit 1
fi
exec node server.js --open
