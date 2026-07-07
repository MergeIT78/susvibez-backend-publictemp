// One-shot migration: move every image stored in MongoDB (Image collection) to
// Cloudinary, rewrite all references (products, variants, settings, reviews),
// then delete only the images that are no longer referenced anywhere.
//
// Safe by design: uploads first, rewrites next, and deletes ONLY orphaned
// Mongo images at the end — nothing is lost, even if some uploads fail.
//
//   node src/migrate-images-to-cloudinary.js
import 'dotenv/config';
import mongoose from 'mongoose';
import Image from './models/Image.js';
import Product from './models/Product.js';
import Settings from './models/Settings.js';
import Review from './models/Review.js';
import { uploadBuffer, isConfigured } from './services/cloudinary.js';

const idOf = (url) => {
  const m = url && String(url).match(/\/api\/images\/([a-f\d]{24})/i);
  return m ? m[1] : null;
};
const rewrite = (url, map) => { const id = idOf(url); return (id && map[id]) ? map[id] : url; };
const rewriteArr = (arr, map) => Array.isArray(arr) ? arr.map(u => rewrite(u, map)) : arr;

async function run() {
  if (!isConfigured()) throw new Error('CLOUDINARY_URL not set in .env');
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('Connected to MongoDB.');

  // ── 1. Upload every Mongo image to Cloudinary (one at a time, low memory) ──
  const total = await Image.countDocuments();
  console.log(`Uploading ${total} images to Cloudinary...`);
  const map = {};             // imageId -> cloudinary url
  let n = 0, fail = 0;
  const cursor = Image.find().cursor();
  for (let img = await cursor.next(); img != null; img = await cursor.next()) {
    try {
      const buf = Buffer.isBuffer(img.data) ? img.data : Buffer.from(img.data.buffer || img.data);
      map[String(img._id)] = await uploadBuffer(buf, 'susvibez/migrated');
      if (++n % 25 === 0) console.log(`  ...${n}/${total}`);
    } catch (e) {
      fail++; console.warn('  upload FAILED', String(img._id), '-', e.message);
    }
  }
  console.log(`Uploaded ${n} images (${fail} failed).`);

  // ── 2. Rewrite references ──
  let pUpd = 0;
  for (const p of await Product.find()) {
    let changed = false;
    const ni = rewriteArr(p.images, map);
    if (JSON.stringify(ni) !== JSON.stringify(p.images)) { p.images = ni; changed = true; }
    (p.variants || []).forEach(v => {
      const nv = rewriteArr(v.images, map);
      if (JSON.stringify(nv) !== JSON.stringify(v.images)) { v.images = nv; changed = true; }
    });
    (p.reviews || []).forEach(r => {
      const nr = rewriteArr(r.images, map);
      if (JSON.stringify(nr) !== JSON.stringify(r.images)) { r.images = nr; changed = true; }
    });
    if (changed) {
      p.markModified('variants'); p.markModified('reviews');
      try { await p.save({ validateBeforeSave: false }); pUpd++; }
      catch (e) { console.warn('  product save FAILED', String(p._id), '-', e.message); }
    }
  }
  console.log(`Rewrote ${pUpd} products.`);

  const s = await Settings.findOne({ key: 'store' });
  if (s) {
    for (const k of ['heroImage', 'homepageBanner', 'featuredImage1', 'featuredImage2']) s[k] = rewrite(s[k], map);
    await s.save({ validateBeforeSave: false });
    console.log('Rewrote settings.');
  }

  let rUpd = 0;
  for (const r of await Review.find()) {
    const nr = rewriteArr(r.images, map);
    if (JSON.stringify(nr) !== JSON.stringify(r.images)) { r.images = nr; await r.save({ validateBeforeSave: false }); rUpd++; }
  }
  console.log(`Rewrote ${rUpd} library reviews.`);

  // ── 3. Delete ONLY images no longer referenced anywhere (frees Mongo space) ──
  const stillRef = new Set();
  const collect = (arr) => (arr || []).forEach(u => { const id = idOf(u); if (id) stillRef.add(id); });
  (await Product.find().lean()).forEach(p => { collect(p.images); (p.variants || []).forEach(v => collect(v.images)); (p.reviews || []).forEach(r => collect(r.images)); });
  const s2 = await Settings.findOne({ key: 'store' }).lean();
  if (s2) ['heroImage', 'homepageBanner', 'featuredImage1', 'featuredImage2'].forEach(k => collect([s2[k]]));
  (await Review.find().lean()).forEach(r => collect(r.images));

  const keepIds = [...stillRef].map(id => new mongoose.Types.ObjectId(id));
  const del = await Image.deleteMany({ _id: { $nin: keepIds } });
  console.log(`Deleted ${del.deletedCount} orphaned images from MongoDB. Kept ${stillRef.size} still-referenced.`);

  await mongoose.disconnect();
  console.log('✅ Migration done.');
}
run().catch(e => { console.error('MIGRATION ERROR:', e); process.exit(1); });
