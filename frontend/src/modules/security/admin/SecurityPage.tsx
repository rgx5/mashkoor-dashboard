import { ROLE_LABELS, type SessionRow, type StaffSecurityRow } from "@mashkoor/shared";
import { MonitorSmartphone } from "lucide-react";
import { errorMessage, withToast } from "@/core/api/errors";
import { useSession } from "@/core/auth/session-store";
import { formatDateTime } from "@/core/format";
import { useAbility } from "@/core/rbac/ability";
import { Button } from "@/core/ui/Button";
import { DataTable, type Column } from "@/core/ui/DataTable";
import { Badge, Card, PageHeader } from "@/core/ui/layout";
import { FullPageSpinner } from "@/core/ui/Spinner";
import { useEndOtherSessions, useEndSession, useEndUserSessions, useMySecurity, useTeamSecurity } from "../api";
import { confirmAction } from "@/core/ui/ask";

function Sessions({ sessions }: { sessions: SessionRow[] }) {
  const end = useEndSession();
  const endOthers = useEndOtherSessions();
  return (
    <Card className="p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">Where you're signed in</h2>
          <p className="text-sm text-ink-500">End anything you don't recognise, then change your password.</p>
        </div>
        {sessions.length > 1 && (
          <Button size="sm" variant="secondary" loading={endOthers.isPending} onClick={() => void withToast(endOthers.mutateAsync(undefined), "Signed out everywhere else")}>
            Sign out everywhere else
          </Button>
        )}
      </div>
      <ul className="divide-y divide-line">
        {sessions.map((s) => (
          <li key={s.id} className="flex items-center justify-between gap-3 py-3 text-sm">
            <span className="flex min-w-0 items-center gap-3">
              <MonitorSmartphone className="h-5 w-5 shrink-0 text-ink-500" aria-hidden />
              <span className="min-w-0">
                <span className="font-semibold text-ink-900">{s.device ?? "Unknown device"}</span> {s.current && <Badge tone="green">This one</Badge>}
                <span className="block text-xs text-ink-500">
                  Signed in {formatDateTime(s.signedInAt)} · last active {formatDateTime(s.lastActiveAt)}
                </span>
              </span>
            </span>
            {!s.current && (
              <Button size="sm" variant="secondary" aria-label={`Sign out ${s.device ?? "unknown device"}`} onClick={() => void withToast(end.mutateAsync(s.id), "Signed out")}>
                Sign out
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Only for whoever may change staff accounts: the rule for everyone, and each person's state. */
function Team() {
  const { user: me } = useSession("admin");
  const { data, isLoading, error } = useTeamSecurity(true);
  const end = useEndUserSessions();
  const columns: Column<StaffSecurityRow>[] = [
    {
      key: "name",
      header: "Staff member",
      cell: (u) => (
        <div>
          <p className="font-semibold text-ink-900">
            {u.name} {u.id === me?.id && <span className="text-xs font-normal text-ink-500">(you)</span>}
          </p>
          <p className="text-xs text-ink-500">
            {u.email} · {ROLE_LABELS[u.role]}
          </p>
        </div>
      ),
    },
    { key: "sessions", header: "Signed in", cell: (u) => <span className="tabular-nums text-ink-700">{u.sessions}</span> },
    { key: "lastLogin", header: "Last sign-in", className: "hidden md:table-cell", cell: (u) => <span className="text-ink-500">{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : "—"}</span> },
    {
      key: "actions",
      header: "",
      className: "text-right",
      cell: (u) =>
        u.id !== me?.id && (
          <div className="flex justify-end gap-1">
            {u.sessions > 0 && (
              <Button variant="ghost" size="sm" onClick={async () => (await confirmAction(`Sign ${u.name} out everywhere?`)) && void withToast(end.mutateAsync(u.id), `${u.name} was signed out`)}>
                Sign out
              </Button>
            )}
          </div>
        ),
    },
  ];

  return (
    <section aria-labelledby="team-security" className="space-y-3">
      <h2 id="team-security" className="text-lg font-semibold">
        Your team's sessions
      </h2>
      <DataTable columns={columns} rows={data?.staff} rowKey={(u) => u.id} loading={isLoading} error={error ? errorMessage(error) : null} empty={{ icon: MonitorSmartphone, title: "No staff yet", description: "Invite your team under Staff users." }} page={1} pageSize={Math.max(1, data?.staff.length ?? 1)} total={data?.staff.length ?? 0} onPageChange={() => undefined} />
    </section>
  );
}

export function SecurityPage() {
  const ability = useAbility("admin");
  const { data, isLoading, error } = useMySecurity();

  if (isLoading) return <FullPageSpinner />;
  if (error || !data) return <p className="py-10 text-center text-sm text-red-600">{errorMessage(error, "Unable to load your security settings")}</p>;

  return (
    <>
      <PageHeader title="Sign-in sessions" description="Where you and your team are signed in." />
      <div className="space-y-6">
        <Sessions sessions={data.sessions} />
        {ability.can("update", "User") && <Team />}
      </div>
    </>
  );
}
