// Creates (or resets) the admin account from ADMIN_EMAIL / ADMIN_PASSWORD in the LOCAL dev
// database only. Refuses to run against anything that is not localhost/127.0.0.1.
// Usage: node scripts/ensure-local-admin.js     (prints no credentials)
import 'dotenv/config';
import mongoose from 'mongoose';
import User from '../src/models/User.js';

const uri = process.env.MONGODB_URI || '';
const host = (uri.match(/^mongodb:\/\/(?:[^@/]*@)?([^/:?,]+)/) || [])[1];
if (!['127.0.0.1', 'localhost'].includes(host)) {
  console.error('Refusing: MONGODB_URI is not a local mongodb:// database.');
  process.exit(1);
}
const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const password = process.env.ADMIN_PASSWORD || '';
if (!email || !password) {
  console.error('ADMIN_EMAIL and ADMIN_PASSWORD must be set in .env');
  process.exit(1);
}

await mongoose.connect(uri);
let user = await User.findOne({ email });
if (!user) {
  user = new User({ email, password, role: 'admin', firstName: 'Local', lastName: 'Admin' });
} else {
  user.password = password; // re-hashed by the pre-save hook
  user.role = 'admin';
}
await user.save();
console.log('Local admin ready (role=admin).');
await mongoose.disconnect();
