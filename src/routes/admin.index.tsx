import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Loader2,
  Search,
  Download,
  Check,
  Star,
  Share2,
  Eye,
  Mail,
  Pencil,
  Globe,
  Ban,
  RotateCcw,
} from "lucide-react";
import { REWARDS, getReward } from "@/lib/rewards";
import { formatDateTime } from "@/lib/format-date";
import { parseUA } from "@/lib/parse-ua";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { updateSignup, voidSignup, unvoidSignup } from "@/lib/admin.functions";
import { getCountryBreakdown } from "@/lib/dashboard.functions";
import { notifyRedeem } from "@/lib/redeem.functions";
import { downloadCsv, csvDate } from "@/lib/csv";
import { Checkbox } from "@/components/ui/checkbox";
import { useStaffPush } from "@/hooks/use-staff-push";
import { sendTestStaffPush } from "@/lib/push.functions";
import { Bell, BellOff } from "lucide-react";
import { useWebMCP } from "use-webmcp-tool";
import { runWebMCPTool } from "@/lib/webmcp-telemetry";

const STATUS_FILTERS = ["all", "active", "redeemed", "voided"] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

const NO_ARGS_SCHEMA = { type: "object", properties: {}, additionalProperties: false } as const;
const READ_ONLY = { readOnlyHint: true } as const;
const READ_UNTRUSTED = { readOnlyHint: true, untrustedContentHint: true } as const;
const LIST_SIGNUPS_SCHEMA = {
  type: "object",
  properties: {
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 50,
      description: "How many rows to return from the top of the table (1-50). Defaults to 20.",
    },
  },
  additionalProperties: false,
} as const;
const FILTER_SIGNUPS_SCHEMA = {
  type: "object",
  properties: {
    search: {
      type: "string",
      description: "Text to search by name, mobile, email or code. An empty string clears the search.",
    },
    status: {
      type: "string",
      enum: ["all", "active", "redeemed", "voided"],
      description: "Which signups to show by status.",
    },
    hide_voided: { type: "boolean", description: "Whether voided signups are hidden from the table." },
  },
  additionalProperties: false,
} as const;

export const Route = createFileRoute("/admin/")({
  component: Dashboard,
});

interface Signup {
  id: string;
  name: string;
  mobile: string;
  email: string | null;
  reward_choice: string;
  redemption_code: string;
  redeemed_at: string | null;
  created_at: string;
  voided_at?: string | null;
  void_reason?: string | null;
}

interface Visit {
  visitor_hash: string;
  path: string;
  referrer: string | null;
  created_at: string;
  user_agent?: string | null;
}

interface ShareEvent {
  channel: string;
  path: string;
  created_at: string;
}

interface FeedbackRow {
  id: string;
  signup_id: string | null;
  rating: number;
  comment: string | null;
  created_at: string;
}

interface MailingSub {
  id: string;
  signup_id: string;
  email: string;
  source: string;
  created_at: string;
}

function Dashboard() {
  const [rows, setRows] = useState<Signup[] | null>(null);
  const [q, setQ] = useState("");
  const [busyCode, setBusyCode] = useState<string | null>(null);
  const [visits, setVisits] = useState<Visit[]>([]);
  const [shares, setShares] = useState<ShareEvent[]>([]);
  const [feedback, setFeedback] = useState<FeedbackRow[]>([]);
  const [mailing, setMailing] = useState<MailingSub[]>([]);
  const [editing, setEditing] = useState<Signup | null>(null);
  const [range, setRange] = useState<"today" | "7d" | "30d" | "all">("all");
  const [countries, setCountries] = useState<{ country: string; visitors: number }[]>([]);
  const [hideVoided, setHideVoided] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    const v = window.localStorage.getItem("admin:hideVoided");
    return v === null ? true : v === "1";
  });
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const updateSignupFn = useServerFn(updateSignup);
  const voidSignupFn = useServerFn(voidSignup);
  const unvoidSignupFn = useServerFn(unvoidSignup);
  const countryFn = useServerFn(getCountryBreakdown);
  const notifyRedeemFn = useServerFn(notifyRedeem);
  const push = useStaffPush();
  const sendTestFn = useServerFn(sendTestStaffPush);
  const [testBusy, setTestBusy] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined")
      window.localStorage.setItem("admin:hideVoided", hideVoided ? "1" : "0");
  }, [hideVoided]);

  const rangeBounds = useMemo(() => {
    const now = new Date();
    if (range === "all") return { from: null as string | null, to: null as string | null };
    const from = new Date(now);
    if (range === "today") from.setHours(0, 0, 0, 0);
    else if (range === "7d") from.setDate(now.getDate() - 7);
    else if (range === "30d") from.setDate(now.getDate() - 30);
    return { from: from.toISOString(), to: now.toISOString() };
  }, [range]);

  const load = async () => {
    const [signupsRes, visitsRes, sharesRes, feedbackRes, mailingRes] = await Promise.all([
      supabase
        .from("signups")
        .select("id,name,mobile,email,reward_choice,redemption_code,redeemed_at,created_at,voided_at,void_reason")
        .order("created_at", { ascending: false })
        .limit(1000),
      supabase
        .from("page_visits")
        .select("visitor_hash,path,referrer,created_at,user_agent")
        .order("created_at", { ascending: false })
        .limit(1000),
      supabase
        .from("share_events")
        .select("channel,path,created_at")
        .order("created_at", { ascending: false })
        .limit(1000),
      supabase
        .from("testimonials")
        .select("id,signup_id,rating,quote,created_at")
        .not("rating", "is", null)
        .order("created_at", { ascending: false })
        .limit(1000),
      supabase
        .from("mailing_subscriptions")
        .select("id,signup_id,email,source,created_at")
        .order("created_at", { ascending: false })
        .limit(1000),
    ]);

    if (signupsRes.error) {
      toast.error(signupsRes.error.message);
      setRows([]);
      return;
    }
    setRows(signupsRes.data ?? []);
    setVisits(visitsRes.data ?? []);
    setShares(sharesRes.data ?? []);
    setFeedback(
      (feedbackRes.data ?? []).map((r) => ({
        id: r.id,
        signup_id: r.signup_id,
        rating: r.rating as number,
        comment: r.quote,
        created_at: r.created_at,
      })),
    );
    setMailing(mailingRes.data ?? []);
  };

  useEffect(() => {
    load();
    const id = setInterval(load, 30000);
    return () => clearInterval(id);
  }, []);

  // Load country breakdown when range changes
  useEffect(() => {
    countryFn({ data: { from: rangeBounds.from, to: rangeBounds.to } })
      .then((r) => setCountries(r.breakdown))
      .catch(() => setCountries([]));
  }, [countryFn, rangeBounds.from, rangeBounds.to]);

  const filtered = useMemo(() => {
    if (!rows) return [];
    const s = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (hideVoided && r.voided_at) return false;
      if (statusFilter === "active" && (r.redeemed_at || r.voided_at)) return false;
      if (statusFilter === "redeemed" && !r.redeemed_at) return false;
      if (statusFilter === "voided" && !r.voided_at) return false;
      if (!s) return true;
      return (
        r.name.toLowerCase().includes(s) ||
        r.mobile.toLowerCase().includes(s) ||
        (r.email ?? "").toLowerCase().includes(s) ||
        r.redemption_code.toLowerCase().includes(s)
      );
    });
  }, [rows, q, hideVoided, statusFilter]);

  const stats = useMemo(() => {
    const all = (rows ?? []).filter((r) => !r.voided_at);
    const list = rangeBounds.from
      ? all.filter((r) => r.created_at >= rangeBounds.from!)
      : all;
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const today = all.filter((r) => new Date(r.created_at) >= todayStart).length;
    const redeemed = list.filter((r) => !!r.redeemed_at).length;
    const byReward: Record<string, number> = {};
    for (const r of list) byReward[r.reward_choice] = (byReward[r.reward_choice] ?? 0) + 1;
    return { total: list.length, today, redeemed, byReward };
  }, [rows, rangeBounds.from]);

  const landingStats = useMemo(() => {
    const totalVisits = visits.length;
    const uniqueVisitors = new Set(visits.map((v) => v.visitor_hash)).size;
    const conv = uniqueVisitors > 0 ? Math.round(((rows?.length ?? 0) / uniqueVisitors) * 100) : 0;
    const byPath: Record<string, number> = {};
    for (const v of visits) byPath[v.path] = (byPath[v.path] ?? 0) + 1;
    const byOS: Record<string, number> = {};
    const byDevice: Record<string, number> = {};
    for (const v of visits) {
      const { os, device } = parseUA(v.user_agent ?? null);
      byOS[os] = (byOS[os] ?? 0) + 1;
      byDevice[device] = (byDevice[device] ?? 0) + 1;
    }
    return { totalVisits, uniqueVisitors, conv, byPath, byOS, byDevice };
  }, [visits, rows]);

  const shareStats = useMemo(() => {
    const total = shares.length;
    const byChannel: Record<string, number> = {};
    for (const s of shares) byChannel[s.channel] = (byChannel[s.channel] ?? 0) + 1;
    return { total, byChannel };
  }, [shares]);

  const feedbackStats = useMemo(() => {
    const total = feedback.length;
    const avg = total ? feedback.reduce((sum, f) => sum + f.rating, 0) / total : 0;
    const dist: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const f of feedback) dist[f.rating] = (dist[f.rating] ?? 0) + 1;
    const responseRate = stats.redeemed > 0 ? Math.round((total / stats.redeemed) * 100) : 0;
    const recentComments = feedback.filter((f) => f.comment && f.comment.trim().length > 0).slice(0, 8);
    return { total, avg, dist, responseRate, recentComments };
  }, [feedback, stats.redeemed]);

  const signupNameById = useMemo(() => {
    const m: Record<string, string> = {};
    for (const r of rows ?? []) m[r.id] = r.name;
    return m;
  }, [rows]);

  const exportCsv = () => {
    const list = filtered;
    const suffix = statusFilter === "all" ? "" : `-${statusFilter}`;
    downloadCsv(
      `sanssucre-signups${suffix}-${csvDate()}.csv`,
      ["created_at", "name", "mobile", "email", "reward", "code", "redeemed_at", "voided_at", "void_reason"],
      list.map((r) => {
        const reward = getReward(r.reward_choice)?.title ?? r.reward_choice;
        return [r.created_at, r.name, r.mobile, r.email ?? "", reward, r.redemption_code, r.redeemed_at ?? "", r.voided_at ?? "", r.void_reason ?? ""];
      }),
    );
  };

  const exportTestimonials = async () => {
    const { data } = await supabase
      .from("testimonials")
      .select("name,rating,quote,source,published,comment_only,created_at")
      .order("created_at", { ascending: false })
      .limit(5000);
    downloadCsv(
      `sanssucre-testimonials-${csvDate()}.csv`,
      ["created_at", "name", "rating", "quote", "source", "published", "comment_only"],
      (data ?? []).map((r) => [r.created_at, r.name, r.rating ?? "", r.quote ?? "", r.source ?? "", r.published ? "yes" : "no", r.comment_only ? "yes" : "no"]),
    );
  };

  const toggleSelected = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const clearSelection = () => setSelected(new Set());

  const bulkVoid = async () => {
    const reason = window.prompt(`Void ${selected.size} signups — reason?`);
    if (!reason || !reason.trim()) return;
    setBulkBusy(true);
    let ok = 0;
    let fail = 0;
    for (const id of selected) {
      try {
        await voidSignupFn({ data: { id, reason: reason.trim() } });
        ok++;
      } catch {
        fail++;
      }
    }
    setBulkBusy(false);
    clearSelection();
    toast.success(`Voided ${ok}${fail ? ` · ${fail} failed` : ""}.`);
    load();
  };

  const bulkRestore = async () => {
    setBulkBusy(true);
    let ok = 0;
    let fail = 0;
    for (const id of selected) {
      try {
        await unvoidSignupFn({ data: { id } });
        ok++;
      } catch {
        fail++;
      }
    }
    setBulkBusy(false);
    clearSelection();
    toast.success(`Restored ${ok}${fail ? ` · ${fail} failed` : ""}.`);
    load();
  };

  const markRedeemed = async (code: string) => {
    setBusyCode(code);
    const { error } = await supabase.rpc("redeem_signup", { p_code: code });
    setBusyCode(null);
    if (error) {
      const msg = error.message.includes("ALREADY_REDEEMED") ? "Already redeemed." : error.message;
      toast.error(msg);
      return;
    }
    toast.success("Marked as redeemed.");
    notifyRedeemFn({ data: { code } }).catch(() => undefined);
    load();
  };

  /** Applies table filters; validates everything first so nothing is half-applied. */
  const applyFilters = (input: { search?: unknown; status?: unknown; hide_voided?: unknown }) => {
    if (input.search !== undefined && typeof input.search !== "string")
      throw new Error("search must be text.");
    if (input.status !== undefined && !STATUS_FILTERS.includes(input.status as StatusFilter))
      throw new Error("Unknown status; expected all, active, redeemed, or voided.");
    if (input.hide_voided !== undefined && typeof input.hide_voided !== "boolean")
      throw new Error("hide_voided must be true or false.");
    if (input.search === undefined && input.status === undefined && input.hide_voided === undefined)
      throw new Error("Provide at least one of search, status, or hide_voided.");
    if (input.search !== undefined) setQ(input.search);
    if (input.status !== undefined) setStatusFilter(input.status as StatusFilter);
    if (input.hide_voided !== undefined) setHideVoided(input.hide_voided);
  };

  useWebMCP({
    name: "get_dashboard_summary",
    description:
      "Read the signup, redemption, traffic, share and feedback totals shown on the Sans Sucre admin dashboard for the selected date range.",
    inputSchema: NO_ARGS_SCHEMA,
    annotations: READ_ONLY,
    execute: () =>
      runWebMCPTool("get_dashboard_summary", () => {
        if (rows === null) return "The dashboard is still loading; try again shortly.";
        const rate = stats.total ? `${Math.round((stats.redeemed / stats.total) * 100)}%` : "n/a";
        const rewards = REWARDS.map((r) => `${r.title}: ${stats.byReward[r.id] ?? 0}`).join(", ");
        return [
          `Range: ${range}`,
          `Total signups: ${stats.total} (today: ${stats.today})`,
          `Redeemed: ${stats.redeemed} (rate ${rate})`,
          `By reward: ${rewards}`,
          `Page views: ${landingStats.totalVisits}, unique visitors: ${landingStats.uniqueVisitors}, visitor-to-signup: ${landingStats.conv}%`,
          `Share actions: ${shareStats.total}`,
          `Feedback: ${feedbackStats.total} responses, average ${feedbackStats.total ? feedbackStats.avg.toFixed(1) : "n/a"}`,
          `Mailing list subscribers: ${mailing.length}`,
        ].join("\n");
      }),
  });

  useWebMCP({
    name: "list_visible_signups",
    description:
      "List the signups currently shown in the admin table, respecting the active search and status filters. Returns code, name, reward and status.",
    inputSchema: LIST_SIGNUPS_SCHEMA,
    annotations: READ_UNTRUSTED,
    execute: (args: { limit?: unknown }) =>
      runWebMCPTool("list_visible_signups", () => {
        const limit = args?.limit;
        if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50))
          throw new Error("limit must be a whole number from 1 to 50.");
        if (rows === null) return "The signups are still loading; try again shortly.";
        if (filtered.length === 0) return "No signups shown.";
        const take = limit ?? 20;
        const lines = filtered.slice(0, take).map((r) => {
          const status = r.redeemed_at ? "Redeemed" : r.voided_at ? "Voided" : "Reserved";
          return `${r.redemption_code}: ${r.name} · ${getReward(r.reward_choice)?.title ?? r.reward_choice} · ${status}`;
        });
        return `Showing ${lines.length} of ${filtered.length} signups:\n${lines.join("\n")}`;
      }),
  });

  useWebMCP({
    name: "filter_signups",
    description:
      "Change which signups the admin table shows: set the search text, the status filter, or whether voided signups are hidden.",
    inputSchema: FILTER_SIGNUPS_SCHEMA,
    execute: (args: { search?: unknown; status?: unknown; hide_voided?: unknown }) =>
      runWebMCPTool("filter_signups", () => {
        applyFilters(args ?? {});
        return "Filters updated. Call list_visible_signups to read the table.";
      }),
  });

  if (rows === null) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <main className="mx-auto max-w-6xl px-5 py-8">
      {/* Date range filter */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className="text-xs uppercase tracking-wider text-muted-foreground">Range</span>
        {(["today", "7d", "30d", "all"] as const).map((r) => (
          <Button
            key={r}
            size="sm"
            variant={range === r ? "default" : "outline"}
            onClick={() => setRange(r)}
          >
            {r === "today" ? "Today" : r === "7d" ? "Last 7d" : r === "30d" ? "Last 30d" : "All time"}
          </Button>
        ))}
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard label="Total signups" value={stats.total} />
        <StatCard label="Today" value={stats.today} />
        <StatCard label="Redeemed" value={stats.redeemed} />
        <StatCard
          label="Redemption rate"
          value={stats.total ? `${Math.round((stats.redeemed / stats.total) * 100)}%` : "—"}
        />
      </div>

      {/* Notifications */}
      <div className="mt-6 rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-sm uppercase tracking-[0.2em] text-muted-foreground">
              <Bell className="h-4 w-4" /> Staff notifications
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {push.status === "subscribed"
                ? "This device will receive push alerts for new signups and redemptions."
                : push.status === "denied"
                  ? "Notifications are blocked in your browser. Enable them in site settings, then reload."
                  : push.status === "unsupported"
                    ? "Push notifications aren't supported on this browser. On iPhone, install the site to your Home Screen first."
                    : "Get a push alert on this device whenever a new signup or redemption happens."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {push.status === "subscribed" ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={testBusy}
                  onClick={async () => {
                    setTestBusy(true);
                    try {
                      const r = await sendTestFn();
                      toast.success(`Test sent · ${r.sent} delivered${r.pruned ? `, ${r.pruned} pruned` : ""}`);
                    } catch (e) {
                      toast.error(e instanceof Error ? e.message : "Could not send test");
                    } finally {
                      setTestBusy(false);
                    }
                  }}
                >
                  {testBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : "Send test"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={push.busy}
                  onClick={async () => {
                    await push.disable();
                    toast.success("Notifications disabled on this device.");
                  }}
                >
                  <BellOff className="mr-1 h-3.5 w-3.5" /> Disable
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                disabled={push.busy || push.status === "denied" || push.status === "unsupported"}
                onClick={async () => {
                  const r = await push.enable();
                  if (r.ok) toast.success("Notifications enabled on this device.");
                  else if (r.error === "permission") toast.error("Notification permission denied.");
                  else if (r.error === "unsupported") toast.error("Not supported on this browser.");
                  else toast.error("Could not enable notifications.");
                }}
              >
                {push.busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <><Bell className="mr-1 h-3.5 w-3.5" /> Enable notifications</>}
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Reward breakdown */}
      <div className="mt-6 rounded-xl border bg-card p-5">
        <h2 className="font-display text-sm uppercase tracking-[0.2em] text-muted-foreground">
          By reward
        </h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          {REWARDS.map((r) => (
            <div key={r.id} className="flex items-center justify-between rounded-lg bg-secondary/40 px-4 py-3">
              <span className="text-sm">
                <span className="mr-1.5">{r.emoji}</span>
                {r.title}
              </span>
              <span className="font-semibold tabular-nums">{stats.byReward[r.id] ?? 0}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Landing analytics */}
      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <div className="rounded-xl border bg-card p-5">
          <h2 className="flex items-center gap-2 font-display text-sm uppercase tracking-[0.2em] text-muted-foreground">
            <Eye className="h-4 w-4" /> Traffic
          </h2>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <MiniStat label="Page views" value={landingStats.totalVisits} />
            <MiniStat label="Unique visitors" value={landingStats.uniqueVisitors} />
          </div>
          <div className="mt-3 rounded-lg bg-secondary/40 px-4 py-3">
            <div className="text-xs text-muted-foreground">Visitor → signup</div>
            <div className="mt-0.5 font-display text-xl font-bold tabular-nums">
              {landingStats.conv}%
            </div>
          </div>
          {Object.keys(landingStats.byPath).length > 0 && (
            <div className="mt-3 space-y-1 text-xs">
              <div className="text-muted-foreground">Top paths</div>
              {Object.entries(landingStats.byPath)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 4)
                .map(([p, n]) => (
                  <div key={p} className="flex justify-between">
                    <span className="truncate font-mono">{p}</span>
                    <span className="tabular-nums">{n}</span>
                  </div>
                ))}
            </div>
          )}
          <BreakdownBars title="By OS" data={landingStats.byOS} total={landingStats.totalVisits} />
          <BreakdownBars title="By device" data={landingStats.byDevice} total={landingStats.totalVisits} />
          <CountryBreakdown countries={countries} />
        </div>

        <div className="rounded-xl border bg-card p-5">
          <h2 className="flex items-center gap-2 font-display text-sm uppercase tracking-[0.2em] text-muted-foreground">
            <Share2 className="h-4 w-4" /> Shares
          </h2>
          <div className="mt-3 rounded-lg bg-secondary/40 px-4 py-3">
            <div className="text-xs text-muted-foreground">Total share actions</div>
            <div className="mt-0.5 font-display text-xl font-bold tabular-nums">
              {shareStats.total}
            </div>
          </div>
          <div className="mt-3 space-y-1.5 text-sm">
            {(["native", "whatsapp", "facebook", "copy", "dialog_open"] as const).map((c) => (
              <div key={c} className="flex items-center justify-between">
                <span className="capitalize text-muted-foreground">
                  {c === "dialog_open" ? "Opened share dialog" : c}
                </span>
                <span className="tabular-nums font-medium">{shareStats.byChannel[c] ?? 0}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border bg-card p-5">
          <h2 className="flex items-center gap-2 font-display text-sm uppercase tracking-[0.2em] text-muted-foreground">
            <Star className="h-4 w-4" /> Feedback
          </h2>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <MiniStat
              label="Avg rating"
              value={feedbackStats.total ? feedbackStats.avg.toFixed(1) : "—"}
            />
            <MiniStat label="Responses" value={feedbackStats.total} />
          </div>
          <div className="mt-3 rounded-lg bg-secondary/40 px-4 py-3">
            <div className="text-xs text-muted-foreground">Response rate (of redeemed)</div>
            <div className="mt-0.5 font-display text-xl font-bold tabular-nums">
              {feedbackStats.responseRate}%
            </div>
          </div>
          <div className="mt-3 space-y-1">
            {[5, 4, 3, 2, 1].map((n) => {
              const count = feedbackStats.dist[n] ?? 0;
              const pct = feedbackStats.total ? (count / feedbackStats.total) * 100 : 0;
              return (
                <div key={n} className="flex items-center gap-2 text-xs">
                  <span className="w-3 tabular-nums text-muted-foreground">{n}★</span>
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-secondary">
                    <div className="h-full bg-amber-400" style={{ width: `${pct}%` }} />
                  </div>
                  <span className="w-6 text-right tabular-nums">{count}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Mailing list */}
      <div className="mt-6 rounded-xl border bg-card p-5">
        <h2 className="flex items-center gap-2 font-display text-sm uppercase tracking-[0.2em] text-muted-foreground">
          <Mail className="h-4 w-4" /> Mailing list
        </h2>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <MiniStat label="Total subscribers" value={mailing.length} />
          <MiniStat
            label="From thank-you page"
            value={mailing.filter((m) => m.source === "thank_you_page").length}
          />
          <MiniStat
            label="With email at signup"
            value={(rows ?? []).filter((r) => !!r.email).length}
          />
          <MiniStat
            label="Reachable by email"
            value={
              new Set([
                ...((rows ?? []).filter((r) => !!r.email).map((r) => r.id)),
                ...mailing.map((m) => m.signup_id),
              ]).size
            }
          />
        </div>
      </div>

      {/* Recent comments */}
      {feedbackStats.recentComments.length > 0 && (
        <div className="mt-6 rounded-xl border bg-card p-5">
          <h2 className="font-display text-sm uppercase tracking-[0.2em] text-muted-foreground">
            Recent comments
          </h2>
          <ul className="mt-3 divide-y">
            {feedbackStats.recentComments.map((f) => (
              <li key={f.id} className="py-3 text-sm">
                <div className="flex items-center gap-2">
                  <span className="text-amber-500">{"★".repeat(f.rating)}<span className="text-muted-foreground/30">{"★".repeat(5 - f.rating)}</span></span>
                  <span className="text-xs text-muted-foreground">
                    {(f.signup_id && signupNameById[f.signup_id]) || "Guest"} ·{" "}
                    {formatDateTime(f.created_at, { dateStyle: "medium", timeStyle: "short" })}
                  </span>
                </div>
                <p className="mt-1 text-foreground/90">{f.comment}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Search + export */}
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative max-w-sm flex-1">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search name, mobile, email, code"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="pl-9"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={hideVoided ? "default" : "outline"}
            onClick={() => setHideVoided((v) => !v)}
          >
            {hideVoided ? "Voided hidden" : "Voided visible"}
          </Button>
          {(["all", "active", "redeemed", "voided"] as const).map((s) => (
            <Button
              key={s}
              size="sm"
              variant={statusFilter === s ? "default" : "outline"}
              onClick={() => setStatusFilter(s)}
            >
              {s === "all" ? "All" : s[0].toUpperCase() + s.slice(1)}
            </Button>
          ))}
          <Button variant="outline" size="sm" onClick={exportCsv}>
            <Download className="h-4 w-4" /> Signups
          </Button>
          <Button variant="outline" size="sm" onClick={exportTestimonials}>
            <Download className="h-4 w-4" /> Testimonials
          </Button>
        </div>
      </div>

      {selected.size > 0 && (
        <div className="sticky top-2 z-10 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-4 py-3 shadow-sm">
          <span className="text-sm font-medium">{selected.size} selected</span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={clearSelection} disabled={bulkBusy}>
              Clear
            </Button>
            <Button size="sm" variant="outline" disabled={bulkBusy} onClick={bulkRestore}>
              <RotateCcw className="h-3.5 w-3.5" /> Restore
            </Button>
            <Button size="sm" variant="destructive" disabled={bulkBusy} onClick={bulkVoid}>
              {bulkBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <><Ban className="h-3.5 w-3.5" /> Void selected</>}
            </Button>
          </div>
        </div>
      )}

      {/* Table */}
      <div className="mt-4 overflow-x-auto rounded-xl border bg-card">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-secondary/40 text-left text-xs uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="px-3 py-3 w-8">
                <Checkbox
                  checked={filtered.length > 0 && filtered.every((r) => selected.has(r.id))}
                  onCheckedChange={(v) => {
                    if (v) setSelected(new Set(filtered.map((r) => r.id)));
                    else clearSelection();
                  }}
                  aria-label="Select all"
                />
              </th>
              <th className="px-4 py-3">When</th>
              <th className="px-4 py-3">Name</th>
              <th className="px-4 py-3">Mobile</th>
              <th className="px-4 py-3">Reward</th>
              <th className="px-4 py-3">Code</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r) => {
              const reward = getReward(r.reward_choice);
              return (
                <tr key={r.id} className="border-t">
                  <td className="px-3 py-3">
                    <Checkbox
                      checked={selected.has(r.id)}
                      onCheckedChange={() => toggleSelected(r.id)}
                      aria-label={`Select ${r.name}`}
                    />
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {formatDateTime(r.created_at, { dateStyle: "medium", timeStyle: "short" })}
                  </td>
                  <td className="px-4 py-3 font-medium">
                    {r.name}
                    {r.email && <div className="text-xs text-muted-foreground">{r.email}</div>}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">{r.mobile}</td>
                  <td className="px-4 py-3">{reward ? `${reward.emoji} ${reward.title}` : r.reward_choice}</td>
                  <td className="px-4 py-3">
                    <Link
                      to="/receipt/$code"
                      params={{ code: r.redemption_code }}
                      className="font-mono text-xs underline underline-offset-2"
                    >
                      {r.redemption_code}
                    </Link>
                  </td>
                  <td className="px-4 py-3">
                    {r.redeemed_at ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-xs">
                        <Check className="h-3 w-3" /> Redeemed
                      </span>
                    ) : r.voided_at ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-xs text-destructive" title={r.void_reason ?? ""}>
                        <Ban className="h-3 w-3" /> Voided
                      </span>
                    ) : (
                      <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">Reserved</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setEditing(r)}
                        title="Edit signup"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      {r.voided_at ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          title="Restore"
                          onClick={async () => {
                            try {
                              await unvoidSignupFn({ data: { id: r.id } });
                              toast.success("Restored.");
                              load();
                            } catch (e) {
                              toast.error(e instanceof Error ? e.message : "Could not restore");
                            }
                          }}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </Button>
                      ) : r.redeemed_at ? (
                      <Link
                        to="/redeemed/$code"
                        params={{ code: r.redemption_code }}
                        target="_blank"
                        className="text-xs underline underline-offset-2"
                      >
                        Thank-you →
                      </Link>
                    ) : (
                      <>
                      <Button size="sm" variant="outline" disabled={busyCode === r.redemption_code} onClick={() => markRedeemed(r.redemption_code)}>
                        {busyCode === r.redemption_code ? <Loader2 className="h-3 w-3 animate-spin" /> : "Redeem"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        title="Void signup"
                        onClick={async () => {
                          const reason = window.prompt("Reason for voiding this signup?");
                          if (!reason || !reason.trim()) return;
                          try {
                            await voidSignupFn({ data: { id: r.id, reason: reason.trim() } });
                            toast.success("Signup voided.");
                            load();
                          } catch (e) {
                            toast.error(e instanceof Error ? e.message : "Could not void");
                          }
                        }}
                      >
                        <Ban className="h-3.5 w-3.5" />
                      </Button>
                      </>
                    )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-sm text-muted-foreground">
                  No signups yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <EditSignupDialog
        signup={editing}
        onClose={() => setEditing(null)}
        onSave={async (patch) => {
          if (!editing) return;
          try {
            await updateSignupFn({ data: { id: editing.id, ...patch } });
            toast.success("Signup updated.");
            setEditing(null);
            load();
          } catch (e) {
            const msg = e instanceof Error ? e.message : "Could not update";
            if (msg.includes("MOBILE_TAKEN")) toast.error("Mobile already in use by another signup.");
            else if (msg.includes("NOT_ADMIN")) toast.error("Admin role required.");
            else toast.error(msg);
          }
        }}
      />
    </main>
  );
}

function StatCard({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="text-xs uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-1 font-display text-2xl font-bold tabular-nums">{value}</div>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-lg bg-secondary/40 px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-display text-lg font-bold tabular-nums">{value}</div>
    </div>
  );
}

function BreakdownBars({
  title,
  data,
  total,
}: {
  title: string;
  data: Record<string, number>;
  total: number;
}) {
  const entries = Object.entries(data).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0 || total === 0) return null;
  return (
    <div className="mt-3 space-y-1">
      <div className="text-xs text-muted-foreground">{title}</div>
      {entries.map(([label, n]) => {
        const pct = (n / total) * 100;
        return (
          <div key={label} className="flex items-center gap-2 text-xs">
            <span className="w-16 truncate text-muted-foreground">{label}</span>
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-secondary">
              <div className="h-full bg-primary/70" style={{ width: `${pct}%` }} />
            </div>
            <span className="w-8 text-right tabular-nums">{n}</span>
          </div>
        );
      })}
    </div>
  );
}

function CountryBreakdown({ countries }: { countries: { country: string; visitors: number }[] }) {
  if (countries.length === 0) {
    return (
      <div className="mt-3 rounded-lg border border-dashed border-border px-3 py-2 text-[11px] text-muted-foreground">
        <Globe className="mr-1 inline h-3 w-3" /> No country data yet
      </div>
    );
  }
  const total = countries.reduce((s, c) => s + c.visitors, 0);
  const top = countries.slice(0, 8);
  const otherCount = countries.slice(8).reduce((s, c) => s + c.visitors, 0);
  const display = otherCount > 0 ? [...top, { country: "Other", visitors: otherCount }] : top;
  return (
    <div className="mt-3 space-y-1">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Globe className="h-3 w-3" /> By country (unique visitors)
      </div>
      {display.map((c) => {
        const pct = total ? (c.visitors / total) * 100 : 0;
        return (
          <div key={c.country} className="flex items-center gap-2 text-xs">
            <span className="w-16 truncate text-muted-foreground">{c.country}</span>
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-secondary">
              <div className="h-full bg-primary/70" style={{ width: `${pct}%` }} />
            </div>
            <span className="w-8 text-right tabular-nums">{c.visitors}</span>
          </div>
        );
      })}
    </div>
  );
}

function EditSignupDialog({
  signup,
  onClose,
  onSave,
}: {
  signup: Signup | null;
  onClose: () => void;
  onSave: (patch: { name?: string; mobile?: string; email?: string; reward_choice?: string }) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [email, setEmail] = useState("");
  const [reward, setReward] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (signup) {
      setName(signup.name);
      setMobile(signup.mobile);
      setEmail(signup.email ?? "");
      setReward(signup.reward_choice);
    }
  }, [signup]);

  const open = !!signup;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit signup</DialogTitle>
          <DialogDescription>
            Changes are recorded in the audit log. Code: <span className="font-mono">{signup?.redemption_code}</span>
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <div className="grid gap-1.5">
            <Label htmlFor="edit-name">Name</Label>
            <Input id="edit-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="edit-mobile">Mobile</Label>
            <Input id="edit-mobile" value={mobile} onChange={(e) => setMobile(e.target.value)} maxLength={20} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="edit-email">Email (optional)</Label>
            <Input id="edit-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} />
          </div>
          <div className="grid gap-1.5">
            <Label>Reward</Label>
            <Select value={reward} onValueChange={setReward}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {REWARDS.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.emoji} {r.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button
            disabled={saving || !signup}
            onClick={async () => {
              if (!signup) return;
              const patch: { name?: string; mobile?: string; email?: string; reward_choice?: string } = {};
              if (name !== signup.name) patch.name = name;
              if (mobile !== signup.mobile) patch.mobile = mobile;
              if ((email || "") !== (signup.email ?? "")) patch.email = email;
              if (reward !== signup.reward_choice) patch.reward_choice = reward;
              if (Object.keys(patch).length === 0) {
                onClose();
                return;
              }
              setSaving(true);
              await onSave(patch);
              setSaving(false);
            }}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
