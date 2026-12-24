import { useCallback, useEffect, useState } from "react";
import {
  Users,
  UserPlus,
  KeyRound,
  Copy,
  Check,
  Trash2,
  Power,
  RefreshCw,
  AlertCircle,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { platformApi, type PlatformAccountView } from "@/lib/platformApi";
import { ConfirmDialog } from "@/components/ConfirmDialog";

interface AdminTeamViewProps {
  onGoToPricing: () => void;
}

export function AdminTeamView({ onGoToPricing }: AdminTeamViewProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [subscription, setSubscription] = useState<PlatformAccountView["subscription"] | null>(null);
  const [maxUsers, setMaxUsers] = useState(5);
  const [activeUsers, setActiveUsers] = useState(0);
  const [availableSlots, setAvailableSlots] = useState(5);
  const [members, setMembers] = useState<PlatformAccountView[]>([]);

  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [issuedKey, setIssuedKey] = useState<{ email: string; key: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [busyMemberId, setBusyMemberId] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<PlatformAccountView | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const loadTeam = useCallback(async () => {
    setLoading(true);
    setError(null);
    setExpired(false);
    try {
      const data = await platformApi.getAdminTeam();
      setSubscription(data.subscription);
      setMaxUsers(data.maxUsers);
      setActiveUsers(data.activeUsers);
      setAvailableSlots(data.availableSlots);
      setMembers(data.members);
    } catch (err) {
      const e = err as Error & { status?: number; payload?: { subscriptionExpired?: boolean } };
      setError(e.message || "Could not load team members.");
      if (e.payload?.subscriptionExpired) setExpired(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTeam();
  }, [loadTeam]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEmail.trim()) return;
    setCreating(true);
    setError(null);
    setActionMsg(null);
    try {
      const res = await platformApi.createTeamMember({
        email: newEmail.trim(),
        fullName: newName.trim() || undefined,
      });
      setIssuedKey({ email: res.member.email, key: res.loginKey });
      setCopiedKey(false);
      setNewEmail("");
      setNewName("");
      setActionMsg(res.message);
      await loadTeam();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create team member.");
    } finally {
      setCreating(false);
    }
  };

  const handleToggleStatus = async (member: PlatformAccountView) => {
    setBusyMemberId(member.id);
    setError(null);
    try {
      await platformApi.updateTeamMember(member.id, {
        status: member.status === "active" ? "inactive" : "active",
      });
      await loadTeam();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update member status.");
    } finally {
      setBusyMemberId(null);
    }
  };

  const handleRegenerateKey = async (member: PlatformAccountView) => {
    setBusyMemberId(member.id);
    setError(null);
    try {
      const res = await platformApi.updateTeamMember(member.id, { regenerateKey: true });
      if (res.loginKey) {
        setIssuedKey({ email: member.email, key: res.loginKey });
        setCopiedKey(false);
      }
      await loadTeam();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not regenerate key.");
    } finally {
      setBusyMemberId(null);
    }
  };

  const handleRemove = async () => {
    if (!removeTarget) return;
    setBusyMemberId(removeTarget.id);
    setError(null);
    try {
      await platformApi.removeTeamMember(removeTarget.id);
      setRemoveTarget(null);
      await loadTeam();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove member.");
    } finally {
      setBusyMemberId(null);
    }
  };

  const copyIssuedKey = async () => {
    if (!issuedKey) return;
    try {
      await navigator.clipboard.writeText(issuedKey.key);
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-400">
        <Loader2 className="w-6 h-6 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Active Team Users</p>
          <p className="text-2xl font-extrabold text-slate-900 mt-1 tabular-nums">
            {activeUsers} <span className="text-sm font-semibold text-slate-400">/ {maxUsers}</span>
          </p>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Available Slots</p>
          <p className={`text-2xl font-extrabold mt-1 tabular-nums ${availableSlots === 0 ? "text-rose-600" : "text-emerald-700"}`}>
            {availableSlots}
          </p>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Plan Status</p>
          <p className="text-lg font-extrabold text-slate-900 mt-1 capitalize">
            {subscription?.status || "free"}
          </p>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Renewal / Expiry</p>
          <p className="text-sm font-bold text-slate-800 mt-2">
            {subscription?.expiresAt
              ? new Date(subscription.expiresAt).toLocaleDateString()
              : "No expiry"}
          </p>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          {expired && (
            <button
              type="button"
              onClick={onGoToPricing}
              className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
            >
              Renew Admin Plan
            </button>
          )}
        </div>
      )}

      {issuedKey && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-emerald-900 text-xs font-bold">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              <span>One-time Login Key for {issuedKey.email}</span>
            </div>
            <button
              type="button"
              onClick={() => setIssuedKey(null)}
              className="text-[11px] font-semibold text-emerald-700 hover:underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <code className="px-3 py-2 rounded-lg bg-white border border-emerald-200 font-mono text-xs font-bold text-slate-900 select-all">
              {issuedKey.key}
            </code>
            <button
              type="button"
              onClick={copyIssuedKey}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer"
            >
              {copiedKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedKey ? "Copied" : "Copy Key"}</span>
            </button>
          </div>
          <p className="text-[11px] text-emerald-800">
            Save and share this key now. For security, the full key is stored hashed and will not be shown again.
          </p>
        </div>
      )}

      {actionMsg && !issuedKey && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-semibold text-blue-800">
          {actionMsg}
        </div>
      )}

      {/* Add Team Member */}
      {!expired && (
        <form
          onSubmit={handleCreate}
          className="bg-white rounded-xl border border-slate-200 p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-blue-700" />
              <h2 className="text-sm font-bold text-slate-900">Add Team Member</h2>
            </div>
            <span className="text-[11px] font-semibold text-slate-500">
              {availableSlots > 0
                ? `${availableSlots} slot${availableSlots === 1 ? "" : "s"} remaining`
                : "Limit reached (5 active users)"}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Full name (optional)"
              disabled={creating || availableSlots === 0}
              className="px-3.5 py-2.5 rounded-lg border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
            <input
              type="email"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="member@company.com"
              required
              disabled={creating || availableSlots === 0}
              className="px-3.5 py-2.5 rounded-lg border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
            <button
              type="submit"
              disabled={creating || availableSlots === 0 || !newEmail.trim()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}
              <span>Create & Generate Key</span>
            </button>
          </div>
        </form>
      )}

      {/* Team Members Table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-slate-600" />
            <h2 className="text-sm font-bold text-slate-900">Team Members ({members.length})</h2>
          </div>
          <button
            type="button"
            onClick={loadTeam}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Refresh</span>
          </button>
        </div>

        {members.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400">
            No team members yet. Create up to {maxUsers} active accounts above.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="py-2.5 px-4 font-bold">Member</th>
                  <th className="py-2.5 px-3 font-bold">User ID</th>
                  <th className="py-2.5 px-3 font-bold">Login Key</th>
                  <th className="py-2.5 px-3 font-bold">Usage Today</th>
                  <th className="py-2.5 px-3 font-bold">Status</th>
                  <th className="py-2.5 px-4 font-bold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {members.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4">
                      <p className="font-bold text-slate-900">{m.fullName}</p>
                      <p className="text-[11px] text-slate-500">{m.email}</p>
                    </td>
                    <td className="py-3 px-3 font-mono text-[11px] text-slate-600">{m.id}</td>
                    <td className="py-3 px-3 font-mono text-[11px] text-slate-600">{m.loginKeyPrefix}</td>
                    <td className="py-3 px-3 tabular-nums text-slate-700">
                      {m.credits.usedToday} / {m.credits.dailyLimit}
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                          m.status === "active"
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-slate-200 text-slate-600"
                        }`}
                      >
                        {m.status}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <div className="inline-flex items-center gap-1.5 float-right">
                        <button
                          type="button"
                          disabled={busyMemberId === m.id}
                          onClick={() => handleRegenerateKey(m)}
                          title="Regenerate Login Key"
                          className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={busyMemberId === m.id}
                          onClick={() => handleToggleStatus(m)}
                          title={m.status === "active" ? "Deactivate" : "Activate"}
                          className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                        >
                          <Power className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={busyMemberId === m.id}
                          onClick={() => setRemoveTarget(m)}
                          title="Remove Member"
                          className="p-1.5 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 disabled:opacity-50 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(removeTarget)}
        title="Remove Team Member"
        message={`Remove ${removeTarget?.email || "this member"} from your Admin team? Their login key will stop working immediately.`}
        confirmLabel="Remove"
        busy={Boolean(busyMemberId)}
        onConfirm={handleRemove}
        onCancel={() => {
          if (!busyMemberId) setRemoveTarget(null);
        }}
      />
    </div>
  );
}
