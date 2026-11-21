import type { ChatCompletionTool } from "openai/resources/chat/completions.js";
import type { Session, CartItem } from "./types.js";
import { getMenuItems, findItem, getCategories } from "./menu.js";
import { clearSession } from "./session.js";
import {
  createOrder,
  upsertCustomer,
  getCustomer,
  getOrdersByPhone,
  getLatestActiveOrder,
  getLastCompletedOrder,
} from "./db.js";
import { sendTextMessage } from "./whatsapp.js";

let orderCounter = 1000;

// Kitchen notification number — set in .env
const KITCHEN_PHONE = () => process.env.KITCHEN_PHONE || "";

const STATUS_LABELS_ES: Record<string, string> = {
  received: "Recibido",
  preparing: "Preparando",
  ready: "Listo para recoger / entregar",
  out_for_delivery: "En camino",
  delivered: "Entregado",
  picked_up: "Recogido",
  cancelled: "Cancelado",
};

export const toolDefinitions: ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "get_menu",
      description:
        "Devuelve el menú del restaurante con items, precios, descripciones y modificaciones disponibles. Opcionalmente filtra por categoría. Llama a esto cuando el cliente pregunte qué hay disponible, quiera ver el menú, o pregunte por una categoría específica.",
      parameters: {
        type: "object",
        properties: {
          category: {
            type: "string",
            description:
              'Filtro opcional por categoría, ej. "Arepas", "Bebidas", "Extras". Omite para obtener el menú completo.',
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cart_action",
      description:
        'Agrega, quita o actualiza items en el carrito del cliente. Usa action "add" para agregar, "remove" para quitar, "update_quantity" para cambiar cantidad. Para modificaciones como "sin cebolla" o "extra queso", pásalas en el array de modifications.',
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["add", "remove", "update_quantity"],
          },
          item_id: {
            type: "string",
            description: "El ID del item del menú, ej. 'arepa-cochinita'",
          },
          quantity: {
            type: "number",
            description: "Cuántos agregar o establecer. Por defecto 1.",
          },
          modifications: {
            type: "array",
            items: { type: "string" },
            description:
              'Modificaciones como ["sin cebolla", "extra queso"]. Deben ser de la lista de modificaciones permitidas del item.',
          },
        },
        required: ["action", "item_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_cart",
      description:
        "Devuelve el contenido actual del carrito del cliente incluyendo items, cantidades, modificaciones y precio total. Llama a esto cuando el cliente pregunte qué lleva en su pedido o antes de confirmar.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "confirm_order",
      description:
        "Finaliza el pedido. Solo llama a esto después de que el cliente haya confirmado explícitamente que quiere hacer el pedido. Devuelve un ID de orden y tiempo estimado.",
      parameters: {
        type: "object",
        properties: {
          order_type: {
            type: "string",
            enum: ["pickup", "delivery"],
          },
          customer_name: { type: "string" },
          delivery_address: {
            type: "string",
            description: "Requerido solo para pedidos de delivery.",
          },
          notes: {
            type: "string",
            description:
              "Instrucciones especiales opcionales del cliente, ej. 'sin cebolla en todo' o 'timbre dos veces'.",
          },
        },
        required: ["order_type", "customer_name"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "check_hours",
      description:
        "Devuelve si el restaurante está abierto actualmente, el horario de hoy, y la próxima hora de apertura si está cerrado.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "check_order_status",
      description:
        "Revisa el estado del pedido actual o más reciente del cliente. Llama a esto cuando el cliente pregunte '¿cómo va mi pedido?', '¿ya está listo?', o preguntas similares sobre el estado de su orden.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "reorder_last",
      description:
        "Repite el último pedido completado del cliente agregando esos items al carrito actual. Llama a esto cuando el cliente diga 'lo mismo de antes', 'repite mi pedido', 'quiero lo mismo', o similar.",
      parameters: { type: "object", properties: {} },
    },
  },
];

export function executeTool(
  name: string,
  args: Record<string, unknown>,
  session: Session,
  phoneNumber: string
): string {
  switch (name) {
    case "get_menu":
      return handleGetMenu(args);
    case "cart_action":
      return handleCartAction(args, session);
    case "get_cart":
      return handleGetCart(session);
    case "confirm_order":
      return handleConfirmOrder(args, session, phoneNumber);
    case "check_hours":
      return handleCheckHours();
    case "check_order_status":
      return handleCheckOrderStatus(phoneNumber);
    case "reorder_last":
      return handleReorderLast(session, phoneNumber);
    default:
      return JSON.stringify({ error: `Unknown tool: ${name}` });
  }
}

function handleGetMenu(args: Record<string, unknown>): string {
  const category = args.category as string | undefined;
  const items = getMenuItems(category);
  if (items.length === 0 && category) {
    const categories = getCategories();
    return JSON.stringify({
      error: `Categoría "${category}" no encontrada. Disponibles: ${categories.join(", ")}`,
    });
  }
  return JSON.stringify({
    categories: getCategories(),
    items: items.map((i) => ({
      id: i.id,
      name: i.name,
      description: i.description,
      price: `$${i.price} MXN`,
      modifications: i.modifications,
    })),
  });
}

function handleCartAction(
  args: Record<string, unknown>,
  session: Session
): string {
  const action = args.action as string;
  const itemId = args.item_id as string;
  const quantity = (args.quantity as number) || 1;
  const modifications = (args.modifications as string[]) || [];

  const menuItem = findItem(itemId);
  if (!menuItem) {
    return JSON.stringify({ error: `Item "${itemId}" no encontrado en el menú.` });
  }
  if (!menuItem.available) {
    return JSON.stringify({
      error: `${menuItem.name} no está disponible actualmente.`,
    });
  }

  const invalidMods = modifications.filter(
    (m) => !menuItem.modifications.includes(m)
  );
  if (invalidMods.length > 0) {
    return JSON.stringify({
      error: `Modificaciones inválidas: ${invalidMods.join(", ")}. Disponibles para ${menuItem.name}: ${menuItem.modifications.join(", ")}`,
    });
  }

  if (action === "add") {
    session.cart.push({
      itemId,
      name: menuItem.name,
      price: menuItem.price,
      quantity,
      modifications,
    });
    return JSON.stringify({
      success: true,
      message: `Se agregó ${quantity}x ${menuItem.name}${modifications.length ? ` (${modifications.join(", ")})` : ""} al carrito.`,
      cart_total: cartTotal(session.cart),
    });
  }

  if (action === "remove") {
    const idx = session.cart.findIndex((c) => c.itemId === itemId);
    if (idx === -1)
      return JSON.stringify({ error: `${menuItem.name} no está en el carrito.` });
    session.cart.splice(idx, 1);
    return JSON.stringify({
      success: true,
      message: `Se quitó ${menuItem.name} del carrito.`,
      cart_total: cartTotal(session.cart),
    });
  }

  if (action === "update_quantity") {
    const item = session.cart.find((c) => c.itemId === itemId);
    if (!item)
      return JSON.stringify({ error: `${menuItem.name} no está en el carrito.` });
    item.quantity = quantity;
    return JSON.stringify({
      success: true,
      message: `Se actualizó ${menuItem.name} a cantidad ${quantity}.`,
      cart_total: cartTotal(session.cart),
    });
  }

  return JSON.stringify({ error: `Acción desconocida: ${action}` });
}

function handleGetCart(session: Session): string {
  if (session.cart.length === 0) {
    return JSON.stringify({ items: [], total: "$0 MXN", message: "El carrito está vacío." });
  }
  return JSON.stringify({
    items: session.cart.map((c) => ({
      name: c.name,
      quantity: c.quantity,
      modifications: c.modifications,
      subtotal: `$${c.price * c.quantity} MXN`,
    })),
    total: cartTotal(session.cart),
  });
}

function handleConfirmOrder(
  args: Record<string, unknown>,
  session: Session,
  phoneNumber: string
): string {
  if (session.cart.length === 0) {
    return JSON.stringify({ error: "El carrito está vacío. Nada que confirmar." });
  }

  const orderId = `PCL-${++orderCounter}`;
  const total = session.cart.reduce((sum, c) => sum + c.price * c.quantity, 0);
  const customerName = args.customer_name as string;
  const orderType = args.order_type as "pickup" | "delivery";
  const deliveryAddress = args.delivery_address as string | undefined;
  const notes = args.notes as string | undefined;

  // Save customer
  upsertCustomer(phoneNumber, customerName, deliveryAddress);

  // Save order to DB
  const dbOrder = createOrder({
    id: orderId,
    customerPhone: phoneNumber,
    customerName,
    items: session.cart,
    total,
    orderType,
    deliveryAddress,
    estimatedMinutes: 25,
    notes,
  });

  // Notify kitchen
  notifyKitchen(dbOrder.id, customerName, orderType, session.cart, total, deliveryAddress, notes);

  console.log("NEW ORDER:", JSON.stringify(dbOrder, null, 2));

  clearSession(phoneNumber);

  return JSON.stringify({
    success: true,
    order_id: orderId,
    estimated_time: "25 minutos",
    total: `$${total} MXN`,
    message: `Pedido ${orderId} confirmado. Estimado listo en 25 minutos.`,
  });
}

function handleCheckOrderStatus(phoneNumber: string): string {
  const active = getLatestActiveOrder(phoneNumber);
  if (active) {
    let items: { name: string; quantity: number }[] = [];
    try {
      items = JSON.parse(active.items);
    } catch {
      // ignore
    }
    const summary = items.map((i) => `${i.quantity}x ${i.name}`).join(", ");
    return JSON.stringify({
      found: true,
      order_id: active.id,
      status: STATUS_LABELS_ES[active.status] || active.status,
      status_raw: active.status,
      items_summary: summary,
      order_type: active.order_type,
      estimated_minutes: active.estimated_minutes,
      created_at: active.created_at,
    });
  }

  const last = getLastCompletedOrder(phoneNumber);
  if (last) {
    let items: { name: string; quantity: number }[] = [];
    try {
      items = JSON.parse(last.items);
    } catch {
      // ignore
    }
    const summary = items.map((i) => `${i.quantity}x ${i.name}`).join(", ");
    return JSON.stringify({
      found: true,
      order_id: last.id,
      status: STATUS_LABELS_ES[last.status] || last.status,
      status_raw: last.status,
      items_summary: summary,
      order_type: last.order_type,
      created_at: last.created_at,
      note: "Este es tu último pedido completado — no tienes pedidos activos actualmente.",
    });
  }

  return JSON.stringify({ found: false, message: "No se encontraron pedidos para este número." });
}

function handleReorderLast(session: Session, phoneNumber: string): string {
  const last = getLastCompletedOrder(phoneNumber);
  if (!last) {
    return JSON.stringify({ success: false, message: "No se encontraron pedidos anteriores completados." });
  }

  let previousItems: CartItem[] = [];
  try {
    previousItems = JSON.parse(last.items);
  } catch {
    return JSON.stringify({ success: false, message: "No se pudieron leer los items del pedido anterior." });
  }

  const added: string[] = [];
  const unavailable: string[] = [];

  for (const cartItem of previousItems) {
    const menuItem = findItem(cartItem.itemId);
    if (!menuItem || !menuItem.available) {
      unavailable.push(cartItem.name);
      continue;
    }
    // Validate modifications still valid
    const validMods = cartItem.modifications.filter((m) =>
      menuItem.modifications.includes(m)
    );
    session.cart.push({
      itemId: cartItem.itemId,
      name: menuItem.name,
      price: menuItem.price,
      quantity: cartItem.quantity,
      modifications: validMods,
    });
    added.push(`${cartItem.quantity}x ${menuItem.name}`);
  }

  return JSON.stringify({
    success: added.length > 0,
    added,
    unavailable,
    cart_total: cartTotal(session.cart),
    message: added.length > 0
      ? `Agregado al carrito: ${added.join(", ")}.${unavailable.length ? ` No disponible (no agregado): ${unavailable.join(", ")}.` : ""}`
      : `Ninguno de los items de tu último pedido está disponible actualmente.`,
  });
}

function notifyKitchen(
  orderId: string,
  customerName: string,
  orderType: string,
  items: CartItem[],
  total: number,
  deliveryAddress?: string,
  notes?: string
): void {
  const kitchenPhone = KITCHEN_PHONE();
  if (!kitchenPhone) {
    console.log("No KITCHEN_PHONE set, skipping notification");
    return;
  }

  const itemLines = items
    .map((i) => {
      const mods = i.modifications.length ? ` (${i.modifications.join(", ")})` : "";
      return `  ${i.quantity}x ${i.name}${mods}`;
    })
    .join("\n");

  const msg = [
    `🔔 NUEVA ORDEN: ${orderId}`,
    `👤 ${customerName}`,
    `📦 ${orderType === "delivery" ? "Delivery" : "Pickup"}`,
    deliveryAddress ? `📍 ${deliveryAddress}` : "",
    notes ? `📝 ${notes}` : "",
    ``,
    itemLines,
    ``,
    `💰 Total: $${total} MXN`,
    ``,
    `Dashboard: ${process.env.DASHBOARD_URL || "http://localhost:" + (process.env.PORT || "3005") + "/dashboard"}`,
  ]
    .filter(Boolean)
    .join("\n");

  sendTextMessage(kitchenPhone, msg).catch((err) =>
    console.error("Kitchen notification failed:", err)
  );
}

function handleCheckHours(): string {
  const now = new Date();
  const hour = now.getHours();
  const isOpen = hour >= 11 && hour < 22;
  return JSON.stringify({
    open: isOpen,
    today_hours: "11:00 AM - 10:00 PM",
    current_time: now.toLocaleTimeString("es-MX"),
    message: isOpen
      ? "Estamos abiertos. Listos para tomar tu pedido."
      : "Estamos cerrados. Abrimos a las 11:00 AM.",
  });
}

function cartTotal(cart: CartItem[]): string {
  const total = cart.reduce((sum, c) => sum + c.price * c.quantity, 0);
  return `$${total} MXN`;
}
