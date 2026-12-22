#!/usr/bin/env bash
# Turns a fresh Fly.io Sprite (Ubuntu) into the factory box: Docker, Node,
# pnpm, the orchestrator, the project's repo with its dependencies, and, when
# the project has them, the Playwright browser and the container images its
# tests start. Clones through the broker when connect-broker.sh ran before it;
# without a broker the repo must be public. Safe to run again: it updates what
# changed and leaves the rest.
#
#   bootstrap.sh <repo url>
#
#   BOOTSTRAP_REF         branch to check out (default: main)
#   ORCHESTRATOR_PACKAGE  what npm installs (default: @tx-factory/orchestrator
#                         at the version of @tx-factory/checks in the project)
#
# Versions are never written here: Node comes from .nvmrc, pnpm and the
# orchestrator from package.json, the browser from the lockfile, images from
# compose.yaml.
set -euo pipefail

REPO=${1:?usage: bootstrap.sh <repo url>}
REF=${BOOTSTRAP_REF:-main}
DIR=$HOME/project
FACTORY=/opt/tx-factory

step() { printf '\n=== %s [%s]\n' "$*" "$(date +%T)"; }
die() {
  echo "bootstrap: $*" >&2
  exit 1
}

apt_install() {
  local missing=() package
  for package in "$@"; do
    [[ $(dpkg-query -W -f '${Status}' "$package" 2>/dev/null) == *"ok installed"* ]] ||
      missing+=("$package")
  done
  [ ${#missing[@]} -eq 0 ] && return
  local apt=(sudo env DEBIAN_FRONTEND=noninteractive apt-get -qq
    -o Acquire::Retries=3 -o DPkg::Lock::Timeout=300)
  "${apt[@]}" update
  "${apt[@]}" install -y --no-install-recommends "${missing[@]}"
}

install_docker() {
  apt_install ca-certificates curl git xz-utils docker.io \
    docker-compose-v2 ripgrep
  sudo systemctl enable --now docker
  # Takes effect in the next session; this script uses sudo until then.
  sudo usermod -aG docker "$(id -un)"
  sudo docker info --format 'Docker {{.ServerVersion}}, {{.Driver}}'
}

# git, signed in to the broker. The token goes in the environment of this one
# process, never in its arguments, the remote's URL or a config file.
broker_git() {
  local token
  token=$(sudo cat /etc/tx-factory/orchestrator-token)
  GIT_CONFIG_COUNT=2 \
    GIT_CONFIG_KEY_0=http.extraHeader \
    GIT_CONFIG_VALUE_0="Authorization: Bearer $token" \
    GIT_CONFIG_KEY_1=http.extraHeader \
    GIT_CONFIG_VALUE_1="x-factory-event: bootstrap" \
    git "$@"
}

# Detached, so the checkout never holds a branch a worktree may want. Git
# refuses to switch if that would overwrite local changes, and we stop.
fetch_repo() {
  if [ ! -d "$DIR/.git" ]; then
    git init --quiet "$DIR"
    git -C "$DIR" remote add origin "$REPO"
  fi
  [ "$(git -C "$DIR" remote get-url origin)" = "$REPO" ] ||
    die "$DIR is a clone of another repo: a box serves one project"
  local source=origin git=git broker
  if sudo test -f /etc/tx-factory/broker; then
    broker=$(sudo sed -n 's/^BROKER_URL=//p' /etc/tx-factory/broker)
    source=$broker/git git=broker_git
  fi
  GIT_TERMINAL_PROMPT=0 "$git" -C "$DIR" fetch --quiet "$source" \
    "+refs/heads/$REF:refs/remotes/origin/$REF"
  git -C "$DIR" switch --quiet --detach "refs/remotes/origin/$REF"
  git -C "$DIR" log -1 --format='%h %s'
}

install_node() {
  local version arch name home tmp
  version=$(tr -d 'v[:space:]' <"$DIR/.nvmrc")
  case $(uname -m) in
    x86_64) arch=x64 ;;
    aarch64) arch=arm64 ;;
    *) die "no Node build for $(uname -m)" ;;
  esac
  name=node-v$version-linux-$arch
  home=/opt/$name
  if [ ! -x "$home/bin/node" ]; then
    tmp=$(mktemp -d)
    (
      cd "$tmp"
      curl -fsSL --retry 3 -O "https://nodejs.org/dist/v$version/$name.tar.xz"
      curl -fsSL --retry 3 -O "https://nodejs.org/dist/v$version/SHASUMS256.txt"
      grep " $name.tar.xz\$" SHASUMS256.txt | sha256sum --check --strict
      tar -xJf "$name.tar.xz"
    )
    sudo rm -rf "$home"
    sudo chown -R root:root "$tmp/$name"
    sudo mv "$tmp/$name" "$home"
    rm -rf "$tmp"
  fi

  local pnpm
  pnpm=$(PATH="$home/bin:$PATH" node -p \
    'require(process.argv[1]).packageManager.split("+")[0]' "$DIR/package.json")
  if [ "pnpm@$("$home/bin/node" "$home/bin/pnpm" --version 2>/dev/null)" != "$pnpm" ]; then
    sudo env "PATH=$home/bin:$PATH" "$home/bin/npm" install --global --silent "$pnpm"
  fi

  # The Sprite image has its own, older Node early in PATH. ~/.local/bin is
  # ahead of it in every session; /usr/local/bin covers sudo and systemd.
  local tool
  mkdir -p "$HOME/.local/bin"
  for tool in node npm npx pnpm; do
    ln -sfn "$home/bin/$tool" "$HOME/.local/bin/$tool"
    sudo ln -sfn "$home/bin/$tool" "/usr/local/bin/$tool"
  done
  export PATH="$HOME/.local/bin:$PATH"
  hash -r
  [ "$(node --version)" = "v$version" ] || die "node is $(node --version), want v$version"
  echo "Node $(node --version), pnpm $(pnpm --version)"
}

# Root owns it, so no agent (they run as the normal user) can change it.
install_orchestrator() {
  local package=${ORCHESTRATOR_PACKAGE:-}
  if [ -z "$package" ]; then
    local version
    version=$(node -p \
      'require(process.argv[1]).devDependencies?.["@tx-factory/checks"] ?? ""' \
      "$DIR/package.json")
    [[ $version =~ ^[0-9] ]] ||
      die "package.json has no exact version of @tx-factory/checks"
    package=@tx-factory/orchestrator@$version
  fi
  sudo mkdir -p "$FACTORY"
  [ -f "$FACTORY/package.json" ] ||
    echo '{ "private": true }' | sudo tee "$FACTORY/package.json" >/dev/null
  sudo npm install --prefix "$FACTORY" --save-exact --ignore-scripts \
    --no-audit --no-fund --loglevel=error "$package"
  echo "$package"
}

install_dependencies() {
  cd "$DIR"
  CI=true pnpm install --frozen-lockfile
  if [ -f tests/e2e/package.json ]; then
    # --with-deps installs the browser's system libraries with apt.
    CI=true pnpm --dir tests/e2e exec playwright install --with-deps chromium
  else
    echo "No tests/e2e yet: no browser installed"
  fi
}

pull_compose_images() {
  if [ ! -f "$DIR/compose.yaml" ]; then
    echo "No compose.yaml yet: no service images pulled"
    return
  fi
  sudo docker compose --project-directory "$DIR" pull --quiet
}

# Testcontainers' cleanup container is in no compose file, so ask the
# installed package which one it starts.
pull_cleanup_image() {
  local image builds
  builds=("$DIR"/node_modules/.pnpm/testcontainers@*/node_modules/testcontainers/build)
  [ -d "${builds[0]}" ] || return 0
  image=$(grep -rhoE 'testcontainers/ryuk:[0-9][0-9.]*[0-9]' \
    "${builds[@]}" --include='*.js' |
    sort -u | head -n 1) || true
  [ -n "$image" ] || die "cannot find the Ryuk image in testcontainers"
  sudo docker pull --quiet "$image"
}

# In a function, so a half-uploaded script runs nothing.
main() {
  [ "$(id -u)" -ne 0 ] || die "run as the Sprite's normal user, not root"
  step "Docker"
  install_docker
  step "Repo"
  fetch_repo
  step "Node and pnpm, with the container images pulling alongside"
  local images
  pull_compose_images &
  images=$!
  install_node
  step "Orchestrator"
  install_orchestrator
  step "Dependencies and browser"
  install_dependencies
  step "Container images"
  wait "$images"
  pull_cleanup_image
  step "Done. Open a new session before using docker without sudo."
}

main "$@"
