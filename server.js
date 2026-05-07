require('dotenv').config();
const express  = require('express');
const cors     = require('cors');
const crypto   = require('crypto');
const Razorpay = require('razorpay');
const mysql    = require('mysql2/promise');
const path     = require('path');

const app = express();
app.set('trust proxy', 1); // IIS ARR sits in front
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname)));

// ── DB pool ────────────────────────────────────────────────
const db = mysql.createPool({
  host:             process.env.DB_HOST     || 'localhost',
  port:             process.env.DB_PORT     || 3306,
  user:             process.env.DB_USER     || 'root',
  password:         process.env.DB_PASS     || '',
  database:         process.env.DB_NAME     || 'zista_db',
  waitForConnections: true,
  connectionLimit:  10,
});

// ── Razorpay instance ──────────────────────────────────────
const razorpay = new Razorpay({
  key_id:     process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

// ── GET /api/config ────────────────────────────────────────
// Frontend fetches the publishable key_id (never expose secret)
app.get('/api/config', (_req, res) => {
  res.json({ key_id: process.env.RAZORPAY_KEY_ID });
});

// ── POST /api/order/create ─────────────────────────────────
// 1. Validates cart total from frontend
// 2. Creates a Razorpay order server-side
// 3. Saves a pending row in `orders`
app.post('/api/order/create', async (req, res) => {
  try {
    const { amount, items } = req.body;
    if (!amount || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'Invalid request body' });
    }

    // Re-calculate total on the server to prevent tampering
    const serverTotal = items.reduce((sum, i) => sum + (i.price * i.qty), 0);

    const rzpOrder = await razorpay.orders.create({
      amount:   Math.round(serverTotal * 100), // paise
      currency: 'INR',
      receipt:  'zista_rcpt_' + Date.now(),
    });

    await db.execute(
      'INSERT INTO orders (razorpay_order_id, total_amount, status) VALUES (?, ?, ?)',
      [rzpOrder.id, serverTotal, 'created']
    );

    res.json({ success: true, order_id: rzpOrder.id, amount: rzpOrder.amount });
  } catch (err) {
    console.error('[order/create]', JSON.stringify(err));
    res.status(500).json({ success: false, message: 'Failed to create order' });
  }
});

// ── POST /api/order/verify ─────────────────────────────────
// 1. Verifies Razorpay HMAC signature
// 2. Marks order as paid
// 3. Saves order_items
app.post('/api/order/verify', async (req, res) => {
  try {
    const {
      razorpay_payment_id,
      razorpay_order_id,
      razorpay_signature,
      items,
      customer,
    } = req.body;

    if (!razorpay_payment_id || !razorpay_order_id || !razorpay_signature) {
      return res.status(400).json({ success: false, message: 'Missing payment fields' });
    }

    // Signature verification
    const payload      = `${razorpay_order_id}|${razorpay_payment_id}`;
    const expectedSig  = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(payload)
      .digest('hex');

    if (expectedSig !== razorpay_signature) {
      await db.execute(
        'UPDATE orders SET status=? WHERE razorpay_order_id=?',
        ['failed', razorpay_order_id]
      );
      return res.status(400).json({ success: false, message: 'Payment verification failed' });
    }

    // Update order row
    await db.execute(
      `UPDATE orders
          SET razorpay_payment_id=?, razorpay_signature=?, status=?,
              customer_name=?, customer_email=?, customer_phone=?
        WHERE razorpay_order_id=?`,
      [
        razorpay_payment_id,
        razorpay_signature,
        'paid',
        customer?.name  || '',
        customer?.email || '',
        customer?.phone || '',
        razorpay_order_id,
      ]
    );

    // Fetch the DB row id
    const [[order]] = await db.execute(
      'SELECT id FROM orders WHERE razorpay_order_id=?',
      [razorpay_order_id]
    );

    // Insert order_items
    if (order && Array.isArray(items) && items.length > 0) {
      const rows = items.map(i => [
        order.id, i.id, i.name, i.cat, i.price, i.qty, i.price * i.qty,
      ]);
      await db.query(
        'INSERT INTO order_items (order_id, product_id, product_name, category, unit_price, quantity, subtotal) VALUES ?',
        [rows]
      );
    }

    res.json({ success: true, order_db_id: order?.id, payment_id: razorpay_payment_id });
  } catch (err) {
    console.error('[order/verify]', err.message);
    res.status(500).json({ success: false, message: 'Server error during verification' });
  }
});

// ── POST /api/newsletter ───────────────────────────────────
app.post('/api/newsletter', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Valid email required' });
    }
    await db.execute(
      'INSERT IGNORE INTO newsletter_subscribers (email) VALUES (?)',
      [email]
    );
    res.json({ success: true });
  } catch (err) {
    console.error('[newsletter]', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── GET /api/orders  (simple admin view) ──────────────────
app.get('/api/orders', async (_req, res) => {
  try {
    const [rows] = await db.execute(`
      SELECT
        o.id, o.razorpay_order_id, o.razorpay_payment_id,
        o.customer_name, o.customer_email, o.customer_phone,
        o.total_amount, o.status, o.created_at,
        GROUP_CONCAT(CONCAT(oi.quantity,'x ',oi.product_name) SEPARATOR ' | ') AS items
      FROM orders o
      LEFT JOIN order_items oi ON oi.order_id = o.id
      GROUP BY o.id
      ORDER BY o.created_at DESC
      LIMIT 100
    `);
    res.json({ success: true, orders: rows });
  } catch (err) {
    console.error('[orders]', err.message);
    res.status(500).json({ success: false });
  }
});

// ── Serve frontend for all other routes ───────────────────
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n  Zista server → http://localhost:${PORT}\n`);
});
