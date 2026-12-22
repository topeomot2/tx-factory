#!/usr/bin/env bash
# Runs on the Sprite, before bootstrap.sh, when the box moves to another
# project. Stops the factory, takes its units out so no poll runs meanwhile,
# and moves the old project's checkout and task state to ~/parked. A project
# parked there before comes back with its state. Deletes no project's work.
# Safe to run again for the same project.
#
#   set-aside.sh <repo url>   the project the box is for from now on
set -euo pipefail

REPO=${1:?usage: set-aside.sh <repo url>}
PROJECT=$HOME/project
STATE=$HOME/factory
PARKED=$HOME/parked

die() {
  echo "set-aside: $*" >&2
  exit 1
}

# https://github.com/ada/shop.git -> ada--shop
slug() {
  local path=${1%.git}
  path=${path#*://*/}
  [[ $path =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || die "not a repo url: $1"
  echo "${path/\//--}"
}

stop_factory() {
  sudo systemctl stop factory-poll.service factory.service 2>/dev/null || true
  # Back to dry-run, and nothing to start: install-factory.sh puts them back.
  sudo rm -f /etc/tx-factory/env /etc/systemd/system/factory.service \
    /etc/systemd/system/factory-poll.service
  sudo systemctl daemon-reload
}

main() {
  local new old=''
  new=$(slug "$REPO")
  if [ -d "$PROJECT/.git" ]; then
    old=$(slug "$(git -C "$PROJECT" remote get-url origin)")
  elif [ -e "$STATE" ]; then
    # A box set up by other scripts, with its checkout somewhere else.
    old=before-$(date +%Y%m%d%H%M%S)
  fi
  stop_factory
  if [ "$old" = "$new" ]; then
    echo "set-aside: the box already serves $REPO"
    return
  fi
  if [ -n "$old" ]; then
    [ ! -e "$PARKED/$old" ] || die "$PARKED/$old exists already"
    mkdir -p "$PARKED/$old"
    [ ! -e "$PROJECT" ] || mv "$PROJECT" "$PARKED/$old/project"
    [ ! -e "$STATE" ] || mv "$STATE" "$PARKED/$old/factory"
    echo "set-aside: the old project is in $PARKED/$old"
  fi
  if [ -d "$PARKED/$new" ]; then
    [ ! -e "$PARKED/$new/project" ] || mv "$PARKED/$new/project" "$PROJECT"
    [ ! -e "$PARKED/$new/factory" ] || mv "$PARKED/$new/factory" "$STATE"
    # Only an empty folder goes.
    rmdir "${PARKED:?}/${new:?}"
    echo "set-aside: brought back $new"
  fi
}

main "$@"
