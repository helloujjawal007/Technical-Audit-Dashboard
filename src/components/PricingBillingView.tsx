import { useCallback, useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  Check,
  CreditCard,
  QrCode,
  Globe2,
  AlertCircle,
  Loader2,
  CheckCircle2,
  Calendar,
  Copy,
  ShieldCheck,
} from "lucide-react";
import {
  platformApi,
  setPlatformSessionToken,
  type CountryCode,
  type PlatformAccountView,
  type PricingPayload,
} from "@/lib/platformApi";

interface PricingBillingViewProps {
  account: PlatformAccountView | null;
  isGuest: boolean;
  detectedCountry: CountryCode;
  onCountryChange: (c: CountryCode) => void;
  onAccountUpdated: (acct: PlatformAccountView) => void;
  onRequestSignIn: () => void;
}

export function PricingBillingView({
  account,
  isGuest,
  detectedCountry,
  onCountryChange,
  onAccountUpdated,
  onRequestSignIn,
}: PricingBillingViewProps) {
  const [pricing, setPricing] = useState<PricingPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // UPI QR modal state
  const [upiSession, setUpiSession] = useState<{
    planId: "user" | "admin";
    upiUri: string;
    merchantUpi: string;
    merchantName: string;
    amount: number;
    note: string;
  } | null>(null);
  const [utrInput, setUtrInput] = useState("");
  const [submittingUtr, setSubmittingUtr] = useState(false);
  const [copiedUpi, setCopiedUpi] = useState(false);

  // Inline quick-checkout state for guests (never kicks user to login page)
  const [pendingGuestCheckout, setPendingGuestCheckout] = useState<{
    planId: "user" | "admin";
    paymentMethod: "stripe" | "upi";
  } | null>(null);
  const [quickEmail, setQuickEmail] = useState("");
  const [quickName, setQuickName] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);

  const loadPricing = useCallback(async (country: CountryCode) => {
    setLoading(true);
    setError(null);
    try {
      const data = await platformApi.getPricing(country);
      setPricing(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load pricing.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPricing(detectedCountry);
  }, [detectedCountry, loadPricing]);

  const proceedCheckout = async (planId: "user" | "admin", paymentMethod: "stripe" | "upi") => {
    const res = await platformApi.createCheckout({
      planId,
      paymentMethod,
      country: detectedCountry,
    });
    if (res.provider === "stripe" && res.checkoutUrl) {
      const link = document.createElement("a");
      link.href = res.checkoutUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setNotice("Stripe Checkout opened in a new tab. Your subscription activates automatically once payment completes.");
    } else if (res.provider === "upi_manual" && res.upiUri) {
      setUpiSession({
        planId,
        upiUri: res.upiUri,
        merchantUpi: res.merchantUpi || "",
        merchantName: res.merchantName || "SEO Audit Pro",
        amount: res.amount || 1,
        note: res.note || "",
      });
    } else if (res.provider === "razorpay" && res.orderId) {
      setNotice(
        `Razorpay order ${res.orderId} created for ₹${res.amount}. Complete payment via Razorpay Checkout to activate automatically via webhook.`
      );
    }
  };

  const handleSubscribe = async (planId: "user" | "admin", paymentMethod: "stripe" | "upi") => {
    setBusyPlan(`${planId}:${paymentMethod}`);
    setError(null);
    setNotice(null);
    try {
      if (!account && !isGuest) {
        try {
          const synced = await platformApi.syncSupabaseAccount(detectedCountry);
          onAccountUpdated(synced.account);
        } catch {
          setPendingGuestCheckout({ planId, paymentMethod });
          return;
        }
      } else if (isGuest || !account) {
        setPendingGuestCheckout({ planId, paymentMethod });
        return;
      }

      await proceedCheckout(planId, paymentMethod);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start checkout.");
    } finally {
      setBusyPlan(null);
    }
  };

  const handleQuickCheckoutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingGuestCheckout) return;
    const cleanEmail = quickEmail.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError("Please enter a valid email address to continue to payment.");
      return;
    }
    setQuickBusy(true);
    setError(null);
    try {
      const reg = await platformApi.register({
        email: cleanEmail,
        fullName: quickName.trim() || undefined,
        country: detectedCountry,
      });
      setPlatformSessionToken(reg.token);
      onAccountUpdated(reg.account);
      const target = pendingGuestCheckout;
      setPendingGuestCheckout(null);
      setQuickEmail("");
      setQuickName("");
      await proceedCheckout(target.planId, target.paymentMethod);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not initialize checkout.");
    } finally {
      setQuickBusy(false);
    }
  };

  const handleSubmitUtr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!upiSession || !utrInput.trim()) return;
    setSubmittingUtr(true);
    setError(null);
    try {
      const res = await platformApi.submitUpiReference(upiSession.planId, utrInput.trim());
      setNotice(res.message);
      setUpiSession(null);
      setUtrInput("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit UPI reference.");
    } finally {
      setSubmittingUtr(false);
    }
  };

  const handleCancel = async () => {
    setBusyPlan("cancel");
    setError(null);
    try {
      const res = await platformApi.cancelSubscription();
      onAccountUpdated(res.account);
      setNotice(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel subscription.");
    } finally {
      setBusyPlan(null);
    }
  };

  const currentPlanId = account?.subscription?.planId || "free";
  const currentStatus = account?.subscription?.status || "free";

  return (
    <div className="space-y-6">
      {/* Header + Auto-Detected Region */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-extrabold text-slate-900">Subscription Plans & Billing</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Monthly pricing is configured dynamically on the backend and auto-detected for{" "}
            <strong className="text-slate-700">{detectedCountry === "IN" ? "India (INR ₹)" : "USA / International (USD $)"}</strong>.
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 border border-slate-200 self-start w-full sm:w-auto">
          <Globe2 className="w-3.5 h-3.5 text-slate-400 ml-2 mr-1 shrink-0" />
          {(["IN", "US"] as const).map((code) => (
            <button
              key={code}
              type="button"
              onClick={() => onCountryChange(code)}
              className={`flex-1 sm:flex-initial px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                detectedCountry === code
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-500 hover:text-slate-800"
              }`}
            >
              {code === "IN" ? "India (INR ₹)" : "USA (USD $)"}
            </button>
          ))}
        </div>
      </div>

      {/* Active Subscription Summary Bar */}
      {account && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="inline-flex items-center gap-1.5 font-bold text-slate-900 capitalize">
              <ShieldCheck className="w-4 h-4 text-blue-700" />
              Current Plan: {currentPlanId === "free" ? "Free Tier" : `${currentPlanId} Plan`}
            </span>
            <span
              className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                currentStatus === "active"
                  ? "bg-emerald-100 text-emerald-800"
                  : currentStatus === "expired"
                  ? "bg-rose-100 text-rose-700"
                  : currentStatus === "cancelled"
                  ? "bg-amber-100 text-amber-800"
                  : "bg-slate-100 text-slate-600"
              }`}
            >
              {currentStatus}
            </span>
            {account.subscription.expiresAt && (
              <span className="inline-flex items-center gap-1 text-slate-500">
                <Calendar className="w-3.5 h-3.5" />
                {currentStatus === "cancelled" ? "Ends" : "Renews / Expires"}:{" "}
                <strong className="text-slate-700">
                  {new Date(account.subscription.expiresAt).toLocaleDateString()}
                </strong>
              </span>
            )}
          </div>

          {currentStatus === "active" && account.role !== "super_admin" && (
            <button
              type="button"
              disabled={busyPlan === "cancel"}
              onClick={handleCancel}
              className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50 cursor-pointer self-start sm:self-auto"
            >
              {busyPlan === "cancel" ? "Cancelling..." : "Cancel Subscription"}
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {loading || !pricing ? (
        <div className="flex items-center justify-center py-20 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin" />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
          {pricing.plans.map((plan) => {
            const isCurrent = currentPlanId === plan.id && (plan.id === "free" || currentStatus === "active");
            const isAdminPlan = plan.id === "admin";
            return (
              <div
                key={plan.id}
                className={`rounded-2xl border p-6 flex flex-col justify-between bg-white transition-shadow ${
                  isAdminPlan
                    ? "border-blue-600 shadow-md shadow-blue-900/5 ring-1 ring-blue-600/20"
                    : "border-slate-200 shadow-2xs"
                }`}
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                      {plan.name}
                    </span>
                    {isCurrent && (
                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-emerald-100 text-emerald-800">
                        Active
                      </span>
                    )}
                    {!isCurrent && isAdminPlan && (
                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-blue-700 text-white">
                        Teams (5 Users)
                      </span>
                    )}
                  </div>

                  <div>
                    <div className="flex items-baseline gap-1">
                      <span className="text-3xl font-extrabold text-slate-900 tabular-nums">
                        {plan.monthlyPrice === 0 ? "Free" : `${plan.symbol}${plan.monthlyPrice}`}
                      </span>
                      {plan.monthlyPrice > 0 && (
                        <span className="text-xs font-semibold text-slate-500">/month</span>
                      )}
                    </div>
                    <p className="text-[11px] font-semibold text-slate-500 mt-1">
                      {plan.maxUsers === 1 ? "1 user access" : `Up to ${plan.maxUsers} active users`}
                    </p>
                  </div>

                  <ul className="space-y-2.5 pt-2 border-t border-slate-100">
                    {plan.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-2 text-xs text-slate-700">
                        <Check className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="pt-6 space-y-2">
                  {plan.id === "free" ? (
                    <button
                      type="button"
                      onClick={onRequestSignIn}
                      disabled={!isGuest && Boolean(account)}
                      className="w-full py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60 disabled:cursor-default cursor-pointer"
                    >
                      {isGuest ? "Register Free Account" : isCurrent ? "Current Plan" : "Free Tier"}
                    </button>
                  ) : (
                    <>
                      {detectedCountry === "IN" && (
                        <button
                          type="button"
                          disabled={busyPlan !== null}
                          onClick={() => handleSubscribe(plan.id as "user" | "admin", "upi")}
                          className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                        >
                          {busyPlan === `${plan.id}:upi` ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <QrCode className="w-3.5 h-3.5" />
                          )}
                          <span>Pay via UPI QR / AutoPay</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyPlan !== null}
                        onClick={() => handleSubscribe(plan.id as "user" | "admin", "stripe")}
                        className={`w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl text-xs font-bold disabled:opacity-50 cursor-pointer ${
                          detectedCountry === "IN"
                            ? "border border-slate-300 bg-white hover:bg-slate-50 text-slate-800"
                            : "bg-blue-700 hover:bg-blue-800 text-white"
                        }`}
                      >
                        {busyPlan === `${plan.id}:stripe` ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <CreditCard className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {currentStatus === "expired" ? "Renew" : isCurrent ? "Extend" : "Subscribe"} with Card (Stripe)
                        </span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* UPI QR Modal */}
      {upiSession && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs"
          onClick={() => setUpiSession(null)}
        >
          <div
            className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl p-5 sm:p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-center space-y-1">
              <h3 className="text-base font-extrabold text-slate-900">
                Scan UPI QR to Pay ₹{upiSession.amount}
              </h3>
              <p className="text-xs text-slate-500">
                Pay using GPay, PhonePe, Paytm, or any UPI app, then submit your UTR reference below for verification.
              </p>
            </div>

            <div className="flex justify-center p-4 bg-white border border-slate-200 rounded-xl">
              <QRCodeSVG value={upiSession.upiUri} size={184} level="M" />
            </div>

            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-xs">
              <span className="font-mono text-slate-700 truncate">{upiSession.merchantUpi}</span>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(upiSession.merchantUpi);
                    setCopiedUpi(true);
                    setTimeout(() => setCopiedUpi(false), 1800);
                  } catch {
                    // ignore
                  }
                }}
                className="inline-flex items-center gap-1 font-bold text-blue-700 cursor-pointer shrink-0"
              >
                {copiedUpi ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedUpi ? "Copied" : "Copy UPI ID"}
              </button>
            </div>

            <form onSubmit={handleSubmitUtr} className="space-y-3">
              <label className="block text-xs font-semibold text-slate-700">
                UPI Transaction Reference (UTR)
                <input
                  type="text"
                  value={utrInput}
                  onChange={(e) => setUtrInput(e.target.value)}
                  placeholder="e.g. 435612345678"
                  required
                  className="mt-1 w-full px-3.5 py-2.5 rounded-lg border border-slate-200 text-xs font-mono"
                />
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setUpiSession(null)}
                  className="flex-1 py-2.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingUtr}
                  className="flex-1 py-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  {submittingUtr ? "Submitting..." : "Submit Reference"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Inline Quick Checkout Modal (when guest clicks Pay without leaving Pricing page) */}
      {pendingGuestCheckout && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full max-h-[90vh] overflow-y-auto border border-slate-200 shadow-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  Continue to {pendingGuestCheckout.paymentMethod === "upi" ? "UPI QR Payment" : "Stripe Checkout"}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Enter your email to link your {pendingGuestCheckout.planId === "admin" ? "Admin Plan" : "User Plan"} subscription and open payment right away.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPendingGuestCheckout(null)}
                className="text-slate-400 hover:text-slate-600 text-xs font-bold cursor-pointer"
              >
                Close
              </button>
            </div>

            <form onSubmit={handleQuickCheckoutSubmit} className="space-y-3">
              <label className="block text-xs font-semibold text-slate-700">
                Email Address *
                <input
                  type="email"
                  required
                  value={quickEmail}
                  onChange={(e) => setQuickEmail(e.target.value)}
                  placeholder="you@company.com"
                  className="mt-1 w-full px-3.5 py-2.5 rounded-lg border border-slate-200 text-xs"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-700">
                Full Name (optional)
                <input
                  type="text"
                  value={quickName}
                  onChange={(e) => setQuickName(e.target.value)}
                  placeholder="Your name"
                  className="mt-1 w-full px-3.5 py-2.5 rounded-lg border border-slate-200 text-xs"
                />
              </label>
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPendingGuestCheckout(null)}
                  className="flex-1 py-2.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={quickBusy}
                  className="flex-1 py-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  {quickBusy ? "Opening..." : "Continue to Pay"}
                </button>
              </div>
            </form>

            <div className="pt-2 border-t border-slate-100 text-center">
              <button
                type="button"
                onClick={() => {
                  setPendingGuestCheckout(null);
                  onRequestSignIn();
                }}
                className="text-[11px] font-semibold text-blue-700 hover:underline cursor-pointer"
              >
                Already have an account? Sign in instead
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
