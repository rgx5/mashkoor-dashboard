import { TRAVELLER_DOCUMENT_KIND_LABELS, TRAVELLER_DOCUMENT_KINDS, type DocumentTemplate, type TravellerDocumentKind } from "@mashkoor/shared";
import { Plus, Save, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/core/api/errors";
import { Button } from "@/core/ui/Button";
import { inputClass } from "@/core/ui/form";
import { Card, PageHeader } from "@/core/ui/layout";
import { FullPageSpinner } from "@/core/ui/Spinner";
import { useDocumentTemplates, useSaveTemplates } from "../api";

/** The ready-made lists staff pick from when they request documents. */
export function DocumentListsPage() {
  const { data, isLoading } = useDocumentTemplates();
  const save = useSaveTemplates();
  const [lists, setLists] = useState<DocumentTemplate[] | null>(null);

  useEffect(() => {
    if (data && !lists) setLists(data);
  }, [data, lists]);

  if (isLoading || !lists) return <FullPageSpinner />;

  const edit = (i: number, change: Partial<DocumentTemplate>) => setLists(lists.map((l, n) => (n === i ? { ...l, ...change } : l)));
  const submit = async () => {
    try {
      setLists(await save.mutateAsync(lists));
      toast.success("Lists saved");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <>
      <PageHeader
        title="Document lists"
        description="What to ask travellers for, by kind of trip."
        actions={
          <Button onClick={() => void submit()} loading={save.isPending}>
            <Save className="h-4 w-4" aria-hidden /> Save lists
          </Button>
        }
      />
      <div className="space-y-4">
        {lists.map((list, i) => (
          <Card key={i} className="space-y-2 p-5">
            <div className="flex gap-2">
              <input aria-label="List name" className={inputClass} value={list.name} onChange={(e) => edit(i, { name: e.target.value })} />
              <Button variant="ghost" size="sm" aria-label={`Delete the ${list.name} list`} onClick={() => setLists(lists.filter((_, n) => n !== i))}>
                <Trash2 className="h-4 w-4 text-red-600" aria-hidden />
              </Button>
            </div>
            {list.items.map((item, k) => {
              const set = (change: Partial<typeof item>) => edit(i, { items: list.items.map((x, n) => (n === k ? { ...x, ...change } : x)) });
              return (
                <div key={k} className="flex flex-wrap items-center gap-2">
                  <select aria-label="Kind" className={`${inputClass} w-52`} value={item.kind} onChange={(e) => set({ kind: e.target.value as TravellerDocumentKind })}>
                    {TRAVELLER_DOCUMENT_KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {TRAVELLER_DOCUMENT_KIND_LABELS[kind]}
                      </option>
                    ))}
                  </select>
                  <input aria-label="Name shown" className={`${inputClass} min-w-48 flex-1`} value={item.label} onChange={(e) => set({ label: e.target.value })} />
                  <label className="flex items-center gap-1.5 text-sm">
                    <input type="checkbox" className="h-4 w-4 accent-plum-600" checked={item.required} onChange={(e) => set({ required: e.target.checked })} /> Required
                  </label>
                  <Button variant="ghost" size="sm" aria-label={`Remove ${item.label}`} onClick={() => edit(i, { items: list.items.filter((_, n) => n !== k) })}>
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </Button>
                </div>
              );
            })}
            <Button variant="secondary" size="sm" onClick={() => edit(i, { items: [...list.items, { kind: "OTHER", label: "", required: true }] })}>
              <Plus className="h-4 w-4" aria-hidden /> Add document
            </Button>
          </Card>
        ))}
        <Button variant="secondary" onClick={() => setLists([...lists, { name: "New list", items: [{ kind: "PASSPORT", label: "Passport", required: true }] }])}>
          <Plus className="h-4 w-4" aria-hidden /> New list
        </Button>
      </div>
    </>
  );
}
