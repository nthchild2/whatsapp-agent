import Database from "better-sqlite3";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const dbPath = resolve(__dirname, "../data/orders.db");

const db = new Database(dbPath);

// Enable WAL mode for better concurrent reads
db.pragma("journal_mode = WAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS customers (
    phone TEXT PRIMARY KEY,
    name TEXT,
    address TEXT,
    order_count INTEGER DEFAULT 0,
    last_order_at TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    customer_phone TEXT NOT NULL,
    customer_name TEXT,
    items TEXT NOT NULL,
    total REAL NOT NULL,
    order_type TEXT NOT NULL CHECK(order_type IN ('pickup', 'delivery')),
    delivery_address TEXT,
    status TEXT NOT NULL DEFAULT 'received' CHECK(status IN ('received', 'preparing', 'ready', 'out_for_delivery', 'delivered', 'picked_up', 'cancelled')),
    estimated_minutes INTEGER DEFAULT 25,
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (customer_phone) REFERENCES customers(phone)
  );

  CREATE TABLE IF NOT EXISTS drivers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT,
    active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

// Idempotent migration: add driver_id column to orders
try {
  db.exec("ALTER TABLE orders ADD COLUMN driver_id INTEGER REFERENCES drivers(id)");
} catch {
  // Column already exists — ignore
}

// --- Customers ---

export function upsertCustomer(phone: string, name?: string, address?: string): void {
  db.prepare(`
    INSERT INTO customers (phone, name, address)
    VALUES (?, ?, ?)
    ON CONFLICT(phone) DO UPDATE SET
      name = COALESCE(excluded.name, customers.name),
      address = COALESCE(excluded.address, customers.address)
  `).run(phone, name || null, address || null);
}

export function getCustomer(phone: string) {
  return db.prepare("SELECT * FROM customers WHERE phone = ?").get(phone) as {
    phone: string;
    name: string | null;
    address: string | null;
    order_count: number;
    last_order_at: string | null;
  } | undefined;
}

// --- Orders ---

export interface DbOrder {
  id: string;
  customer_phone: string;
  customer_name: string | null;
  items: string;
  total: number;
  order_type: string;
  delivery_address: string | null;
  status: string;
  estimated_minutes: number;
  notes: string | null;
  driver_id: number | null;
  created_at: string;
  updated_at: string;
}

export function createOrder(order: {
  id: string;
  customerPhone: string;
  customerName: string;
  items: unknown[];
  total: number;
  orderType: "pickup" | "delivery";
  deliveryAddress?: string;
  estimatedMinutes?: number;
  notes?: string;
}): DbOrder {
  const stmt = db.prepare(`
    INSERT INTO orders (id, customer_phone, customer_name, items, total, order_type, delivery_address, estimated_minutes, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    order.id,
    order.customerPhone,
    order.customerName,
    JSON.stringify(order.items),
    order.total,
    order.orderType,
    order.deliveryAddress || null,
    order.estimatedMinutes || 25,
    order.notes || null
  );

  // Update customer stats
  db.prepare(`
    UPDATE customers SET
      order_count = order_count + 1,
      last_order_at = datetime('now')
    WHERE phone = ?
  `).run(order.customerPhone);

  return getOrder(order.id)!;
}

export function getOrder(id: string): DbOrder | undefined {
  return db.prepare("SELECT * FROM orders WHERE id = ?").get(id) as DbOrder | undefined;
}

export function updateOrderStatus(id: string, status: string): DbOrder | undefined {
  db.prepare(`
    UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ?
  `).run(status, id);
  return getOrder(id);
}

export function updateOrderNotes(orderId: string, notes: string): DbOrder | undefined {
  db.prepare(`
    UPDATE orders SET notes = ?, updated_at = datetime('now') WHERE id = ?
  `).run(notes, orderId);
  return getOrder(orderId);
}

export function assignDriver(orderId: string, driverId: number): DbOrder | undefined {
  db.prepare(`
    UPDATE orders SET driver_id = ?, updated_at = datetime('now') WHERE id = ?
  `).run(driverId, orderId);
  return getOrder(orderId);
}

export function getActiveOrders(): DbOrder[] {
  return db.prepare(`
    SELECT * FROM orders
    WHERE status NOT IN ('delivered', 'picked_up', 'cancelled')
    ORDER BY created_at DESC
  `).all() as DbOrder[];
}

export function getRecentOrders(limit = 50): DbOrder[] {
  return db.prepare(`
    SELECT * FROM orders ORDER BY created_at DESC LIMIT ?
  `).all(limit) as DbOrder[];
}

export function getOrdersByPhone(phone: string): DbOrder[] {
  return db.prepare(`
    SELECT * FROM orders WHERE customer_phone = ? ORDER BY created_at DESC LIMIT 10
  `).all(phone) as DbOrder[];
}

export function getLatestActiveOrder(phone: string): DbOrder | undefined {
  return db.prepare(`
    SELECT * FROM orders
    WHERE customer_phone = ?
      AND status NOT IN ('delivered', 'picked_up', 'cancelled')
    ORDER BY created_at DESC
    LIMIT 1
  `).get(phone) as DbOrder | undefined;
}

export function getLastCompletedOrder(phone: string): DbOrder | undefined {
  return db.prepare(`
    SELECT * FROM orders
    WHERE customer_phone = ?
      AND status IN ('delivered', 'picked_up')
    ORDER BY created_at DESC
    LIMIT 1
  `).get(phone) as DbOrder | undefined;
}

// --- Drivers ---

export interface Driver {
  id: number;
  name: string;
  phone: string | null;
  active: number;
  created_at: string;
}

export function createDriver(name: string, phone?: string): Driver {
  const result = db.prepare(`
    INSERT INTO drivers (name, phone) VALUES (?, ?)
  `).run(name, phone || null);
  return db.prepare("SELECT * FROM drivers WHERE id = ?").get(result.lastInsertRowid) as Driver;
}

export function getDrivers(activeOnly = false): Driver[] {
  if (activeOnly) {
    return db.prepare("SELECT * FROM drivers WHERE active = 1 ORDER BY name").all() as Driver[];
  }
  return db.prepare("SELECT * FROM drivers ORDER BY name").all() as Driver[];
}

export function updateDriver(id: number, fields: { name?: string; phone?: string; active?: number }): Driver | undefined {
  const updates: string[] = [];
  const values: unknown[] = [];
  if (fields.name !== undefined) { updates.push("name = ?"); values.push(fields.name); }
  if (fields.phone !== undefined) { updates.push("phone = ?"); values.push(fields.phone); }
  if (fields.active !== undefined) { updates.push("active = ?"); values.push(fields.active); }
  if (updates.length === 0) return db.prepare("SELECT * FROM drivers WHERE id = ?").get(id) as Driver | undefined;
  values.push(id);
  db.prepare(`UPDATE drivers SET ${updates.join(", ")} WHERE id = ?`).run(...values);
  return db.prepare("SELECT * FROM drivers WHERE id = ?").get(id) as Driver | undefined;
}

// --- Stats ---

export interface DailyStats {
  orderCount: number;
  revenue: number;
  popularItems: { name: string; count: number }[];
  ordersByType: { pickup: number; delivery: number };
  ordersByStatus: Record<string, number>;
}

export function getDailyStats(): DailyStats {
  const today = new Date().toISOString().slice(0, 10);

  const orderCount = (db.prepare(`
    SELECT COUNT(*) as cnt FROM orders WHERE date(created_at) = ?
  `).get(today) as { cnt: number }).cnt;

  const revenue = (db.prepare(`
    SELECT COALESCE(SUM(total), 0) as rev FROM orders
    WHERE date(created_at) = ? AND status NOT IN ('cancelled')
  `).get(today) as { rev: number }).rev;

  const ordersByTypeRows = db.prepare(`
    SELECT order_type, COUNT(*) as cnt FROM orders
    WHERE date(created_at) = ? GROUP BY order_type
  `).all(today) as { order_type: string; cnt: number }[];

  const ordersByType = { pickup: 0, delivery: 0 };
  for (const row of ordersByTypeRows) {
    if (row.order_type === "pickup") ordersByType.pickup = row.cnt;
    if (row.order_type === "delivery") ordersByType.delivery = row.cnt;
  }

  const ordersByStatusRows = db.prepare(`
    SELECT status, COUNT(*) as cnt FROM orders
    WHERE date(created_at) = ? GROUP BY status
  `).all(today) as { status: string; cnt: number }[];

  const ordersByStatus: Record<string, number> = {};
  for (const row of ordersByStatusRows) {
    ordersByStatus[row.status] = row.cnt;
  }

  // Parse items from today's orders to count popularity
  const todaysOrders = db.prepare(`
    SELECT items FROM orders WHERE date(created_at) = ? AND status NOT IN ('cancelled')
  `).all(today) as { items: string }[];

  const itemCounts: Record<string, number> = {};
  for (const row of todaysOrders) {
    try {
      const items = JSON.parse(row.items) as { name: string; quantity: number }[];
      for (const item of items) {
        itemCounts[item.name] = (itemCounts[item.name] || 0) + item.quantity;
      }
    } catch {
      // malformed row — skip
    }
  }

  const popularItems = Object.entries(itemCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, count]) => ({ name, count }));

  return { orderCount, revenue, popularItems, ordersByType, ordersByStatus };
}

export default db;
