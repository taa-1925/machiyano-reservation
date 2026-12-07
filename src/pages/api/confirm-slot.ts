import type { APIRoute } from "astro";

export const prerender = false;

const REDIS_URL =
  import.meta.env.UPSTASH_REDIS_REST_URL || import.meta.env.KV_REST_API_URL || "";
const REDIS_TOKEN =
  import.meta.env.UPSTASH_REDIS_REST_TOKEN || import.meta.env.KV_REST_API_TOKEN || "";
const CONFIRM_SECRET = import.meta.env.CONFIRM_API_SECRET || "";

export const POST: APIRoute = async ({ request }) => {
  try {
    const authHeader = request.headers.get("authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();

    if (!CONFIRM_SECRET || token !== CONFIRM_SECRET) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    const body = await request.json();
    const date = String(body.date || "").trim();
    const time = String(body.time || "").trim();
    const action = String(body.action || "book").trim(); // "book" またはキャンセル時の "release"

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !["10:30", "11:00"].includes(time)) {
      return new Response(JSON.stringify({ error: "Invalid date or time" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (!REDIS_URL || !REDIS_TOKEN) {
      return new Response(JSON.stringify({ error: "Database not configured" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    const slotKey = `${date}_${time}`;
    const command = action === "release" ? "srem" : "sadd";

    const res = await fetch(`${REDIS_URL}/${command}/machiya:booked_slots/${encodeURIComponent(slotKey)}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${REDIS_TOKEN}` },
    });

    if (!res.ok) {
      throw new Error("Redis update failed");
    }

    return new Response(JSON.stringify({ ok: true, slot: slotKey, action }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: "Failed to update slot" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
};