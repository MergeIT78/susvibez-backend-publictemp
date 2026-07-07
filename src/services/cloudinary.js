import { v2 as cloudinary } from 'cloudinary';

// Configured lazily on first use so it picks up CLOUDINARY_URL after dotenv has
// loaded (env is only ready after index.js runs, not at import time).
let _configured = false;
function ensure() {
  if (_configured) return;
  cloudinary.config({ secure: true }); // reads CLOUDINARY_URL from the environment
  _configured = true;
}

export function isConfigured() {
  return !!process.env.CLOUDINARY_URL;
}

// Upload a Buffer to Cloudinary → returns the delivered https URL.
export function uploadBuffer(buffer, folder = 'susvibez') {
  ensure();
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder, resource_type: 'image' },
      (err, result) => (err ? reject(err) : resolve(result.secure_url))
    );
    stream.end(buffer);
  });
}

// Extract the Cloudinary public_id from a delivery URL (for deletion).
export function publicIdFromUrl(url) {
  if (!url || !url.includes('res.cloudinary.com')) return null;
  const m = url.match(/\/upload\/(?:v\d+\/)?(.+)\.[a-zA-Z0-9]+$/);
  return m ? m[1] : null;
}

// Best-effort delete of a Cloudinary image by its URL.
export async function destroyByUrl(url) {
  const pid = publicIdFromUrl(url);
  if (!pid) return;
  ensure();
  try { await cloudinary.uploader.destroy(pid); } catch { /* non-fatal */ }
}
