#!/usr/bin/env bash
# Runs on your machine, not on the Sprite. Makes the golden checkpoint of an
# existing Sprite: bootstrap, prove it works, scrub, prove it is clean,
# checkpoint. Stops at the first step that fails, so a checkpoint made here
# always passed. Never creates or destroys a Sprite.
#
#   sprite/golden.sh <sprite> <repo url>   deletes any task work on it
set -euo pipefail

SPRITE=${1:?usage: sprite/golden.sh <sprite> <repo url>}
REPO=${2:?usage: sprite/golden.sh <sprite> <repo url>}
HERE=$(cd "$(dirname "$0")" && pwd)
REPO_ON_SPRITE=/home/sprite/project

on_sprite() { fly sprites exec --sprite "$SPRITE" --no-port-forward "$@"; }

# Uploads one of these scripts and runs it. /tmp is not kept.
run_script() {
  local name=$1
  shift
  on_sprite --file "$HERE/$name:/tmp/$name" -- bash "/tmp/$name" "$@"
}

run_script bootstrap.sh "$REPO"

# A new session each, so the docker group applies. Independent, so together.
on_sprite --dir "$REPO_ON_SPRITE" -- pnpm check &
check=$!
on_sprite --dir "$REPO_ON_SPRITE" -- pnpm test:integration
wait "$check"

run_script scrub.sh --yes
run_script check-clean.sh
# Uploads are owned by root.
on_sprite -- sudo rm -f /tmp/check-clean.sh

commit=$(on_sprite -- git -C "$REPO_ON_SPRITE" rev-parse --short HEAD)
fly sprites checkpoint create --sprite "$SPRITE" --comment "golden $commit"
