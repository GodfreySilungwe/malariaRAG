const fs = require('fs');
const path = require('path');

const workerPath = path.resolve(__dirname, '../build/service-worker.js');
const buildVersion = `${Date.now()}-${(process.env.GITHUB_SHA || 'local').slice(0, 7)}`;
const worker = fs.readFileSync(workerPath, 'utf8');

if (!worker.includes('__BUILD_VERSION__')) {
  throw new Error('Service worker build version placeholder was not found.');
}

fs.writeFileSync(workerPath, worker.replace('__BUILD_VERSION__', buildVersion));
console.log(`Stamped service worker build ${buildVersion}`);
