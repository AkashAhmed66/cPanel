#!/usr/bin/env bash
# Runs INSIDE a throwaway Ubuntu container (see ../test-update.sh). Exercises deploy/update.sh against a real git repository
# (a local "origin") with `docker` replaced by a mock that behaves like the panel's stack: it builds, runs migrations when it starts
# code that has more migrations, dumps and restores the database, and reports health from the code that is checked out.
set -uo pipefail
if ! command -v git >/dev/null || ! command -v jq >/dev/null; then apt-get update -qq >/dev/null 2>&1; apt-get install -y -qq git jq >/dev/null 2>&1; fi
git config --global user.email t@example.com; git config --global user.name tester; git config --global init.defaultBranch main; git config --global advice.detachedHead false
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); echo "ok   - $1"; }
bad()  { FAIL=$((FAIL+1)); echo "FAIL - $1"; [ -n "${2:-}" ] && echo "$2" | tail -${3:-25} | sed 's/^/       | /'; }
check() { # check "name" "condition command"
  if eval "$2"; then ok "$1"; else bad "$1" "${OUT:-}"; fi
}

M=/mock/bin; mkdir -p $M /tmp/ms; export PATH="$M:$PATH" MS=/tmp/ms
cat > $M/docker <<'X'
#!/usr/bin/env bash
# MOCK docker: only `docker compose ...`. State lives in $MS.
echo "docker $*" >> $MS/calls
[ "$1" = compose ] || exit 0; shift
[ "$1" = -p ] && shift 2
sub="$1"; shift
mig_dirs() { ls -d /work/apps/api/prisma/migrations/*/ 2>/dev/null | wc -l; }
case "$sub" in
  version) exit 0 ;;
  build) [ -e $MS/fail_build ] && { echo "build failed"; exit 1; }; grep -q badbuild /work/VERSION && { echo "build failed"; exit 1; }; echo built; exit 0 ;;
  stop) echo "$*" >> $MS/stopped; echo down > $MS/api_state; exit 0 ;;
  up) echo "$*" >> $MS/ups
      echo "$(cat /work/VERSION)" > $MS/running; echo up > $MS/api_state
      [ -e $MS/migs ] || echo 1 > $MS/migs
      n=$(mig_dirs); [ "$n" -gt "$(cat $MS/migs)" ] && echo "$n" > $MS/migs   # the migrate job
      exit 0 ;;
  ps) st=$(cat $MS/api_state 2>/dev/null || echo up); v=$(cat $MS/running 2>/dev/null || echo good)
      echo "postgres|running|healthy|0"; echo "migrate|exited||0"
      if [ "$st" = down ]; then echo "api|exited||0"
      elif echo "$v" | grep -q unhealthy || [ -e $MS/always_unhealthy ]; then echo "api|running|starting|0"
      else echo "api|running|healthy|0"; fi
      exit 0 ;;
  exec) shift  # -T
      shift      # service name
      case "$1" in
        psql) [ -e $MS/no_db ] && exit 1; case "$*" in *"select 1"*) echo 1;; *) cat $MS/migs 2>/dev/null || echo 1;; esac ;;
        pg_dump) [ -e $MS/dump_fail ] && exit 1; echo "DUMP migs=$(cat $MS/migs 2>/dev/null || echo 1)" ;;
        pg_restore) if [ "$2" = -l ] || [ "$3" = -l ]; then cat >/dev/null; exit 0; fi
                    l="$(cat)"; echo "restore $*" >> $MS/restores; echo "${l#*migs=}" > $MS/migs ;;
      esac; exit 0 ;;
esac
exit 0
X
chmod +x $M/docker
cp /src/deploy/update.sh /tmp/update.sh

reset_mock() { rm -rf $MS; mkdir -p $MS; }
mkrepo() {
  rm -rf /srv/origin.git /work /tmp/dev; reset_mock
  git init -q --bare /srv/origin.git; git clone -q /srv/origin.git /work 2>/dev/null; cd /work
  mkdir -p apps/api/prisma/migrations/0001_init; echo "-- init" > apps/api/prisma/migrations/0001_init/migration.sql; echo good > VERSION
  git add -A; git commit -qm "initial"; git push -q -u origin main 2>/dev/null
  git clone -q /srv/origin.git /tmp/dev
  echo 1 > $MS/migs; echo good > $MS/running; echo up > $MS/api_state
}
push() { # push "subject" "version" [migration name]
  ( cd /tmp/dev; git pull -q origin main 2>/dev/null; echo "$2" > VERSION; echo "$1" >> CHANGELOG
    [ -n "${3:-}" ] && { mkdir -p apps/api/prisma/migrations/$3; echo "-- $3" > apps/api/prisma/migrations/$3/migration.sql; }
    git add -A; git commit -qm "$1" >/dev/null; git push -q origin main 2>/dev/null )
}
run() { cd /work; OUT="$(PANEL_UPDATE_HEALTH_TIMEOUT=${HT:-6} bash /tmp/update.sh "$@" 2>&1)"; RC=$?; RES="$(echo "$OUT" | grep '^RESULT ' | tail -1 | sed 's/^RESULT //')"; }
r() { echo "$RES" | jq -r "$1"; }
head_sha() { git -C /work rev-parse HEAD; }

echo "# check"
mkrepo; push "Add reports" good; push "Add billing" good 0002_billing
run check
check "check reports 2 newer commits"                '[ "$RC" = 0 ] && [ "$(r .ahead)" = 2 ] && [ "$(r .behind)" = 0 ] && [ "$(r .canFastForward)" = true ]'
check "check lists the commits, newest first"        '[ "$(r ".commits[0].subject")" = "Add billing" ] && [ "$(r ".commits[1].subject")" = "Add reports" ]'
check "check names the new migrations"               '[ "$(r ".migrations|join(\",\")")" = 0002_billing ]'
check "check changes nothing"                        '[ "$(head_sha)" != "$(git -C /srv/origin.git rev-parse main)" ] && [ ! -e /work/.update ] && ! grep -q "compose \(build\|up\|stop\)" $MS/calls'
run check nope
check "check with an unknown ref says so"            '[ "$RC" = 2 ] && [ "$(r .ok)" = false ] && echo "$(r .error)" | grep -q "no such branch"'
( cd /tmp/dev; git tag v9 >/dev/null; git push -q origin v9 2>/dev/null )
run check v9
check "check can target a tag"                       '[ "$RC" = 0 ] && [ "$(r .ahead)" = 2 ]'
git -C /work checkout -q -b local-work; echo x > /work/LOCAL; git -C /work add -A; git -C /work commit -qm "local only"
run check origin/main
check "check flags a diverged checkout"              '[ "$(r .canFastForward)" = false ] && [ "$(r .behind)" = 1 ]'

echo "# apply, no migrations"
mkrepo; push "Fix typo" good; OLD=$(head_sha); NEW=$(git -C /srv/origin.git rev-parse main)
run apply
check "apply succeeds"                               '[ "$RC" = 0 ] && [ "$(r .ok)" = true ] && [ "$(r .to)" = "$NEW" ] && [ "$(r .from)" = "$OLD" ]'
check "the code is on the new commit, still on its branch" '[ "$(head_sha)" = "$NEW" ] && [ "$(git -C /work symbolic-ref --short HEAD)" = main ]'
check "a database dump was taken first and is private" 'f=$(ls /work/.update/backups/*/panel.dump) && [ -s "$f" ] && [ "$(stat -c %a /work/.update)" = 700 ]'
check "the state file says succeeded with from/to"   '[ "$(jq -r .status /work/.update/state.json)" = succeeded ] && [ "$(jq -r .from /work/.update/state.json)" = "$OLD" ]'
check "api/worker/web were stopped for the dump, then started" 'grep -q "api" $MS/stopped && [ "$(cat $MS/running)" = good ] && grep -q "up -d" $MS/calls'
check "no migrations were applied"                   '[ "$(r .migrationsApplied)" = 0 ]'
run apply
check "applying again says up to date"               '[ "$RC" = 0 ] && [ "$(r .upToDate)" = true ]'

echo "# apply with a migration"
mkrepo; push "Billing" good 0002_billing
run apply
check "apply runs the migration"                     '[ "$RC" = 0 ] && [ "$(r .migrationsApplied)" = 1 ] && [ "$(cat $MS/migs)" = 2 ]'

echo "# a version that does not build"
mkrepo; push "Broken build" badbuild 0002_x; OLD=$(head_sha)
run apply
check "build failure: nothing was stopped, code put back" '[ "$RC" = 1 ] && [ "$(r .failedStep)" = build ] && [ "$(r .rolledBack)" = true ] && [ "$(head_sha)" = "$OLD" ] && [ ! -e $MS/stopped ]'
check "build failure: the old version never stopped" '[ "$(cat $MS/running)" = good ] && [ "$(cat $MS/api_state)" = up ]'
check "build failure: state says failed"             '[ "$(jq -r .status /work/.update/state.json)" = failed ]'

echo "# a version that starts but is not healthy"
mkrepo; push "Unhealthy" unhealthy 0002_x; OLD=$(head_sha)
run apply
check "unhealthy: rolled back automatically"         '[ "$RC" = 1 ] && [ "$(r .failedStep)" = start ] && [ "$(r .rolledBack)" = true ] && [ "$(head_sha)" = "$OLD" ]'
check "unhealthy with a migration: the database was restored from the dump" '[ "$(r .dbRestored)" = true ] && [ "$(cat $MS/migs)" = 1 ] && [ -s $MS/restores ]'
check "unhealthy: the old version is running and healthy again" '[ "$(cat $MS/running)" = good ] && [ "$(cat $MS/api_state)" = up ]'
mkrepo; push "Unhealthy, no migration" unhealthy; OLD=$(head_sha)
run apply
check "unhealthy without a migration: rolled back, database left alone" '[ "$RC" = 1 ] && [ "$(r .dbRestored)" = false ] && [ ! -e $MS/restores ] && [ "$(head_sha)" = "$OLD" ]'

echo "# refusals (nothing may change)"
mkrepo; push "Next" good; OLD=$(head_sha)
echo dirty >> /work/VERSION
run apply
check "refuses a checkout with local changes"        '[ "$RC" = 2 ] && [ "$(r .refused)" = true ] && [ "$(head_sha)" = "$OLD" ] && ! grep -q "compose build" $MS/calls'
git -C /work checkout -q -- VERSION
echo local > /work/L; git -C /work add -A; git -C /work commit -qm "local commit"; OLD=$(head_sha)
run apply
check "refuses when the new code does not continue the running code" '[ "$RC" = 2 ] && echo "$(r .error)" | grep -q "straight continuation" && [ "$(head_sha)" = "$OLD" ]'
mkrepo; push "Next" good
PANEL_HOST_PATH_OK=0 run apply
check "refuses when the project folder cannot be shared with Docker" '[ "$RC" = 2 ] && echo "$(r .error)" | grep -q "Linux host"'
touch $MS/no_db
run apply
check "refuses when the database is not answering"   '[ "$RC" = 2 ] && echo "$(r .error)" | grep -q "database is not answering"'
rm -f $MS/no_db
mkdir -p /work/.update; echo '{"status":"running","step":"building"}' > /work/.update/state.json
run apply
check "refuses after an interrupted update"          '[ "$RC" = 2 ] && echo "$(r .error)" | grep -q "interrupted"'
rm -rf /work/.update
mkrepo; push "Next" good; OLD=$(head_sha); touch $MS/dump_fail
run apply
check "a failed database dump aborts before changing anything" '[ "$RC" = 1 ] && [ "$(r .failedStep)" = backup ] && [ "$(head_sha)" = "$OLD" ] && [ "$(cat $MS/api_state)" = up ]'

echo "# rollback after a successful update"
mkrepo; push "Fix" good; OLD=$(head_sha)
run rollback
check "rollback with no update recorded is refused"  '[ "$RC" = 2 ] && echo "$(r .error)" | grep -q "no recorded update"'
run apply; NEW=$(head_sha)
run rollback
check "rollback undoes an update without migrations" '[ "$RC" = 0 ] && [ "$(r .ok)" = true ] && [ "$(head_sha)" = "$OLD" ] && [ "$(jq -r .status /work/.update/state.json)" = rolled_back ]'
run rollback
check "a rollback cannot be repeated"                '[ "$RC" = 2 ]'
mkrepo; push "Billing" good 0002_billing; OLD=$(head_sha)
run apply; NEW=$(head_sha); echo 2 > $MS/migs
run rollback
check "rollback of an update with migrations needs --restore-db" '[ "$RC" = 2 ] && echo "$(r .error)" | grep -q "restore" && [ "$(head_sha)" = "$NEW" ]'
run rollback --restore-db
check "rollback with --restore-db restores the dump"  '[ "$RC" = 0 ] && [ "$(r .dbRestored)" = true ] && [ "$(head_sha)" = "$OLD" ] && [ "$(cat $MS/migs)" = 1 ]'
mkrepo; push "Fix" good; run apply; push "Another" good; git -C /work pull -q origin main 2>/dev/null
run rollback
check "rollback is refused when the code moved on since" '[ "$RC" = 2 ] && echo "$(r .error)" | grep -q "code has changed"'

echo "# both the update and the rollback fail"
mkrepo; push "Doomed" unhealthy 0002_x; touch $MS/always_unhealthy
run apply
check "exit 3 and manual steps are printed"          '[ "$RC" = 3 ] && [ "$(r .rollbackFailed)" = true ] && echo "$OUT" | grep -q "MANUAL RECOVERY" && echo "$OUT" | grep -q "panel.dump"'
check "state says rollback_failed"                   '[ "$(jq -r .status /work/.update/state.json)" = rollback_failed ]'
rm -f $MS/always_unhealthy

echo "# backups are pruned"
mkrepo; for i in 1 2 3 4 5; do push "c$i" good; run apply; done
check "only the newest 3 database dumps are kept"    '[ "$(ls -d /work/.update/backups/*/ | wc -l)" = 3 ]'

echo "# arguments"
run
check "no action prints usage"                       '[ "$RC" = 2 ] && echo "$OUT" | grep -q usage'
run bogus
check "unknown action prints usage"                  '[ "$RC" = 2 ]'

echo; echo "$PASS passed, $FAIL failed"; [ "$FAIL" = 0 ]
