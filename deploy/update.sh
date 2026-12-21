#!/usr/bin/env bash
# Panel updater. It is run by the panel in a throwaway container of its own, so it survives the restart of the panel's
# services that it causes; it can also be run by hand from the project directory:
#
#   ./deploy/update.sh check [REF]                  fetch and report what an update would bring; changes nothing
#   ./deploy/update.sh apply [REF]                  update to REF (default: the branch's upstream) with a safety net
#   ./deploy/update.sh rollback [--restore-db]      undo the last successful update
#
# What apply does, in order, and what undoes it:
#   1. refuses unless the checkout is clean and the new code is a straight continuation of the running code
#   2. moves the code, builds the new images while the old containers keep serving      (failure: code moved back, nothing else touched)
#   3. stops api/worker/web, dumps the database, starts the new version (migrations run) (failure: automatic rollback, below)
#   4. waits until every service is healthy
#   automatic rollback: code back to the old commit, images rebuilt, and the database restored from the dump taken in step 3
#   whenever migrations ran, because a migration cannot be undone by older code.
#
# Output: log lines, and one final line "RESULT {json}" that the panel reads. Exit codes: 0 done, 1 failed but rolled back,
# 2 refused before anything changed, 3 failed and the rollback failed too (manual steps are printed).
set -uo pipefail

STATE_DIR=".update"; STATE="$STATE_DIR/state.json"; KEEP_BACKUPS=3
HEALTH_TIMEOUT="${PANEL_UPDATE_HEALTH_TIMEOUT:-240}"; MIN_FREE_KB=$((5 * 1024 * 1024))
CORE_SERVICES="api worker web"   # stopped for the consistent database dump; nginx stays up so visitors get an error page, not a dead port
ACTION="${1:-}"; shift || true
REF=""; RESTORE_DB=0
while [ $# -gt 0 ]; do case "$1" in --restore-db) RESTORE_DB=1 ;; -*) echo "unknown option $1" >&2; exit 2 ;; *) REF="$1" ;; esac; shift; done

log() { echo "[$(date -u +%H:%M:%S)] $*"; }
DC() { docker compose ${PANEL_PROJECT:+-p "$PANEL_PROJECT"} "$@"; }
dbq() { DC exec -T postgres psql -U panel -d panel -Atc "$1" 2>/dev/null | tr -d '[:space:]'; }
result() { jq -cn "$@" | sed 's/^/RESULT /'; }   # result --arg ... '{...}'
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

write_state() { # write_state status step [error]
  mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR" 2>/dev/null || true
  jq -n --arg status "$1" --arg step "$2" --arg error "${3:-}" --arg action "$ACTION" --arg from "${PREV:-}" --arg to "${TARGET:-}" \
    --arg started "${STARTED:-}" --arg finished "$([ "$1" = running ] || now)" --arg backup "${BACKUP_DIR:-}" --arg branch "${BRANCH:-}" --arg migBefore "${MIG_BEFORE:-}" --arg migAfter "${MIG_AFTER:-}" \
    '{status:$status,step:$step,error:$error,action:$action,from:$from,to:$to,startedAt:$started,finishedAt:$finished,backupDir:$backup,branch:$branch,migrationsBefore:$migBefore,migrationsAfter:$migAfter}' > "$STATE.tmp" && mv "$STATE.tmp" "$STATE"
}

commit_json() { # commit_json SHA -> {sha,subject,date}
  jq -cn --arg sha "$1" --arg subject "$(git log -1 --format=%s "$1" 2>/dev/null)" --arg date "$(git log -1 --format=%aI "$1" 2>/dev/null)" '{sha:$sha,subject:$subject,date:$date}'
}

resolve_target() { # the commit REF points to; no REF = the checked-out branch's upstream
  local c
  if [ -z "$REF" ]; then
    git rev-parse --verify -q '@{u}^{commit}' && return 0
    git rev-parse --verify -q 'origin/HEAD^{commit}' && return 0
    git rev-parse --verify -q 'origin/main^{commit}' && return 0
    return 1
  fi
  for c in "origin/$REF" "refs/tags/$REF" "$REF"; do git rev-parse --verify -q "$c^{commit}" && return 0; done
  return 1
}

host_path_ok() { [ "${PANEL_HOST_PATH_OK:-1}" = 1 ]; }

# ---------------------------------------------------------------- check
do_check() {
  log "Fetching from the remote"
  if ! timeout 120 git fetch --tags --prune --quiet origin 2>&1; then
    log "Could not fetch (no network, or the remote is unreachable)"; result '{action:"check",ok:false,error:"could not fetch from the remote"}'; return 2
  fi
  local cur target branch ahead behind dirty ff
  cur="$(git rev-parse HEAD)"; branch="$(git symbolic-ref -q --short HEAD || true)"
  target="$(resolve_target)" || { log "Nothing found for '${REF:-the upstream}'"; result --arg ref "$REF" '{action:"check",ok:false,error:("no such branch or tag: " + $ref)}'; return 2; }
  ahead="$(git rev-list --count "$cur..$target")"; behind="$(git rev-list --count "$target..$cur")"
  dirty=false; [ -n "$(git status --porcelain --untracked-files=no)" ] && dirty=true
  ff=false; [ "$behind" = 0 ] && ff=true
  local commits migrations
  commits="$(git log -n 50 --format='%H%x1f%s%x1f%an%x1f%aI' "$cur..$target" | jq -R -s -c 'split("\n")|map(select(length>0)|split("\u001f")|{sha:.[0],subject:.[1],author:.[2],date:.[3]})')"
  migrations="$(git diff --name-only "$cur" "$target" -- apps/api/prisma/migrations | awk -F/ 'NF>=6{print $5}' | sort -u | jq -R -s -c 'split("\n")|map(select(length>0))')"
  result --argjson current "$(commit_json "$cur")" --argjson target "$(commit_json "$target")" --argjson commits "${commits:-[]}" --argjson migrations "${migrations:-[]}" \
    --arg branch "$branch" --arg ref "$REF" --arg stat "$(git diff --shortstat "$cur" "$target")" --argjson ahead "$ahead" --argjson behind "$behind" \
    --argjson dirty "$dirty" --argjson ff "$ff" --argjson hostPathOk "$(host_path_ok && echo true || echo false)" \
    '{action:"check",ok:true,current:$current,target:$target,branch:$branch,ref:$ref,ahead:$ahead,behind:$behind,canFastForward:$ff,dirty:$dirty,hostPathOk:$hostPathOk,migrations:$migrations,shortstat:$stat,commits:$commits}'
  log "Running ${cur:0:8}; ${ahead} newer commit(s) available at ${target:0:8}"
}

# ---------------------------------------------------------------- helpers for apply and rollback
move_code() { if [ -n "${BRANCH:-}" ]; then git reset -q --hard "$1"; else git checkout -q --detach "$1"; fi; }

wait_healthy() { # every container up and healthy, one-shot jobs finished cleanly
  local end=$((SECONDS + HEALTH_TIMEOUT)) out bad api=0
  while [ "$SECONDS" -lt "$end" ]; do
    out="$(DC ps -a --format '{{.Service}}|{{.State}}|{{.Health}}|{{.ExitCode}}' 2>/dev/null)"
    bad="$(echo "$out" | awk -F'|' 'NF>=4 && !( ($2=="running" && ($3==""||$3=="healthy")) || ($2=="exited" && $4==0) ){print $1"="$2"/"$3}' | tr '\n' ' ')"
    api=0; echo "$out" | grep -q '^api|running|healthy|' && api=1
    [ -z "$bad" ] && [ "$api" = 1 ] && return 0
    sleep 3
  done
  log "Still not healthy after ${HEALTH_TIMEOUT}s: ${bad:-the api is not up}"; return 1
}

stop_core() { local s; for s in $CORE_SERVICES; do DC stop "$s" >/dev/null 2>&1 || true; done; }

restore_dump() { # restore_dump FILE
  log "Restoring the database from $1"
  stop_core
  DC exec -T postgres pg_restore -U panel -d panel --clean --if-exists --single-transaction < "$1"
}

# Put the code back to $1, rebuild, restore the database when migrations ran, start, check.  $2 = 1 to restore the database when it changed.
rollback_to() {
  local sha="$1" allow_db="$2" restored=false
  log "Rolling back to ${sha:0:8}"
  move_code "$sha" || { log "could not move the code back"; return 1; }
  DC build >/dev/null 2>&1 || { log "the old version failed to build"; return 1; }
  MIG_AFTER="$(dbq 'select count(*) from _prisma_migrations')"
  if [ -n "${MIG_BEFORE:-}" ] && [ "$MIG_AFTER" != "$MIG_BEFORE" ]; then
    if [ "$allow_db" = 1 ] && [ -f "${BACKUP_DIR:-/nonexistent}/panel.dump" ]; then
      restore_dump "$BACKUP_DIR/panel.dump" || { log "the database restore failed"; return 1; }; restored=true
    else log "The update changed the database ($MIG_BEFORE -> $MIG_AFTER migrations) and the old code cannot run on it without restoring the dump."; return 1; fi
  fi
  DC up -d --remove-orphans >/dev/null 2>&1 || { log "could not start the old version"; return 1; }
  wait_healthy || return 1
  DB_RESTORED=$restored; return 0
}

manual_steps() {
  cat <<EOF
MANUAL RECOVERY (the panel could not be brought back automatically):
  cd $(pwd)
  git status; git log --oneline -3                    # which code is checked out
  docker compose ps -a; docker compose logs --tail=100 api
  The database dump taken before the update: ${BACKUP_DIR:-$STATE_DIR/backups/...}/panel.dump
  To restore it:  docker compose stop api worker web && docker compose exec -T postgres pg_restore -U panel -d panel --clean --if-exists --single-transaction < <dump>
  Then: git reset --hard ${PREV:-<previous commit>} && docker compose up -d --build
EOF
}

prune_backups() { ls -1dt "$STATE_DIR"/backups/*/ 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -rf; }

# ---------------------------------------------------------------- apply
do_apply() {
  STARTED="$(now)"; PREV="$(git rev-parse HEAD)"; BRANCH="$(git symbolic-ref -q --short HEAD || true)"; DB_RESTORED=false
  refuse() { log "REFUSED: $1"; result --arg e "$1" --arg from "$PREV" '{action:"apply",ok:false,refused:true,error:$e,from:$from}'; return 2; }

  host_path_ok || { refuse "this server's project folder is not a Linux path the updater can share with Docker (updates need a Linux host)"; return 2; }
  [ -z "$(git status --porcelain --untracked-files=no)" ] || { refuse "the checkout has local changes to tracked files; commit or discard them first"; return 2; }
  if [ -f "$STATE" ] && [ "$(jq -r .status "$STATE")" = running ]; then refuse "a previous update was interrupted (see $STATE); check 'git log' and 'docker compose ps', and once the stack is healthy delete $STATE and run again (or recover by hand, see the log)"; return 2; fi
  [ "$(df -Pk . | awk 'NR==2{print $4}')" -ge "$MIN_FREE_KB" ] || { refuse "less than 5 GB free on this disk"; return 2; }
  DC version >/dev/null 2>&1 || { refuse "docker compose is not available to the updater"; return 2; }
  [ "$(dbq 'select 1')" = 1 ] || { refuse "the database is not answering, so a safe backup cannot be taken"; return 2; }
  log "Fetching from the remote"
  timeout 120 git fetch --tags --prune --quiet origin || { refuse "could not fetch from the remote"; return 2; }
  TARGET="$(resolve_target)" || { refuse "no such branch or tag: ${REF:-the upstream}"; return 2; }
  [ "$TARGET" != "$PREV" ] || { log "Already up to date"; result --arg sha "$PREV" '{action:"apply",ok:true,upToDate:true,to:$sha}'; return 0; }
  [ "$(git rev-list --count "$TARGET..$PREV")" = 0 ] || { refuse "the new code is not a straight continuation of the running code (local commits or a rewritten history); update by hand"; return 2; }

  MIG_BEFORE="$(dbq 'select count(*) from _prisma_migrations')"
  BACKUP_DIR="$STATE_DIR/backups/$(date -u +%Y%m%dT%H%M%SZ)-${PREV:0:8}"; mkdir -p "$BACKUP_DIR"; chmod 700 "$STATE_DIR" "$STATE_DIR/backups" "$BACKUP_DIR"
  write_state running "moving the code"
  log "Updating ${PREV:0:8} -> ${TARGET:0:8} (${BRANCH:-detached})"
  move_code "$TARGET" || { write_state failed "moving the code" "could not check out the new code"; result '{action:"apply",ok:false,error:"could not check out the new code"}'; return 1; }

  write_state running "building the new images"
  log "Building the new version (the current one keeps running)"
  DC build > "$BACKUP_DIR/build.log" 2>&1; local build_rc=$?
  tail -n 40 "$BACKUP_DIR/build.log"
  if [ "$build_rc" != 0 ]; then
    log "The build failed; nothing was stopped. Putting the code back."
    move_code "$PREV"; write_state failed "building the new images" "the new version failed to build"
    result --arg from "$PREV" --arg to "$TARGET" '{action:"apply",ok:false,rolledBack:true,dbRestored:false,failedStep:"build",error:"the new version failed to build; the running version was not touched",from:$from,to:$to}'; return 1
  fi

  write_state running "backing up the database"
  log "Stopping the panel briefly for a consistent database backup"
  stop_core
  if ! DC exec -T postgres pg_dump -U panel -Fc panel > "$BACKUP_DIR/panel.dump" || [ ! -s "$BACKUP_DIR/panel.dump" ] || ! DC exec -T postgres pg_restore -l < "$BACKUP_DIR/panel.dump" >/dev/null 2>&1; then
    log "The database backup failed or is unreadable; aborting before any change."
    move_code "$PREV"; DC up -d >/dev/null 2>&1; wait_healthy || true
    write_state failed "backing up the database" "the database backup failed"
    result --arg from "$PREV" --arg to "$TARGET" '{action:"apply",ok:false,rolledBack:true,dbRestored:false,failedStep:"backup",error:"the database backup failed; the update was not applied",from:$from,to:$to}'; return 1
  fi
  log "Database saved to $BACKUP_DIR/panel.dump ($(du -h "$BACKUP_DIR/panel.dump" | cut -f1))"

  write_state running "starting the new version"
  log "Starting the new version (migrations run first)"
  DC up -d --remove-orphans 2>&1 | tail -n 20
  if wait_healthy; then
    MIG_AFTER="$(dbq 'select count(*) from _prisma_migrations')"
    write_state succeeded "done"; prune_backups
    log "Updated to ${TARGET:0:8}"
    result --arg from "$PREV" --arg to "$TARGET" --arg backup "$BACKUP_DIR" --arg m1 "$MIG_BEFORE" --arg m2 "$MIG_AFTER" \
      '{action:"apply",ok:true,from:$from,to:$to,backupDir:$backup,migrationsApplied:(($m2|tonumber)-($m1|tonumber))}'
    return 0
  fi

  log "The new version is not healthy. Rolling back automatically."
  write_state running "rolling back"
  if rollback_to "$PREV" 1; then
    write_state failed "starting the new version" "the new version did not become healthy; rolled back"
    result --arg from "$PREV" --arg to "$TARGET" --argjson restored "$DB_RESTORED" '{action:"apply",ok:false,rolledBack:true,dbRestored:$restored,failedStep:"start",error:"the new version did not become healthy; the previous version is running again",from:$from,to:$to}'; return 1
  fi
  write_state rollback_failed "rolling back" "the rollback failed"
  manual_steps
  result --arg from "$PREV" --arg to "$TARGET" --arg backup "$BACKUP_DIR" '{action:"apply",ok:false,rolledBack:false,rollbackFailed:true,error:"the update failed and the automatic rollback failed too; see the manual steps in the log",from:$from,to:$to,backupDir:$backup}'
  return 3
}

# ---------------------------------------------------------------- rollback (undo the last successful update)
do_rollback() {
  STARTED="$(now)"
  refuse() { log "REFUSED: $1"; result --arg e "$1" '{action:"rollback",ok:false,refused:true,error:$e}'; return 2; }
  host_path_ok || { refuse "this server's project folder is not a Linux path the updater can share with Docker (updates need a Linux host)"; return 2; }
  [ -f "$STATE" ] || { refuse "there is no recorded update to undo"; return 2; }
  [ "$(jq -r .status "$STATE")" = succeeded ] || { refuse "the last update did not finish successfully, so there is nothing safe to undo ($(jq -r '.status+": "+.step' "$STATE"))"; return 2; }
  PREV="$(jq -r .from "$STATE")"; TARGET="$(jq -r .to "$STATE")"; BRANCH="$(jq -r .branch "$STATE")"; BACKUP_DIR="$(jq -r .backupDir "$STATE")"; MIG_BEFORE="$(jq -r .migrationsBefore "$STATE")"
  [ "$(git rev-parse HEAD)" = "$TARGET" ] || { refuse "the code has changed since that update (HEAD is not ${TARGET:0:8}); roll back by hand"; return 2; }
  [ -z "$(git status --porcelain --untracked-files=no)" ] || { refuse "the checkout has local changes to tracked files"; return 2; }
  git cat-file -e "$PREV^{commit}" 2>/dev/null || { refuse "the previous commit ${PREV:0:8} is no longer in this repository"; return 2; }
  MIG_NOW="$(dbq 'select count(*) from _prisma_migrations')"
  if [ -n "$MIG_BEFORE" ] && [ "$MIG_NOW" != "$MIG_BEFORE" ] && [ "$RESTORE_DB" != 1 ]; then
    refuse "that update changed the database ($MIG_BEFORE -> $MIG_NOW migrations). Older code cannot run on it. Roll back with the database restore, which discards everything saved since the update"; return 2
  fi
  write_state running "rolling back"
  if rollback_to "$PREV" "$RESTORE_DB"; then
    write_state rolled_back "done"
    result --arg from "$TARGET" --arg to "$PREV" --argjson restored "$DB_RESTORED" '{action:"rollback",ok:true,from:$from,to:$to,dbRestored:$restored}'; return 0
  fi
  write_state rollback_failed "rolling back" "the rollback failed"; manual_steps
  result '{action:"rollback",ok:false,rollbackFailed:true,error:"the rollback failed; see the manual steps in the log"}'; return 3
}

case "$ACTION" in
  check) do_check ;;
  apply) do_apply ;;
  rollback) do_rollback ;;
  *) echo "usage: update.sh check|apply|rollback [REF] [--restore-db]" >&2; exit 2 ;;
esac
