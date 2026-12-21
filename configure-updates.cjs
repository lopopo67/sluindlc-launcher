const fs = require('node:fs');
const path = require('node:path');
const file = path.join(__dirname, 'update-config.json');
const value = String(process.argv[2] || '').trim();

if (!value) {
  console.log('No update source supplied. Existing update-config.json was kept unchanged.');
  process.exit(0);
}

let config;
if (/^https:\/\//i.test(value)) {
  let parsed;
  try { parsed = new URL(value); } catch { console.error('Invalid HTTPS update URL.'); process.exit(1); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    console.error('Update URL must use HTTPS and must not contain credentials.'); process.exit(1);
  }
  config = { provider: 'generic', url: parsed.href.endsWith('/') ? parsed.href : `${parsed.href}/` };
} else {
  const match = value.match(/^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9_.-]{1,100})$/);
  if (!match) {
    console.error('Enter GitHub owner/repository or an HTTPS update folder URL.'); process.exit(1);
  }
  config = { provider: 'github', owner: match[1], repo: match[2], releaseType: 'release' };
}

fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', 'utf8');
console.log(`Update source configured: ${value}`);
