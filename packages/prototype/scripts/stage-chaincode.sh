#!/usr/bin/env bash
# Copy a chaincode folder from the repository (on /mnt/d) into the WSL home folder, without node_modules or dist,
# so the test network's deployCC builds it on the Linux file system and never writes into the repository.
# Usage: stage-chaincode.sh <source dir> <name>   -> prints the staged path
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$here/fabric.env"
src="$1"; name="$2"
dest="$FABRIC_HOME/staged/$name"
rm -rf "$dest" && mkdir -p "$dest"
tar -C "$src" --exclude=node_modules --exclude=dist -cf - . | tar -C "$dest" -xf -
echo "$dest"
