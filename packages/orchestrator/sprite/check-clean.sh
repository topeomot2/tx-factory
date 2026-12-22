#!/usr/bin/env bash
# Fails if the box holds a credential, a git identity or task state, so a
# checkpoint of it is safe to fork. Changes nothing. Prints where a problem
# is, never the value.
#
# The scan for token shapes skips what comes from public registries and the
# Sprite image (node_modules, the pnpm store, container image layers, the
# image's own tools): those hold example keys, and nothing here writes to them.
#
# The repo is where bootstrap.sh cloned it.
set -euo pipefail

DIR=$HOME/project
problems=0

problem() {
  echo "NOT CLEAN: $*"
  problems=$((problems + 1))
}

# Reports each line of the second argument.
report() {
  local line
  while IFS= read -r line; do
    [ -z "$line" ] || problem "$1: $line"
  done <<<"$2"
}

TOKENS=(
  '-----BEGIN [A-Z ]*PRIVATE KEY-----'
  '\bsk-[A-Za-z0-9_-]{20,}'
  '\bgh[pousr]_[A-Za-z0-9]{30,}'
  '\bgithub_pat_[A-Za-z0-9_]{30,}'
  '\bAKIA[0-9A-Z]{16}\b'
  '\bxox[abprs]-[A-Za-z0-9-]{10,}'
  '\bnpm_[A-Za-z0-9]{36}'
  '\bfm[12][ar]?_[A-Za-z0-9+/=_-]{20,}'
  '_authToken\s*='
)

# Files whose name alone says they hold a credential or task state.
secret_files() {
  sudo find "$HOME" /root \
    \( -name node_modules -o -path '*/share/pnpm' \) -prune -o \
    \( -type f -o -type l \) \( \
    -name .netrc -o -name .npmrc -o -name .pgpass -o -name .env \
    -o -name .git-credentials -o -name .gitconfig -o -name hosts.yml \
    -o -name .credentials.json -o -name auth.json -o -name id_rsa \
    -o -name id_ecdsa -o -name id_ed25519 -o -name authorized_keys -o -name '*.pem' -o -name '*.key' \
    -o -name '.*_history' -o -name 'factory.db*' \
    -o -path '*/.docker/config.json' -o -path '*/.config/git/config' \
    -o -path '*/.aws/*' -o -path '*/.fly/*' -o -path '*/.sprites/*' \
    -o -path '*/.claude/projects/*' \) -print
}

token_files() {
  local args=() pattern file status=0 found
  for pattern in "${TOKENS[@]}"; do args+=(-e "$pattern"); done
  # From /, because a glob that starts with / is relative to where rg runs.
  found=$(cd / && sudo rg --hidden --no-ignore --text --files-with-matches \
    "${args[@]}" \
    -g '!node_modules' -g '!**/share/pnpm/store' \
    -g '!/var/lib/docker' -g '!/var/lib/containerd' \
    -g '!/opt/s2-default' -g '!/opt/node-v*' -g '!/home/*/.grok/bin' \
    -g '!/usr/local/bin' -g '!/usr/local/rustup' \
    -g '!/usr/local/share/mise/installs' \
    /etc /home /root /opt /srv /tmp /usr/local /var) || status=$?
  # 1 is "no match". Anything else means the scan did not finish.
  [ "$status" -le 1 ] || return "$status"
  while IFS= read -r file; do
    # The repo's tracked files are public; check_repo proves they are unchanged.
    case $file in
      "" | "$DIR"/.git/*) ;;
      "$DIR"/*)
        git -C "$DIR" ls-files --error-unmatch "$file" >/dev/null 2>&1 && continue
        ;;
    esac
    echo "$file"
  done <<<"$found"
}

check_repo() {
  local git=(git -C "$DIR")
  report "repo: local change" "$("${git[@]}" status --porcelain)"
  report "repo: extra worktree" "$("${git[@]}" worktree list | tail -n +2)"
  report "repo: local ref" \
    "$("${git[@]}" for-each-ref --format='%(refname)' refs/heads refs/stash)"
  # A pushed commit, so nothing in it is private to this box.
  [ -n "$("${git[@]}" branch --remotes --contains HEAD)" ] ||
    problem "repo: HEAD is on no remote branch"
  report "git config" "$("${git[@]}" config --list --show-origin | cut -d= -f1 |
    grep -iE 'user\.|credential|extraheader|insteadof' || true)"
  case $("${git[@]}" remote get-url origin) in
    *@*) problem "repo: credentials in the remote URL" ;;
  esac
}

# Names only, from every running process.
secret_variables() {
  sudo sh -c 'cat /proc/[0-9]*/environ 2>/dev/null || true' | tr '\0' '\n' |
    cut -d= -f1 | sort -u |
    grep -aE '^[A-Za-z0-9_]*(TOKEN|SECRET|PASSWORD|API_?KEY|PRIVATE_KEY)[A-Za-z0-9_]*$' ||
    true
}

main() {
  command -v rg >/dev/null || {
    echo "check-clean: needs ripgrep" >&2
    exit 2
  }
  # Assigned first, so a scan that breaks stops the script.
  local files tokens variables containers volumes
  files=$(secret_files)
  tokens=$(token_files)
  variables=$(secret_variables)
  containers=$(sudo docker ps --all --format '{{.Names}}')
  volumes=$(sudo docker volume ls --format '{{.Name}}')
  report "credential or state file" "$files"
  report "looks like a token" "$tokens"
  report "environment variable" "$variables"
  report "factory" "$(sudo find /etc/tx-factory "$HOME/factory" \
    /etc/systemd/system/factory.service \
    /etc/systemd/system/factory-poll.service -maxdepth 0 2>/dev/null || true)"
  report "container" "$containers"
  report "volume" "$volumes"
  check_repo
  if [ "$problems" -gt 0 ]; then
    echo "check-clean: $problems problem(s)"
    exit 1
  fi
  echo "check-clean: clean"
}

main "$@"
