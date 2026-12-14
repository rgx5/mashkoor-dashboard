import type { ImportEntity } from "./admin-tools";

/** One column the importer understands. `aliases` are other headings people use for it (compared after `normalizeHeader`). */
export interface ImportField {
  key: string;
  label: string;
  required?: boolean;
  aliases: string[];
  example: string;
}

/** Lowercase letters only: "Mobile No." and "mobile_no" both become "mobileno". */
export const normalizeHeader = (header: string) => header.toLowerCase().replace(/[^a-z]/g, "");

/** Every field the importer can fill, per kind of record. The mapping screen, the template download and the server's own heading matching all read this. */
export const IMPORT_FIELDS: Record<ImportEntity, ImportField[]> = {
  customers: [
    { key: "name", label: "Name", required: true, aliases: ["fullname", "customername", "clientname", "contactname", "contact", "travellername", "passengername", "guestname"], example: "Ayesha Khan" },
    { key: "phone", label: "Phone", required: true, aliases: ["mobile", "mobileno", "mobilenumber", "phoneno", "phonenumber", "contactno", "contactnumber", "whatsapp", "whatsappno", "cell", "telephone"], example: "9820012345" },
    { key: "altPhone", label: "Alternate phone", aliases: ["altphone", "alternatephone", "altmobile", "alternatemobile", "secondaryphone"], example: "" },
    { key: "email", label: "Email", aliases: ["emailid", "emailaddress", "mail"], example: "ayesha@example.com" },
    { key: "city", label: "City", aliases: ["town", "location"], example: "Mumbai" },
    { key: "state", label: "State", aliases: ["province", "region"], example: "Maharashtra" },
    { key: "type", label: "Customer type", aliases: ["customertype", "clienttype"], example: "INDIVIDUAL" },
    { key: "source", label: "Source", aliases: ["leadsource", "referral", "channel"], example: "REFERRAL" },
    { key: "tags", label: "Tags", aliases: ["tag", "labels", "label"], example: "vip;family" },
    { key: "notes", label: "Notes", aliases: ["remarks", "remark", "comments", "comment", "requirements", "requirement"], example: "Prefers morning flights" },
  ],
  leads: [
    { key: "name", label: "Name", required: true, aliases: ["fullname", "customername", "clientname", "contactname", "contact", "enquirername", "guestname"], example: "Imran Sheikh" },
    { key: "phone", label: "Phone", required: true, aliases: ["mobile", "mobileno", "mobilenumber", "phoneno", "phonenumber", "contactno", "contactnumber", "whatsapp", "whatsappno", "cell", "telephone"], example: "9930011223" },
    { key: "email", label: "Email", aliases: ["emailid", "emailaddress", "mail"], example: "" },
    { key: "destination", label: "Destination", aliases: ["place", "trip", "tripto", "going", "package", "interestedin"], example: "Dubai" },
    { key: "productType", label: "Trip type", aliases: ["triptype", "producttype", "service", "category", "interest"], example: "HOLIDAY" },
    { key: "adults", label: "Adults", aliases: ["adult", "noofadults", "numberofadults", "pax"], example: "4" },
    { key: "children", label: "Children", aliases: ["child", "kids", "noofchildren", "numberofchildren"], example: "1" },
    { key: "source", label: "Source", aliases: ["leadsource", "channel", "medium"], example: "WEBSITE" },
    { key: "priority", label: "Priority", aliases: ["temperature", "hotness", "leadpriority"], example: "HOT" },
    { key: "notes", label: "Notes", aliases: ["remarks", "remark", "comments", "comment", "requirements", "requirement", "message"], example: "Wants to travel in December" },
  ],
  contacts: [
    { key: "name", label: "Name", required: true, aliases: ["fullname", "contactname", "contactperson", "personname", "person"], example: "Rahul Verma" },
    { key: "phone", label: "Phone", aliases: ["mobile", "mobileno", "mobilenumber", "phoneno", "phonenumber", "contactno", "contactnumber", "whatsapp", "cell", "telephone"], example: "9811122233" },
    { key: "altPhone", label: "Alternate phone", aliases: ["altphone", "alternatephone", "altmobile", "secondaryphone"], example: "" },
    { key: "email", label: "Email", aliases: ["emailid", "emailaddress", "mail"], example: "rahul@hotelexample.com" },
    { key: "company", label: "Company", aliases: ["companyname", "organisation", "organization", "firm", "business", "vendor", "hotel", "supplier", "agency"], example: "Hotel Example" },
    { key: "designation", label: "Designation", aliases: ["title", "position", "role", "jobtitle"], example: "Reservations manager" },
    { key: "type", label: "Type", aliases: ["contacttype", "category", "kind", "group"], example: "SUPPLIER" },
    { key: "city", label: "City", aliases: ["town", "location"], example: "Goa" },
    { key: "state", label: "State", aliases: ["province", "region"], example: "Goa" },
    { key: "notes", label: "Notes", aliases: ["remarks", "remark", "comments", "comment"], example: "Best contact for group rates" },
  ],
};

/** Heading → field key for one kind of record, including each field's own key and label. Used to read rows that arrive keyed by whatever the file called its columns. */
export function importHeaderLookup(entity: ImportEntity): Map<string, string> {
  const lookup = new Map<string, string>();
  for (const field of IMPORT_FIELDS[entity]) {
    for (const name of [field.key, field.label, ...field.aliases]) {
      const normal = normalizeHeader(name);
      if (normal && !lookup.has(normal)) lookup.set(normal, field.key);
    }
  }
  return lookup;
}

/**
 * Best-guess mapping for a file's headings: for each heading, the field key it most likely means, or null.
 * A field is only offered to one heading (the first that matches), so two "phone" columns don't both claim it.
 */
export function suggestImportMapping(entity: ImportEntity, headers: string[]): (string | null)[] {
  const lookup = importHeaderLookup(entity);
  const used = new Set<string>();
  return headers.map((header) => {
    const key = lookup.get(normalizeHeader(header));
    if (!key || used.has(key)) return null;
    used.add(key);
    return key;
  });
}
