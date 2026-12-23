import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { invokeEdgeFunction } from "@/lib/api";
import {
  isSystemAdminUser,
  getAccountRole,
  clampLoginRole,
  getStoredLoginRole,
  LOGIN_ROLE_STORAGE_KEY,
  type AppRole,
} from "@/lib/admin";

export interface Subscription {
  tier: string;
}

export interface GuestInfo {
  isGuest: true;
  ipKey: string;
}

export interface AuthContextValue {
  session: Session | null;
  user: User | null;
  loading: boolean;
  subscription: Subscription | null;
  accountRole: AppRole;
  effectiveRole: AppRole;
  setLoginRole: (role: AppRole | null) => void;
  guest: GuestInfo | null;
  isRecovery: boolean;
  authUrlError: string | null;
  emailVerifiedWelcome: boolean;
  clearEmailVerifiedWelcome: () => void;
  isMagicLinkRedirect: boolean;
  clearMagicLinkRedirect: () => void;
  passwordResetSuccess: boolean;
  clearPasswordResetSuccess: () => void;
  notifyPasswordResetSuccess: () => void;
  clearAuthUrlError: () => void;
  clearRecovery: () => void;
  refreshSubscription: () => Promise<void>;
  signOut: () => Promise<void>;
  signInAsGuest: () => void;
  exitGuest: () => void;
}

const GUEST_KEY = "guest-session";
const RECOVERY_STORAGE_KEY = "supabase_auth_recovery_active";

function checkIsRecovery(): boolean {
  if (typeof window === "undefined") return false;
  const hash = window.location.hash || "";
  const search = window.location.search || "";
  const inStorage = sessionStorage.getItem(RECOVERY_STORAGE_KEY) === "true";

  return (
    inStorage ||
    hash.includes("type=recovery") ||
    hash.includes("type=reset") ||
    hash.includes("reset-password") ||
    search.includes("type=recovery") ||
    search.includes("reset=true")
  );
}

function checkIsEmailVerifiedRedirect(): boolean {
  if (typeof window === "undefined") return false;
  const hash = window.location.hash || "";
  const search = window.location.search || "";
  return (
    hash.includes("type=signup") ||
    search.includes("type=signup") ||
    hash.includes("type=email_change") ||
    search.includes("type=email_change")
  );
}

function checkIsMagicLinkRedirect(): boolean {
  if (typeof window === "undefined") return false;
  const hash = window.location.hash || "";
  const search = window.location.search || "";
  return (
    hash.includes("type=magiclink") ||
    search.includes("type=magiclink") ||
    search.includes("magic_link=true")
  );
}

function extractUrlAuthError(): string | null {
  if (typeof window === "undefined") return null;
  const hash = window.location.hash || "";
  const search = window.location.search || "";
  if (!hash.includes("error") && !search.includes("error")) return null;

  const parseParam = (source: string, key: string) => {
    const match = source.match(new RegExp(`[?&#]${key}=([^&#]*)`));
    return match ? decodeURIComponent(match[1].replace(/\+/g, " ")) : null;
  };

  const desc = parseParam(search, "error_description") || parseParam(hash, "error_description");
  const code = parseParam(search, "error_code") || parseParam(hash, "error_code");

  if (code === "otp_expired") {
    return "This password reset link has expired or has already been used. Please request a new password reset link.";
  }
  if (desc) {
    return desc;
  }
  const err = parseParam(search, "error") || parseParam(hash, "error");
  if (err) {
    return `Authentication error: ${err}`;
  }
  return null;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [selectedLoginRole, setSelectedLoginRole] = useState<AppRole | null>(() => getStoredLoginRole());
  const [guest, setGuest] = useState<GuestInfo | null>(null);
  const [authUrlError, setAuthUrlError] = useState<string | null>(() => extractUrlAuthError());
  const [emailVerifiedWelcome, setEmailVerifiedWelcome] = useState<boolean>(() => checkIsEmailVerifiedRedirect());
  const [isMagicLinkRedirect, setIsMagicLinkRedirect] = useState<boolean>(() => checkIsMagicLinkRedirect());
  const [passwordResetSuccess, setPasswordResetSuccess] = useState<boolean>(false);
  const [isRecovery, setIsRecovery] = useState<boolean>(() => {
    // If there is an auth error, don't trap the user in reset mode
    if (extractUrlAuthError()) return false;
    return checkIsRecovery();
  });

  const clearAuthUrlError = useCallback(() => {
    setAuthUrlError(null);
  }, []);

  const clearEmailVerifiedWelcome = useCallback(() => {
    setEmailVerifiedWelcome(false);
  }, []);

  const clearMagicLinkRedirect = useCallback(() => {
    setIsMagicLinkRedirect(false);
  }, []);

  const clearPasswordResetSuccess = useCallback(() => {
    setPasswordResetSuccess(false);
  }, []);

  const notifyPasswordResetSuccess = useCallback(() => {
    setPasswordResetSuccess(true);
  }, []);

  const clearRecovery = useCallback(() => {
    setIsRecovery(false);
    try {
      sessionStorage.removeItem(RECOVERY_STORAGE_KEY);
    } catch { /* ignore */ }
    if (typeof window !== "undefined") {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete("reset");
        url.searchParams.delete("type");
        url.searchParams.delete("recovery");
        url.hash = "";
        window.history.replaceState(null, "", url.pathname + (url.search ? url.search : ""));
      } catch {
        window.history.replaceState(null, "", window.location.pathname);
      }
    }
  }, []);

  const refreshSubscription = useCallback(async () => {
    if (!user) {
      setSubscription(null);
      return;
    }

    const isTargetAdmin = isSystemAdminUser(user);

    const { data } = await supabase
      .from("user_subscriptions")
      .select("tier")
      .eq("user_id", user.id)
      .maybeSingle();

    if (isTargetAdmin) {
      setSubscription({ tier: "admin" });
      if (data?.tier !== "admin") {
        try {
          await supabase.from("user_subscriptions").upsert({
            user_id: user.id,
            tier: "admin",
          });
        } catch { /* ignore */ }
      }
      return;
    }

    setSubscription({ tier: data?.tier || "free" });
  }, [user]);

  useEffect(() => {
    // Check for existing guest session
    try {
      const stored = localStorage.getItem(GUEST_KEY);
      if (stored) {
        setGuest(JSON.parse(stored));
      }
    } catch { /* ignore */ }

    // If an error or verified param was in the URL, clean the URL so reloads are clean
    if ((authUrlError || emailVerifiedWelcome) && typeof window !== "undefined") {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete("error");
        url.searchParams.delete("error_description");
        url.searchParams.delete("error_code");
        window.history.replaceState(null, "", url.pathname + (url.search ? url.search : ""));
      } catch {
        window.history.replaceState(null, "", window.location.pathname);
      }
    }

    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((event, newSession) => {
      setSession(newSession);
      setUser(newSession?.user ?? null);
      setLoading(false);

      if (event === "PASSWORD_RECOVERY") {
        setIsRecovery(true);
        try {
          sessionStorage.setItem(RECOVERY_STORAGE_KEY, "true");
        } catch { /* ignore */ }
      }

      if (event === "SIGNED_IN") {
        // Preserve active recovery state if this SIGNED_IN was triggered by a recovery link or recovery OTP
        const stillInRecovery = checkIsRecovery();
        if (!stillInRecovery) {
          setIsRecovery(false);
          try {
            sessionStorage.removeItem(RECOVERY_STORAGE_KEY);
          } catch { /* ignore */ }
        } else {
          setIsRecovery(true);
        }
        if (checkIsEmailVerifiedRedirect()) {
          setEmailVerifiedWelcome(true);
        }
        if (checkIsMagicLinkRedirect()) {
          setIsMagicLinkRedirect(true);
        }
      }

      if (event === "USER_UPDATED") {
        // Triggered after password update
        setIsRecovery(false);
        try {
          sessionStorage.removeItem(RECOVERY_STORAGE_KEY);
        } catch { /* ignore */ }
      }

      if (newSession?.user) {
        setGuest(null);
        try {
          localStorage.removeItem(GUEST_KEY);
        } catch { /* ignore */ }
      }
    });

    return () => listener.subscription.unsubscribe();
  }, [authUrlError, emailVerifiedWelcome]);

  useEffect(() => {
    if (user) {
      refreshSubscription();
    } else {
      setSubscription(null);
    }
  }, [user, refreshSubscription]);

  const setLoginRole = useCallback((role: AppRole | null) => {
    setSelectedLoginRole(role);
    try {
      if (role) {
        sessionStorage.setItem(LOGIN_ROLE_STORAGE_KEY, role);
      } else {
        sessionStorage.removeItem(LOGIN_ROLE_STORAGE_KEY);
      }
    } catch { /* ignore */ }
  }, []);

  const signOut = useCallback(async () => {
    try {
      await supabase.auth.signOut();
    } catch (err) {
      console.warn("SignOut error:", err);
    } finally {
      setSession(null);
      setUser(null);
      setSubscription(null);
      setSelectedLoginRole(null);
      setGuest(null);
      setIsRecovery(false);
      try {
        localStorage.removeItem(GUEST_KEY);
        sessionStorage.removeItem(RECOVERY_STORAGE_KEY);
        sessionStorage.removeItem(LOGIN_ROLE_STORAGE_KEY);
      } catch { /* ignore */ }
    }
  }, []);

  const signInAsGuest = useCallback(async () => {
    let ipKey = `guest-local-${Date.now()}`;
    try {
      const data = await invokeEdgeFunction<{ ip?: string }>("get-ip", {
        method: "GET",
      });
      if (data?.ip && data.ip !== "unknown") {
        ipKey = data.ip;
      }
    } catch { /* fallback to local key */ }
    const guestInfo: GuestInfo = { isGuest: true, ipKey };
    setGuest(guestInfo);
    try {
      localStorage.setItem(GUEST_KEY, JSON.stringify(guestInfo));
    } catch { /* ignore */ }
  }, []);

  const exitGuest = useCallback(() => {
    setGuest(null);
    try {
      localStorage.removeItem(GUEST_KEY);
    } catch { /* ignore */ }
  }, []);

  const accountRole = getAccountRole(user, subscription?.tier);
  const effectiveRole = clampLoginRole(accountRole, selectedLoginRole);

  return (
    <AuthContext.Provider
      value={{
        session,
        user,
        loading,
        subscription,
        accountRole,
        effectiveRole,
        setLoginRole,
        guest,
        isRecovery,
        authUrlError,
        emailVerifiedWelcome,
        clearEmailVerifiedWelcome,
        isMagicLinkRedirect,
        clearMagicLinkRedirect,
        passwordResetSuccess,
        clearPasswordResetSuccess,
        notifyPasswordResetSuccess,
        clearAuthUrlError,
        clearRecovery,
        refreshSubscription,
        signOut,
        signInAsGuest,
        exitGuest,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
