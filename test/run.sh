#!/usr/bin/env bash
# Corre los tests unitarios: cada test/*.test.sh define funciones test_*; cada una corre en su propio
# subshell (con las librerias cargadas y el probe falso) y falla si devuelve distinto de 0.
# Uso: test/run.sh [patron]     (sin red, sin root, sin tocar el host)
set -uo pipefail

TEST_DIR=$(cd "$(dirname "$0")" && pwd)
export OARPY_ROOT=${OARPY_ROOT:-$(cd "$TEST_DIR/.." && pwd)}
filter=${1:-}
passed=0 failed=0 skipped=0
failures=()

for file in "$TEST_DIR"/*.test.sh; do
  mapfile -t tests < <(bash -c "source '$TEST_DIR/lib.sh'; source '$file'; declare -F" | awk '$3 ~ /^test_/ {print $3}')
  for t in "${tests[@]}"; do
    [[ -n $filter && $t != *"$filter"* && $file != *"$filter"* ]] && continue
    out=$(bash -c "set -uo pipefail; source '$TEST_DIR/lib.sh'; source '$file'; $t" 2>&1)
    code=$?
    name="$(basename "$file" .test.sh): ${t#test_}"
    if ((code == 0)); then
      passed=$((passed + 1))
      printf 'ok    %s\n' "$name"
    elif ((code == 77)); then
      skipped=$((skipped + 1))
      printf 'skip  %s  (%s)\n' "$name" "$(tail -n 1 <<<"$out")"
    else
      failed=$((failed + 1))
      failures+=("$name")
      out=$(tail -n 25 <<<"$out")
      printf 'FAIL  %s\n      %s\n' "$name" "${out//$'\n'/$'\n'      }"
    fi
  done
done

echo
echo "tests: $((passed + failed + skipped))  ok: $passed  fallan: $failed  omitidos: $skipped"
((failed == 0))
