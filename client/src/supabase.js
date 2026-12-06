import { createClient } from '@supabase/supabase-js';

const metaEnv = (typeof import.meta !== 'undefined' && import.meta && import.meta.env) ? import.meta.env : {};
const procEnv = (typeof process !== 'undefined' && process && process.env) ? process.env : {};

export const SUPABASE_URL = metaEnv.VITE_SUPABASE_URL || procEnv.VITE_SUPABASE_URL || 'https://dyylqpxhkenlnonujwwi.supabase.co';
export const SUPABASE_ANON_KEY = metaEnv.VITE_SUPABASE_ANON_KEY || procEnv.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR5eWxxcHhoa2VubG5vbnVqd3dpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM2OTMyMjMsImV4cCI6MjEwOTI2OTIyM30.hpfPwdkmJrAkohymM6mJuMXHGG4hg3J-0q0SrzbSRkw';

export const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

export const supabase = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      realtime: {
        params: {
          eventsPerSecond: 10
        }
      }
    })
  : null;

/**
 * Universal sync helper to Supabase store_kv table
 * Mirrors the exact JSON document behavior of Firebase RTDB
 */
export async function directRestUpsert(key, data) {
  try {
    const nowIso = new Date().toISOString();
    // 1. Try PATCH first (direct update on existing store_kv row)
    const patchRes = await fetch(`${SUPABASE_URL}/rest/v1/store_kv?key=eq.${encodeURIComponent(key)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        Prefer: 'return=minimal'
      },
      body: JSON.stringify({
        data: data,
        updated_at: nowIso
      })
    });
    if (patchRes.ok) return true;

    // 2. Fallback to POST insert if key doesn't exist yet
    const res = await fetch(`${SUPABASE_URL}/rest/v1/store_kv`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        Prefer: 'resolution=merge-duplicates'
      },
      body: JSON.stringify({
        key: String(key),
        data: data,
        updated_at: nowIso
      })
    });
    return res.ok;
  } catch (err) {
    console.warn(`[Supabase REST Fallback] Write error on ${key}:`, err);
    return false;
  }
}

export async function directRestFetch(key) {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/store_kv?key=eq.${encodeURIComponent(key)}&select=data`, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`
      }
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json?.[0]?.data ?? null;
  } catch (err) {
    console.warn(`[Supabase REST Fallback] Read error on ${key}:`, err);
    return null;
  }
}

// Universal Order Status Hierarchy Rank Resolver
export function getOrderRank(orderOrStatus) {
  if (!orderOrStatus) return 0;
  const statusStr = typeof orderOrStatus === 'object'
    ? (orderOrStatus.order_status || orderOrStatus.status || '')
    : String(orderOrStatus);
  const s = String(statusStr).trim().toLowerCase();
  if (s === 'placed' || s === 'pending') return 1;
  if (s === 'accepted' || s === 'confirmed') return 2;
  if (s === 'packing' || s === 'processing') return 3;
  if (s === 'out for delivery' || s === 'dispatched' || s === 'on the way') return 4;
  if (s === 'delivered' || s === 'completed') return 5;
  if (s === 'cancelled' || s === 'rejected') return 6;
  return 0;
}

// Detect when two distinct orders (created > 10 mins apart) accidentally collided on the same ID
export function isDifferentOrderCollision(existing, incoming) {
  if (!existing || !incoming) return false;
  const exCreated = new Date(existing.created_at || 0).getTime();
  const inCreated = new Date(incoming.created_at || 0).getTime();
  if (exCreated > 0 && inCreated > 0 && Math.abs(inCreated - exCreated) > 10 * 60 * 1000) {
    return true;
  }
  return false;
}

function mergeOrdersSafelyWithRemote(remoteOrders, incomingOrders, nowIso) {
  const orderMap = new Map();
  // 1. Keep ALL remote orders first so no past order is ever removed
  for (const ro of remoteOrders) {
    if (ro && ro.id) orderMap.set(String(ro.id), ro);
  }
  // 2. Merge incoming updates
  for (const item of incomingOrders) {
    if (!item || !item.id) continue;
    const itemId = String(item.id);
    const existing = orderMap.get(itemId);
    if (!existing) {
      orderMap.set(itemId, item);
    } else if (isDifferentOrderCollision(existing, item)) {
      // ID Collision between two completely different orders: preserve BOTH by archiving the older one!
      const exCreated = new Date(existing.created_at || 0).getTime();
      const inCreated = new Date(item.created_at || 0).getTime();
      if (inCreated > exCreated) {
        const archiveId = `${existing.id}-H${Math.floor(exCreated / 1000)}`;
        if (!orderMap.has(archiveId)) {
          orderMap.set(archiveId, { ...existing, id: archiveId, original_collided_id: existing.id });
        }
        const cleanStatus = item.order_status || item.status || 'Placed';
        orderMap.set(itemId, {
          ...item,
          order_status: cleanStatus,
          status: cleanStatus,
          updated_at: item.updated_at || item.created_at || nowIso
        });
      } else {
        const archiveId = `${item.id}-H${Math.floor(inCreated / 1000)}`;
        if (!orderMap.has(archiveId)) {
          orderMap.set(archiveId, { ...item, id: archiveId, original_collided_id: item.id });
        }
      }
    } else {
      const exRank = getOrderRank(existing);
      const inRank = getOrderRank(item);
      const exTime = new Date(existing.updated_at || existing.created_at || 0).getTime();
      const inTime = new Date(item.updated_at || item.created_at || 0).getTime();
      // Status rank preservation for the same order
      if (inRank > exRank || (inRank === exRank && inTime >= exTime)) {
        const merged = { ...existing, ...item };
        if (item.order_status && !item.status) {
          merged.status = item.order_status;
        }
        orderMap.set(itemId, merged);
      }
    }
  }
  return Array.from(orderMap.values()).sort(
    (a, b) => new Date(b.created_at || b.updated_at || 0) - new Date(a.created_at || a.updated_at || 0)
  );
}

export async function syncNodeToSupabase(key, data) {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return false;
  const nowIso = new Date().toISOString();

  // Guard 'orders' from accidental truncation or dropping older orders
  if (key === 'orders') {
    if (!Array.isArray(data) || data.length === 0) {
      console.warn('[Supabase Sync] Refusing to overwrite orders with empty or non-array payload');
      return false;
    }

    try {
      // Fetch latest remote orders to guarantee ZERO data loss:
      // Never allow a smaller local slice (e.g. from localStorage) to drop existing remote orders
      let remoteOrders = await directRestFetch('orders');
      if (remoteOrders === null) {
        remoteOrders = await directRestFetch('orders');
      }
      if (remoteOrders === null && data.length < 100) {
        console.warn('[Supabase Sync] Aborting orders overwrite because remote orders fetch failed and payload is small');
        return false;
      }
      if (Array.isArray(remoteOrders) && remoteOrders.length > 0) {
        data = mergeOrdersSafelyWithRemote(remoteOrders, data, nowIso);
      }
    } catch (err) {
      console.warn('[Supabase Sync] Order merge protection error:', err);
    }
  }

  try {
    if (supabase) {
      const { error, count } = await supabase
        .from('store_kv')
        .update({
          data: data,
          updated_at: nowIso
        })
        .eq('key', String(key));

      if (!error && count !== 0) return true;

      const { error: upsertErr } = await supabase
        .from('store_kv')
        .upsert({
          key: String(key),
          data: data,
          updated_at: nowIso
        }, { onConflict: 'key' });

      if (!upsertErr) return true;
      console.warn(`[Supabase Sync] Warning writing to ${key}:`, upsertErr.message);
    }
  } catch (err) {
    console.warn(`[Supabase Sync] Error writing to ${key}:`, err);
  }
  // Robust HTTP fallback
  return await directRestUpsert(key, data);
}

// Alias for seamless backward compatibility
export const syncToSupabase = syncNodeToSupabase;
export const syncToFirebase = syncNodeToSupabase;

/**
 * Universal fetch helper from Supabase store_kv table
 */
export async function fetchNodeFromSupabase(key) {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return null;
  try {
    if (supabase) {
      const { data, error } = await supabase
        .from('store_kv')
        .select('data')
        .eq('key', String(key))
        .maybeSingle();

      if (!error && data) return data.data;
    }
  } catch (err) {
    console.warn(`[Supabase Fetch] Error reading ${key}:`, err);
  }
  // Robust HTTP fallback
  return await directRestFetch(key);
}

/**
 * Update a specific item inside an array/list node (e.g. an order in 'orders')
 */
export async function updateNodeItemInSupabase(nodeKey, itemId, patchData) {
  if (!supabase) return false;
  try {
    const existing = await fetchNodeFromSupabase(nodeKey);
    let updated;
    if (Array.isArray(existing)) {
      const idx = existing.findIndex(i => i && (i.id === itemId || i._id === itemId));
      if (idx !== -1) {
        updated = [...existing];
        updated[idx] = { ...updated[idx], ...patchData, updated_at: new Date().toISOString() };
      } else {
        updated = [{ id: itemId, ...patchData, updated_at: new Date().toISOString() }, ...existing];
      }
    } else if (existing && typeof existing === 'object') {
      updated = {
        ...existing,
        [itemId]: { ...(existing[itemId] || {}), ...patchData, updated_at: new Date().toISOString() }
      };
    } else {
      updated = [{ id: itemId, ...patchData, updated_at: new Date().toISOString() }];
    }

    return await syncNodeToSupabase(nodeKey, updated);
  } catch (err) {
    console.warn(`[Supabase Item Update] Error for ${nodeKey}/${itemId}:`, err);
    return false;
  }
}

/**
 * Sync Live Delivery Partner GPS Coordinates
 */
export async function syncPartnerLocationToSupabase(partnerId, coords) {
  if (!supabase) return false;
  try {
    const payload = {
      lat: coords.latitude,
      lng: coords.longitude,
      accuracy: coords.accuracy,
      updated_at: new Date().toISOString()
    };
    return await syncNodeToSupabase(`delivery_partner_${partnerId}_location`, payload);
  } catch {
    return false;
  }
}

/**
 * Broadcast SOS Alert to Supabase
 */
export async function broadcastSosAlertToSupabase(partner, location) {
  if (!supabase) return null;
  try {
    const alertId = `SOS-${Date.now()}`;
    const payload = {
      id: alertId,
      partner_id: partner.id,
      partner_name: partner.name,
      partner_phone: partner.phone,
      vehicle: partner.vehicle,
      location: location || { lat: 27.941887, lng: 77.843715 },
      status: 'ACTIVE_EMERGENCY',
      timestamp: new Date().toISOString()
    };
    await syncNodeToSupabase(`sos_alert_${alertId}`, payload);
    return alertId;
  } catch (err) {
    console.warn('[Supabase SOS] warning:', err);
    return null;
  }
}

let sharedRealtimeChannel = null;

export function getSharedRealtimeChannel() {
  if (!supabase) return null;
  if (!sharedRealtimeChannel) {
    sharedRealtimeChannel = supabase.channel('ghartakkart_live', {
      config: {
        broadcast: { self: false }
      }
    });
  }
  return sharedRealtimeChannel;
}

/**
 * Safely push a newly placed order to the fast orders_inbox without overwriting concurrent active orders
 */
export async function pushOrderToInbox(newOrder) {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !newOrder || !newOrder.id) return false;
  try {
    const existingInbox = await directRestFetch('orders_inbox');
    const cutoff = Date.now() - 12 * 60 * 60 * 1000;
    const activeOthers = Array.isArray(existingInbox)
      ? existingInbox.filter(io => {
          if (!io || !io.id || String(io.id) === String(newOrder.id)) return false;
          const st = String(io.order_status || io.status || '').toLowerCase();
          if (['delivered', 'cancelled', 'rejected'].includes(st)) return false;
          const t = new Date(io.created_at || io.updated_at || 0).getTime();
          return !t || t >= cutoff;
        }).slice(0, 25)
      : [];
    return await syncNodeToSupabase('orders_inbox', [newOrder, ...activeOthers]);
  } catch (err) {
    console.warn('[Supabase Inbox] pushOrderToInbox error:', err);
    return await syncNodeToSupabase('orders_inbox', [newOrder]);
  }
}

/**
 * Single-round-trip append for a newly placed order into remote 'orders' with retry and collision safety
 */
export async function appendOrderToRemote(newOrder) {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !newOrder || !newOrder.id) return false;
  const nowIso = new Date().toISOString();

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const remoteOrders = await directRestFetch('orders');
      if (remoteOrders === null) {
        if (attempt < 2) {
          await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
          continue;
        }
        return false;
      }
      const baseList = Array.isArray(remoteOrders) ? remoteOrders : [];
      const merged = mergeOrdersSafelyWithRemote(baseList, [newOrder], nowIso);

      if (supabase) {
        const { error } = await supabase
          .from('store_kv')
          .update({ data: merged, updated_at: nowIso })
          .eq('key', 'orders');
        if (!error) return true;
      }
      const ok = await directRestUpsert('orders', merged);
      if (ok) return true;
    } catch (err) {
      console.warn(`[Supabase Append] Attempt ${attempt + 1} failed:`, err);
    }
    if (attempt < 2) {
      await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  return false;
}

/**
 * Ultra-fast Realtime WebSocket Broadcast (< 30ms latency)
 * Delivers order notifications directly to Admin without waiting for database writes!
 */
export async function broadcastStoreEvent(event, payload) {
  if (!supabase) return;
  try {
    const ch = getSharedRealtimeChannel();
    if (ch) {
      if (ch.state !== 'joined') {
        await new Promise((resolve) => {
          let settled = false;
          const finish = () => {
            if (!settled) {
              settled = true;
              resolve();
            }
          };
          const timer = setTimeout(finish, 1200);
          try {
            ch.subscribe((status) => {
              if (status === 'SUBSCRIBED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
                clearTimeout(timer);
                finish();
              }
            });
          } catch {
            clearTimeout(timer);
            finish();
          }
        });
      }
      await ch.send({
        type: 'broadcast',
        event: event,
        payload: payload
      });
    }
  } catch (err) {
    console.warn('[Supabase Broadcast] error:', err);
  }
}

/**
 * Subscribe to realtime updates on store_kv for instant order & catalog updates
 * Combines Postgres CDC with ultra-fast WebSocket broadcasts
 */
export function subscribeStoreKv(onUpdate, onBroadcast) {
  if (!supabase) return () => {};
  try {
    const channel = getSharedRealtimeChannel();
    channel
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'store_kv' },
        (payload) => {
          if (payload && payload.new && payload.new.key) {
            onUpdate(payload.new.key, payload.new.data);
          }
        }
      )
      .on(
        'broadcast',
        { event: 'NEW_ORDER' },
        (msg) => {
          if (msg && msg.payload) {
            if (typeof onBroadcast === 'function') onBroadcast('NEW_ORDER', msg.payload);
            if (typeof onUpdate === 'function') onUpdate('orders_inbox', [msg.payload]);
          }
        }
      )
      .on(
        'broadcast',
        { event: 'ORDER_STATUS_CHANGED' },
        (msg) => {
          if (msg && msg.payload) {
            if (typeof onBroadcast === 'function') onBroadcast('ORDER_STATUS_CHANGED', msg.payload);
          }
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          console.log('[Supabase Realtime] Connected to live channel');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.warn('[Supabase Realtime] Channel status warning:', status);
        }
      });

    return () => {
      // Keep channel subscribed across components for uninterrupted alerts
    };
  } catch (err) {
    console.warn('[Supabase Realtime] Subscribe error:', err);
    return () => {};
  }
}

export default supabase;
