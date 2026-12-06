const { spawnSync } = require('node:child_process');
const path = require('node:path');

function run(command, args) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    shell: false,
    env: process.env,
  });
  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status || 1);
  }
}

run(process.execPath, [require.resolve('next/dist/bin/next'), 'build']);

// Vercel packages the Next.js app itself. Standalone copy is only for Render.
if (!process.env.VERCEL) {
  run(process.execPath, [path.join(__dirname, 'prepare-standalone.cjs')]);
}