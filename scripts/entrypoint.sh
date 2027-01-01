#!/bin/sh
set -eu

load_secrets() {
  for var in $(env | grep '^FILE__' || true); do
    var_name=$(echo "${var}" | cut -d= -f1)
    var_value=$(echo "${var}" | cut -d= -f2-)

    if [ ! -f "${var_value}" ]; then
      echo "Error: Secret file '${var_value}' does not exist"
      exit 1
    fi

    new_var_name="${var_name#FILE__}"
    if [ -n "$(eval echo \${$new_var_name:-})" ]; then
      echo "Warning: ${new_var_name} was already set and will be overwritten by ${var_name}"
    fi

    export "${new_var_name}=$(cat "${var_value}")"
  done
}

load_secrets

# Running with --user <uid> often leaves HOME at "/" (or a home the uid cannot write). npm, smbclient
# and fontconfig keep caches and logs there, so point it at a writable place.
if [ -z "${HOME:-}" ] || [ ! -w "${HOME}" ]; then
  export HOME=/tmp
fi
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-${HOME}/.cache}"

mkdir -p "${CONFIG_DIR:-/app/config}" "${BACKUP_DIR:-/app/backups}"
exec npm run start -w @jellyglance/api
