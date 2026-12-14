import express from 'express';
import Order from '../models/Order.js';
import User from '../models/User.js';
import Product from '../models/Product.js';
import { protect, adminOnly } from '../middleware/auth.js';
import { WITH_EMAIL, escapeRegex } from '../services/crm.js';

// GET /api/search?q=  (admin) — global search, at most 5 results per type.
const router = express.Router();
router.use(protect, adminOnly);

const MAX = 5;

router.get('/', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 100);
    if (q.length < 2) return res.json({ orders: [], customers: [], products: [] });
    const rx = new RegExp(escapeRegex(q), 'i');
    const orderOr = [
      { orderNumber: rx }, { guestEmail: rx }, { 'shippingAddress.email': rx },
      { 'shippingAddress.firstName': rx }, { 'shippingAddress.lastName': rx }, { trackingNumber: rx },
    ];

    const [orders, orderCustomers, users, products] = await Promise.all([
      Order.find({ $or: orderOr })
        .sort({ createdAt: -1 }).limit(MAX)
        .select('orderNumber createdAt total currency paymentStatus fulfillmentStatus shippingAddress.firstName shippingAddress.lastName shippingAddress.email guestEmail')
        .lean(),
      Order.aggregate([
        { $match: { $or: orderOr.filter((c) => !('orderNumber' in c) && !('trackingNumber' in c)) } },
        { $sort: { createdAt: -1 } },
        { $limit: 200 },
        { $project: { shippingAddress: 1, guestEmail: 1, user: 1, createdAt: 1 } },
        ...WITH_EMAIL,
        { $match: { email: { $ne: '' } } },
        {
          $group: {
            _id: '$email',
            name: { $first: { $trim: { input: { $concat: [{ $ifNull: ['$shippingAddress.firstName', ''] }, ' ', { $ifNull: ['$shippingAddress.lastName', ''] }] } } } },
            lastOrderAt: { $max: '$createdAt' },
          },
        },
        { $sort: { lastOrderAt: -1 } },
        { $limit: MAX },
      ]),
      User.find({ role: { $ne: 'admin' }, $or: [{ email: rx }, { firstName: rx }, { lastName: rx }] })
        .limit(MAX).select('email firstName lastName').lean(),
      Product.find({ $or: [{ name: rx }, { slug: rx }] })
        .limit(MAX).select('name slug basePrice active images').lean(),
    ]);

    const customers = [];
    const seen = new Set();
    for (const c of orderCustomers) {
      seen.add(c._id);
      customers.push({ email: c._id, name: c.name, hasAccount: false });
    }
    for (const u of users) {
      const email = String(u.email || '').trim().toLowerCase();
      const existing = customers.find((c) => c.email === email);
      if (existing) { existing.hasAccount = true; continue; }
      if (seen.has(email) || customers.length >= MAX) continue;
      seen.add(email);
      customers.push({ email, name: [u.firstName, u.lastName].filter(Boolean).join(' '), hasAccount: true });
    }

    res.json({
      orders: orders.map((o) => ({
        _id: o._id,
        orderNumber: o.orderNumber,
        createdAt: o.createdAt,
        total: o.total,
        currency: o.currency,
        paymentStatus: o.paymentStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        customerName: [o.shippingAddress?.firstName, o.shippingAddress?.lastName].filter(Boolean).join(' '),
        email: String(o.shippingAddress?.email || o.guestEmail || '').trim().toLowerCase(),
      })),
      customers: customers.slice(0, MAX),
      products: products.map((p) => ({
        _id: p._id, name: p.name, slug: p.slug, basePrice: p.basePrice, active: p.active,
        image: Array.isArray(p.images) && p.images.length ? (typeof p.images[0] === 'string' ? p.images[0] : p.images[0]?.url || '') : '',
      })),
    });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
});

export default router;
