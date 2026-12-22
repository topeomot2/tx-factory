#!/usr/bin/env bash
# Wipes everything personal or task-related from the factory box, so its
# checkpoint can be the golden one: credentials, git identity, task state,
# worktrees and branches, containers and volumes, logs and caches. Keeps
# what bootstrap.sh installed. There is no undo: checkpoint first if the box
# has work on it. Check the result with check-clean.sh.
#
# The repo is where bootstrap.sh cloned it.
set -euo pipefail

DIR=$HOME/project

# First, so nothing it started is running while the rest is deleted.
scrub_factory() {
  sudo systemctl stop factory-poll.service factory.service 2>/dev/null || true
  sudo rm -rf /etc/tx-factory /etc/systemd/system/factory.service \
    /etc/systemd/system/factory-poll.service "$HOME/factory"
  sudo systemctl daemon-reload
}

scrub_docker() {
  local ids
  ids=$(sudo docker ps --all --quiet)
  # One id per word.
  # shellcheck disable=SC2086
  [ -z "$ids" ] || sudo docker rm --force --volumes $ids >/dev/null
  sudo docker volume prune --all --force >/dev/null
  # Networks, build cache and untagged images. Keeps the pulled images.
  sudo docker system prune --force >/dev/null
}

scrub_repo() {
  cd "$DIR"
  git switch --quiet --detach --discard-changes
  local path branch
  git worktree list --porcelain | sed -n 's/^worktree //p' | tail -n +2 |
    while IFS= read -r path; do git worktree remove --force --force "$path"; done
  git worktree prune
  git stash clear
  git for-each-ref --format='%(refname:short)' refs/heads |
    while IFS= read -r branch; do git branch --quiet -D "$branch"; done
  # Untracked and ignored files: .env, factory.db, .turbo, reports.
  git clean -ffdxq --exclude=node_modules
  git config --local --remove-section user 2>/dev/null || true
  # Commits of deleted branches stay readable until they are pruned.
  rm -f .git/FETCH_HEAD .git/ORIG_HEAD
  git reflog expire --expire=now --all
  git gc --quiet --prune=now
}

scrub_home() {
  cd "$HOME"
  rm -rf .netrc .npmrc .yarnrc.yml .pgpass .git-credentials .gitconfig \
    .config/git/config .config/git/credentials .config/gh .config/pnpm/rc \
    .config/pnpm/auth.ini .config/turborepo .config/claude .config/gcloud \
    .ssh .gnupg .aws .azure .fly .sprites .docker .npm \
    .local/share/vitest .local/share/com.vercel.cli \
    .bash_history .zsh_history .python_history .node_repl_history \
    .psql_history .sqlite_history .lesshst .viminfo .wget-hsts
  # Agent CLIs: sign-ins and transcripts. Their settings come with the image.
  rm -rf .claude.json .claude.json.backup .claude/.credentials.json \
    .claude/projects .claude/todos .claude/history.jsonl \
    .claude/shell-snapshots .claude/file-history .claude/statsig \
    .codex/auth.json .codex/sessions .codex/history.jsonl \
    .gemini/oauth_creds.json .gemini/google_accounts.json
  # Task state and secret files anywhere else in the home directory.
  find . -name node_modules -prune -o -path ./.local/share/pnpm -prune -o \
    -type f \( -name 'factory.db*' -o -name .env -o -name '*.pem' \) \
    -exec rm -f {} +
}

scrub_system() {
  cd /
  sudo rm -rf /root/.npm /root/.docker /root/.gitconfig /root/.netrc \
    /root/.npmrc /root/.config/gh /root/.bash_history
  sudo find /root/.ssh -mindepth 1 -delete 2>/dev/null || true
  # systemd-private-* belongs to running services.
  sudo find /tmp /var/tmp -mindepth 1 -maxdepth 1 \
    ! -name 'systemd-private-*' ! -name '.*-unix' -exec rm -rf {} +
  sudo journalctl --quiet --rotate
  sudo journalctl --quiet --vacuum-time=1s
  sudo apt-get clean
}

main() {
  if [ "${1:-}" != --yes ]; then
    echo "scrub: deletes all task work on this box. Run with --yes." >&2
    exit 2
  fi
  scrub_factory
  scrub_docker
  scrub_repo
  scrub_home
  scrub_system
  echo "scrub: done"
}

main "$@"
