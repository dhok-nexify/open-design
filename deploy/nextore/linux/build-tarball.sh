#!/usr/bin/env bash
# Build the NexTore Designer Linux tarball (NXD-D36).
#
# Produces a self-contained payload: the daemon production bundle, the built web
# app, the bundled content directories, the vendored offline assets and the
# installer files. Node 24 and bubblewrap are provided by the host; the pinned
# opencode CLI is installed by install.sh from the pinned version in this repo.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../../.."

VERSION="${VERSION:-$(node -p "require('./package.json').version")}"
ARCH="${ARCH:-$(uname -m)}"
OUT="${OUT:-dist/nextore-designer-${VERSION}-linux-${ARCH}.tar.gz}"
# Absolute on purpose: pnpm -C resolves --pack-destination relative to the
# package directory, which silently moved the Harness bundle outside the stage.
STAGE="$(pwd)/.tmp/nextore-tarball"

# The NexTore edition never calls the public preview asset host at runtime, so
# the baked clips have to be on disk before the tree is staged. Fail here rather
# than ship a package whose previews silently resolve to nothing.
echo "checking baked plugin previews"
pnpm exec tsx scripts/fetch-plugin-previews.ts --check

echo "building daemon and web"
pnpm --filter @open-design/daemon build
pnpm --filter @open-design/web build

echo "staging ${STAGE}"
rm -rf "$STAGE"
mkdir -p "$STAGE/apps"

pnpm --filter @open-design/daemon deploy --legacy --prod "$STAGE/apps/daemon"
cp -R apps/daemon/vendor "$STAGE/apps/daemon/vendor"

# The Harness connection component is a plugin bundle the daemon installs into
# the user's dsh profile at runtime. A payload that omits it can never turn an
# installed dsh into a working agent, so stage it under the daemon's resource
# root (OD_RESOURCE_ROOT points here) with the same manifest the daemon checks.
echo "packaging the DeepSeek Harness connection component"
DSH_RESOURCE_DIR="$STAGE/apps/daemon/agent-runtimes/deepseek-harness"
rm -rf "$DSH_RESOURCE_DIR"
mkdir -p "$DSH_RESOURCE_DIR"
pnpm --filter @open-design/dsh-runtime build
pnpm -C packages/dsh-runtime pack --pack-destination "$DSH_RESOURCE_DIR"
node - "$DSH_RESOURCE_DIR" <<'NODE'
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const dir = process.argv[2];
const file = fs.readdirSync(dir).find((entry) => entry.endsWith('.tgz'));
if (!file) throw new Error('dsh runtime tarball was not produced');
const pkg = JSON.parse(fs.readFileSync('packages/dsh-runtime/package.json', 'utf8'));
const sha256 = crypto.createHash('sha256')
  .update(fs.readFileSync(path.join(dir, file)))
  .digest('hex');
fs.writeFileSync(
  path.join(dir, 'manifest.json'),
  JSON.stringify({
    schemaVersion: 1,
    packageName: '@open-design/dsh-runtime',
    version: pkg.version,
    file,
    sha256,
  }, null, 2) + '\n',
);
NODE
mkdir -p "$STAGE/apps/web"
cp -R apps/web/out "$STAGE/apps/web/out"
cp LICENSE NOTICE "$STAGE/"

# These are read-only daemon resources. OD_RESOURCE_ROOT points at
# apps/daemon, so keep every bundled tree under that root instead of the
# payload root. A root-level copy is invisible to the daemon and makes the
# native installers ship with zero design systems and zero official plugins.
for mapping in \
  'skills:skills' \
  'design-templates:design-templates' \
  'design-systems:design-systems' \
  'craft:craft' \
  'prompt-templates:prompt-templates' \
  'plugins/_official:plugins/_official' \
  'plugins/registry:plugins/registry' \
  'assets/frames:frames' \
  'assets/community-pets:community-pets' \
  'data:data'; do
  from="${mapping%%:*}"
  to="${mapping#*:}"
  mkdir -p "$STAGE/apps/daemon/$(dirname "$to")"
  cp -R "$from" "$STAGE/apps/daemon/$to"
done

mkdir -p "$STAGE/install"
cp deploy/nextore/linux/install.sh "$STAGE/install/install.sh"
cp deploy/nextore/linux/nextore-designer.service.in "$STAGE/install/nextore-designer.service.in"
cp deploy/nextore/linux/designer.env.example "$STAGE/install/designer.env.example"
cp deploy/nextore/linux/OPENCODE_VERSION "$STAGE/install/OPENCODE_VERSION"
chmod 0755 "$STAGE/install/install.sh"

echo "packing $OUT"
mkdir -p "$(dirname "$OUT")"
tar --owner=0 --group=0 --numeric-owner -C "$STAGE" -czf "$OUT" .
sha256sum "$OUT" > "$OUT.sha256"
echo "wrote $OUT"
