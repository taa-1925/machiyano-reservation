import type { APIRoute } from "astro";
import { Resend } from "resend";

export const prerender = false;

const resendApiKey = import.meta.env.RESEND_API_KEY || "";
const turnstileSecretKey = import.meta.env.TURNSTILE_SECRET_KEY || "";
const redisUrl =
  import.meta.env.UPSTASH_REDIS_REST_URL || import.meta.env.KV_REST_API_URL || "";
const redisToken =
  import.meta.env.UPSTASH_REDIS_REST_TOKEN || import.meta.env.KV_REST_API_TOKEN || "";

const SHOP_EMAIL = "machiyano.backoffice@gmail.com";
const FROM_EMAIL = import.meta.env.RESEND_FROM_EMAIL || "onboarding@resend.dev";

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeText(value: unknown, maxLength = 200): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, maxLength);
}

export const POST: APIRoute = async ({ request }) => {
  try {
    const body = await request.json();

    const date = sanitizeText(body.date, 20);
    const time = sanitizeText(body.time, 10);
    const party = sanitizeText(body.party, 10);
    const seat = sanitizeText(body.seat, 40) || "どちらでもよい";
    const name = sanitizeText(body.name, 80);
    const email = sanitizeText(body.email, 120);
    const phone = sanitizeText(body.phone, 30);
    const message = sanitizeText(body.message, 500);
    const turnstileToken = sanitizeText(body.turnstileToken, 2048);

    // 1. 必須項目・形式チェック
    if (!date || !time || !name || !email) {
      return new Response(
        JSON.stringify({ error: "必須項目（ご希望日・ご来店時間・お名前・メールアドレス）を入力してください。" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    if (!/^\d{4}-\d{2}-\d{2}.test/.test(date) || !["10:30", "11:00"].includes(time)) {
      return new Response(
        JSON.stringify({ error: "日付または時間の指定が正しくありません。" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+.test/.test(email)) {
      return new Response(
        JSON.stringify({ error: "正しいメールアドレスを入力してください。" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    // 2. Cloudflare Turnstile ボット検証（Secret Key設定時のみ実行）
    if (turnstileSecretKey) {
      if (!turnstileToken) {
        return new Response(
          JSON.stringify({ error: "ボット認証が完了していません。画面を再読み込みしてもう一度お試しください。" }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }

      const verifyRes = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          secret: turnstileSecretKey,
          response: turnstileToken,
        }),
      });
      const verifyData = await verifyRes.json();

      if (!verifyData.success) {
        return new Response(
          JSON.stringify({ error: "ボット認証に失敗しました。時間をおいて再度お試しください。" }),
          { status: 403, headers: { "Content-Type": "application/json" } }
        );
      }
    }

    // 3. Upstash Redis で該当時間枠がすでに確定済みでないかチェック
    const slotKey = `${date}_${time}`;
    if (redisUrl && redisToken) {
      const checkRes = await fetch(
        `${redisUrl}/sismember/machiya:booked_slots/${encodeURIComponent(slotKey)}`,
        { headers: { Authorization: `Bearer ${redisToken}` } }
      );
      if (checkRes.ok) {
        const checkData = await checkRes.json();
        if (checkData.result === 1) {
          return new Response(
            JSON.stringify({
              error: "申し訳ございません。選択された日時はすでに予約が埋まっております。別の日時をお選びください。",
            }),
            { status: 409, headers: { "Content-Type": "application/json" } }
          );
        }
      }
    }

    if (!resendApiKey) {
      return new Response(
        JSON.stringify({ error: "メール送信設定（RESEND_API_KEY）が未構成です。" }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    const resend = new Resend(resendApiKey);

    const safeDate = escapeHtml(date);
    const safeTime = escapeHtml(time);
    const safeParty = escapeHtml(party);
    const safeSeat = escapeHtml(seat);
    const safeName = escapeHtml(name);
    const safeEmail = escapeHtml(email);
    const safePhone = escapeHtml(phone || "未入力");
    const safeMessageHtml = message
      ? escapeHtml(message).replace(/\r?\n/g, "<br />")
      : "なし";

    // 4. お店側（machiyano.backoffice@gmail.com）への予約リクエスト通知メール
    const shopMailResult = await resend.emails.send({
      from: `マチヤノオミセ 予約システム <${FROM_EMAIL}>`,
      to: [SHOP_EMAIL],
      replyTo: email,
      subject: `【新規予約希望】${date} ${time} / ${name}様（${party}名）`,
      text: [
        "マチヤノオミセ 予約フォームより新しい予約リクエストが届きました。",
        "",
        `[予約枠: ${date} ${time}]`,
        `■ ご希望日時：${date} ${time}`,
        `■ ご利用人数：${party}名`,
        `■ お席のご希望：${seat}`,
        `■ お名前：${name} 様`,
        `■ メールアドレス：${email}`,
        `■ お電話番号：${phone || "未入力"}`,
        `■ ご要望・メッセージ：`,
        message || "なし",
        "",
        "--------------------------------------------------",
        "※このメールにそのまま返信して「確定」「承りました」等の文面を送信すると、",
        " 自動的にホームページ側のカレンダーでも該当枠が予約済み（×）になります。",
      ].join("\n"),
      html: `
        <div style="font-family: 'Helvetica Neue', Arial, 'Hiragino Kaku Gothic ProN', sans-serif; color: #2b2b2b; line-height: 1.8; max-width: 600px;">
          <p>マチヤノオミセ 予約フォームより新しい予約リクエストが届きました。</p>
          <p style="font-size: 13px; color: #6e776f; margin: 8px 0;">[予約枠: ${safeDate} ${safeTime}]</p>
          <table style="width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 14px;">
            <tr>
              <th style="text-align: left; padding: 10px; border: 1px solid #e0dcd3; background: #f7f4ee; width: 34%;">ご希望日時</th>
              <td style="padding: 10px; border: 1px solid #e0dcd3;"><strong>${safeDate} ${safeTime}</strong></td>
            </tr>
            <tr>
              <th style="text-align: left; padding: 10px; border: 1px solid #e0dcd3; background: #f7f4ee;">ご利用人数</th>
              <td style="padding: 10px; border: 1px solid #e0dcd3;">${safeParty}名</td>
            </tr>
            <tr>
              <th style="text-align: left; padding: 10px; border: 1px solid #e0dcd3; background: #f7f4ee;">お席のご希望</th>
              <td style="padding: 10px; border: 1px solid #e0dcd3;">${safeSeat}</td>
            </tr>
            <tr>
              <th style="text-align: left; padding: 10px; border: 1px solid #e0dcd3; background: #f7f4ee;">お名前</th>
              <td style="padding: 10px; border: 1px solid #e0dcd3;">${safeName} 様</td>
            </tr>
            <tr>
              <th style="text-align: left; padding: 10px; border: 1px solid #e0dcd3; background: #f7f4ee;">メールアドレス</th>
              <td style="padding: 10px; border: 1px solid #e0dcd3;"><a href="mailto:${safeEmail}">${safeEmail}</a></td>
            </tr>
            <tr>
              <th style="text-align: left; padding: 10px; border: 1px solid #e0dcd3; background: #f7f4ee;">お電話番号</th>
              <td style="padding: 10px; border: 1px solid #e0dcd3;">${safePhone}</td>
            </tr>
            <tr>
              <th style="text-align: left; padding: 10px; border: 1px solid #e0dcd3; background: #f7f4ee;">ご要望・メッセージ</th>
              <td style="padding: 10px; border: 1px solid #e0dcd3;">${safeMessageHtml}</td>
            </tr>
          </table>
          <p style="font-size: 12px; color: #666666; background: #f7f4ee; padding: 12px; border-left: 3px solid #d97336;">
            ※このメールにそのまま返信して確定メール（「ご予約を確定いたしました」「承りました」等）を送信すると、自動的にホームページのカレンダーでも該当枠が予約済みになります。
          </p>
        </div>
      `,
    });

    if (shopMailResult.error) {
      throw new Error(shopMailResult.error.message || "店舗宛て通知メールの送信に失敗しました。");
    }

    // 5. お客様宛ての自動受付確認メール（空き状況確認中の案内）
    await resend.emails.send({
      from: `マチヤノオミセ <${FROM_EMAIL}>`,
      to: [email],
      replyTo: SHOP_EMAIL,
      subject: `【マチヤノオミセ】ご予約リクエストを受け付けました（${date} ${time}）`,
      text: [
        `${name} 様`,
        "",
        "この度は「マチヤノオミセ」へご予約リクエストをお送りいただき、誠にありがとうございます。",
        "以下の内容で受け付けいたしました。",
        "",
        `[予約枠: ${date} ${time}]`,
        `■ ご希望日時：${date} ${time}`,
        `■ ご利用人数：${party}名`,
        `■ お席のご希望：${seat}`,
        `■ お電話番号：${phone || "未入力"}`,
        `■ ご要望・メッセージ：${message || "なし"}`,
        "",
        "※現時点ではまだご予約は確定しておりません。",
        "店舗にてお席の空き状況を確認のうえ、改めて確定メールをお送りいたしますので今しばらくお待ちくださいませ。",
        "",
        "--------------------------------------------------",
        "【ご予約のキャンセル・変更について】",
        "キャンセルや日時のご変更をご希望の場合は、下記いずれかまでご連絡ください。",
        "・メール：machiyano.backoffice@gmail.com",
        "・Instagram：https://www.instagram.com/machiyano.backoffice?hvrq=MWNzZ2szazRmejRrdg%3D%3D&utm_source=qr",
        "",
        "マチヤノオミセ",
        "〒514-0102 三重県津市栗真町屋町792",
      ].join("\n"),
      html: `
        <div style="font-family: 'Helvetica Neue', Arial, 'Hiragino Kaku Gothic ProN', sans-serif; color: #2b2b2b; line-height: 1.85; max-width: 600px;">
          <p>${safeName} 様</p>
          <p>
            この度は「マチヤノオミセ」へご予約リクエストをお送りいただき、誠にありがとうございます。<br />
            以下の内容で受け付けいたしました。
          </p>
          <p style="font-size: 12px; color: #777777; margin: 6px 0;">[予約枠: ${safeDate} ${safeTime}]</p>
          <table style="width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 14px;">
            <tr>
              <th style="text-align: left; padding: 10px; border: 1px solid #e0dcd3; background: #f7f4ee; width: 34%;">ご希望日時</th>
              <td style="padding: 10px; border: 1px solid #e0dcd3;"><strong>${safeDate} ${safeTime}</strong></td>
            </tr>
            <tr>
              <th style="text-align: left; padding: 10px; border: 1px solid #e0dcd3; background: #f7f4ee;">ご利用人数</th>
              <td style="padding: 10px; border: 1px solid #e0dcd3;">${safeParty}名</td>
            </tr>
            <tr>
              <th style="text-align: left; padding: 10px; border: 1px solid #e0dcd3; background: #f7f4ee;">お席のご希望</th>
              <td style="padding: 10px; border: 1px solid #e0dcd3;">${safeSeat}</td>
            </tr>
            <tr>
              <th style="text-align: left; padding: 10px; border: 1px solid #e0dcd3; background: #f7f4ee;">お電話番号</th>
              <td style="padding: 10px; border: 1px solid #e0dcd3;">${safePhone}</td>
            </tr>
            <tr>
              <th style="text-align: left; padding: 10px; border: 1px solid #e0dcd3; background: #f7f4ee;">ご要望・メッセージ</th>
              <td style="padding: 10px; border: 1px solid #e0dcd3;">${safeMessageHtml}</td>
            </tr>
          </table>
          <p style="background: #f7f4ee; padding: 14px 16px; border-left: 3px solid #2f3b32; font-size: 13.5px;">
            <strong>※現時点ではまだご予約は確定しておりません。</strong><br />
            店舗にてお席の空き状況を確認のうえ、改めて確定メールをお送りいたしますので今しばらくお待ちくださいませ。
          </p>
          <hr style="border: none; border-top: 1px solid #e5e1d8; margin: 24px 0;" />
          <p style="font-size: 12.5px; color: #555555;">
            <strong>【ご予約のキャンセル・変更について】</strong><br />
            キャンセルや日時のご変更をご希望の場合は、下記いずれかまでご連絡ください。<br />
            ・メール：<a href="mailto:machiyano.backoffice@gmail.com">machiyano.backoffice@gmail.com</a><br />
            ・Instagram：<a href="https://www.instagram.com/machiyano.backoffice?hvrq=MWNzZ2szazRmejRrdg%3D%3D&utm_source=qr">@machiyano.backoffice</a>
          </p>
          <p style="font-size: 12px; color: #777777; margin-top: 20px;">
            マチヤノオミセ<br />
            〒514-0102 三重県津市栗真町屋町792
          </p>
        </div>
      `,
    });

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err: any) {
    return new Response(
      JSON.stringify({ error: err?.message || "送信処理中にエラーが発生しました。" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
};