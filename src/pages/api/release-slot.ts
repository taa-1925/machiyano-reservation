import type { APIRoute } from "astro";
import { verifyReleaseSignature } from "../../lib/cancelToken";

export const prerender = false;

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderHtml(title: string, body: string, status = 200): Response {
  const html = `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${escapeHtml(title)} | マチヤノオミセ</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #f7f5f2; color: #293d32; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; padding: 16px; }
    .card { background: #fff; max-width: 440px; width: 100%; padding: 28px 24px; border-radius: 12px; box-shadow: 0 4px 16px rgba(0,0,0,0.08); text-align: center; }
    h1 { font-size: 1.2rem; margin: 0 0 12px; }
    p { font-size: 0.95rem; line-height: 1.6; color: #555; margin: 0 0 20px; }
    .slot-box { background: #f5f1e8; padding: 12px; border-radius: 8px; font-weight: bold; font-size: 1.05rem; margin-bottom: 20px; }
    button { background: #b84a39; color: #fff; border: none; padding: 14px 24px; font-size: 1rem; font-weight: bold; border-radius: 8px; cursor: pointer; width: 100%; }
    button:hover { opacity: 0.9; }
    .done { color: #294637; font-weight: bold; }
  </style>
</head>
<body>
  <div class="card">${body}</div>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

function getRedisConfig() {
  const url = import.meta.env.UPSTASH_REDIS_REST_URL || import.meta.env.KV_REST_API_URL || "";
  const token = import.meta.env.UPSTASH_REDIS_REST_TOKEN || import.meta.env.KV_REST_API_TOKEN || "";
  return { url, token };
}

export const GET: APIRoute = async ({ url }) => {
  const slot = url.searchParams.get("slot") || "";
  const sig = url.searchParams.get("sig") || "";

  if (!/^\d{4}-\d{2}-\d{2}_\d{2}:\d{2}$/.test(slot) || !verifyReleaseSignature(slot, sig)) {
    return renderHtml("無効なリンク", "<h1>無効なリンクです</h1><p>URLが正しくないか、署名の検証に失敗しました。</p>", 403);
  }

  const { url: redisUrl, token: redisToken } = getRedisConfig();
  const [datePart, timePart] = slot.split("_");

  const checkRes = await fetch(
    `${redisUrl}/sismember/machiya:booked_slots/${encodeURIComponent(slot)}`,
    { headers: { Authorization: `Bearer ${redisToken}` } }
  );
  const checkData = await checkRes.json();

  if (checkData.result !== 1) {
    return renderHtml(
      "すでに空き状態です",
      `<h1>すでに空き枠に戻っています</h1>
       <div class="slot-box">${escapeHtml(datePart)} ${escapeHtml(timePart)}〜</div>
       <p>この予約枠はすでにカレンダー上で予約可能な状態になっています。</p>`
    );
  }

  return renderHtml(
    "予約枠の解除確認",
    `<h1>予約枠を空きに戻しますか？</h1>
     <div class="slot-box">${escapeHtml(datePart)} ${escapeHtml(timePart)}〜</div>
     <p>下のボタンを押すと、この日時の予約ロックが解除され、カレンダーから再び予約できるようになります。</p>
     <form method="POST" action="/api/release-slot">
       <input type="hidden" name="slot" value="${escapeHtml(slot)}" />
       <input type="hidden" name="sig" value="${escapeHtml(sig)}" />
       <button type="submit">この予約枠を空きに戻す</button>
     </form>`
  );
};

export const POST: APIRoute = async ({ request }) => {
  const formData = await request.formData();
  const slot = String(formData.get("slot") || "");
  const sig = String(formData.get("sig") || "");

  if (!/^\d{4}-\d{2}-\d{2}_\d{2}:\d{2}$/.test(slot) || !verifyReleaseSignature(slot, sig)) {
    return renderHtml("無効なリクエスト", "<h1>無効なリクエストです</h1><p>署名の検証に失敗しました。</p>", 403);
  }

  const { url: redisUrl, token: redisToken } = getRedisConfig();
  const [datePart, timePart] = slot.split("_");

  const sremRes = await fetch(
    `${redisUrl}/srem/machiya:booked_slots/${encodeURIComponent(slot)}`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${redisToken}` },
    }
  );
  const sremData = await sremRes.json();

  const statusText =
    sremData.result === 1
      ? "カレンダー上の予約枠を空き（予約可能）に戻しました。"
      : "この枠はすでに空き状態になっていました。";

  return renderHtml(
    "枠の解除完了",
    `<h1 class="done">✓ 予約枠を解除しました</h1>
     <div class="slot-box">${escapeHtml(datePart)} ${escapeHtml(timePart)}〜</div>
     <p>${statusText}</p>`
  );
};
