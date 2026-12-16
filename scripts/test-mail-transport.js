// Transport check for src/services/mailer.js against a fake local Resend API. Sends no real mail.
import http from 'http';
import { deliverEmail } from '../src/services/mailer.js';

let mode = 'ok'; let got = null;
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
    got = { auth: req.headers.authorization, body: JSON.parse(b) };
    if (mode === 'hang') return;
    res.writeHead(mode === 'ok' ? 200 : 403, { 'Content-Type': 'application/json' });
    res.end(mode === 'ok' ? '{"id":"x"}' : '{"message":"The susvibez.com domain is not verified"}');
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
delete process.env.EMAIL_USER; delete process.env.EMAIL_REDIRECT_TO; delete process.env.EMAIL_FROM; delete process.env.SUPPORT_EMAIL;
process.env.RESEND_API_KEY = 'test-key';
process.env.RESEND_API_URL = `http://127.0.0.1:${srv.address().port}/emails`;
let bad = 0; const ok = (n, c) => { console.log(c ? '  ok  ' : '  FAIL', n); if (!c) bad += 1; };
const mail = { to: 'jane@example.com', subject: 'Hi', html: '<p>x</p>', text: 'x', type: 'shipped', orderNumber: 'SV-T' };

let r = await deliverEmail(mail);
ok('sent', r.status === 'sent' && got.body.to[0] === 'jane@example.com' && got.auth === 'Bearer test-key');
ok('from and reply-to are support@', got.body.from === 'SusVibez <support@susvibez.com>' && got.body.reply_to === 'support@susvibez.com');
process.env.EMAIL_REDIRECT_TO = 'test@example.com'; r = await deliverEmail(mail);
ok('redirect goes only to the test inbox', r.redirected && got.body.to.length === 1 && got.body.to[0] === 'test@example.com' && got.body.subject.startsWith('[TEST'));
delete process.env.EMAIL_REDIRECT_TO;
mode = 'deny'; r = await deliverEmail(mail);
ok('refusal is reported with its reason', r.status === 'failed' && /403.*not verified/.test(r.error) && !r.error.includes('test-key'));
mode = 'hang'; const t = Date.now(); r = await deliverEmail(mail);
ok(`hang fails fast (${Math.round((Date.now() - t) / 1000)}s)`, r.status === 'failed' && Date.now() - t < 13000);
srv.closeAllConnections(); srv.close();
console.log(bad ? `${bad} FAIL` : 'all ok'); process.exit(bad ? 1 : 0);
