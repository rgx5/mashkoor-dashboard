import { isValidGstin, ROLE_LABELS, setupAdminSchema, STAFF_ROLES, type CompanyProfile, type Role, type SetupStatus } from "@mashkoor/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Check, UserPlus } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { toast } from "sonner";
import { api, request } from "@/core/api/client";
import { errorMessage } from "@/core/api/errors";
import { signInWithPassword } from "@/core/auth/actions";
import { Button } from "@/core/ui/Button";
import { BrandName } from "@/core/ui/BrandName";
import { cn } from "@/core/ui/cn";
import { FormError, inputClass, TextareaField, TextField } from "@/core/ui/form";
import { Spinner } from "@/core/ui/Spinner";
import { SETUP_STATUS_KEY, useSetupStatus } from "./setup-status";

const admin = api("admin");
const DEFAULT_COMPANY_NAME = "Your Travel Agency";

const STEPS = [
  { id: "account", label: "Your account" },
  { id: "company", label: "Company details" },
  { id: "team", label: "Your team" },
  { id: "finish", label: "Finish" },
] as const;
type StepId = (typeof STEPS)[number]["id"];

type TeamRole = Exclude<(typeof STAFF_ROLES)[number], "SUPER_ADMIN">;
const TEAM_ROLES = STAFF_ROLES.filter((r): r is TeamRole => r !== "SUPER_ADMIN");

/** First-run setup for a brand-new install: the owner's account, company details, and team. Closes for good once an admin exists. */
export function SetupPage() {
  const navigate = useNavigate();
  const client = useQueryClient();
  const status = useSetupStatus();
  const [step, setStep] = useState<StepId>("account");
  const [profile, setProfile] = useState<CompanyProfile | null>(null);
  const index = STEPS.findIndex((s) => s.id === step);

  if (status.isLoading)
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  // Once the first admin exists this page is only a way to the login. (Mid-wizard we're past "account", so we stay.)
  if (status.isError || (step === "account" && status.data && !status.data.needsSetup)) return <Navigate to="/admin/login" replace />;

  return (
    <div className="grid min-h-dvh lg:grid-cols-[18rem_1fr]">
      <aside className="hidden bg-plum-950 p-8 text-white lg:flex lg:flex-col">
        <BrandName tone="onDark" size="lg" />
        <p className="mt-2 text-sm text-plum-200">Let's set up your workspace.</p>
        <ol className="mt-10 space-y-5">
          {STEPS.map((s, i) => (
            <li key={s.id} className="flex items-center gap-3">
              <span className={cn("flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold", i < index ? "bg-gold-400 text-plum-950" : i === index ? "bg-white text-plum-900" : "bg-white/10 text-plum-200")}>{i < index ? <Check className="h-4 w-4" aria-hidden /> : i + 1}</span>
              <span className={cn("text-sm font-medium", i === index ? "text-white" : "text-plum-300")}>{s.label}</span>
            </li>
          ))}
        </ol>
      </aside>

      <main className="flex items-start justify-center bg-white px-5 py-10 sm:py-16">
        <div className="w-full max-w-lg">
          <p className="mb-6 text-xs font-bold tracking-[0.16em] text-plum-600 uppercase lg:hidden">
            Step {index + 1} of {STEPS.length} · {STEPS[index]!.label}
          </p>
          {step === "account" && status.data && <AccountStep status={status.data} onDone={() => { client.setQueryData<SetupStatus>(SETUP_STATUS_KEY, { ...status.data!, needsSetup: false }); setStep("company"); }} />}
          {step === "company" && <CompanyStep profile={profile} onSaved={(p) => { setProfile(p); setStep("team"); }} />}
          {step === "team" && <TeamStep onNext={() => setStep("finish")} />}
          {step === "finish" && <FinishStep onImport={() => navigate("/admin/import")} onDashboard={() => navigate("/admin")} />}
        </div>
      </main>
    </div>
  );
}

function StepShell({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <>
      <h1 className="text-2xl font-semibold text-ink-900">{title}</h1>
      <p className="mt-2 mb-8 text-sm text-ink-500">{subtitle}</p>
      {children}
    </>
  );
}

function AccountStep({ status, onDone }: { status: SetupStatus; onDone: () => void }) {
  const [form, setForm] = useState({ name: "", email: "", password: "", confirm: "", setupToken: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (changes: Partial<typeof form>) => setForm((f) => ({ ...f, ...changes }));

  if (!status.available)
    return (
      <StepShell title="Setup is switched off" subtitle="This server doesn't allow first-run setup.">
        <p className="rounded-lg bg-gold-50 px-4 py-3 text-sm text-gold-700">Ask whoever installed Mashkoor to set <code>SETUP_TOKEN</code> in the server's settings, or to create the first admin from the command line.</p>
        <Link to="/admin/login" className="mt-6 inline-block text-sm font-semibold text-plum-700 hover:underline">
          Go to sign in
        </Link>
      </StepShell>
    );

  const submit = async () => {
    setError(null);
    if (form.password !== form.confirm) return setError("The two passwords don't match.");
    const parsed = setupAdminSchema.safeParse({ name: form.name, email: form.email, password: form.password, setupToken: form.setupToken });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Check the details and try again.");
    setBusy(true);
    try {
      await request("admin", "/api/v1/public/setup/admin", { method: "POST", body: parsed.data });
      await signInWithPassword("admin", { email: parsed.data.email, password: form.password });
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <StepShell title="Create your account" subtitle="You'll be the Super Admin, with access to everything. You can invite your team in a few steps.">
      <form
        className="space-y-5"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <FormError message={error} />
        <TextField label="Your name" autoComplete="name" autoFocus value={form.name} onChange={(e) => set({ name: e.target.value })} />
        <TextField label="Email" type="email" autoComplete="email" hint="You'll sign in with this" value={form.email} onChange={(e) => set({ email: e.target.value })} />
        <TextField label="Password" type="password" autoComplete="new-password" hint="At least 10 characters, with a letter and a number" value={form.password} onChange={(e) => set({ password: e.target.value })} />
        <TextField label="Confirm password" type="password" autoComplete="new-password" value={form.confirm} onChange={(e) => set({ confirm: e.target.value })} />
        {status.tokenRequired && <TextField label="Setup code" hint="The SETUP_TOKEN from the server's backend/.env file" value={form.setupToken} onChange={(e) => set({ setupToken: e.target.value })} />}
        <Button type="submit" size="lg" className="w-full" loading={busy}>
          Create account
        </Button>
      </form>
    </StepShell>
  );
}

function CompanyStep({ profile, onSaved }: { profile: CompanyProfile | null; onSaved: (profile: CompanyProfile) => void }) {
  const [loaded, setLoaded] = useState<CompanyProfile | null>(profile);
  const [form, setForm] = useState({ name: "", email: "", phones: "", address: "", gstin: "" });
  const [busy, setBusy] = useState(false);
  const set = (changes: Partial<typeof form>) => setForm((f) => ({ ...f, ...changes }));

  useEffect(() => {
    void admin
      .get<CompanyProfile>("/company-profile")
      .then((p) => {
        setLoaded(p);
        setForm({ name: p.name === DEFAULT_COMPANY_NAME ? "" : p.name, email: p.email ?? "", phones: p.phones.join(", "), address: p.address ?? "", gstin: p.gstin ?? "" });
      })
      .catch((e) => toast.error(errorMessage(e)));
  }, []);

  const save = async () => {
    if (!loaded) return;
    setBusy(true);
    try {
      const saved = await admin.put<CompanyProfile>("/company-profile", {
        ...loaded,
        name: form.name.trim(),
        email: form.email.trim() || null,
        phones: form.phones.split(",").map((p) => p.trim()).filter(Boolean),
        address: form.address.trim() || null,
        gstin: form.gstin.trim() || null,
      });
      onSaved(saved);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <StepShell title="Tell us about your company" subtitle="This prints on your quotations and invoices. You can change it any time from Company profile.">
      <div className="space-y-5">
        <TextField label="Company name" required autoFocus value={form.name} onChange={(e) => set({ name: e.target.value })} />
        <div className="grid gap-5 sm:grid-cols-2">
          <TextField label="Email" type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} />
          <TextField label="Phone numbers" hint="Comma separated" value={form.phones} onChange={(e) => set({ phones: e.target.value })} />
        </div>
        <TextareaField label="Address" rows={2} value={form.address} onChange={(e) => set({ address: e.target.value })} />
        <TextField
          label="GSTIN"
          hint="Optional. Leave blank if you are not GST-registered"
          error={form.gstin.trim() && !isValidGstin(form.gstin) ? "That doesn't look like a valid GSTIN. Check all 15 characters." : undefined}
          value={form.gstin}
          onChange={(e) => set({ gstin: e.target.value.toUpperCase() })}
        />
        <Button size="lg" className="w-full" loading={busy} disabled={!loaded || form.name.trim().length < 2 || (form.gstin.trim() !== "" && !isValidGstin(form.gstin))} onClick={() => void save()}>
          Continue
        </Button>
      </div>
    </StepShell>
  );
}

function TeamStep({ onNext }: { onNext: () => void }) {
  const [added, setAdded] = useState<{ name: string; email: string; role: Role }[]>([]);
  const [form, setForm] = useState<{ name: string; email: string; role: TeamRole }>({ name: "", email: "", role: "SALES_AGENT" });
  const [busy, setBusy] = useState(false);

  const add = async () => {
    setBusy(true);
    try {
      await admin.post("/users", { name: form.name.trim(), email: form.email.trim(), role: form.role });
      setAdded((list) => [...list, form]);
      setForm({ name: "", email: "", role: form.role });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <StepShell title="Invite your team" subtitle="Each person gets an email to set their own password. You can skip this and add people later from Staff users.">
      <div className="space-y-4">
        {added.length > 0 && (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {added.map((u) => (
              <li key={u.email} className="flex items-center gap-3 px-3 py-2 text-sm">
                <Check className="h-4 w-4 text-emerald-600" aria-hidden />
                <span className="font-semibold">{u.name}</span>
                <span className="text-ink-500">{u.email}</span>
                <span className="ml-auto text-xs text-ink-500">{ROLE_LABELS[u.role]}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <TextField label="Email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </div>
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-ink-700">Role</span>
          <select className={inputClass} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as typeof form.role })}>
            {TEAM_ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </label>
        <Button variant="secondary" onClick={() => void add()} loading={busy} disabled={form.name.trim().length < 2 || !form.email.includes("@")}>
          <UserPlus className="h-4 w-4" aria-hidden /> Add and send invite
        </Button>
        <Button size="lg" className="w-full" onClick={onNext}>
          {added.length > 0 ? "Continue" : "Skip for now"}
        </Button>
      </div>
    </StepShell>
  );
}

function FinishStep({ onImport, onDashboard }: { onImport: () => void; onDashboard: () => void }) {
  return (
    <StepShell title="You're all set" subtitle="Your workspace is ready. The dashboard keeps a short Getting started list for anything left to do.">
      <div className="space-y-3">
        <Button size="lg" className="w-full" onClick={onImport}>
          Import my customers from Excel or CSV
        </Button>
        <Button variant="secondary" size="lg" className="w-full" onClick={onDashboard}>
          Go to my dashboard
        </Button>
      </div>
    </StepShell>
  );
}
