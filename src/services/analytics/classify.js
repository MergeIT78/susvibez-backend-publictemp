// Pure helpers for /api/events: traffic source, device type, country from time zone, clean paths.
// No I/O. Labels are fixed by the contract (ANALIZA.md section 1).

export const SOURCES = ['Instagram / Facebook', 'Google (căutare)', 'Google Ads', 'TikTok', 'Etsy', 'Email', 'Direct', 'Altele'];

const META_SRC = new Set(['ig', 'instagram', 'fb', 'facebook', 'meta']);
const PAID = new Set(['cpc', 'ppc', 'paid', 'paidsearch', 'paid_search', 'paid-search']);
const OTHER_ENGINES = /(^|\.)(bing|duckduckgo|yahoo)\./;

const lc = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

export function refHost(ref) {
  const s = typeof ref === 'string' ? ref.trim() : '';
  if (!s) return '';
  try {
    return new URL(s).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

const isOwnHost = (h) => h === 'susvibez.com' || h.endsWith('.susvibez.com');

/** Source from utm (wins), then click ids in the landing URL, then the referrer. */
export function classifySource({ utm, ref, path } = {}) {
  const src = lc(utm?.source);
  const med = lc(utm?.medium);
  if (src || med) {
    if (META_SRC.has(src) || src.includes('instagram') || src.includes('facebook')) return 'Instagram / Facebook';
    if (src.includes('google')) return PAID.has(med) ? 'Google Ads' : 'Google (căutare)';
    if (src.includes('tiktok')) return 'TikTok';
    if (src.includes('etsy')) return 'Etsy';
    if (OTHER_ENGINES.test(src + '.') || ['bing', 'duckduckgo', 'yahoo'].includes(src)) return 'Altele';
    if (med === 'email' || med === 'e-mail' || src === 'email' || src === 'newsletter') return 'Email';
    return 'Altele';
  }
  // Ad click ids without utm (auto-tagging): same meaning as the utm rules above.
  const q = typeof path === 'string' && path.includes('?') ? path.slice(path.indexOf('?')) : '';
  if (/[?&](gclid|gbraid|wbraid)=/.test(q)) return 'Google Ads';
  if (/[?&]fbclid=/.test(q)) return 'Instagram / Facebook';
  if (/[?&]ttclid=/.test(q)) return 'TikTok';

  const host = refHost(ref);
  if (!host || isOwnHost(host)) return 'Direct';
  if (/^(mail\.google\.com|outlook\.(live|office)\.com|mail\.yahoo\.com)$/.test(host)) return 'Email';
  if (/(^|\.)google\.[a-z.]+$/.test(host)) return 'Google (căutare)';
  if (OTHER_ENGINES.test(host + '.')) return 'Altele';
  if (/(^|\.)(instagram\.com|facebook\.com|fb\.com|fb\.me|messenger\.com|threads\.net)$/.test(host)) return 'Instagram / Facebook';
  if (/(^|\.)tiktok\.com$/.test(host)) return 'TikTok';
  if (/(^|\.)etsy\.com$/.test(host)) return 'Etsy';
  return 'Altele';
}

const BOT_UA = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|facebookexternalhit|embedly|preview|curl\/|wget|python-requests|httpclient|go-http-client|java\//i;
export const isBot = (ua) => BOT_UA.test(String(ua || ''));

/** 'mobile' | 'tablet' | 'desktop' from the User-Agent, width as tie-breaker. */
export function deviceOf(ua, w) {
  const s = String(ua || '');
  const width = Number.isFinite(w) ? w : null;
  if (/iPad|Tablet|PlayBook|Silk|Kindle|Nexus (7|9|10)/i.test(s)) return 'tablet';
  if (/Android/i.test(s) && !/Mobile/i.test(s)) return 'tablet';
  if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone|BlackBerry|Opera Mini/i.test(s)) return 'mobile';
  // iPadOS reports a Mac User-Agent; a touch-sized Mac window is almost always an iPad.
  if (/Macintosh/i.test(s) && width && width >= 744 && width <= 1032 && /Safari/i.test(s) && !/Chrome|Firefox/i.test(s)) return 'tablet';
  if (!s && width) return width < 768 ? 'mobile' : width < 1100 ? 'tablet' : 'desktop';
  return 'desktop';
}

// Common IANA time zones -> ISO 3166 country. Anything else -> null (contract: "altfel null").
const TZ = {
  // United States
  'America/New_York': 'US', 'America/Chicago': 'US', 'America/Denver': 'US', 'America/Los_Angeles': 'US',
  'America/Phoenix': 'US', 'America/Anchorage': 'US', 'America/Detroit': 'US', 'America/Boise': 'US',
  'America/Indiana/Indianapolis': 'US', 'America/Indianapolis': 'US', 'America/Kentucky/Louisville': 'US',
  'America/Louisville': 'US', 'America/Juneau': 'US', 'America/Adak': 'US', 'America/Nome': 'US',
  'America/Sitka': 'US', 'America/Menominee': 'US', 'America/North_Dakota/Center': 'US',
  'America/Indiana/Knox': 'US', 'America/Indiana/Vincennes': 'US', 'America/Kentucky/Monticello': 'US',
  'Pacific/Honolulu': 'US', 'US/Eastern': 'US', 'US/Central': 'US', 'US/Mountain': 'US', 'US/Pacific': 'US',
  'America/Puerto_Rico': 'PR',
  // Canada
  'America/Toronto': 'CA', 'America/Vancouver': 'CA', 'America/Edmonton': 'CA', 'America/Winnipeg': 'CA',
  'America/Halifax': 'CA', 'America/St_Johns': 'CA', 'America/Regina': 'CA', 'America/Montreal': 'CA',
  'America/Moncton': 'CA', 'America/Whitehorse': 'CA', 'America/Yellowknife': 'CA',
  // Latin America
  'America/Mexico_City': 'MX', 'America/Tijuana': 'MX', 'America/Monterrey': 'MX', 'America/Cancun': 'MX',
  'America/Sao_Paulo': 'BR', 'America/Argentina/Buenos_Aires': 'AR', 'America/Buenos_Aires': 'AR',
  'America/Santiago': 'CL', 'America/Bogota': 'CO', 'America/Lima': 'PE', 'America/Caracas': 'VE',
  'America/Panama': 'PA', 'America/Costa_Rica': 'CR', 'America/Guatemala': 'GT', 'America/Santo_Domingo': 'DO',
  'America/Jamaica': 'JM', 'America/Montevideo': 'UY',
  // Europe
  'Europe/London': 'GB', 'Europe/Dublin': 'IE', 'Europe/Paris': 'FR', 'Europe/Berlin': 'DE', 'Europe/Madrid': 'ES',
  'Europe/Rome': 'IT', 'Europe/Amsterdam': 'NL', 'Europe/Brussels': 'BE', 'Europe/Vienna': 'AT', 'Europe/Zurich': 'CH',
  'Europe/Stockholm': 'SE', 'Europe/Oslo': 'NO', 'Europe/Copenhagen': 'DK', 'Europe/Helsinki': 'FI',
  'Europe/Warsaw': 'PL', 'Europe/Prague': 'CZ', 'Europe/Budapest': 'HU', 'Europe/Bucharest': 'RO',
  'Europe/Sofia': 'BG', 'Europe/Athens': 'GR', 'Europe/Lisbon': 'PT', 'Europe/Istanbul': 'TR', 'Europe/Kiev': 'UA',
  'Europe/Kyiv': 'UA', 'Europe/Moscow': 'RU', 'Europe/Belgrade': 'RS', 'Europe/Zagreb': 'HR', 'Europe/Ljubljana': 'SI',
  'Europe/Bratislava': 'SK', 'Europe/Vilnius': 'LT', 'Europe/Riga': 'LV', 'Europe/Tallinn': 'EE',
  'Europe/Luxembourg': 'LU', 'Europe/Chisinau': 'MD', 'Europe/Malta': 'MT', 'Europe/Nicosia': 'CY',
  'Asia/Nicosia': 'CY', 'Atlantic/Reykjavik': 'IS', 'Atlantic/Canary': 'ES', 'Atlantic/Madeira': 'PT',
  'Europe/Sarajevo': 'BA', 'Europe/Skopje': 'MK', 'Europe/Tirane': 'AL', 'Europe/Podgorica': 'ME',
  'Europe/Monaco': 'MC', 'Europe/Andorra': 'AD', 'Europe/Gibraltar': 'GI', 'Europe/Minsk': 'BY',
  // Asia / Middle East
  'Asia/Tokyo': 'JP', 'Asia/Seoul': 'KR', 'Asia/Shanghai': 'CN', 'Asia/Hong_Kong': 'HK', 'Asia/Singapore': 'SG',
  'Asia/Kolkata': 'IN', 'Asia/Calcutta': 'IN', 'Asia/Dubai': 'AE', 'Asia/Manila': 'PH', 'Asia/Jakarta': 'ID',
  'Asia/Bangkok': 'TH', 'Asia/Ho_Chi_Minh': 'VN', 'Asia/Saigon': 'VN', 'Asia/Kuala_Lumpur': 'MY', 'Asia/Taipei': 'TW',
  'Asia/Jerusalem': 'IL', 'Asia/Tel_Aviv': 'IL', 'Asia/Karachi': 'PK', 'Asia/Riyadh': 'SA', 'Asia/Qatar': 'QA',
  'Asia/Kuwait': 'KW', 'Asia/Dhaka': 'BD', 'Asia/Kathmandu': 'NP', 'Asia/Colombo': 'LK', 'Asia/Tbilisi': 'GE',
  'Asia/Yerevan': 'AM', 'Asia/Baku': 'AZ', 'Asia/Almaty': 'KZ', 'Asia/Tashkent': 'UZ',
  // Oceania
  'Australia/Sydney': 'AU', 'Australia/Melbourne': 'AU', 'Australia/Brisbane': 'AU', 'Australia/Perth': 'AU',
  'Australia/Adelaide': 'AU', 'Australia/Hobart': 'AU', 'Australia/Darwin': 'AU', 'Australia/Canberra': 'AU',
  'Pacific/Auckland': 'NZ',
  // Africa
  'Africa/Johannesburg': 'ZA', 'Africa/Lagos': 'NG', 'Africa/Cairo': 'EG', 'Africa/Nairobi': 'KE',
  'Africa/Casablanca': 'MA', 'Africa/Accra': 'GH', 'Africa/Tunis': 'TN', 'Africa/Algiers': 'DZ',
};

export const countryOfTz = (tz) => (typeof tz === 'string' && Object.prototype.hasOwnProperty.call(TZ, tz) ? TZ[tz] : null);

// Query parameters that identify a page; everything else (utm, click ids) is dropped from landing paths.
const KEEP_PARAMS = ['slug', 'collection', 'category', 'tag'];

/** '/product.html?slug=x&utm_source=ig' -> '/product?slug=x' */
export function cleanPath(path) {
  const s = typeof path === 'string' ? path : '';
  if (!s.startsWith('/')) return '/';
  let u;
  try { u = new URL(s, 'https://susvibez.com'); } catch { return '/'; }
  let p = u.pathname.replace(/\/index\.html$/i, '/').replace(/\.html$/i, '') || '/';
  if (p.length > 1) p = p.replace(/\/+$/, '');
  const kept = KEEP_PARAMS.filter((k) => u.searchParams.has(k)).map((k) => `${k}=${encodeURIComponent(u.searchParams.get(k).slice(0, 120))}`);
  return (p + (kept.length ? `?${kept.join('&')}` : '')).slice(0, 300);
}
