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
