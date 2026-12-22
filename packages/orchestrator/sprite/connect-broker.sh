#!/usr/bin/env bash
# Runs on the Sprite, before bootstrap.sh. Stores the broker's address and its
# two tokens, readable by root only. Safe to run again: it replaces them.
#
#   connect-broker.sh <broker url> <broker-tokens.env
#   connect-broker.sh <broker url> --keep-tokens   the box has them already
#
# Reads the tokens from standard input, so they are in no command line:
#   BROKER_ORCHESTRATOR_TOKEN=…
#   BROKER_AGENT_TOKEN=…
set -euo pipefail

ETC=/etc/tx-factory
BROKER_URL=${1:?usage: connect-broker.sh <broker url>}

die() {
  echo "connect-broker: $*" >&2
  exit 1
}

main() {
  [[ $BROKER_URL =~ ^https://[A-Za-z0-9.-]+$ ]] ||
    die "the broker url must look like https://my-app-broker.fly.dev"
  if [ "${2:-}" = --keep-tokens ]; then
    { sudo test -s "$ETC/orchestrator-token" && sudo test -s "$ETC/agent-token"; } ||
      die "this box has no broker tokens to keep"
    echo "BROKER_URL=$BROKER_URL" | sudo tee "$ETC/broker" >/dev/null
    echo "connect-broker: done"
    return
  fi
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
  printf '%s\n' "$orchestrator" |
    sudo sh -c "umask 077; cat >$ETC/orchestrator-token"
  printf '%s\n' "$agent" | sudo sh -c "umask 077; cat >$ETC/agent-token"
  # Last: bootstrap.sh takes this file to mean the tokens are there.
  echo "BROKER_URL=$BROKER_URL" | sudo tee "$ETC/broker" >/dev/null
  echo "connect-broker: done"
}

main "$@"
