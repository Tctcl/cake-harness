// next build writes some prefetch files as "__next.a/b.txt", while the browser asks for "__next.a.b.txt".
// Copy each one to the name the browser uses, so links load instantly and nothing answers 404.
import { copyFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const files = (await readdir('dist', { recursive: true })).map((name) => name.replaceAll('\\', '/'));
let copied = 0;
for (const name of files) {
  const match = name.match(/^(.*?)(__next\..+\/.+\.txt)$/);
  if (!match) continue;
  await copyFile(path.join('dist', name), path.join('dist', match[1] + match[2].replaceAll('/', '.')));
  copied += 1;
}
console.log(`prefetch files renamed: ${copied}`);
