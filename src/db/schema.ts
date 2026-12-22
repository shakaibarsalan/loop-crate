import { sql } from "drizzle-orm";
import { customType, index, integer, pgEnum, pgTable, real, text, timestamp, uuid } from "drizzle-orm/pg-core";

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
  toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
});

/** Milliseconds, because that is all a JavaScript Date can carry. Page cursors would skip rows otherwise. */
const moment = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });

export const sampleStatus = pgEnum("sample_status", ["processing", "ready", "failed"]);

export const samples = pgTable(
  "samples",
  {
    /** Also the key of the audio in R2. */
    id: uuid().primaryKey(),
    name: text().notNull(),
    size: integer().notNull(),
    /** Unique, so the same file can't be stored twice even when two uploads race. */
    sha256: text().notNull().unique(),
    status: sampleStatus().notNull().default("processing"),
    /** Why it failed, in words the uploader can use. */
    error: text(),
    createdAt: moment("created_at").notNull().defaultNow(),
    /** When it was last put on the queue. */
    queuedAt: moment("queued_at").notNull().defaultNow(),

    seconds: real(),
    sampleRate: integer("sample_rate"),
    channels: integer(),
    bits: integer(),
    peakDb: real("peak_db"),
    rmsDb: real("rms_db"),
    bpm: real(),
    /** One signed byte each for the lowest and highest point of every column of the waveform. */
    peaks: bytea(),
  },
  (t) => [
    // Read backwards for newest first. (.desc() here would add NULLS LAST, which "order by ... desc" can't use.)
    index("samples_newest").on(t.createdAt, t.id),
    index("samples_bpm").on(t.bpm),
    index("samples_waiting").on(t.queuedAt).where(sql`${t.status} = 'processing'`),
  ],
);

export type Sample = typeof samples.$inferSelect;
