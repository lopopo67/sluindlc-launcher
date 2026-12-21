const fs = require('node:fs');
const path = require('node:path');
const packageJson = require('./package.json');
const config = { ...packageJson.build };
const updateConfigPath = path.join(__dirname, 'update-config.json');
let updateConfig = {};
try { updateConfig = JSON.parse(fs.readFileSync(updateConfigPath, 'utf8')); } catch { /* updater is configured in the app after installation */ }

if (String(updateConfig.provider || '').toLowerCase() === 'github'
  && updateConfig.owner && updateConfig.repo) {
  config.publish = [{
    provider: 'github',
    owner: String(updateConfig.owner),
    repo: String(updateConfig.repo),
    releaseType: 'release'
  }];
} else if (String(updateConfig.provider || '').toLowerCase() === 'generic' && updateConfig.url) {
  const parsed = new URL(String(updateConfig.url));
  if (parsed.protocol !== 'https:') throw new Error('SLUINDLC update feed must use HTTPS.');
  config.publish = [{ provider: 'generic', url: parsed.href.endsWith('/') ? parsed.href : `${parsed.href}/` }];
} else {
  delete config.publish;
}

module.exports = config;
