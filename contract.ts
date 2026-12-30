// RPC contracts shared by server.ts and app.tsx. Kept free of Node imports so
// the app bundle can import the values, not just the types.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const pullRequestSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  /** The branch the PR was opened from. */
  headRefName: z.string().optional(),
  // "unknown" when GitHub could not be asked (gh missing, logged out, no access).
  state: z.enum(["draft", "open", "merged", "closed", "unknown"]),
  checks: z.object({
    state: z.string(),
    // Optional so an older or newer PR Status plugin can't fail the whole read.
    totalCount: z.number().optional(),
    passedCount: z.number().optional(),
    failedCount: z.number().optional(),
    pendingCount: z.number().optional(),
  }),
  mergeability: z.object({ state: z.string() }).optional(),
  // approved, changes_requested, review_required, review_requested or none.
  review: z.object({ state: z.string() }).optional(),
  // Conversation comments plus review threads; `unresolved` counts the threads still open.
  comments: z.object({ total: z.number(), unresolved: z.number() }).optional(),
  additions: z.number().optional(),
  deletions: z.number().optional(),
  // Only from this plugin's own GitHub lookup.
  openedAt: z.number().optional(),
  mergedAt: z.number().optional(),
});
export type PullRequest = z.infer<typeof pullRequestSchema>;

const subagentSchema = z.object({
  id: z.string(),
  seq: z.number(),
  label: z.string(),
  state: z.enum(["started", "running", "done", "failed"]),
  startedAt: z.number(),
  steps: z.number(),
  durationMs: z.number().nullable(),
});

const threadIdsSchema = z.array(z.string().regex(/^thr_[A-Za-z0-9]+$/)).min(1).max(200);
const snoozeSchema = z.object({ at: z.number(), until: z.number().nullable() });

const HOUR_MS = 3_600_000;
/** How many days the report looks back on, today included. A day's record is deleted when it leaves them. */
export const MONTH_DAYS = 30;
const sinceMonth = (at: number) => at >= Date.now() - (MONTH_DAYS + 1) * 24 * HOUR_MS;
/** One of the reader's own days, midnight to midnight (25 hours when clocks go back), and its date there. */
const daySchema = z
  .object({ date: z.string().regex(/^\d{4}-\d\d-\d\d$/), from: z.number(), to: z.number() })
  .refine(({ from, to }) => from < to && to - from <= 25 * HOUR_MS && sinceMonth(from), "Not a day of the last month");
/** The full report covers today and yesterday; an older day has only its record. */
const recentDaySchema = daySchema.refine(({ to }) => to >= Date.now() - 25 * HOUR_MS, "Only today and yesterday have a full report");
const tokensSchema = z.object({
  /** Input that was in no cache. */
  input: z.number(),
  cacheWrite: z.number(),
  output: z.number(),
  cacheRead: z.number(),
});
export type Tokens = z.infer<typeof tokensSchema>;
const threadLineSchema = z.object({ threadId: z.string(), title: z.string(), at: z.number(), text: z.string().nullable() });
const dayReportSchema = z.object({
  /** `byAgents`: those a thread or plugin started. */
  created: z.object({ total: z.number(), byAgents: z.number() }),
  /** Runs that began this day, by how they stood when it ended; `carried` began earlier and were still going. */
  runs: z.object({ completed: z.number(), failed: z.number(), stopped: z.number(), running: z.number(), carried: z.number() }),
  /** Time inside the day, added up over runs, without the waits for the user. */
  ms: z.number(),
  /** Those waits. */
  waitedMs: z.number(),
  tokens: tokensSchema,
  /** Messages sent so long after the one before that the thread's cache was gone, and the tokens it took to write its history there again. */
  resumed: z.object({ times: z.number(), tokens: z.number() }),
  projects: z.array(
    z.object({
      name: z.string(),
      runs: z.number(),
      failed: z.number(),
      ms: z.number(),
      tokens: tokensSchema,
      threads: z.array(
        z.object({
          id: z.string(),
          title: z.string(),
          /** 0 when its only run began the day before. */
          runs: z.number(),
          failed: z.number(),
          ms: z.number(),
          /** Null when nothing recorded them. */
          tokens: tokensSchema.nullable(),
          running: z.boolean(),
        }),
      ),
    }),
  ),
  /** `id` null: runs or tokens no single model can be named for. */
  models: z.array(z.object({ id: z.string().nullable(), name: z.string().nullable(), runs: z.number(), tokens: tokensSchema })),
  failed: z.array(threadLineSchema),
  /** Every run with time in this day, by its start, cut at both midnights; how it stood when the day ended. */
  ran: z.array(z.object({ threadId: z.string(), from: z.number(), to: z.number(), end: z.enum(["completed", "failed", "stopped", "running"]) })),
  /** Questions and approvals that closed this day without an answer. */
  unanswered: z.array(threadLineSchema),
  /** What each thread that waits for the user asks now, by thread id. */
  asking: z.record(z.string(), z.string()),
});
export type DayReport = z.infer<typeof dayReportSchema>;
/** What is kept of a day for a month: numbers and names, no title, prompt or reply. `tokens` alone are new tokens. */
export const dayRecordSchema = z.object({
  date: z.string(),
  created: z.number(),
  runs: z.number(),
  failed: z.number(),
  ms: z.number(),
  waitedMs: z.number(),
  unanswered: z.number(),
  tokens: tokensSchema,
  resumed: z.object({ times: z.number(), tokens: z.number() }),
  projects: z.array(z.object({ name: z.string(), runs: z.number(), failed: z.number(), ms: z.number(), tokens: z.number() })),
  models: z.array(z.object({ name: z.string().nullable(), runs: z.number(), tokens: z.number() })),
  /** `tokens` null: nothing recorded them. */
  threads: z.array(z.object({ id: z.string(), runs: z.number(), failed: z.number(), ms: z.number(), tokens: z.number().nullable() })),
});
export type DayRecord = z.infer<typeof dayRecordSchema>;
const threadPrSchema = z.object({ threadId: z.string(), title: z.string(), pr: pullRequestSchema });
export type ThreadPr = z.infer<typeof threadPrSchema>;

export const rpcContract = defineRpcContract({
  /** Every snoozed thread by id. Kept on the server, so a snooze holds on every device. */
  snoozes: {
    input: z.object({}),
    output: z.record(z.string(), snoozeSchema),
    tags: () => ["snoozes"],
  },
  /** Puts threads away until a time, or until they have news (null). */
  snooze: {
    input: z.object({ threadIds: threadIdsSchema, until: z.number().nullable() }),
    output: z.object({}),
  },
  wake: {
    input: z.object({ threadIds: threadIdsSchema }),
    output: z.object({}),
  },
  /** Keys are "<running thread id>~<tick>"; each answer is what that thread is doing now. */
  steps: {
    input: z.object({ keys: z.array(z.string().min(1).max(200)).max(500) }),
    output: z.record(z.string(), z.object({ step: z.string().nullable() })),
  },
  /** Keys come from organize.repoKey(); each answer is the repo folder or null. */
  repos: {
    input: z.object({ keys: z.array(z.string().min(1).max(200)).max(500) }),
    output: z.record(z.string(), z.object({ repo: z.string().nullable() })),
  },
  /**
   * Keys are organize.prsKey(); each answer lists the PRs the user linked in a message, then
   * those the thread created with `gh pr create`, oldest first in each.
   */
  threadPrs: {
    input: z.object({ keys: z.array(z.string().min(1).max(200)).max(500) }),
    output: z.record(z.string(), z.object({ prs: z.array(pullRequestSchema) })),
  },
  /** Keys are organize.prDetailKey(): a PR link and a refresh tick. Each answer is that PR as GitHub reports it now. */
  prDetails: {
    input: z.object({ keys: z.array(z.string().min(1).max(300)).max(500) }),
    output: z.record(z.string(), z.object({ pr: pullRequestSchema })),
  },
  /** What the agents did in one day, worked out from bb's history and Claude Code's transcripts each time. */
  dayReport: { input: recentDaySchema, output: dayReportSchema },
  /**
   * The record of each day, in the order asked. A finished day's is kept; one that is missing is
   * worked out first, and today always. `titles` are those of the threads bb still has.
   */
  month: {
    input: z.object({ days: z.array(daySchema).min(1).max(MONTH_DAYS) }),
    output: z.object({ days: z.array(dayRecordSchema), titles: z.record(z.string(), z.string()) }),
  },
  /** PRs the threads made: opened or merged in that time, and `open` ones as they stand now. `unread`: how many GitHub gave no answer for. */
  dayPrs: {
    input: z.object({ from: z.number(), to: z.number() }).refine(({ from, to }) => from < to && sinceMonth(from), "Not in the last month"),
    output: z.object({ opened: z.array(threadPrSchema), merged: z.array(threadPrSchema), open: z.array(threadPrSchema), unread: z.number() }),
  },
  /** Whether that day had runs and its report has not been opened yet. */
  reportWaiting: { input: recentDaySchema, output: z.object({ waiting: z.boolean() }), tags: () => ["report"] },
  /** Remembers that day as the last report opened: one number, which the next day's replaces. */
  reportOpened: { input: recentDaySchema, output: z.object({}) },
  /** Keys start with organize.repoKey(); each answer lists the thread's Claude Code subagents, oldest first. */
  subagents: {
    input: z.object({ keys: z.array(z.string().min(1).max(200)).max(500) }),
    output: z.record(z.string(), z.object({ agents: z.array(subagentSchema) })),
  },
  /**
   * The model a thread runs on now (its latest turn request) or a subagent ran on (its
   * transcript), with the catalog's name for it; read when the provider icon is hovered.
   */
  modelInfo: {
    input: z.object({
      threadId: z.string().regex(/^thr_[A-Za-z0-9]+$/),
      providerId: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/),
      subagentId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).optional(),
    }),
    output: z.object({
      model: z.string().nullable(),
      modelName: z.string().nullable(),
      reasoningLevel: z.string().nullable(),
      /** A subagent's type, e.g. "general-purpose agent". */
      agentType: z.string().nullable(),
    }),
  },
  /** One subagent's prompt, steps and report, looked up by ids only; agent is null when the thread has no such subagent. */
  subagentDetail: {
    input: z.object({
      threadId: z.string().regex(/^thr_[A-Za-z0-9]+$/),
      subagentId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
    }),
    output: z.object({
      agent: subagentSchema.nullable(),
      prompt: z.string().nullable(),
      steps: z.array(
        z.object({
          id: z.string(),
          kind: z.enum(["message", "command", "read", "edit", "image", "tool"]),
          icon: z.string(),
          verb: z.string(),
          text: z.string(),
          full: z.string().nullable(),
          about: z.string().nullable(),
          state: z.enum(["running", "done", "failed"]),
          startedAt: z.number(),
          ms: z.number().nullable(),
          lines: z.object({ added: z.number(), removed: z.number() }).nullable(),
          seq: z.number(),
        }),
      ),
      report: z.string().nullable(),
    }),
  },
  /** What one step looked at, changed or printed, read when it is on screen: an image, the diffs of an edit, a command's output, or a tool's input and answer. */
  stepContent: {
    input: z.object({
      threadId: z.string().regex(/^thr_[A-Za-z0-9]+$/),
      subagentId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
      stepId: z.string().min(1).max(200),
    }),
    output: z.object({
      /** `src` is a data URL, null when it can't be shown; `note` says why, or that the file is newer than the step. */
      image: z.object({ src: z.string().nullable(), note: z.enum(["missing", "unsupported", "too-large", "changed"]).nullable() }).nullable(),
      /** `placed`: its line numbers are the file's. `cut`: too long to send whole. */
      changes: z.array(z.object({ path: z.string(), patch: z.string(), placed: z.boolean(), cut: z.boolean() })),
      /** What a tool was given. */
      input: z.array(z.object({ name: z.string(), value: z.string() })),
      /** `cut`: only its end. */
      output: z.object({ text: z.string(), cut: z.boolean(), exitCode: z.number().nullable() }).nullable(),
    }),
  },
});

/** The part of bundled GitHub PR Status's `pullRequests` method this list reads. */
export const githubPrStatus = defineRpcContract({
  pullRequests: {
    input: z.object({ keys: z.array(z.string()) }),
    output: z.record(
      z.string(),
      z.discriminatedUnion("outcome", [
        z.object({ outcome: z.literal("available"), pullRequest: pullRequestSchema }),
        z.object({ outcome: z.literal("absent") }),
        z.object({ outcome: z.literal("unavailable"), message: z.string() }),
      ]),
    ),
  },
});
