#!/usr/bin/env bash
set -euo pipefail

if [[ $(uname -s) != Linux || $(uname -m) != x86_64 ]]; then
  echo 'The AOT release package is qualified only on Linux x86-64.' >&2
  exit 1
fi
if [[ $(bun --version) != 1.4.5 ]]; then
  echo 'Build the release package with Bun 1.4.5.' >&2
  exit 1
fi
version=$(bun -e 'console.log((await Bun.file("package.json").json()).version)')
env -u GITHUB_OUTPUT bun run scripts/release-tags.ts "v$version" > /dev/null
name="packrat-$version-linux-x64"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
bundle="$work/$name"
mkdir -p "$bundle/docs" "$bundle/licenses" "$bundle/node_modules" dist/release
install -m 0755 dist/packrat "$bundle/packrat"
cp -a node_modules/playwright node_modules/playwright-core "$bundle/node_modules/"
cp LICENSE "$bundle/"
cp docs/{aot-release,mcp,configuration,release,umcp-NOTICE,bun-1.4.5-LICENSE}.md "$bundle/docs/"
cp Dockerfile "$bundle/"  # Browser library package list, not needed at runtime.

# Keep npm dependency notices separate from the runtime, including notices for
# packages whose JS is embedded in the binary. Playwright also carries its own.
while IFS= read -r -d '' license; do
  install -Dm0644 "$license" "$bundle/licenses/${license#node_modules/}"
done < <(find node_modules -maxdepth 3 -type f \( -iname 'license*' -o -iname 'notice*' -o -iname 'copying*' \) -print0)

artifact="$name.tar.gz"
tar -C "$work" -czf "dist/release/$artifact" "$name"
(cd dist/release && sha256sum "$artifact" > "$artifact.sha256")
printf 'Package: dist/release/%s\nSHA-256: dist/release/%s.sha256\n' "$artifact" "$artifact"
