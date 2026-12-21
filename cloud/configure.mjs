import { writeFile } from 'node:fs/promises';

const [urlText, key, siteText = 'https://tsuzuki-anime.fragrantapple5.chatgpt.site'] = process.argv.slice(2);
const url = new URL(urlText);
const site = new URL(siteText);
if (url.protocol !== 'https:' || !(/^[a-z0-9-]+\.supabase\.co$/.test(url.hostname) || url.hostname === 'a1d419e3378260b83edd455d10ceee2d.supa.tatnet.cloud') ||
    url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash ||
    !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key || '') ||
    site.protocol !== 'https:' || site.username || site.password) {
  throw new Error('Use the HTTPS Supabase Project URL and sb_publishable_ key.');
}
await writeFile(new URL('./dist/cloud-config.js', import.meta.url),
  `export const projectUrl = ${JSON.stringify(url.origin)};\n` +
  `export const publishableKey = ${JSON.stringify(key)};\n` +
  `export const webOrigin = ${JSON.stringify(site.origin)};\n`);
