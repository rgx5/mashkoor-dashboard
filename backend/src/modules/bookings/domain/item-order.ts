import type { Prisma } from "@prisma/client";

/** A booking's items in the order they were added. Without it the database may move an edited item to the end. */
export const ITEM_ORDER: Prisma.BookingItemOrderByWithRelationInput[] = [{ createdAt: "asc" }, { id: "asc" }];
