// Resolves the email renderer: the real templates from src/emails/index.js (Mail lane) when that
// module exists, otherwise the local stub. Resolved once, lazily, so nothing changes at merge time.
import { renderEmail as stubRender } from './emailRenderStub.js';

let _render = null;
let _source = 'stub';

async function resolve() {
  if (_render) return _render;
  try {
    const mod = await import('../emails/index.js');
    if (typeof mod.renderEmail !== 'function') throw new Error('src/emails/index.js has no renderEmail export');
    _render = mod.renderEmail;
    _source = 'emails';
  } catch (err) {
    if (err?.code !== 'ERR_MODULE_NOT_FOUND' || !String(err.message).includes('emails/index.js')) {
      // The module exists but failed to load: surface it instead of silently using the stub.
      console.error('Email templates failed to load, using stub:', err.message);
    }
    _render = stubRender;
    _source = 'stub';
  }
  return _render;
}

export async function renderEmail(type, ctx) {
  const render = await resolve();
  const out = await render(type, ctx);
  if (!out || typeof out.subject !== 'string' || typeof out.html !== 'string') {
    throw new Error(`renderEmail(${type}) returned an invalid result`);
  }
  return { subject: out.subject, html: out.html, text: typeof out.text === 'string' ? out.text : '' };
}

export function rendererSource() { return _source; }
