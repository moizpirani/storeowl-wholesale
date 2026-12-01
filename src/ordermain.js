// The store ordering app's page: order.storeowl.app (on test: /order on the test link). ?w=<wholesaler> comes from the invite text.
import './storeapp.css';
import { createClient } from '@supabase/supabase-js';
import { makeDb, makeFake } from './db.js';
import { startStoreApp } from './storeapp.js';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY;
const fake = import.meta.env.VITE_FAKE === '1';
const company = new URLSearchParams(location.search).get('w') || null;
const el = document.getElementById('app');
if (!fake && (!url || !key)) {
  el.innerHTML = '<p style="padding:40px;text-align:center">This copy has no database address yet.</p>';
} else {
  const db = fake ? makeFake(import.meta.env.VITE_FAKE_DEMO === '1' ? { signedIn: import.meta.env.VITE_FAKE_USER || 'moiz@example.com' } : { phone: import.meta.env.VITE_FAKE_PHONE || null })
    : makeDb(createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'storeowl-order' } }));
  const go = () => { const A = startStoreApp(el, db, { company }); if (fake) window.__soa = { A, db }; };
  // Pictures on this computer: the made-up wholesaler, then sign in as one of its stores.
  if (fake && import.meta.env.VITE_FAKE_DEMO === '1') import('./demo.js').then((m) => m.seedDemo(db)).then(() => { if (import.meta.env.VITE_FAKE_PHONE) db._as({ phone: import.meta.env.VITE_FAKE_PHONE }); }).then(go); else go();
}
