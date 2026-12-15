import { gstStateName, isValidGstin, stateCodeFromGstin, type CompanyProfile } from "@mashkoor/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Save } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/core/api/client";
import { errorMessage } from "@/core/api/errors";
import { Button } from "@/core/ui/Button";
import { TextareaField, TextField } from "@/core/ui/form";
import { Card, PageHeader } from "@/core/ui/layout";
import { Spinner } from "@/core/ui/Spinner";

const admin = api("admin");
const key = ["admin", "company-profile"] as const;

/** "Registered in Maharashtra. Sales to customers in this state get CGST + SGST, other states IGST." once the GSTIN is valid. */
const gstinHint = (gstin: string) => (isValidGstin(gstin) ? `Registered in ${gstStateName(stateCodeFromGstin(gstin))}. Sales in this state get CGST + SGST; other states get IGST.` : null);

/** "-3, 0, 3, 7" → [-3, 0, 3, 7]; null if any entry isn't a whole number in range. */
const parseOffsets = (text: string): number[] | null => {
  const parts = text.split(",").map((s) => s.trim()).filter(Boolean);
  const numbers = parts.map(Number);
  if (parts.length < 1 || parts.length > 8 || numbers.some((n) => !Number.isInteger(n) || n < -30 || n > 90)) return null;
  return numbers;
};

const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);

interface Form {
  name: string;
  legalName: string;
  address: string;
  email: string;
  phones: string;
  gstin: string;
  pan: string;
  beneficiary: string;
  bankName: string;
  accountNo: string;
  ifsc: string;
  branch: string;
  upiId: string;
  logoDataUrl: string;
  documentsRequired: string;
  defaultTerms: string;
  depositPercent: string;
  remindersEnabled: boolean;
  reminderOffsets: string;
}

const fromProfile = (p: CompanyProfile): Form => ({
  name: p.name,
  legalName: p.legalName ?? "",
  address: p.address ?? "",
  email: p.email ?? "",
  phones: p.phones.join(", "),
  gstin: p.gstin ?? "",
  pan: p.pan ?? "",
  beneficiary: p.bank.beneficiary ?? "",
  bankName: p.bank.bankName ?? "",
  accountNo: p.bank.accountNo ?? "",
  ifsc: p.bank.ifsc ?? "",
  branch: p.bank.branch ?? "",
  upiId: p.upiId ?? "",
  logoDataUrl: p.logoDataUrl ?? "",
  documentsRequired: p.documentsRequired.join("\n"),
  defaultTerms: p.defaultTerms ?? "",
  depositPercent: String(p.depositPercent),
  remindersEnabled: p.invoiceReminders.enabled,
  reminderOffsets: p.invoiceReminders.offsets.join(", "),
});

const toPayload = (f: Form) => ({
  name: f.name,
  legalName: f.legalName || null,
  address: f.address || null,
  email: f.email || null,
  phones: f.phones.split(",").map((p) => p.trim()).filter(Boolean),
  gstin: f.gstin || null,
  pan: f.pan || null,
  bank: { beneficiary: f.beneficiary || null, bankName: f.bankName || null, accountNo: f.accountNo || null, ifsc: f.ifsc || null, branch: f.branch || null },
  upiId: f.upiId || null,
  logoDataUrl: f.logoDataUrl || null,
  documentsRequired: lines(f.documentsRequired),
  defaultTerms: f.defaultTerms || null,
  depositPercent: Math.min(100, Math.max(1, Math.round(Number(f.depositPercent)) || 25)),
  // Always sent, or saving the profile would put the reminder schedule back to the default.
  invoiceReminders: { enabled: f.remindersEnabled, offsets: parseOffsets(f.reminderOffsets) ?? [-3, 0, 3, 7, 14] },
});

/** Letterhead, tax, bank and standard terms printed on every quotation. */
export function CompanyProfilePage() {
  const client = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: key, queryFn: () => admin.get<CompanyProfile>("/company-profile") });
  const save = useMutation({ mutationFn: (input: ReturnType<typeof toPayload>) => admin.put<CompanyProfile>("/company-profile", input), onSuccess: () => {
      void client.invalidateQueries({ queryKey: key });
    },
  });
  const [form, setForm] = useState<Form | null>(null);

  useEffect(() => {
    if (data) setForm(fromProfile(data));
  }, [data]);

  if (isLoading || !form)
    return (
      <div className="flex justify-center py-20">
        <Spinner />
      </div>
    );

  const set = (changes: Partial<Form>) => setForm({ ...form, ...changes });
  const submit = async () => {
    try {
      await save.mutateAsync(toPayload(form));
      toast.success("Company profile saved");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <>
      <PageHeader title="Company profile" description="Printed on every quotation: letterhead, tax numbers, bank details and standard terms." />
      <div className="space-y-4">
        <Card className="flex flex-wrap items-center gap-4 p-5">
          <div className="flex h-16 w-40 items-center justify-center rounded-lg border border-dashed border-line bg-surface">
            {form.logoDataUrl ? <img src={form.logoDataUrl} alt="Company logo" className="max-h-14 max-w-36 object-contain" /> : <span className="text-xs text-ink-500">No logo</span>}
          </div>
          <div>
            <p className="text-sm font-semibold">Letterhead logo</p>
            <p className="mb-2 text-xs text-ink-500">PNG or JPEG, under 300 KB. Printed top-left on quotations.</p>
            <div className="flex gap-2">
              <label className="inline-flex cursor-pointer items-center rounded-lg border border-line bg-white px-3 py-1.5 text-sm font-medium hover:bg-surface">
                Upload
                <input
                  type="file"
                  accept="image/png,image/jpeg"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    if (file.size > 300_000) return void toast.error("That logo is over 300 KB — use a smaller file");
                    const reader = new FileReader();
                    reader.onload = () => set({ logoDataUrl: String(reader.result) });
                    reader.readAsDataURL(file);
                  }}
                />
              </label>
              {form.logoDataUrl && (
                <Button variant="ghost" size="sm" onClick={() => set({ logoDataUrl: "" })}>
                  Remove
                </Button>
              )}
            </div>
          </div>
        </Card>

        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <TextField label="Trade name" required value={form.name} onChange={(e) => set({ name: e.target.value })} />
          <TextField label="Legal name" hint="Shown on the letterhead if different" value={form.legalName} onChange={(e) => set({ legalName: e.target.value })} />
          <div className="sm:col-span-2">
            <TextareaField label="Address" rows={2} value={form.address} onChange={(e) => set({ address: e.target.value })} />
          </div>
          <TextField label="Email" value={form.email} onChange={(e) => set({ email: e.target.value })} />
          <TextField label="Phone numbers" hint="Comma separated" value={form.phones} onChange={(e) => set({ phones: e.target.value })} />
          <TextField
            label="GSTIN"
            hint={gstinHint(form.gstin) ?? "Leave blank if you are not GST-registered. Invoices then carry no tax split."}
            error={form.gstin.trim() && !isValidGstin(form.gstin) ? "That doesn't look like a valid GSTIN. Check all 15 characters." : undefined}
            value={form.gstin}
            onChange={(e) => set({ gstin: e.target.value.toUpperCase() })}
          />
          <TextField label="PAN" value={form.pan} onChange={(e) => set({ pan: e.target.value })} />
        </Card>

        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <h2 className="text-base font-semibold">Invoice reminders</h2>
            <p className="text-xs text-ink-500">Unpaid invoices that have been emailed to the customer get a polite email with a pay link as the due date approaches and passes. Each reminder goes out once, and they stop when the invoice is paid.</p>
          </div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" className="h-4 w-4 accent-plum-600" checked={form.remindersEnabled} onChange={(e) => set({ remindersEnabled: e.target.checked })} />
            Send automatic payment reminders
          </label>
          <div className="sm:col-span-2">
            <TextField
              label="When to send them"
              hint="Days from the due date, separated by commas: -3 is three days before, 0 the day itself, 7 a week late. The last one after the due date is worded as a final reminder."
              placeholder="-3, 0, 3, 7, 14"
              disabled={!form.remindersEnabled}
              value={form.reminderOffsets}
              onChange={(e) => set({ reminderOffsets: e.target.value })}
              error={form.remindersEnabled && parseOffsets(form.reminderOffsets) === null ? "Enter 1 to 8 whole numbers between -30 and 90, like -3, 0, 3, 7" : undefined}
            />
          </div>
        </Card>

        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <h2 className="text-base font-semibold sm:col-span-2">Bank and UPI</h2>
          <TextField label="Beneficiary name" value={form.beneficiary} onChange={(e) => set({ beneficiary: e.target.value })} />
          <TextField label="Bank name" value={form.bankName} onChange={(e) => set({ bankName: e.target.value })} />
          <TextField label="Account number" value={form.accountNo} onChange={(e) => set({ accountNo: e.target.value })} />
          <TextField label="IFSC" value={form.ifsc} onChange={(e) => set({ ifsc: e.target.value })} />
          <TextField label="Branch" value={form.branch} onChange={(e) => set({ branch: e.target.value })} />
          <TextField label="UPI ID" hint="Becomes a scan-to-pay QR on quotations" value={form.upiId} onChange={(e) => set({ upiId: e.target.value })} />
        </Card>

        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <h2 className="text-base font-semibold">Deposit</h2>
            <p className="text-xs text-ink-500">When a customer accepts a proposal, this share of the total is asked as a deposit, unless the quotation lists its own instalments (the first one is used then).</p>
          </div>
          <TextField label="Default deposit (%)" type="number" min={1} max={100} value={form.depositPercent} onChange={(e) => set({ depositPercent: e.target.value })} error={form.depositPercent !== "" && (Number(form.depositPercent) < 1 || Number(form.depositPercent) > 100) ? "Use 1 to 100" : undefined} />
        </Card>

        <Card className="grid gap-4 p-5">
          <TextareaField label="Documents required" hint="One per line" rows={4} value={form.documentsRequired} onChange={(e) => set({ documentsRequired: e.target.value })} />
          <TextareaField label="Standard terms & conditions" hint="Pre-fills every new quotation; edit per quote if needed" rows={12} value={form.defaultTerms} onChange={(e) => set({ defaultTerms: e.target.value })} />
        </Card>

        <div className="flex justify-end">
          <Button onClick={() => void submit()} loading={save.isPending} disabled={form.name.trim().length < 2 || (form.remindersEnabled && parseOffsets(form.reminderOffsets) === null)}>
            <Save className="h-4 w-4" aria-hidden /> Save profile
          </Button>
        </div>
      </div>
    </>
  );
}
