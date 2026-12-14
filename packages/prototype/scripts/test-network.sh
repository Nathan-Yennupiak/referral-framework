#!/usr/bin/env bash
# Run fabric-samples' unmodified test-network/network.sh with the pinned tools, inside WSL.
# Usage: test-network.sh <network.sh arguments>     e.g. test-network.sh up -bft
#        test-network.sh --home                      prints the Fabric home folder (for the Windows side)
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$here/fabric.env"
if [[ "${1:-}" == "--home" ]]; then echo "$FABRIC_HOME"; exit 0; fi
# Linux tools only (no Windows PATH): Fabric's binaries first, then the pinned Node for TypeScript chaincode builds.
export PATH="$FABRIC_HOME/fabric-samples/bin:$HOME/.local/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
cd "$FABRIC_HOME/fabric-samples"
if [[ "$(git rev-parse HEAD)" != "$FABRIC_SAMPLES_COMMIT" ]]; then
  echo "fabric-samples is at $(git rev-parse HEAD), expected $FABRIC_SAMPLES_COMMIT (run setup-wsl.sh)" >&2
  exit 1
fi
# The tracked files must be unmodified. Untracked output (crypto material, channel artefacts) is expected.
if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo "fabric-samples has local modifications; the test network must be unmodified" >&2
  git status --short --untracked-files=no >&2
  exit 1
fi
cd test-network
exec ./network.sh "$@"
