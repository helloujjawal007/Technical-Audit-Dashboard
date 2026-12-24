import { useCallback, useEffect, useState } from "react";
import {
  KeyRound,
  Copy,
  Check,
  RefreshCw,
  ShieldCheck,
  Globe2,
  Calendar,
  Activity,
  Loader2,
  ArrowUpRight,
  AlertCircle,
} from "lucide-react";
import { platformApi, type PlatformAccountView } from "@/lib/platformApi";

interface AccountSubscriptionPanelProps {
  onGoToPricing: () => void;
  onAccountLoaded?: (acct: PlatformAccountView) => void;
}

export function AccountSubscriptionPanel({
  onGoToPricing,
  onAccountLoaded,
}: AccountSubscriptionPanelProps) {
  const [account, setAccount] = useState<PlatformAccountView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [regenBusy, setRegenBusy] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await platformApi.getAccount();
      setAccount(res.account);
      onAccountLoaded?.(res.account);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load account details.");
    } finally {
      setLoading(false);
    }
  }, [onAccountLoaded]);

  useEffect(() => {
    load();
  }, [load]);

  const handleRegenerate = async () => {
    setRegenBusy(true);
    setError(null);
    try {
      const res = await platformApi.regenerateLoginKey();
      setNewKey(res.loginKey);
      setCopied(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not regenerate login key.");
    } finally {
      setRegenBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-400">
        <Loader2 className="w-6 h-6 animate-spin" />
      </div>
    );
  }

  if (error && !account) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700 flex items-center gap-2">
        <AlertCircle className="w-4 h-4 shrink-0" />
        <span>{error}</span>
      </div>
    );
  }

  if (!account) return null;

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Account Overview Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Unique User ID</p>
          <p className="text-sm font-mono font-extrabold text-slate-900 mt-1.5">{account.id}</p>
          <p className="text-[11px] text-slate-500 mt-0.5 capitalize">{account.role.replace("_", " ")}</p>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Subscription Plan</p>
          <p className="text-sm font-extrabold text-slate-900 mt-1.5 capitalize">
            {account.subscription.planId === "free" ? "Free Tier" : `${account.subscription.planId} Plan`}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 capitalize">Status: {account.subscription.status}</p>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Remaining Credits</p>
          <p className="text-2xl font-extrabold text-emerald-700 mt-1 tabular-nums">
            {account.credits.remaining}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            {account.credits.usedToday} / {account.credits.dailyLimit} used {account.subscription.planId === "free" ? "this week" : "today"}
            {account.credits.bonusCredits > 0 ? ` (+${account.credits.bonusCredits} migrated)` : ""}
          </p>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Renewal / Expiry</p>
          <p className="text-sm font-bold text-slate-900 mt-1.5 inline-flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-slate-400" />
            {account.subscription.expiresAt
              ? new Date(account.subscription.expiresAt).toLocaleDateString()
              : "No expiry"}
          </p>
          <button
            type="button"
            onClick={onGoToPricing}
            className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-bold text-blue-700 hover:underline cursor-pointer"
          >
            <span>Manage / Upgrade</span>
            <ArrowUpRight className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Unique Login Key Management */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-blue-700" />
            <h3 className="text-sm font-bold text-slate-900">Unique Login Key</h3>
          </div>
          <button
            type="button"
            disabled={regenBusy}
            onClick={handleRegenerate}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 disabled:opacity-50 cursor-pointer"
          >
            {regenBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>Regenerate Key</span>
          </button>
        </div>

        <p className="text-xs text-slate-600">
          Masked key: <code className="font-mono font-bold text-slate-900">{account.loginKeyPrefix}</code>{" "}
          <span className="text-slate-400">
            · Updated {new Date(account.loginKeyUpdatedAt).toLocaleDateString()}
          </span>
        </p>

        {newKey && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-2">
            <div className="flex items-center gap-2 text-xs font-bold text-emerald-900">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              <span>Your new login key (shown once — save it safely)</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="px-3 py-2 rounded-lg bg-white border border-emerald-200 font-mono text-xs font-bold text-slate-900 select-all">
                {newKey}
              </code>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(newKey);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1800);
                  } catch {
                    // ignore
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? "Copied" : "Copy Key"}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Device, Network & Registration Metadata */}
      <div className="bg-white rounded-xl border border-slate-200 p-5">
        <div className="flex items-center gap-2 mb-3">
          <Globe2 className="w-4 h-4 text-slate-500" />
          <h3 className="text-sm font-bold text-slate-900">Account & Network Details</h3>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <p className="text-slate-400 font-semibold">Email</p>
            <p className="font-bold text-slate-800 mt-0.5 truncate">{account.email}</p>
          </div>
          <div>
            <p className="text-slate-400 font-semibold">Country</p>
            <p className="font-bold text-slate-800 mt-0.5">{account.country === "IN" ? "India (IN)" : "United States (US)"}</p>
          </div>
          <div>
            <p className="text-slate-400 font-semibold">System / Network IP</p>
            <p className="font-mono font-semibold text-slate-700 mt-0.5">{account.systemIp} / {account.networkIp}</p>
          </div>
          <div>
            <p className="text-slate-400 font-semibold">Registered On</p>
            <p className="font-bold text-slate-800 mt-0.5">{new Date(account.createdAt).toLocaleDateString()}</p>
          </div>
        </div>
      </div>

      {/* Usage History */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center gap-2">
          <Activity className="w-4 h-4 text-slate-500" />
          <h3 className="text-sm font-bold text-slate-900">Recent Usage History</h3>
        </div>
        {account.usageHistory.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400">No usage recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="py-2 px-4 font-bold">Action</th>
                  <th className="py-2 px-3 font-bold">Credits</th>
                  <th className="py-2 px-3 font-bold">IP Address</th>
                  <th className="py-2 px-4 font-bold text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {account.usageHistory.slice(0, 20).map((u) => (
                  <tr key={u.id}>
                    <td className="py-2.5 px-4 font-semibold text-slate-800">{u.action}</td>
                    <td className="py-2.5 px-3 tabular-nums text-slate-600">{u.credits}</td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">{u.ip}</td>
                    <td className="py-2.5 px-4 text-right text-slate-500">
                      {new Date(u.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
