#!/usr/bin/env bash
set -euo pipefail
umask 077

root="$HOME/riegoguard"
repo="Jimmy-LLica/REDES_IMPLEMENTACION"
api="https://api.github.com/repos/$repo"
http=(curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --connect-timeout 10)
github_json() {
  "${http[@]}" --max-time 30 -H 'Accept: application/vnd.github+json' "$api/$1"
}
main_sha() {
  github_json branches/main | python3 -c 'import json, sys; print(json.load(sys.stdin)["commit"]["sha"])'
}

exec 9>"$root/actualizar.lock"
flock -n 9 || exit 0

sha="$(main_sha)"
if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
  echo 'GitHub no devolvió un commit válido para main.' >&2
  exit 1
fi
if [[ "$(readlink "$root/current" || true)" == "$root/releases/$sha" &&
      -f "$root/stack.env" && -f "$root/config-activa.sha256" ]] &&
   [[ "$(sha256sum < "$root/stack.env")" == "$(< "$root/config-activa.sha256")" ]] &&
   { ! grep -q '^RG_PUBLIC_HOST=.' "$root/stack.env" ||
     openssl x509 -in "$root/tls/server.crt" -noout -checkend 2592000 >/dev/null 2>&1; }; then
  exit 0
fi

resultado="$(github_json "actions/workflows/desplegar-vps.yml/runs?branch=main&head_sha=$sha&per_page=10" |
  python3 -c '
import json
import sys

for run in json.load(sys.stdin)["workflow_runs"]:
    if (run["head_sha"] == sys.argv[1] and run["head_branch"] == "main"
            and run["event"] in ("push", "workflow_dispatch")):
        print(run["conclusion"] if run["status"] == "completed" else run["status"])
        break
else:
    print("sin validación")
' "$sha")"
if [[ "$resultado" != success ]]; then
  printf 'Esperando validación exitosa de main. Commit %s (%s).\n' "$sha" "$resultado"
  exit 0
fi

work="$(mktemp -d "$root/actualizacion.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
archive="$work/codigo.tar.gz"
"${http[@]}" --max-time 180 -o "$archive" "https://codeload.github.com/$repo/tar.gz/$sha"
tar -xOzf "$archive" "REDES_IMPLEMENTACION-$sha/integrations/desplegar.sh" > "$work/desplegar.sh"
if [[ "$(main_sha)" != "$sha" ]]; then
  echo 'main cambió durante la descarga. La próxima consulta comprobará la versión nueva.'
  exit 0
fi

printf 'Desplegando commit validado por GitHub %s.\n' "$sha"
bash "$work/desplegar.sh" "$sha" "$archive"
