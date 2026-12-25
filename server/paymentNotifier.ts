import type { PaymentTransaction, PlatformAccount } from "./platformStore.js";

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface PaymentAlertInput {
  event: "qr_opened" | "upi_reference_submitted" | "payment_succeeded";
  payment: PaymentTransaction;
  account?: PlatformAccount | null;
}

/**
 * Sends a Super Admin alert email (via Resend API) and/or JSON webhook
 * containing all payment, user, reference number, and timestamp details
 * so the owner can match and activate subscriptions quickly.
 * Never throws so checkout/webhook flows stay resilient.
 */
export async function notifyAdminOfPayment(input: PaymentAlertInput): Promise<void> {
  const { event, payment, account } = input;
  const toEmail = (
    process.env.PAYMENT_ALERT_EMAIL ||
    process.env.CONSULTANCY_EMAIL ||
    "ujjawalkumar5651@gmail.com"
  ).trim();
  const resendKey = (process.env.RESEND_API_KEY || "").trim();
  const fromEmail = (process.env.PAYMENT_ALERT_FROM || "SEO Audit Pro <onboarding@resend.dev>").trim();
  const webhookUrl = (process.env.PAYMENT_ALERT_WEBHOOK_URL || "").trim();
  const appUrl = (process.env.APP_URL || "https://technical-audit-dashboard.vercel.app").trim().replace(/\/+$/, "");

  const amountStr = payment.currency === "INR" ? `₹${payment.amount}` : `$${payment.amount}`;
  const refStr = payment.upiReference || payment.externalPaymentId || payment.externalOrderId || "N/A";
  const timeStr = new Date(payment.verifiedAt || payment.createdAt).toISOString();

  const eventLabel =
    event === "upi_reference_submitted"
      ? "UPI UTR Submitted (Pending Verification)"
      : event === "qr_opened"
      ? "UPI QR Opened (Awaiting UTR)"
      : "Payment Succeeded (Auto-Activated)";

  const subject = `[SEO Audit Pro] ${eventLabel}: ${amountStr} (${payment.planId.toUpperCase()}) — ${payment.accountEmail}`;

  const textBody = [
    `Event: ${eventLabel}`,
    `Transaction ID: ${payment.id}`,
    `User Email: ${payment.accountEmail}`,
    `User ID: ${payment.accountId}`,
    `Full Name: ${account?.fullName || "N/A"}`,
    `Role / Tier: ${account?.role || "user"} -> ${payment.planId.toUpperCase()}`,
    `Amount: ${amountStr} (${payment.currency})`,
    `Provider: ${payment.provider}`,
    `UTR / Reference Number: ${refStr}`,
    `Status: ${payment.status}`,
    `Network IP: ${account?.networkIp || "N/A"}`,
    `Country: ${account?.country || "N/A"}`,
    `Time (UTC): ${timeStr}`,
    ``,
    `Open Super Admin Dashboard: ${appUrl}/?nav=super_admin`,
  ].join("\n");

  const htmlBody = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
      <div style="background: #0f172a; color: #ffffff; padding: 16px 20px;">
        <h2 style="margin: 0; font-size: 16px;">SEO Audit Pro — Payment Notification</h2>
        <p style="margin: 4px 0 0; font-size: 12px; color: #94a3b8;">${escapeHtml(eventLabel)}</p>
      </div>
      <div style="padding: 20px; background: #ffffff; color: #1e293b; font-size: 13px;">
        <table style="width: 100%; border-collapse: collapse;">
          <tr><td style="padding: 6px 0; color: #64748b;">Transaction ID</td><td style="padding: 6px 0; font-family: monospace; font-weight: 700;">${escapeHtml(payment.id)}</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">User Email</td><td style="padding: 6px 0; font-weight: 700;">${escapeHtml(payment.accountEmail)}</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">User ID</td><td style="padding: 6px 0; font-family: monospace;">${escapeHtml(payment.accountId)}</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">Requested Tier</td><td style="padding: 6px 0; font-weight: 700; text-transform: uppercase;">${escapeHtml(payment.planId)}</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">Amount</td><td style="padding: 6px 0; font-weight: 700;">${escapeHtml(amountStr)} (${escapeHtml(payment.currency)})</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">Provider</td><td style="padding: 6px 0;">${escapeHtml(payment.provider)}</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">UTR / Reference</td><td style="padding: 6px 0; font-family: monospace; font-weight: 700; color: #1d4ed8;">${escapeHtml(refStr)}</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">Status</td><td style="padding: 6px 0; font-weight: 700;">${escapeHtml(payment.status)}</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">IP / Country</td><td style="padding: 6px 0; font-family: monospace;">${escapeHtml(account?.networkIp || "N/A")} (${escapeHtml(account?.country || "N/A")})</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">Time (UTC)</td><td style="padding: 6px 0;">${escapeHtml(timeStr)}</td></tr>
        </table>
        <div style="margin-top: 18px;">
          <a href="${escapeHtml(appUrl)}/?nav=super_admin" style="display: inline-block; background: #047857; color: #ffffff; text-decoration: none; padding: 10px 16px; border-radius: 8px; font-weight: 700; font-size: 12px;">
            Open Super Admin Dashboard to Match &amp; Activate
          </a>
        </div>
      </div>
    </div>
  `;

  const tasks: Promise<unknown>[] = [];

  if (resendKey && toEmail) {
    tasks.push(
      fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [toEmail],
          subject,
          text: textBody,
          html: htmlBody,
        }),
      }).catch((err) => {
        console.warn("[PaymentNotifier] Resend email failed:", err);
      })
    );
  }

  if (webhookUrl) {
    tasks.push(
      fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event,
          subject,
          toEmail,
          adminDashboardUrl: `${appUrl}/?nav=super_admin`,
          payment,
          account: account
            ? {
                id: account.id,
                email: account.email,
                fullName: account.fullName,
                role: account.role,
                country: account.country,
                networkIp: account.networkIp,
              }
            : null,
          timestamp: timeStr,
        }),
      }).catch((err) => {
        console.warn("[PaymentNotifier] Webhook delivery failed:", err);
      })
    );
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}
