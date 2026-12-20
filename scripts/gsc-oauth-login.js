// Run ONCE on your own computer (not on the server) to link Search Console with YOUR Google account, read-only.
//   node scripts/gsc-oauth-login.js ~/Downloads/client_secret_XXXX.json
// It opens Google in the browser, you approve "View Search Console data", and the result
// (client id + secret + refresh token, one line of JSON) is copied to the clipboard.
// Paste it in Render as GSC_OAUTH_JSON. Nothing is printed in full and nothing is saved to disk.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { OAuth2Client } from 'google-auth-library';

const file = process.argv[2];
if (!file) { console.error('Usage: node scripts/gsc-oauth-login.js <path to client_secret_*.json>'); process.exit(1); }
const j = JSON.parse(readFileSync(file, 'utf8'));
const c = j.installed || j.web;
if (!c?.client_id || !c?.client_secret) { console.error('This file is not an OAuth client (Desktop app) JSON.'); process.exit(1); }

const server = createServer();
server.listen(0, '127.0.0.1', () => {
  const redirect = `http://127.0.0.1:${server.address().port}`;
  const client = new OAuth2Client(c.client_id, c.client_secret, redirect);
  const url = client.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: ['https://www.googleapis.com/auth/webmasters.readonly'] });
  console.log('\nOpening Google in your browser. If it does not open, paste this link:\n' + url + '\n');
  try { spawn('open', [url], { stdio: 'ignore', detached: true }); } catch {}
  server.on('request', async (req, res) => {
    const code = new URL(req.url, redirect).searchParams.get('code');
    if (!code) { res.end('Waiting for Google...'); return; }
    try {
      const { tokens } = await client.getToken(code);
      if (!tokens.refresh_token) throw new Error('Google did not return a refresh token. Remove the app at myaccount.google.com/permissions and run again.');
      const line = JSON.stringify({ client_id: c.client_id, client_secret: c.client_secret, refresh_token: tokens.refresh_token });
      execFileSync('pbcopy', { input: line });
      res.end('Done. You can close this tab and go back to the Terminal.');
      console.log('OK: copied to clipboard (' + line.length + ' characters). Paste it in Render as GSC_OAUTH_JSON, then clear the clipboard.');
    } catch (e) {
      res.end('Error: ' + e.message);
      console.error('Error:', e.message);
    } finally {
      server.close(); setTimeout(() => process.exit(0), 200);
    }
  });
});
