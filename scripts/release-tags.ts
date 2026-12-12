import { appendFileSync } from 'node:fs';
import { version as packageVersion } from '../package.json';

// Release tags only. Build metadata is omitted: Docker tags cannot contain '+'.
const tagPattern = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export function releaseTags(ref: string, version: string) {
  const match = tagPattern.exec(ref);
  if (!match || match[0] !== ref || match[4]?.split('.').some(part => /^0\d+$/.test(part)) || ref.length > 129) {
    throw new Error('Expected a v-prefixed release tag such as v0.4.0 or v0.4.0-rc.1');
  }
  if (ref !== `v${version}`) throw new Error(`Tag ${ref} does not match package.json version ${version}`);
  const stable = !match[4];
  const aliases = stable ? [`${match[1]}.${match[2]}`, match[1], 'latest'] : [];
  return { version, stable, tags: [version, ...aliases] };
}

if (import.meta.main) {
  const release = releaseTags(process.argv[2] ?? '', packageVersion);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `stable=${release.stable}\ntags<<PACKRAT_TAGS\n${release.tags.map(tag => `type=raw,value=${tag}`).join('\n')}\nPACKRAT_TAGS\n`);
  } else console.log(JSON.stringify(release));
}
