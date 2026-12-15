import type { PaymentRow } from "@mashkoor/shared";
import { useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/core/api/errors";
import { formatINR } from "@/core/format";
import { Button } from "@/core/ui/Button";
import { Dialog } from "@/core/ui/Dialog";
import { FormError, TextareaField, TextField } from "@/core/ui/form";
import { useRefundPayment } from "./api";

/** Sends money back to the customer's original payment method through Cashfree. A refund can't be undone, so it asks for a reason and spells out the amount. */
export function RefundDialog({ payment, onClose }: { payment: PaymentRow; onClose: () => void }) {
  const refund = useRefundPayment();
  const refundable = payment.refundableAmount ?? 0;
  const [amount, setAmount] = useState(String(refundable));
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const value = Number(amount);
  const valid = Number.isInteger(value) && value >= 1 && value <= refundable && reason.trim().length >= 2;

  const submit = async () => {
    setError(null);
    try {
      const result = await refund.mutateAsync({ id: payment.id, amount: value, reason: reason.trim() });
      toast.success(result.message);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <Dialog open onClose={onClose} title="Refund online payment" description={`Send money back to the customer through Cashfree, for ${payment.receiptNo} (${formatINR(payment.amount)}).`}>
      <div className="space-y-4">
        <FormError message={error} />
        <TextField
          label="Amount to refund (₹)"
          type="number"
          min={1}
          max={refundable}
          autoFocus
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          hint={`Up to ${formatINR(refundable)} can still be refunded on this payment.`}
          error={amount !== "" && !(Number.isInteger(value) && value >= 1 && value <= refundable) ? `Enter a whole number up to ${refundable}` : undefined}
        />
        <TextareaField label="Reason" hint="Kept on the record, e.g. “Trip cancelled by customer”" value={reason} onChange={(e) => setReason(e.target.value)} />
        <p className="rounded-lg bg-surface px-3 py-2 text-xs text-ink-700">
          The money goes back to the card or UPI account the customer paid from, usually within 5–7 working days. The booking's balance changes once Cashfree completes it, and the customer is emailed then. <strong>This can't be undone.</strong>
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={refund.isPending}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void submit()} disabled={!valid} loading={refund.isPending}>
            Refund {valid ? formatINR(value) : ""}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
