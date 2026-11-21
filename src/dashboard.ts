import { Router } from "express";
import express from "express";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import {
  getActiveOrders,
  getRecentOrders,
  updateOrderStatus,
  updateOrderNotes,
  getOrder,
  createDriver,
  getDrivers,
  updateDriver,
  assignDriver,
  getDailyStats,
} from "./db.js";
import { getAllMenuItems, toggleItemAvailability, updateItemPrice } from "./menu.js";
import { sendTextMessage } from "./whatsapp.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const router = Router();

// Serve static files (dashboard.html, dashboard.css, dashboard.js)
router.use(express.static(resolve(__dirname, "../public")));

// --- Orders ---

router.get("/api/orders/active", (_req, res) => {
  res.json(getActiveOrders());
});

router.get("/api/orders/recent", (_req, res) => {
  res.json(getRecentOrders());
});

router.post("/api/orders/:id/status", async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;
  const force = req.query["force"] === "true";

  const validStatuses = ["received", "preparing", "ready", "out_for_delivery", "delivered", "picked_up", "cancelled"];
  if (!validStatuses.includes(status)) {
    res.status(400).json({ error: `Invalid status. Valid: ${validStatuses.join(", ")}` });
    return;
  }

  const order = getOrder(id);
  if (!order) {
    res.status(404).json({ error: "Order not found" });
    return;
  }

  // Enforce status flow unless ?force=true
  if (!force) {
    const terminalStatuses = ["delivered", "picked_up", "cancelled"];
    if (terminalStatuses.includes(order.status)) {
      res.status(400).json({ error: `Order is already in terminal status: ${order.status}` });
      return;
    }

    if (status !== "cancelled") {
      if (order.order_type === "pickup") {
        if (status === "out_for_delivery" || status === "delivered") {
          res.status(400).json({ error: "Pickup orders cannot go to out_for_delivery or delivered. Use picked_up." });
          return;
        }
      }
      if (order.order_type === "delivery") {
        if (status === "picked_up") {
          res.status(400).json({ error: "Delivery orders cannot use picked_up. Use delivered." });
          return;
        }
      }
    }
  }

  const updated = updateOrderStatus(id, status);

  // Notify customer on key status changes
  let driverName = "";
  if (status === "out_for_delivery" && updated?.driver_id) {
    const drivers = getDrivers();
    const driver = drivers.find((d) => d.id === updated.driver_id);
    if (driver) driverName = driver.name;
  }

  const customerMessages: Record<string, string> = {
    preparing: `🍳 Tu orden ${id} se está preparando.`,
    ready: order.order_type === "delivery"
      ? `✅ Tu orden ${id} está lista y sale en camino.`
      : `✅ Tu orden ${id} está lista para recoger.`,
    out_for_delivery: driverName
      ? `🛵 Tu orden ${id} va en camino con ${driverName}!`
      : `🛵 Tu orden ${id} va en camino!`,
    cancelled: `❌ Tu orden ${id} fue cancelada. Contáctanos si tienes dudas.`,
  };

  if (customerMessages[status]) {
    try {
      await sendTextMessage(order.customer_phone, customerMessages[status]);
    } catch (err) {
      console.error("Failed to notify customer:", err);
    }
  }

  res.json(updated);
});

router.put("/api/orders/:id/notes", (req, res) => {
  const { id } = req.params;
  const { notes } = req.body;
  if (typeof notes !== "string") {
    res.status(400).json({ error: "notes must be a string" });
    return;
  }
  const order = updateOrderNotes(id, notes);
  if (!order) {
    res.status(404).json({ error: "Order not found" });
    return;
  }
  res.json(order);
});

// --- Drivers ---

router.get("/api/drivers", (req, res) => {
  const activeOnly = req.query["active"] === "true";
  res.json(getDrivers(activeOnly));
});

router.post("/api/drivers", (req, res) => {
  const { name, phone } = req.body;
  if (!name || typeof name !== "string") {
    res.status(400).json({ error: "name is required" });
    return;
  }
  const driver = createDriver(name, phone as string | undefined);
  res.status(201).json(driver);
});

router.put("/api/drivers/:id", (req, res) => {
  const id = parseInt(req.params["id"], 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "Invalid driver id" });
    return;
  }
  const { name, phone, active } = req.body;
  const fields: { name?: string; phone?: string; active?: number } = {};
  if (name !== undefined) fields.name = name;
  if (phone !== undefined) fields.phone = phone;
  if (active !== undefined) fields.active = active ? 1 : 0;
  const driver = updateDriver(id, fields);
  if (!driver) {
    res.status(404).json({ error: "Driver not found" });
    return;
  }
  res.json(driver);
});

router.post("/api/orders/:id/driver", (req, res) => {
  const { id } = req.params;
  const { driver_id } = req.body;
  if (typeof driver_id !== "number") {
    res.status(400).json({ error: "driver_id must be a number" });
    return;
  }
  const order = assignDriver(id, driver_id);
  if (!order) {
    res.status(404).json({ error: "Order not found" });
    return;
  }
  res.json(order);
});

// --- Stats ---

router.get("/api/stats/daily", (_req, res) => {
  res.json(getDailyStats());
});

// --- Menu management ---

router.get("/api/menu", (_req, res) => {
  res.json(getAllMenuItems());
});

router.put("/api/menu/:id/availability", (req, res) => {
  const { id } = req.params;
  const { available } = req.body;
  if (typeof available !== "boolean") {
    res.status(400).json({ error: "available must be a boolean" });
    return;
  }
  const item = toggleItemAvailability(id, available);
  if (!item) {
    res.status(404).json({ error: "Menu item not found" });
    return;
  }
  res.json(item);
});

router.put("/api/menu/:id/price", (req, res) => {
  const { id } = req.params;
  const { price } = req.body;
  if (typeof price !== "number" || price < 0) {
    res.status(400).json({ error: "price must be a non-negative number" });
    return;
  }
  const item = updateItemPrice(id, price);
  if (!item) {
    res.status(404).json({ error: "Menu item not found" });
    return;
  }
  res.json(item);
});

// --- Dashboard route ---

router.get("/dashboard", (_req, res) => {
  res.sendFile(resolve(__dirname, "../public/dashboard.html"));
});

export default router;
