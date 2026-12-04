# Sourced by the build scripts (bash): skipping a build whose artifact is fresh, by scripts/check-dist.ts's records of
# its inputs. An artifact is fresh when its files exist and the hash of its inputs' contents recorded when it was built
# is the working tree's (committed or not); FORCE=1 rebuilds whatever the record says.
#
#   fresh <name> <variable>    true, saying so on standard error, when the artifact is fresh; else false, with its
#                              record removed (so a build that stops part way is never fresh) and the inputs hash in
#                              <variable>, taken before anything is built
#   record <name> <hash>       once it's built: records the hash
_fresh_dist=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/check-dist.ts

fresh() {
  local out code=0
  out=$(node "$_fresh_dist" --fresh "$1") || code=$?
  [ $code -le 1 ] || exit $code
  if [ $code = 0 ]; then echo "$1: up to date" >&2; return 0; fi
  printf -v "$2" '%s' "$out"
  return 1
}

record() { node "$_fresh_dist" --record "$1" "$2"; }
