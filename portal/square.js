// Card payments through Square's REST API. Card details never reach this server: the browser sends a one-off token.
// Settings: SQUARE_APPLICATION_ID, SQUARE_LOCATION_ID, SQUARE_ACCESS_TOKEN, SQUARE_ENVIRONMENT (sandbox unless "production").
const production = () => process.env.SQUARE_ENVIRONMENT === "production";
export const enabled = () => !!(process.env.SQUARE_APPLICATION_ID && process.env.SQUARE_LOCATION_ID && process.env.SQUARE_ACCESS_TOKEN);
export const publicConfig = () => ({ applicationId: process.env.SQUARE_APPLICATION_ID, locationId: process.env.SQUARE_LOCATION_ID, production: production() });

/** Returns { ok, id } or { ok: false, declined, detail }. `declined` false means we don't know whether money moved. */
export async function charge({ sourceId, amountPence, idempotencyKey, email, reference }) {
  try {
    const r = await fetch(`https://connect.squareup${production() ? "" : "sandbox"}.com/v2/payments`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.SQUARE_ACCESS_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ source_id: sourceId, idempotency_key: idempotencyKey, location_id: process.env.SQUARE_LOCATION_ID,
        amount_money: { amount: amountPence, currency: "GBP" }, autocomplete: true, buyer_email_address: email, reference_id: reference.slice(0, 40) }),
      signal: AbortSignal.timeout(20000),
    });
    const body = await r.json().catch(() => ({}));
    if (r.ok && body.payment?.status === "COMPLETED") return { ok: true, id: body.payment.id };
    const detail = body.errors?.[0]?.code || `HTTP ${r.status}`;
    console.error("square: payment not completed:", detail);
    // A reused key means an earlier attempt reached Square and may have taken the money: that is "unknown", not "declined".
    return { ok: false, declined: r.status >= 400 && r.status < 500 && detail !== "IDEMPOTENCY_KEY_REUSED", detail };
  } catch (e) {
    console.error("square: could not reach Square:", e.message);
    return { ok: false, declined: false, detail: "unreachable" };
  }
}
