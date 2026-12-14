#!/usr/bin/env bash
# Developer helper: (re)generate a chaincode's package-lock.json with the pinned Node/npm inside WSL, build it once to
# prove it compiles, and copy the lockfile back into the repository. Usage: lock-chaincode.sh <source dir> <name>
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$here/fabric.env"
export PATH="$HOME/.local/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
src="$1"; name="$2"
staged="$(bash "$here/stage-chaincode.sh" "$src" "$name")"
cd "$staged"
npm install --no-audit --no-fund
npm run build
node -e 'const m = require("./dist/index.js"); console.log("contracts:", m.contracts.map((c) => new c().getName()).join(","))'
cp package-lock.json "$src/package-lock.json"
echo "lockfile written to $src/package-lock.json"
