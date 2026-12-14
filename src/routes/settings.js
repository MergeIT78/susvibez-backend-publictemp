import express from 'express';
import Settings from '../models/Settings.js';
import { protect, adminOnly } from '../middleware/auth.js';

const router = express.Router();

const FIELDS = [
  'storeName', 'storeEmail', 'defaultCurrency', 'taxRate', 'storeUrl', 'adminUrl',
  'freeShippingThreshold', 'standardShippingRate', 'expressShippingRate',
  'heroImage', 'homepageBanner', 'featuredImage1', 'featuredImage2', 'homepageReviewMode', 'scratchEnabled',
  'notifyNewOrder', 'notifyOrderShipped', 'notifyLowStock', 'notifyNewUser', 'notifyCouponUsed',
  'emailOnProcessing', 'emailOnShipped', 'emailOnDelivered', 'emailOnCancelled', 'emailOnRefunded',
];

const CONTENT_KEYS = ['productDetails', 'sizeGuide', 'shippingReturns', 'careInstructions', 'shipNote'];

// forma.md F.2: tells the admin UI that EMAIL_REDIRECT_TO is on (all mail goes to a test inbox),
// without exposing the address itself.
const withTestMode = (s) => ({ ...s.toJSON(), emailTestMode: Boolean((process.env.EMAIL_REDIRECT_TO || '').trim()) });

async function getOrCreate() {
  let s = await Settings.findOne({ key: 'store' });
  if (!s) s = await Settings.create({ key: 'store' });
  return s;
}

// GET /api/settings/public  (PUBLIC) — storefront-safe subset only.
// Never expose notification flags / internal config here.
router.get('/public', async (req, res) => {
  try {
    const s = await getOrCreate();
    res.json({
      storeName: s.storeName,
      productDefaults: s.productDefaults,
      heroImage: s.heroImage,
      freeShippingThreshold: s.freeShippingThreshold,
      standardShippingRate: s.standardShippingRate,
      homepageBanner: s.homepageBanner,
      featuredImage1: s.featuredImage1,
      featuredImage2: s.featuredImage2,
      homepageReviewMode: s.homepageReviewMode,
      scratchEnabled: s.scratchEnabled === true,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/settings  (admin)
router.get('/', protect, adminOnly, async (req, res) => {
  try {
    res.json(withTestMode(await getOrCreate()));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// PUT /api/settings  (admin)
router.put('/', protect, adminOnly, async (req, res) => {
  try {
    const updates = {};
    FIELDS.forEach(k => { if (req.body[k] !== undefined) updates[k] = req.body[k]; });
    // Global product-page text — merge per field via dot-paths so a partial
    // update never wipes the other fields.
    const pd = req.body.productDefaults;
    if (pd && typeof pd === 'object') {
      CONTENT_KEYS.forEach(k => { if (pd[k] !== undefined) updates[`productDefaults.${k}`] = String(pd[k]); });
    }
    const s = await Settings.findOneAndUpdate(
      { key: 'store' },
      { $set: updates },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    res.json(withTestMode(s));
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

export default router;
