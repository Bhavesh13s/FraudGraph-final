import { bigint, bigserial, boolean, doublePrecision, index, integer, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: text("role").notNull().default("analyst"), // analyst | admin
  disabled: boolean("disabled").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const revokedTokens = pgTable("revoked_tokens", {
  jti: text("jti").primaryKey(),
  userId: integer("user_id"),
  reason: text("reason").notNull().default("logout"),
  revokedAt: timestamp("revoked_at").notNull().defaultNow(),
  expiresAt: timestamp("expires_at").notNull(),
});

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const accounts = pgTable("accounts", {
  id: text("id").primaryKey(),
  firstSeen: doublePrecision("first_seen").notNull(),
  kind: text("kind").notNull().default("user"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const transactions = pgTable(
  "transactions",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    sender: text("sender").notNull(),
    receiver: text("receiver").notNull(),
    amount: doublePrecision("amount").notNull(),
    ts: doublePrecision("ts").notNull(),
    // ground-truth simulator tags: detectors never read these
    attackId: integer("attack_id"),
    attackType: text("attack_type"),
    role: text("role"),
  },
  (t) => [index("tx_ts_idx").on(t.ts), index("tx_sender_idx").on(t.sender), index("tx_receiver_idx").on(t.receiver)],
);

export const rings = pgTable("rings", {
  ringId: text("ring_id").primaryKey(),
  hub: text("hub").notNull(),
  members: jsonb("members").notNull(),
  size: integer("size").notNull().default(1),
  risk: doublePrecision("risk").notNull().default(0),
  hubConc: doublePrecision("hub_conc").notNull().default(0),
  firstT: doublePrecision("first_t").notNull(),
  lastT: doublePrecision("last_t").notNull(),
  snapshot: jsonb("snapshot"), // evidence: edges + transactions inside the ring
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const alerts = pgTable(
  "alerts",
  {
    id: serial("id").primaryKey(),
    account: text("account").notNull(),
    ringId: text("ring_id").notNull(),
    status: text("status").notNull().default("new"), // new reviewing confirmed false_positive auto_closed
    kind: text("kind").notNull().default("primary"), // primary | peripheral_structural
    confidence: text("confidence").notNull().default("low"),
    score: doublePrecision("score").notNull(),
    gdi: doublePrecision("gdi"),
    ringRisk: doublePrecision("ring_risk"),
    scale: integer("scale"),
    hubId: text("hub_id"),
    createdT: doublePrecision("created_t").notNull(),
    updatedT: doublePrecision("updated_t").notNull(),
    escalations: integer("escalations").notNull().default(0),
    reviewer: text("reviewer"),
    explanation: jsonb("explanation"),
    featureVec: jsonb("feature_vec"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("alerts_status_idx").on(t.status), index("alerts_ring_idx").on(t.ringId), index("alerts_account_idx").on(t.account)],
);

export const alertEvents = pgTable(
  "alert_events",
  {
    id: serial("id").primaryKey(),
    alertId: integer("alert_id"),
    ringId: text("ring_id"),
    event: text("event").notNull(),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    actor: text("actor").notNull().default("system"),
    detail: jsonb("detail"),
    t: doublePrecision("t").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    prevHash: text("prev_hash").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [index("events_alert_idx").on(t.alertId), index("events_ring_idx").on(t.ringId)],
);

export const accountScoreHistory = pgTable(
  "account_score_history",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    account: text("account").notNull(),
    t: doublePrecision("t").notNull(),
    gdi: doublePrecision("gdi"),
    ringRisk: doublePrecision("ring_risk"),
    fused: doublePrecision("fused"),
    scale: integer("scale"),
  },
  (t) => [index("hist_account_idx").on(t.account)],
);

export const labels = pgTable("labels", {
  id: serial("id").primaryKey(),
  alertId: integer("alert_id"),
  account: text("account").notNull(),
  label: text("label").notNull(), // confirmed | false_positive
  features: jsonb("features"),
  gdi: doublePrecision("gdi"),
  ringRisk: doublePrecision("ring_risk"),
  fused: doublePrecision("fused"),
  analyst: text("analyst").notNull(),
  source: text("source").notNull().default("analyst"), // analyst | demo_oracle
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const calibrationState = pgTable("calibration_state", {
  id: integer("id").primaryKey(),
  state: jsonb("state").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const fuzzRuns = pgTable("fuzz_runs", {
  id: serial("id").primaryKey(),
  kind: text("kind").notNull(), // fuzz | self_play
  status: text("status").notNull().default("running"),
  progress: doublePrecision("progress").notNull().default(0),
  params: jsonb("params"),
  result: jsonb("result"),
  fixtures: jsonb("fixtures"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  finishedAt: timestamp("finished_at"),
});
