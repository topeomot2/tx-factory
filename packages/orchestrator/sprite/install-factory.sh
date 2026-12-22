#!/usr/bin/env bash
# Runs on the Sprite, after connect-broker.sh and bootstrap.sh. Installs the
# orchestrator's systemd units. Safe to run again: it replaces them.
#
#   install-factory.sh
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)

main() {
  sudo test -f /etc/tx-factory/broker || {
    echo "install-factory: run connect-broker.sh first" >&2
    exit 1
  }
  sudo install -m 644 -o root -g root \
    "$HERE/factory.service" "$HERE/factory-poll.service" /etc/systemd/system/
  sudo systemctl daemon-reload
  sudo systemd-analyze verify /etc/systemd/system/factory.service \
    /etc/systemd/system/factory-poll.service
  echo "install-factory: done"
}

main "$@"
