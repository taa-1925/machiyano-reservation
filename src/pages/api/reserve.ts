import type { APIRoute } from "astro";
import nodemailer from "nodemailer";
import { createReleaseSignature } from "../../lib/cancelToken";



export const prerender = false;

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const POST: APIRoute = async ({ request }) => {
  try {
    const body = await request.json();
    const { date, time, party, seat, name, email, phone, message, turnstileToken } = body;

    const cleanDate = String(date || "").trim();
    const cleanTime = String(time || "").trim();
    const cleanParty = String(party || "").trim();
    const cleanSeat = String(seat || "どちらでもよい").trim();
    const cleanName = String(name || "").trim();
    const cleanEmail = String(email || "").trim();
    const cleanPhone = String(phone || "").trim();
    const cleanMessage = String(message || "").trim();
    const cleanToken = String(turnstileToken || "").trim();

    // 1. 必須項目・形式チェック
    if (!cleanDate || !cleanTime || !cleanParty || !cleanName || !cleanEmail) {
      return new Response(JSON.stringify({ error: "必須項目が入力されていません。" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate) || !["10:30", "11:00"].includes(cleanTime)) {
      return new Response(JSON.stringify({ error: "日付または時間の指定が正しくありません。" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    // 2. メールヘッダインジェクション対策
    if (
      /[\r\n]/.test(cleanEmail) ||
      /[\r\n]/.test(cleanName) ||
      /[\r\n]/.test(cleanPhone) ||
      /[\r\n]/.test(cleanDate) ||
      /[\r\n]/.test(cleanTime) ||
      /[\r\n]/.test(cleanSeat)
    ) {
      return new Response(JSON.stringify({ error: "不正な文字が含まれています。" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    // 3. 入力形式・文字数制限チェック
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (
      !emailRegex.test(cleanEmail) ||
      cleanEmail.length > 254 ||
      cleanName.length > 60 ||
      cleanPhone.length > 30 ||
      cleanDate.length > 20 ||
      cleanTime.length > 10 ||
      cleanParty.length > 5 ||
      cleanSeat.length > 30 ||
      cleanMessage.length > 500
    ) {
      return new Response(JSON.stringify({ error: "入力内容の形式または文字数が正しくありません。" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    // 4. Cloudflare Turnstile ボット判定検証
    const turnstileSecret = import.meta.env.TURNSTILE_SECRET_KEY;
    if (turnstileSecret) {
      if (!cleanToken) {
        return new Response(
          JSON.stringify({ error: "認証チェックが完了していません。少し待ってから再度お試しください。" }),
          {
            status: 400,
            headers: { "Content-Type": "application/json" },
          }
        );
      }

      const verifyRes = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          secret: turnstileSecret,
          response: cleanToken,
        }),
      });
      const verifyData = await verifyRes.json();

      if (!verifyData.success) {
        return new Response(
          JSON.stringify({ error: "自動送信ブロック（認証エラー）が発生しました。ページを再読み込みしてお試しください。" }),
          {
            status: 403,
            headers: { "Content-Type": "application/json" },
          }
        );
      }
    }

    // 4.5 日本時間（JST）基準で過去日・当日午前9:00以降の予約をブロック
    const jstNow = new Date(Date.now() + 9 * 60 * 60 * 1000);
    const jstTodayStr = jstNow.toISOString().slice(0, 10);
    const jstHour = jstNow.getUTCHours();

    if (cleanDate < jstTodayStr || (cleanDate === jstTodayStr && jstHour >= 9)) {
      return new Response(
        JSON.stringify({
          error: "当日分のご予約受付は午前9:00で終了いたしました。別の日程をお選びください。",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    const gmailUser = import.meta.env.GMAIL_USER;
    const gmailPass = import.meta.env.GMAIL_APP_PASSWORD;
    const storeEmail = import.meta.env.STORE_EMAIL || "machiyano.backoffice@gmail.com";

    if (!gmailUser || !gmailPass) {
      return new Response(JSON.stringify({ error: "サーバーのGmail設定が未完了です。" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    // 5. Upstash Redis に該当枠を即時登録（SADD の戻り値が 0 ならすでに埋まっているため二重予約をブロック）
    const redisUrl =
      import.meta.env.UPSTASH_REDIS_REST_URL || import.meta.env.KV_REST_API_URL || "";
    const redisToken =
      import.meta.env.UPSTASH_REDIS_REST_TOKEN || import.meta.env.KV_REST_API_TOKEN || "";

    const slotKey = `${cleanDate}_${cleanTime}`;
    let slotReservedInRedis = false;

    if (redisUrl && redisToken) {
      const saddRes = await fetch(
        `${redisUrl}/sadd/machiya:booked_slots/${encodeURIComponent(slotKey)}`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${redisToken}` },
        }
      );

      if (!saddRes.ok) {
        return new Response(
          JSON.stringify({ error: "空き状況の確保処理に失敗しました。時間をおいて再度お試しください。" }),
          { status: 500, headers: { "Content-Type": "application/json" } }
        );
      }

      const saddData = await saddRes.json();
      if (saddData.result === 0) {
        return new Response(
          JSON.stringify({
            error: "申し訳ございません。選択された日時はタッチの差で予約が埋まってしまいました。別の日時をお選びください。",
          }),
          { status: 409, headers: { "Content-Type": "application/json" } }
        );
      }
      slotReservedInRedis = true;
    }

    const safeDate = escapeHtml(cleanDate);
    const safeTime = escapeHtml(cleanTime);
    const safeParty = escapeHtml(cleanParty);
    const safeSeat = escapeHtml(cleanSeat || "どちらでもよい");
    const safeName = escapeHtml(cleanName);
    const safeEmail = escapeHtml(cleanEmail);
    const safePhone = escapeHtml(cleanPhone || "未入力");
    const safeMessageHtml = cleanMessage
      ? escapeHtml(cleanMessage).replace(/\r?\n/g, "<br />")
      : "なし";

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: gmailUser,
        pass: gmailPass,
      },
    });

          try {
        const origin = new URL(request.url).origin;
        const sig = createReleaseSignature(slotKey);
        const releaseUrl = `${origin}/api/release-slot?slot=${encodeURIComponent(slotKey)}&sig=${sig}`;

        // 6. 店舗側へ「予約確定通知」を送信（承諾リンクなし・お知らせのみ）
        await transporter.sendMail({
          from: `"マチヤノオミセ 予約システム" <${gmailUser}>`,
          to: storeEmail,
          replyTo: cleanEmail,
          subject: `【新規予約確定】${cleanDate} ${cleanTime}〜 ${cleanName}様（${cleanParty}名）`,
          html: `
            <div style="font-family: sans-serif; line-height: 1.7; color: #293d32; max-width: 600px;">
              <h2 style="border-bottom: 2px solid #294637; padding-bottom: 8px;">新しいご予約が確定しました</h2>
              <p>ホームページより以下の内容でご予約が確定し、ホームページ側のカレンダーも自動で予約済みに更新されました。<br>
              お客様へは予約確定メールが自動送信済みです（店舗側からの返信操作は不要です）。</p>

              <table style="width: 100%; border-collapse: collapse; margin: 20px 0; background: #f9f7f2;">
                <tr><th style="text-align: left; padding: 10px; border: 1px solid #ded8c9; width: 32%;">ご来店日</th><td style="padding: 10px; border: 1px solid #ded8c9;"><strong>${safeDate}</strong></td></tr>
                <tr><th style="text-align: left; padding: 10px; border: 1px solid #ded8c9;">ご来店時間</th><td style="padding: 10px; border: 1px solid #ded8c9;"><strong>${safeTime}〜</strong></td></tr>
                <tr><th style="text-align: left; padding: 10px; border: 1px solid #ded8c9;">人数</th><td style="padding: 10px; border: 1px solid #ded8c9;">${safeParty}名</td></tr>
                <tr><th style="text-align: left; padding: 10px; border: 1px solid #ded8c9;">お席のご希望</th><td style="padding: 10px; border: 1px solid #ded8c9;">${safeSeat}</td></tr>
                <tr><th style="text-align: left; padding: 10px; border: 1px solid #ded8c9;">お名前</th><td style="padding: 10px; border: 1px solid #ded8c9;">${safeName} 様</td></tr>
                <tr><th style="text-align: left; padding: 10px; border: 1px solid #ded8c9;">メールアドレス</th><td style="padding: 10px; border: 1px solid #ded8c9;">${safeEmail}</td></tr>
                <tr><th style="text-align: left; padding: 10px; border: 1px solid #ded8c9;">電話番号</th><td style="padding: 10px; border: 1px solid #ded8c9;">${safePhone}</td></tr>
                <tr><th style="text-align: left; padding: 10px; border: 1px solid #ded8c9;">ご要望・メッセージ</th><td style="padding: 10px; border: 1px solid #ded8c9;">${safeMessageHtml}</td></tr>
              </table>

              <div style="margin-top: 24px; padding: 14px 16px; background: #f5f1e8; border-radius: 8px; font-size: 13px;">
                <p style="margin: 0 0 8px; font-weight: bold;">■ キャンセル等でこの予約枠を空きに戻す場合</p>
                <p style="margin: 0 0 10px; color: #555;">以下のボタン（またはURL）を開き、「この予約枠を空きに戻す」を押すとカレンダーが再び予約可能になります。</p>
                <a href="${releaseUrl}" style="display: inline-block; background: #b84a39; color: #fff; text-decoration: none; padding: 10px 16px; border-radius: 6px; font-weight: bold;">予約枠の解除画面を開く</a>
              </div>
            </div>
          `,
        });


      // 7. お客様へ「ご予約確定メール」を即時自動送信
      await transporter.sendMail({
        from: `"マチヤノオミセ" <${gmailUser}>`,
        to: cleanEmail,
        replyTo: storeEmail,
        subject: `【マチヤノオミセ】ご予約が確定いたしました（${cleanDate} ${cleanTime}〜）`,
        html: `
          <div style="font-family: sans-serif; line-height: 1.8; color: #293d32; max-width: 600px;">
            <p>${safeName} 様</p>
            <p>この度は「マチヤノオミセ」へご予約いただき、誠にありがとうございます。<br>
            以下の内容でご予約が確定いたしました。当日お会いできるのを楽しみにしております。</p>

            <div style="background: #f5f1e8; padding: 16px; border-radius: 8px; margin: 16px 0;">
              <p style="margin: 4px 0;"><strong>ご来店日時：</strong>${safeDate} ${safeTime}〜</p>
              <p style="margin: 4px 0;"><strong>ご利用人数：</strong>${safeParty}名</p>
              <p style="margin: 4px 0;"><strong>お席のご希望：</strong>${safeSeat}</p>
              <p style="margin: 4px 0;"><strong>お電話番号：</strong>${safePhone}</p>
              <p style="margin: 4px 0;"><strong>ご要望・メッセージ：</strong>${safeMessageHtml}</p>
            </div>

            <p style="font-size: 12px; color: #777; margin-top: 24px;">
              ※ ご予約のキャンセルや日時のご変更をご希望の場合は、下記いずれかまでお名前とご予約日時をお知らせください。<br>
              ・メール：<a href="mailto:machiyano.backoffice@gmail.com">machiyano.backoffice@gmail.com</a><br>
              ・Instagram：<a href="https://www.instagram.com/machiyano.backoffice?hvrq=MWNzZ2szazRmejRrdg%3D%3D&utm_source=qr">@machiyano.backoffice</a><br><br>
              マチヤノオミセ<br>
              〒514-0102 三重県津市栗真町屋町792
            </p>
          </div>
        `,
      });
    } catch (mailErr) {
      // メール送信に失敗した場合のみ、確保したRedis枠をロールバックして空きに戻す
      if (slotReservedInRedis && redisUrl && redisToken) {
        await fetch(
          `${redisUrl}/srem/machiya:booked_slots/${encodeURIComponent(slotKey)}`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${redisToken}` },
          }
        ).catch(() => {});
      }
      throw mailErr;
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("Reserve API error:", err);
    return new Response(JSON.stringify({ error: "予約処理中にエラーが発生しました。時間をおいて再度お試しください。" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
};
