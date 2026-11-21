// ── State ──────────────────────────────────────────────────────────────
let currentPage = 'pedidos';
let currentSubTab = 'active';
let drivers = [];
let alertsEnabled = false;
let audioCtx = null;
let knownOrderIds = new Set();
let firstPoll = true;

// ── Audio alerts ───────────────────────────────────────────────────────
function toggleAlerts() {
  if (!alertsEnabled) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    alertsEnabled = true;
    document.getElementById('alert-btn').textContent = '🔔 Alertas ON';
    document.getElementById('alert-btn').classList.add('enabled');
    playBeep();
  } else {
    alertsEnabled = false;
    document.getElementById('alert-btn').textContent = '🔔 Activar alertas';
    document.getElementById('alert-btn').classList.remove('enabled');
  }
}

function playBeep() {
  if (!alertsEnabled || !audioCtx) return;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.connect(gain);
  gain.connect(audioCtx.destination);
  osc.type = 'sine';
  osc.frequency.setValueAtTime(880, audioCtx.currentTime);
  gain.gain.setValueAtTime(0.4, audioCtx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.5);
  osc.start(audioCtx.currentTime);
  osc.stop(audioCtx.currentTime + 0.5);
}

// ── Navigation ─────────────────────────────────────────────────────────
function switchPage(page) {
  currentPage = page;
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
  document.getElementById('page-' + page).classList.add('active');
  document.querySelector('[data-page="' + page + '"]').classList.add('active');
  if (page === 'pedidos') loadOrders();
  if (page === 'menu') loadMenu();
  if (page === 'repartidores') loadDrivers();
  if (page === 'stats') loadStats();
}

function switchSubTab(tab) {
  currentSubTab = tab;
  document.getElementById('sub-active').classList.toggle('active', tab === 'active');
  document.getElementById('sub-recent').classList.toggle('active', tab === 'recent');
  loadOrders();
}

// ── Toast ──────────────────────────────────────────────────────────────
function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2500);
}

// ── Helpers ────────────────────────────────────────────────────────────
function elapsed(createdAt) {
  const d = new Date(createdAt + (createdAt.endsWith('Z') ? '' : 'Z'));
  const mins = Math.floor((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'hace un momento';
  if (mins === 1) return 'hace 1 min';
  return 'hace ' + mins + ' min';
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

const statusLabels = {
  received: 'Recibido',
  preparing: 'Preparando',
  ready: 'Listo',
  out_for_delivery: 'En camino',
  delivered: 'Entregado',
  picked_up: 'Recogido',
  cancelled: 'Cancelado',
};

// Status flow per order type
function nextStatuses(order) {
  const terminal = ['delivered', 'picked_up', 'cancelled'];
  if (terminal.includes(order.status)) return [];
  const flow = {
    received: ['preparing', 'cancelled'],
    preparing: ['ready', 'cancelled'],
    ready: order.order_type === 'delivery'
      ? ['out_for_delivery', 'cancelled']
      : ['picked_up', 'cancelled'],
    out_for_delivery: ['delivered'],
  };
  return flow[order.status] || [];
}

// ── Orders ─────────────────────────────────────────────────────────────
async function loadOrders() {
  const endpoint = currentSubTab === 'active' ? '/api/orders/active' : '/api/orders/recent';
  const [ordersRes, activeRes] = await Promise.all([
    fetch(endpoint),
    fetch('/api/orders/active'),
  ]);
  const orders = await ordersRes.json();
  const active = await activeRes.json();

  // Update badge
  document.getElementById('active-badge').textContent = active.length;

  // Check for new orders
  const newIds = active.map(o => o.id);
  if (!firstPoll) {
    for (const id of newIds) {
      if (!knownOrderIds.has(id)) {
        playBeep();
        showToast('🔔 Nueva orden: ' + id);
      }
    }
  }
  knownOrderIds = new Set(newIds);
  firstPoll = false;

  // Quick stats bar
  renderQuickStats(active);

  // Render orders
  const container = document.getElementById('orders-container');
  if (orders.length === 0) {
    container.innerHTML = '<div class="empty">No hay pedidos ' + (currentSubTab === 'active' ? 'activos' : 'recientes') + '</div>';
    return;
  }
  container.innerHTML = orders.map(renderOrderCard).join('');
}

function renderQuickStats(activeOrders) {
  const total = activeOrders.length;
  const delivery = activeOrders.filter(o => o.order_type === 'delivery').length;
  const pickup = activeOrders.filter(o => o.order_type === 'pickup').length;
  document.getElementById('quick-stats').innerHTML =
    '<div class="stat-card"><div class="stat-label">Activos ahora</div><div class="stat-value">' + total + '</div></div>' +
    '<div class="stat-card"><div class="stat-label">Delivery</div><div class="stat-value">' + delivery + '</div></div>' +
    '<div class="stat-card"><div class="stat-label">Pickup</div><div class="stat-value">' + pickup + '</div></div>';
}

function renderOrderCard(o) {
  const items = JSON.parse(o.items);
  const itemsHtml = items.map(i => {
    const mods = i.modifications && i.modifications.length
      ? '<div class="mods">' + escapeHtml(i.modifications.join(', ')) + '</div>'
      : '';
    return '<div class="order-item">' + i.quantity + 'x ' + escapeHtml(i.name) + mods + '</div>';
  }).join('');

  const addressHtml = o.delivery_address
    ? '<div class="order-address-box">📍 ' + escapeHtml(o.delivery_address) + '</div>'
    : '';

  const notesHtml = o.notes
    ? '<div class="order-notes-box">📝 ' + escapeHtml(o.notes) + '</div>'
    : '';

  const statuses = nextStatuses(o);

  // Driver dropdown for delivery in 'ready' status
  let driverHtml = '';
  if (o.order_type === 'delivery' && o.status === 'ready' && drivers.length > 0) {
    const opts = drivers
      .filter(d => d.active)
      .map(d => '<option value="' + d.id + '"' + (o.driver_id === d.id ? ' selected' : '') + '>' + escapeHtml(d.name) + '</option>')
      .join('');
    driverHtml = '<select class="driver-select" onchange="assignDriverToOrder(\'' + o.id + '\', this.value)">' +
      '<option value="">— Asignar repartidor —</option>' + opts +
      '</select>';
  }

  const btnsHtml = statuses.map(s =>
    '<button class="status-btn ' + s + '" onclick="updateStatus(\'' + o.id + '\', \'' + s + '\')">' + statusLabels[s] + '</button>'
  ).join('');

  const time = new Date(o.created_at + (o.created_at.endsWith('Z') ? '' : 'Z')).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });

  return '<div class="order-card" data-status="' + o.status + '">' +
    '<div class="order-header">' +
      '<span class="order-id">' + escapeHtml(o.id) + '</span>' +
      '<span class="order-type-badge ' + o.order_type + '">' + (o.order_type === 'delivery' ? '🛵 Delivery' : '🏃 Pickup') + '</span>' +
    '</div>' +
    '<div class="order-customer">👤 ' + escapeHtml(o.customer_name || 'Sin nombre') + ' · ' + escapeHtml(o.customer_phone) + '</div>' +
    '<div class="order-elapsed">🕐 ' + time + ' · ' + elapsed(o.created_at) + '</div>' +
    addressHtml +
    notesHtml +
    '<div class="order-items">' + itemsHtml + '</div>' +
    '<div class="order-total">$' + o.total + ' MXN</div>' +
    '<div class="order-status-label">Estado: <strong>' + (statusLabels[o.status] || o.status) + '</strong></div>' +
    '<div class="order-footer">' + driverHtml + btnsHtml + '</div>' +
  '</div>';
}

async function updateStatus(id, status) {
  const res = await fetch('/api/orders/' + id + '/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  });
  if (!res.ok) {
    const err = await res.json();
    showToast('Error: ' + (err.error || 'Error desconocido'));
    return;
  }
  loadOrders();
}

async function assignDriverToOrder(orderId, driverId) {
  if (!driverId) return;
  await fetch('/api/orders/' + orderId + '/driver', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ driver_id: parseInt(driverId) }),
  });
  loadOrders();
}

// ── Menu ───────────────────────────────────────────────────────────────
async function loadMenu() {
  const res = await fetch('/api/menu');
  const items = await res.json();

  const byCategory = {};
  for (const item of items) {
    if (!byCategory[item.category]) byCategory[item.category] = [];
    byCategory[item.category].push(item);
  }

  const html = Object.entries(byCategory).map(([cat, catItems]) =>
    '<div class="category-section">' +
      '<div class="category-title">' + escapeHtml(cat) + '</div>' +
      '<div class="menu-grid">' + catItems.map(renderMenuCard).join('') + '</div>' +
    '</div>'
  ).join('');

  document.getElementById('menu-container').innerHTML = html || '<div class="empty">No hay items</div>';
}

function renderMenuCard(item) {
  return '<div class="menu-item-card' + (!item.available ? ' unavailable' : '') + '" id="mc-' + item.id + '">' +
    '<div class="menu-item-name">' + escapeHtml(item.name) + '</div>' +
    '<div class="menu-item-desc">' + escapeHtml(item.description) + '</div>' +
    '<div class="menu-item-footer">' +
      '<span style="font-size:0.75rem;color:#666;">$</span>' +
      '<input class="price-input" id="price-' + item.id + '" type="number" min="0" value="' + item.price + '" onkeydown="if(event.key===\'Enter\')savePrice(\'' + item.id + '\')">' +
      '<button class="price-save-btn" onclick="savePrice(\'' + item.id + '\')">Guardar</button>' +
      '<div class="avail-toggle">' +
        '<span class="toggle-label">' + (item.available ? 'Activo' : 'Inactivo') + '</span>' +
        '<label class="toggle">' +
          '<input type="checkbox" ' + (item.available ? 'checked' : '') + ' onchange="toggleAvail(\'' + item.id + '\', this.checked)">' +
          '<span class="toggle-slider"></span>' +
        '</label>' +
      '</div>' +
    '</div>' +
  '</div>';
}

async function savePrice(itemId) {
  const input = document.getElementById('price-' + itemId);
  const price = parseFloat(input.value);
  if (isNaN(price) || price < 0) { showToast('Precio inválido'); return; }
  const res = await fetch('/api/menu/' + itemId + '/price', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ price }),
  });
  if (res.ok) showToast('Precio actualizado');
  else showToast('Error al guardar precio');
}

async function toggleAvail(itemId, available) {
  const card = document.getElementById('mc-' + itemId);
  const res = await fetch('/api/menu/' + itemId + '/availability', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ available }),
  });
  if (res.ok) {
    card.classList.toggle('unavailable', !available);
    const label = card.querySelector('.toggle-label');
    if (label) label.textContent = available ? 'Activo' : 'Inactivo';
    showToast(available ? 'Item activado' : 'Item desactivado');
  } else {
    showToast('Error al cambiar disponibilidad');
  }
}

// ── Drivers ────────────────────────────────────────────────────────────
async function loadDrivers() {
  const res = await fetch('/api/drivers');
  drivers = await res.json();
  renderDrivers();
}

function renderDrivers() {
  const container = document.getElementById('drivers-container');
  if (drivers.length === 0) {
    container.innerHTML = '<div class="empty">No hay repartidores registrados</div>';
    return;
  }
  container.innerHTML = drivers.map(d =>
    '<div class="driver-card' + (!d.active ? ' inactive' : '') + '">' +
      '<div class="driver-info">' +
        '<div class="driver-name">' + escapeHtml(d.name) + '</div>' +
        '<div class="driver-phone">' + escapeHtml(d.phone || 'Sin teléfono') + '</div>' +
      '</div>' +
      '<div class="driver-active-toggle">' +
        (d.active ? 'Activo' : 'Inactivo') +
        '<label class="toggle">' +
          '<input type="checkbox" ' + (d.active ? 'checked' : '') + ' onchange="toggleDriverActive(' + d.id + ', this.checked)">' +
          '<span class="toggle-slider"></span>' +
        '</label>' +
      '</div>' +
    '</div>'
  ).join('');
}

async function addDriver() {
  const name = document.getElementById('driver-name').value.trim();
  const phone = document.getElementById('driver-phone').value.trim();
  if (!name) { showToast('El nombre es requerido'); return; }
  const res = await fetch('/api/drivers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, phone: phone || undefined }),
  });
  if (res.ok) {
    document.getElementById('driver-name').value = '';
    document.getElementById('driver-phone').value = '';
    await loadDrivers();
    showToast('Repartidor agregado');
  } else {
    showToast('Error al agregar repartidor');
  }
}

async function toggleDriverActive(id, active) {
  await fetch('/api/drivers/' + id, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ active }),
  });
  await loadDrivers();
}

// ── Stats ──────────────────────────────────────────────────────────────
async function loadStats() {
  const res = await fetch('/api/stats/daily');
  const stats = await res.json();

  const statLabels = {
    received: 'Recibido', preparing: 'Preparando', ready: 'Listo',
    out_for_delivery: 'En camino', delivered: 'Entregado',
    picked_up: 'Recogido', cancelled: 'Cancelado',
  };

  const statusRows = Object.entries(stats.ordersByStatus || {})
    .map(([s, n]) => '<div class="stat-row"><span class="stat-row-key">' + (statLabels[s] || s) + '</span><span class="stat-row-val">' + n + '</span></div>')
    .join('') || '<div style="color:#555;font-size:0.85rem">Sin datos</div>';

  const topItems = (stats.popularItems || []).map((item, i) =>
    '<div class="top-item"><span class="top-item-rank">' + (i + 1) + '</span><span class="top-item-name">' + escapeHtml(item.name) + '</span><span class="top-item-count">x' + item.count + '</span></div>'
  ).join('') || '<div style="color:#555;font-size:0.85rem">Sin datos</div>';

  document.getElementById('stats-container').innerHTML =
    '<div class="stats-grid">' +
      '<div class="stats-block">' +
        '<div class="stats-block-title">Hoy</div>' +
        '<div class="stat-row"><span class="stat-row-key">Pedidos totales</span><span class="stat-row-val">' + stats.orderCount + '</span></div>' +
        '<div class="stat-row"><span class="stat-row-key">Ingresos</span><span class="stat-row-val">$' + stats.revenue.toFixed(0) + ' MXN</span></div>' +
      '</div>' +
      '<div class="stats-block">' +
        '<div class="stats-block-title">Por tipo</div>' +
        '<div class="stat-row"><span class="stat-row-key">Delivery</span><span class="stat-row-val">' + stats.ordersByType.delivery + '</span></div>' +
        '<div class="stat-row"><span class="stat-row-key">Pickup</span><span class="stat-row-val">' + stats.ordersByType.pickup + '</span></div>' +
      '</div>' +
      '<div class="stats-block">' +
        '<div class="stats-block-title">Por estado</div>' +
        statusRows +
      '</div>' +
    '</div>' +
    '<div class="stats-block">' +
      '<div class="stats-block-title">Top 5 platillos hoy</div>' +
      topItems +
    '</div>';
}

// ── Chat Simulator ──────────────────────────────────────────────────────
function chatKeydown(e) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendChat();
  }
  const el = e.target;
  setTimeout(() => {
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 120) + 'px';
  }, 0);
}

async function sendChat() {
  const input = document.getElementById('chat-input');
  const msg = input.value.trim();
  if (!msg) return;

  const phone = document.getElementById('chat-phone').value.trim() || '+5215500000000';
  const messagesEl = document.getElementById('chat-messages');
  const sendBtn = document.getElementById('chat-send-btn');

  messagesEl.innerHTML += '<div class="chat-msg user">' + escapeHtml(msg) + '</div>';
  input.value = '';
  input.style.height = 'auto';

  const typingId = 'typing-' + Date.now();
  messagesEl.innerHTML += '<div class="chat-typing" id="' + typingId + '">Escribiendo...</div>';
  messagesEl.scrollTop = messagesEl.scrollHeight;

  sendBtn.disabled = true;

  try {
    const res = await fetch('/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, message: msg }),
    });
    const data = await res.json();

    const typing = document.getElementById(typingId);
    if (typing) typing.remove();

    if (data.reply) {
      messagesEl.innerHTML += '<div class="chat-msg bot">' + escapeHtml(data.reply) + '</div>';
    } else if (data.error) {
      messagesEl.innerHTML += '<div class="chat-msg bot error">Error: ' + escapeHtml(data.error) + '</div>';
    }
  } catch (err) {
    const typing = document.getElementById(typingId);
    if (typing) typing.remove();
    messagesEl.innerHTML += '<div class="chat-msg bot error">Error de conexión</div>';
  }

  sendBtn.disabled = false;
  messagesEl.scrollTop = messagesEl.scrollHeight;
  input.focus();
}

function clearChat() {
  document.getElementById('chat-messages').innerHTML =
    '<div class="chat-msg system">Nueva conversación. La sesión anterior se mantiene por 30 min en el servidor.</div>';
}

// ── Init ───────────────────────────────────────────────────────────────
async function init() {
  const dres = await fetch('/api/drivers');
  drivers = await dres.json();
  loadOrders();
}

init();
setInterval(() => {
  if (currentPage === 'pedidos') loadOrders();
}, 5000);
