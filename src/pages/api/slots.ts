import type { APIRoute } from "astro";

export const prerender = false;

const REDIS_URL =
  import.meta.env.UPSTASH_REDIS_REST_URL || import.meta.env.KV_REST_API_URL || "";
const REDIS_TOKEN =
  import.meta.env.UPSTASH_REDIS_REST_TOKEN || import.meta.env.KV_REST_API_TOKEN || "";

export const GET: APIRoute = async () => {
  if (!REDIS_URL || !REDIS_TOKEN) {
    return new Response(JSON.stringify({ booked: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  try {
    const res = await fetch(`${REDIS_URL}/smembers/machiya:booked_slots`, {
      headers: { Authorization: `Bearer ${REDIS_TOKEN}` },
    });
    const data = await res.json();
    const booked = Array.isArray(data.result) ? data.result : [];

    return new Response(JSON.stringify({ booked }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return new Response(JSON.stringify({ booked: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
};