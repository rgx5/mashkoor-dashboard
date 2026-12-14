import { formatMoney, ITINERARY_STATUS_LABELS, PRODUCT_TYPE_LABELS } from "@mashkoor/shared";
import { Compass, ExternalLink, MessageSquarePlus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/core/api/errors";
import { formatDate } from "@/core/format";
import { Button } from "@/core/ui/Button";
import { Dialog } from "@/core/ui/Dialog";
import { TextareaField } from "@/core/ui/form";
import { Badge, Card, EmptyState, PageHeader } from "@/core/ui/layout";
import { Spinner } from "@/core/ui/Spinner";
import { useMyItineraries, useRequestItineraryChanges } from "@/modules/bookings/b2c/api";

/** Trip plans our team has shared with the signed-in customer. */
export function B2CItinerariesPage() {
  const { data, isLoading, error } = useMyItineraries();
  const request = useRequestItineraryChanges();
  const [target, setTarget] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  const close = () => {
    setTarget(null);
    setMessage("");
  };
  const submit = async () => {
    if (!target) return;
    try {
      await request.mutateAsync({ id: target, message });
      toast.success("Sent — our team will revise the plan and get back to you");
      close();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <>
      <PageHeader title="Trip plans" description="Plans our team has prepared for you." />
      {isLoading && <Spinner />}
      {error && <p className="text-sm text-red-600">{errorMessage(error)}</p>}
      {data?.length === 0 && (
        <Card>
          <EmptyState icon={Compass} title="No plans yet" description="When our team shares a trip plan with you, it appears here." />
        </Card>
      )}
      <div className="space-y-3">
        {data?.map((i) => (
          <Card key={i.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div>
              <p className="font-semibold">{i.title}</p>
              <p className="text-xs text-ink-500">
                {PRODUCT_TYPE_LABELS[i.productType]}
                {i.destination ? ` · ${i.destination}` : ""}
                {i.travelFrom ? ` · ${formatDate(i.travelFrom)}` : ""}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <Badge tone={i.status === "ACCEPTED" || i.status === "CONVERTED" ? "green" : "plum"}>{ITINERARY_STATUS_LABELS[i.status]}</Badge>
              <span className="font-semibold">{formatMoney(i.quoteTotal, i.quoteCurrency)}</span>
              {i.status !== "ACCEPTED" && i.status !== "CONVERTED" && (
                <Button variant="ghost" size="sm" onClick={() => setTarget(i.id)}>
                  <MessageSquarePlus className="h-4 w-4" aria-hidden /> Request changes
                </Button>
              )}
              {i.shareUrl && (
                <a href={i.shareUrl} className="inline-flex items-center gap-1 text-sm font-semibold text-plum-700 hover:underline">
                  View <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                </a>
              )}
            </div>
          </Card>
        ))}
      </div>

      <Dialog open={target !== null} onClose={close} title="Request changes" description="Tell us what you'd like different — dates, hotels, budget, anything. Our team will send a revised plan.">
        <div className="space-y-4">
          <TextareaField label="What would you like changed?" required rows={4} value={message} onChange={(e) => setMessage(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button onClick={() => void submit()} loading={request.isPending} disabled={message.trim().length < 5}>
              Send request
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
