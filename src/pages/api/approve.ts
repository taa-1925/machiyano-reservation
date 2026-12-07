import type { APIRoute } from "astro";
import nodemailer from "nodemailer";
import { verifyReservation } from "../../lib/reservation-token";

export const prerender = false;

function escapeHtml(str: string): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const GET: APIRoute = async ({ url }) => {
  const token = url.searchParams.get("token");
  const secret = import.meta.env.APPROVAL_SECRET;
  const gmailUser = import.meta.env.GMAIL_USER;
  const gmailPass = import.meta.env.GMAIL_APP_PASSWORD;
  const storeEmail = import.meta.env.STORE_EMAIL || "machiyano.backoffice@gmail.com";

  const redisUrl =
    import.meta.env.UPSTASH_REDIS_REST_URL || import.meta.env.KV_REST_API_URL || "";
  const redisToken =
    import.meta.env.UPSTASH_REDIS_REST_TOKEN || import.meta.env.KV_REST_API_TOKEN || "";

  if (!token || !secret || !gmailUser || !gmailPass) {
    return new Response("無効なアクセスです。", { status: 400 });
  }

  const reservation = await verifyReservation(token, secret);
  if (!reservation) {
    return new Response("受諾リンクが無効、または破損しています。", { status: 400 });
  }

  try {
    // 1. すでに同じ日時枠が埋まっている場合は二重確定を防止
    const slotKey = `${reservation.date}_${reservation.time}`;
    if (redisUrl && redisToken) {
      const checkRes = await fetch(
        `${redisUrl}/sismember/machiya:booked_slots/${encodeURIComponent(slotKey)}`,
        { headers: { Authorization: `Bearer ${redisToken}` } }
      );
      if (checkRes.ok) {
        const checkData = await checkRes.json();
        if (checkData.result === 1) {
          const alreadyHtml = `<!doctype html>
          <html lang="ja">
          <head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>すでに確定済みの枠です</title></head>
          <body style="font-family: sans-serif; background: #f5f1e8; color: #293d32; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 16px;">
            <div style="background: #fffefa; border: 1px solid #e8e1d4; border-radius: 10px; padding: 32px; max-width: 480px; text-align: center;">
              <h1 style="font-size: 19px; margin: 0 0 12px; color: #9e473b;">この時間枠はすでに予約確定済みです</h1>
              <p style="font-size: 14px; color: #666; line-height: 1.7;">
                <strong>${escapeHtml(reservation.date)} ${escapeHtml(reservation.time)}</strong> はすでに別のご予約（またはこの予約の重複クリック）で確定しています。
              </p>
            </div>
          </body>
          </html>`;
          return new Response(alreadyHtml, {
            status: 409,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        }
      }
    }

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: gmailUser,
        pass: gmailPass,
      },
    });

    const safeName = escapeHtml(reservation.name);
    const safeDate = escapeHtml(reservation.date);
    const safeTime = escapeHtml(reservation.time);
    const safeParty = escapeHtml(reservation.party);
    const safeSeat = escapeHtml(reservation.seat);

    // 2. 顧客へ「予約確定メール」を送信
    await transporter.sendMail({
      from: `"マチヤノオミセ" <${gmailUser}>`,
      to: reservation.email,
      replyTo: storeEmail,
      subject: "【マチヤノオミセ】ご予約が確定いたしました",
      html: `
        <div style="font-family: sans-serif; line-height: 1.8; color: #293d32; max-width: 600px;">
          <p>${safeName} 様</p>
          <p>お待たせいたしました。以下の内容でご予約が確定いたしました。<br>
          当日お会いできるのを楽しみにしております。</p>
          <div style="background: #f5f1e8; padding: 16px; border-radius: 8px; margin: 16px 0;">
            <p style="margin: 4px 0;"><strong>ご来店日時：</strong>${safeDate} ${safeTime}〜</p>
            <p style="margin: 4px 0;"><strong>ご利用人数：</strong>${safeParty}名</p>
            <p style="margin: 4px 0;"><strong>お席：</strong>${safeSeat}</p>
          </div>
          <p style="font-size: 12px; color: #777; margin-top: 24px;">
            ※ 変更やキャンセルがある場合は、下記いずれかまでご連絡ください。<br>
            ・メール：<a href="mailto:machiyano.backoffice@gmail.com">machiyano.backoffice@gmail.com</a><br>
            ・Instagram：<a href="https://www.instagram.com/machiyano.backoffice?hvrq=MWNzZ2szazRmejRrdg%3D%3D&utm_source=qr">@machiyano.backoffice</a><br><br>
            マチヤノオミセ（${escapeHtml(storeEmail)}）
          </p>
        </div>
      `,
    });

    // 3. Upstash Redis に該当時間枠を「予約済み」として即座に登録（HPのカレンダー・時間枠に即反映）
    if (redisUrl && redisToken) {
      await fetch(
        `${redisUrl}/sadd/machiya:booked_slots/${encodeURIComponent(slotKey)}`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${redisToken}` },
        }
      );
    }

    // 4. 店側のブラウザに表示する完了画面
    const html = `<!doctype html>
    <html lang="ja">
    <head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>予約受諾完了</title></head>
    <body style="font-family: sans-serif; background: #f5f1e8; color: #293d32; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 16px;">
      <div style="background: #fffefa; border: 1px solid #e8e1d4; border-radius: 10px; padding: 32px; max-width: 480px; text-align: center;">
        <div style="width: 52px; height: 52px; border-radius: 50%; background: #e8eee5; color: #294637; display: grid; place-items: center; margin: 0 auto 16px; font-size: 26px;">✓</div>
        <h1 style="font-size: 20px; margin: 0 0 12px;">予約を受諾しました</h1>
        <p style="font-size: 14px; color: #666; line-height: 1.7;">
          <strong>${safeName} 様</strong>（${safeDate} ${safeTime} / ${safeParty}名）の予約を確定し、お客様へ確定メールを送信しました。<br>
          <span style="display: inline-block; margin-top: 8px; font-size: 12.5px; color: #2f6b43;">※ ホームページ側のカレンダーも自動で予約済みに更新されました。</span>
        </p>
      </div>
    </body>
    </html>`;

    return new Response(html, {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (err) {
    console.error("Approve mail error:", err);
    return new Response("お客様への確定メール送信に失敗しました。", { status: 500 });
  }
};