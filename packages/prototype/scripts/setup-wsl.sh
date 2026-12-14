#!/usr/bin/env bash
# One-time setup of the Fabric toolchain inside WSL (Ubuntu 24.04), as the normal user. Idempotent.
# Needs: Docker Desktop's WSL integration for this distribution, jq (apt), curl, git.
# Installs, at the versions pinned in fabric.env:
#   - Node.js (checksum-verified from nodejs.org) into ~/.local/node; the test network's TypeScript deploy step runs npm
#   - fabric-samples, cloned with LF line endings, checked out at a pinned commit
#   - Fabric binaries and Docker images through Fabric's own install-fabric.sh
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=fabric.env
source "$here/fabric.env"
# Linux tools only: WSL may append the Windows PATH (Windows npm, node.exe), which Fabric's scripts must never use.
export PATH="$HOME/.local/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

for tool in docker jq curl git; do
  command -v "$tool" >/dev/null || { echo "missing: $tool" >&2; exit 1; }
done
docker compose version >/dev/null

# Node.js
if [[ "$(node --version 2>/dev/null || true)" != "v$NODE_VERSION" ]]; then
  tmp="$(mktemp -d)"
  file="node-v$NODE_VERSION-linux-x64.tar.xz"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/$file" -o "$tmp/$file"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep -F "  $file" SHASUMS256.txt | sha256sum -c -)
  rm -rf "$HOME/.local/node" && mkdir -p "$HOME/.local/node"
  tar -xJf "$tmp/$file" -C "$HOME/.local/node" --strip-components=1
  rm -rf "$tmp"
fi
echo "node $(node --version), npm $(npm --version)"

# fabric-samples
mkdir -p "$FABRIC_HOME"
cd "$FABRIC_HOME"
if [[ ! -d fabric-samples/.git ]]; then
  git clone -c core.autocrlf=false "$FABRIC_SAMPLES_REPO" fabric-samples
fi
cd fabric-samples
if [[ -n "$FABRIC_SAMPLES_COMMIT" ]]; then
  git fetch -q origin
  git -c advice.detachedHead=false checkout -q "$FABRIC_SAMPLES_COMMIT"
fi
echo "fabric-samples $(git rev-parse HEAD) ($(git log -1 --format=%cs))"
if [[ -n "$(git status --porcelain)" ]]; then
  echo "fabric-samples has local changes; the test network must be unmodified:" >&2
  git status --short >&2
  exit 1
fi

# Fabric binaries and images (install-fabric.sh pinned to the release tag)
cd "$FABRIC_HOME"
curl -fsSL "$FABRIC_INSTALL_SCRIPT_URL" -o install-fabric.sh
chmod +x install-fabric.sh
if [[ ! -x fabric-samples/bin/peer ]] || ! fabric-samples/bin/peer version | grep -q "Version: v\?$FABRIC_VERSION"; then
  (cd "$FABRIC_HOME" && ./install-fabric.sh --fabric-version "$FABRIC_VERSION" --ca-version "$FABRIC_CA_VERSION" binary)
fi
have_images=1
for img in peer orderer ccenv baseos; do
  docker image inspect "hyperledger/fabric-$img:$FABRIC_VERSION" >/dev/null 2>&1 || have_images=0
done
if [[ $have_images == 0 ]]; then
  ./install-fabric.sh --fabric-version "$FABRIC_VERSION" --ca-version "$FABRIC_CA_VERSION" docker
fi
# The test network's compose files ask for :latest. install-fabric.sh tags the pinned images as latest; check it.
for img in peer orderer; do
  [[ "$(docker image inspect --format '{{.Id}}' "hyperledger/fabric-$img:latest")" == \
     "$(docker image inspect --format '{{.Id}}' "hyperledger/fabric-$img:$FABRIC_VERSION")" ]] ||
    { echo "hyperledger/fabric-$img:latest is not $FABRIC_VERSION" >&2; exit 1; }
done
fabric-samples/bin/peer version

# Chaincode runtime image, pinned (see fabric.env)
docker image inspect "hyperledger/fabric-nodeenv:$NODEENV_VERSION" >/dev/null 2>&1 || docker pull "hyperledger/fabric-nodeenv:$NODEENV_VERSION"
id="$(docker image inspect --format '{{.Id}}' "hyperledger/fabric-nodeenv:$NODEENV_VERSION")"
[[ "$id" == "$NODEENV_IMAGE_ID" ]] || { echo "fabric-nodeenv:$NODEENV_VERSION is $id, expected $NODEENV_IMAGE_ID" >&2; exit 1; }
docker tag "hyperledger/fabric-nodeenv:$NODEENV_VERSION" hyperledger/fabric-nodeenv:2.5
echo "fabric-nodeenv:2.5 -> $NODEENV_VERSION ($id)"
