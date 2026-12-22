#!/usr/bin/env bash
# Runs on the Sprite, after bootstrap.sh. Installs the orchestrator's systemd
# units, the broker's address and its two tokens. Safe to run again: it
# replaces all of them.
#
#   install-factory.sh <broker url> <broker-tokens.env
#
# Reads the tokens from standard input, so they are in no command line:
#   BROKER_ORCHESTRATOR_TOKEN=…
#   BROKER_AGENT_TOKEN=…
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ETC=/etc/tx-factory
BROKER_URL=${1:?usage: install-factory.sh <broker url>}

die() {
  echo "install-factory: $*" >&2
  exit 1
}

main() {
  [[ $BROKER_URL =~ ^https://[A-Za-z0-9.-]+$ ]] ||
    die "the broker url must look like https://my-app-broker.fly.dev"
  local name value orchestrator='' agent=''
  while IFS='=' read -r name value || [ -n "$name" ]; do
    case $name in
      BROKER_ORCHESTRATOR_TOKEN) orchestrator=$value ;;
      BROKER_AGENT_TOKEN) agent=$value ;;
    esac
  done
  [ ${#orchestrator} -ge 32 ] && [ ${#agent} -ge 32 ] ||
    die "both broker tokens must come on standard input"

  sudo install -d -m 700 -o root -g root "$ETC"
  # printf is built into the shell, so the values are in no process's argv.
  echo "BROKER_URL=$BROKER_URL" | sudo tee "$ETC/broker" >/dev/null
  printf '%s\n' "$orchestrator" |
    sudo sh -c "umask 077; cat >$ETC/orchestrator-token"
  printf '%s\n' "$agent" | sudo sh -c "umask 077; cat >$ETC/agent-token"

  sudo install -m 644 -o root -g root \
    "$HERE/factory.service" "$HERE/factory-poll.service" /etc/systemd/system/
  sudo systemctl daemon-reload
  sudo systemd-analyze verify /etc/systemd/system/factory.service \
    /etc/systemd/system/factory-poll.service
  echo "install-factory: done"
}

main "$@"
