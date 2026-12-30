// bb-plugin-threads-manager backend: tells the sidebar which repo a thread
// worked in when it runs from a folder of many repos (a checkout with no
// branch), and which PRs it opened with `gh pr create` or the user linked in
// a message, by reading the thread's history. PR states come from GitHub through the gh login.
import { execFile } from "node:child_process";
import { open, readdir, stat, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { dayRecordSchema, githubPrStatus, MONTH_DAYS, rpcContract, type DayRecord, type PullRequest, type ThreadPr } from "./contract";
import {
  dayOf,
  asPatch,
  commandsOfLine,
  EMPTY_TRACE,
  createdPrUrls,
  currentStep,
  foldSubagentTrace,
  foldSubagents,
  inferRepo,
  linkedPrUrls,
  modelOfLine,
  promptOfLine,
  seenImage,
  readable,
  outputTail,
  parsePrUrl,
  prsKey,
  repoKey,
  recordOf,
  reportOf,
  scanKeyOfPrsKey,
  threadIdOfRepoKey,
  toPullRequest,
  usageOfLine,
  type ActivityItem,
  type CommandResult,
  type DayEvent,
  type DayThread,
  type RawPullRequest,
  type Snooze,
  type Subagent,
  type SubagentEvent,
  type SubagentStep,
  type Span,
  type Day,
  type SubagentTrace,
  type TraceEvent,
  type Usage,
  wholeOf,
  withReport,
} from "./organize";

// Delegations (Agent tool calls), the steps inside them, and their tasks; other items fail the
// parse or are skipped by foldSubagents. Strips tool inputs and outputs at the boundary.
const subagentEventSchema = z.object({
  seq: z.union([z.number(), z.string()]),
  type: z.string(),
  createdAt: z.number(),
  data: z.object({
    item: z.object({
      type: z.string(),
      id: z.string(),
      label: z.string().optional(),
      taskType: z.string().optional(),
      taskStatus: z.string().optional(),
      parentToolCallId: z.string().optional(),
      usage: z.object({ toolUses: z.number(), durationMs: z.number() }).optional(),
    }),
  }),
});

// A subagent's own items: steps, messages, its handback and task. Command output and file
// contents are dropped here; the trace shows bb's one-line summary of each step.
const traceEventSchema = z.object({
  type: z.string(),
  seq: z.coerce.number(),
  createdAt: z.number(),
  data: z.object({
    providerThreadId: z.string().optional(),
    item: z.object({
      type: z.string(),
      id: z.string(),
      parentToolCallId: z.string().optional(),
      status: z.string().optional(),
      text: z.string().optional(),
      tool: z.string().optional(),
      familyId: z.string().optional(),
      taskType: z.string().optional(),
      arguments: z.object({ message: z.unknown().optional() }).passthrough().optional(),
      command: z.string().optional(),
      path: z.string().optional(),
      changes: z.array(z.object({ path: z.string(), diff: z.string().optional() })).optional(),
      presentation: z
        .object({
          label: z.object({ pending: z.string().optional(), completed: z.string().optional() }).optional(),
          title: z.string().optional(),
          detail: z.string().optional(),
          icon: z.object({ glyph: z.string().optional() }).optional(),
        })
        .optional(),
    }),
  }),
});

/** What a command printed or a tool answered, read only for the one step that asks: traces are kept, and it can be long. */
const resultEventSchema = z.object({
  data: z.object({
    item: z.object({
      aggregatedOutput: z.string().nullish(),
      exitCode: z.number().nullish(),
      arguments: z.record(z.string(), z.unknown()).nullish(),
      result: z.unknown().optional(),
    }),
  }),
});

/** What a step's image may be: never SVG, which can carry a script. */
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const IMAGE_CAP_BYTES = 10_000_000;
const PATCH_CAP = 200_000;

/** Claude Code ids that name transcript folders and files; anything else is not looked up. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;
/** A transcript is read from the start until its prompt and model show, or this many bytes. */
const HEAD_READ_CAP = 2_000_000;

interface TranscriptHead {
  prompt: string | null;
  model: string | null;
}

const TRANSCRIPTS = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");

/**
 * Claude Code's own record of a subagent, to read only:
 * <claude dir>/projects/<project>/<sessionId>/subagents/agent-<agentId>.jsonl.
 * shortcut: only this machine's Claude Code directory is searched, so a thread that ran on
 * another host has none; read it through that host if remote threads need it.
 */
async function openTranscript(sessionId: string, agentId: string): Promise<FileHandle | null> {
  if (!SAFE_ID.test(sessionId) || !SAFE_ID.test(agentId)) return null;
  for (const dir of await readdir(TRANSCRIPTS).catch(() => [])) {
    const file = await open(join(TRANSCRIPTS, dir, sessionId, "subagents", `agent-${agentId}.jsonl`), "r").catch(() => null);
    if (file) return file;
  }
  return null;
}

/** The prompt a subagent got (the first message in its transcript) and the model it ran on (the first assistant line). */
async function readTranscriptHead(sessionId: string, agentId: string): Promise<TranscriptHead> {
  const none = { prompt: null, model: null };
  const file = await openTranscript(sessionId, agentId);
  if (!file) return none;
  try {
    const decoder = new StringDecoder("utf8");
    let rest = "";
    let prompt: string | null = null;
    let model: string | null = null;
    for (let size = 0; model === null && size < HEAD_READ_CAP; ) {
      const { bytesRead, buffer } = await file.read({ buffer: Buffer.alloc(65_536) });
      if (bytesRead === 0) break;
      size += bytesRead;
      const lines = (rest + decoder.write(buffer.subarray(0, bytesRead))).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        if ((model = modelOfLine(line)) !== null) break;
        // Lines about attachments can come before it.
        prompt ??= promptOfLine(line);
      }
    }
    return { prompt: prompt ?? promptOfLine(rest), model };
  } catch {
    return none;
  } finally {
    await file.close();
  }
}

const TAIL_BLOCK_BYTES = 4_000_000;
/** What the messages in a transcript used from `since` on. Its lines are in time order, so it is read from the end back only as far as that: a file can be hundreds of MB. */
async function readUsage(path: string, since: number): Promise<Usage[]> {
  const file = await open(path, "r");
  try {
    let start = (await file.stat()).size;
    const block = Buffer.allocUnsafe(Math.min(start, TAIL_BLOCK_BYTES));
    while (start > 0) {
      const size = Math.min(start, block.length);
      start -= size;
      await file.read(block, 0, size, start);
      const first = /"timestamp":"([^"]+)"/.exec(block.toString("latin1", 0, size))?.[1];
      if (first !== undefined && Date.parse(first) < since) break;
    }
    // A message has a line per part; the last one has all it used.
    const used = new Map<string, Usage>();
    let last: Usage | undefined;
    for await (const line of file.readLines({ start })) {
      const usage = usageOfLine(line);
      if (!usage) continue;
      if (usage.id === last?.id) usage.sinceLast = last.sinceLast;
      else if (last) usage.sinceLast = usage.at - last.at;
      last = usage;
      if (usage.at >= since) used.set(usage.id, usage);
    }
    return [...used.values()];
  } finally {
    await file.close();
  }
}

/** What Claude Code sessions used from `since` on, their subagents included; null when a session has no transcript on this machine. */
async function sessionUsage(sessionIds: Iterable<string>, since: number): Promise<Usage[] | null> {
  const paths: string[] = [];
  const dirs = await readdir(TRANSCRIPTS).catch(() => []);
  for (const id of sessionIds) {
    if (!SAFE_ID.test(id)) return null;
    let found = false;
    for (const dir of dirs) {
      const main = join(TRANSCRIPTS, dir, `${id}.jsonl`);
      const own = await stat(main).catch(() => null);
      if (!own) continue;
      found = true;
      if (own.mtimeMs >= since) paths.push(main);
      const agents = join(TRANSCRIPTS, dir, id, "subagents");
      for (const name of await readdir(agents, { recursive: true }).catch(() => [])) {
        const path = join(agents, name);
        if (name.endsWith(".jsonl") && ((await stat(path).catch(() => null))?.mtimeMs ?? 0) >= since) paths.push(path);
      }
    }
    if (!found) return null;
  }
  const usage: Usage[] = [];
  for (const path of paths) usage.push(...(await readUsage(path, since)));
  return usage;
}

/** What `seenImage` finds in a subagent's transcript, as a data URL. */
async function readSeenImage(sessionId: string, agentId: string, path: string, at: number): Promise<string | null> {
  const file = await openTranscript(sessionId, agentId);
  if (!file) return null;
  try {
    const image = await seenImage(file.readLines(), path, at);
    return image && IMAGE_TYPES.has(image.type) && image.data.length <= (IMAGE_CAP_BYTES * 4) / 3 ? `data:${image.type};base64,${image.data}` : null;
  } catch {
    return null;
  } finally {
    await file.close();
  }
}

/** What a subagent said each command is for, by the command, and how far its transcript was read. */
interface CommandNotes {
  read: number;
  about: Map<string, string>;
}
/** Reads on from where `notes` stopped: a running agent's transcript only grows. */
async function readCommandNotes(notes: CommandNotes, sessionId: string, agentId: string): Promise<void> {
  const file = await openTranscript(sessionId, agentId);
  if (!file) return;
  try {
    const from = notes.read;
    const { size } = await file.stat();
    if (size <= from) return;
    const { buffer, bytesRead } = await file.read({ buffer: Buffer.alloc(size - from), position: from });
    // Its last line may still be being written.
    const end = buffer.subarray(0, bytesRead).lastIndexOf("\n") + 1;
    for (const line of buffer.toString("utf8", 0, end).split("\n")) {
      for (const { command, about } of commandsOfLine(line)) notes.about.set(wholeOf(command), about);
    }
    notes.read = from + end;
  } catch {
    // Then its commands show without them.
  } finally {
    await file.close();
  }
}

// The settings a turn was requested with; the latest one says what the thread runs on now.
const turnRequestSchema = z.object({
  data: z.object({
    execution: z.object({ model: z.string().nullish(), reasoningLevel: z.string().nullish() }).optional(),
  }),
});
// The events a day's report is made of; everything else in them is dropped here.
const DAY_EVENTS = [
  "client/turn/requested",
  "turn/started",
  "turn/completed",
  "system/thread/interrupted",
  "system/interaction/lifecycle",
  "provider/error",
  "thread/tokenUsage/updated",
] as const;
const dayEventSchema = z.object({
  type: z.string(),
  createdAt: z.number(),
  scope: z.object({ turnId: z.string().optional() }),
  data: z.object({
    providerThreadId: z.string().nullish(),
    status: z.string().optional(),
    execution: z.object({ model: z.string().nullish() }).optional(),
    message: z.string().optional(),
    detail: z.string().optional(),
    willRetry: z.boolean().optional(),
    error: z.object({ message: z.string() }).optional(),
    tokenUsage: z
      .object({
        total: z.object({
          totalTokens: z.number(),
          outputTokens: z.number(),
          cachedInputTokens: z.number(),
          cacheReadInputTokens: z.number().optional(),
          cacheWriteInputTokens: z.number().optional(),
        }),
      })
      .optional(),
    interaction: z
      .object({
        id: z.string(),
        status: z.string(),
        payload: z.object({ kind: z.string(), title: z.string().nullish(), questions: z.array(z.object({ prompt: z.string() })).optional() }),
      })
      .optional(),
  }),
});
/** How much of a question or an error the report shows. */
const LINE_CHARS = 300;

/** How long a provider's model names are reused. */
const MODEL_NAMES_TTL_MS = 10 * 60_000;

interface CachedSubagents {
  /** The last event folded in. */
  seq: string | null;
  agents: Subagent[];
}

// Strips everything else (diff bodies included) at the boundary.
const eventSchema = z.object({
  item: z.object({
    type: z.string(),
    path: z.string().optional(),
    command: z.string().optional(),
    changes: z.array(z.object({ path: z.string() })).optional(),
  }),
});

/** Recent tool calls read per thread: pages of bb's maximum 100. */
const PAGE_SIZE = 100;
const PAGES = 3;

interface CachedRepo {
  key: string;
  repo: string | null;
}

// Finished commands only, without their other fields.
const commandSchema = z.object({
  item: z.object({
    type: z.literal("commandExecution"),
    command: z.string().optional(),
    aggregatedOutput: z.string().nullable().optional(),
  }),
});

// The user's own messages, text only; other senders (threads, bb) are not the user linking a PR.
const userMessageSchema = z.object({
  initiator: z.literal("user"),
  input: z.array(z.object({ text: z.string().optional() })),
});

/** A thread's history is read once from the start, then only what is new; this caps one call. */
const SCAN_PAGES = 40;
/** How long a PR's state is reused before GitHub is asked again. */
const PR_STATE_TTL_MS = 60_000;
const PR_FIELDS =
  "number title url headRefName state isDraft createdAt mergedAt mergeable additions deletions reviewDecision comments { totalCount } reviewThreads(first: 100) { totalCount nodes { isResolved } } commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 1) { checkRunCountsByState { state count } statusContextCountsByState { state count } } } } } }";

interface CachedPrs {
  /** The scan key the history was last read to the end for; null while a long read is unfinished. */
  key: string | null;
  seq: string | null;
  urls: string[];
  /** PRs linked in the user's messages. */
  linked: string[];
}

/** The gh login's token, or null when gh is missing or logged out. */
function ghToken(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "gh",
      ["auth", "token", "--hostname", "github.com"],
      {
        timeout: 10_000,
        // bb.app launched from the Dock may not have Homebrew on PATH.
        env: { ...process.env, PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin` },
      },
      (error, stdout) => resolve(error === null && stdout.trim() !== "" ? stdout.trim() : null),
    );
  });
}

/** One GraphQL request for up to 20 PRs; a PR the token cannot see comes back null. */
async function fetchPullRequests(token: string, urls: readonly string[]): Promise<(RawPullRequest | null)[]> {
  const parts = urls.map((url, i) => {
    const pr = parsePrUrl(url)!;
    return `p${i}: repository(owner: ${JSON.stringify(pr.owner)}, name: ${JSON.stringify(pr.repo)}) { pullRequest(number: ${pr.number}) { ${PR_FIELDS} } }`;
  });
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      authorization: `bearer ${token}`,
      "content-type": "application/json",
      "user-agent": "bb-threads-manager",
    },
    body: JSON.stringify({ query: `query { ${parts.join("\n")} }` }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`GitHub API returned ${res.status}`);
  const body = (await res.json()) as {
    data?: Record<string, { pullRequest: RawPullRequest | null } | null> | null;
  };
  return urls.map((_, i) => body.data?.[`p${i}`]?.pullRequest ?? null);
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    dailyReport: {
      type: "boolean",
      label: "Daily report",
      description: "What your agents did today, yesterday and over the last 30 days, with a line in the thread list each morning. When off, the page and the line are gone and no more days are saved.",
      default: true,
    },
  });
  settings.onChange(() => bb.rpc.experimental_invalidate(["report"]));

  async function repoFor(key: string, root: string | null): Promise<string | null> {
    const threadId = threadIdOfRepoKey(key);
    const cached = await bb.storage.kv.get<CachedRepo>(`repo:${threadId}`);
    if (cached?.key === key) return cached.repo;
    if (root === null) return cached?.repo ?? null;
    try {
      const items: ActivityItem[] = [];
      let beforeSeq: string | undefined;
      for (let page = 0; page < PAGES; page++) {
        const events = await bb.sdk.threads.events.list({
          threadId,
          types: ["item/started"],
          order: "desc",
          limit: String(PAGE_SIZE),
          ...(beforeSeq === undefined ? {} : { beforeSeq }),
        });
        for (const event of events) {
          const parsed = eventSchema.safeParse(event.data);
          if (parsed.success) items.push(parsed.data.item);
        }
        if (events.length < PAGE_SIZE) break;
        beforeSeq = String(events[events.length - 1]!.seq);
      }
      // A found repo outlives a turn that touched no paths.
      const repo = inferRepo(items, root) ?? cached?.repo ?? null;
      await bb.storage.kv.set(`repo:${threadId}`, { key, repo } satisfies CachedRepo);
      return repo;
    } catch (cause) {
      bb.log.warn(`repo lookup failed for ${threadId}: ${String(cause)}`);
      return cached?.repo ?? null;
    }
  }

  /** The PRs a thread created (`urls`) and those the user linked in a message, oldest first in each. */
  async function threadPrUrls(key: string, pages = SCAN_PAGES): Promise<Pick<CachedPrs, "urls" | "linked">> {
    const threadId = threadIdOfRepoKey(key);
    const scanKey = scanKeyOfPrsKey(key);
    // prs3: caches from before linked PRs were read start again from the first event.
    const cached = await bb.storage.kv.get<CachedPrs>(`prs3:${threadId}`);
    if (cached?.key === scanKey) return cached;
    let seq = cached?.seq ?? null;
    let reachedEnd = false;
    const results: CommandResult[] = [];
    const messages: string[] = [];
    try {
      for (let page = 0; page < pages && !reachedEnd; page++) {
        const events = await bb.sdk.threads.events.list({
          threadId,
          types: ["item/completed", "client/turn/requested"],
          order: "asc",
          limit: String(PAGE_SIZE),
          ...(seq === null ? {} : { afterSeq: seq }),
        });
        for (const event of events) {
          if (event.type === "client/turn/requested") {
            const message = userMessageSchema.safeParse(event.data);
            if (message.success) messages.push(...message.data.input.flatMap((part) => part.text ?? []));
            continue;
          }
          const parsed = commandSchema.safeParse(event.data);
          if (parsed.success) results.push(parsed.data.item);
        }
        if (events.length > 0) seq = String(events[events.length - 1]!.seq);
        reachedEnd = events.length < PAGE_SIZE;
      }
    } catch (cause) {
      bb.log.warn(`PR scan failed for ${threadId}: ${String(cause)}`);
      return cached ?? { urls: [], linked: [] };
    }
    const urls = [...(cached?.urls ?? [])];
    for (const url of createdPrUrls(results)) if (!urls.includes(url)) urls.push(url);
    const linked = [...(cached?.linked ?? [])];
    for (const url of linkedPrUrls(messages)) if (!linked.includes(url)) linked.push(url);
    const next: CachedPrs = { key: reachedEnd ? scanKey : null, seq, urls, linked };
    await bb.storage.kv.set(`prs3:${threadId}`, next);
    return next;
  }

  /**
   * A thread's subagents: its history is read once from the start, then only what is new.
   * Each call folds onto what it read, so two calls at once cannot count an event twice.
   */
  async function subagentsFor(threadId: string): Promise<Subagent[]> {
    const cached = await bb.storage.kv.get<CachedSubagents>(`subagents2:${threadId}`);
    let seq = cached?.seq ?? null;
    const events: SubagentEvent[] = [];
    try {
      for (let page = 0; page < SCAN_PAGES; page++) {
        const batch = await bb.sdk.threads.events.list({
          threadId,
          types: ["item/started", "item/backgroundTask/completed"],
          order: "asc",
          limit: String(PAGE_SIZE),
          ...(seq === null ? {} : { afterSeq: seq }),
        });
        for (const event of batch) {
          const parsed = subagentEventSchema.safeParse(event);
          if (parsed.success) {
            const { seq: eventSeq, type, createdAt, data } = parsed.data;
            events.push({ seq: Number(eventSeq), type, at: createdAt, item: data.item });
          }
        }
        if (batch.length > 0) seq = String(batch[batch.length - 1]!.seq);
        if (batch.length < PAGE_SIZE) break;
      }
    } catch (cause) {
      bb.log.warn(`subagent scan failed for ${threadId}: ${String(cause)}`);
      return cached?.agents ?? [];
    }
    const agents = foldSubagents(cached?.agents ?? [], events);
    await bb.storage.kv.set(`subagents2:${threadId}`, { seq, agents } satisfies CachedSubagents);
    return agents;
  }

  /**
   * Subagent traces read so far, by thread and subagent. Each read continues after the last
   * event read and stops at the subagent's end, so a finished one is never read again.
   */
  const traces = new Map<string, { seq: string; trace: SubagentTrace; ended: boolean }>();
  // Transcript heads by session/agent; kept once complete or once the subagent finished.
  const heads = new Map<string, TranscriptHead>();
  async function headFor(sessionId: string, agentId: string, finished: boolean): Promise<TranscriptHead> {
    const key = `${sessionId}/${agentId}`;
    const cached = heads.get(key);
    if (cached) return cached;
    const head = await readTranscriptHead(sessionId, agentId);
    // Claude Code may not have written all of it yet.
    if ((head.prompt !== null && head.model !== null) || finished) heads.set(key, head);
    return head;
  }

  const commandNotes = new Map<string, CommandNotes>();
  /** The steps, each command with what the subagent said it is for. */
  async function withNotes(steps: SubagentStep[], sessionId: string, agentId: string): Promise<SubagentStep[]> {
    const key = `${sessionId}/${agentId}`;
    const notes = commandNotes.get(key) ?? { read: 0, about: new Map<string, string>() };
    commandNotes.set(key, notes);
    const noted = () => steps.map((step) => (step.kind === "command" ? { ...step, about: notes.about.get(step.full ?? step.text) ?? null } : step));
    const known = noted();
    if (!known.some((step) => step.kind === "command" && step.about === null)) return known;
    await readCommandNotes(notes, sessionId, agentId);
    return noted();
  }

  /** Where a subagent's transcript is, and its agent type, from the events right after its start. */
  const identities = new Map<string, { sessionId: string | null; agentId: string | null; agentType: string | null }>();
  async function identityOf(threadId: string, agent: Subagent) {
    const key = `${threadId}:${agent.id}`;
    const cached = identities.get(key);
    if (cached?.agentId) return cached;
    const found = { sessionId: null as string | null, agentId: null as string | null, agentType: null as string | null };
    try {
      const batch = await bb.sdk.threads.events.list({
        threadId,
        types: ["item/started"],
        order: "asc",
        limit: "20",
        afterSeq: String(agent.seq - 1),
      });
      for (const event of batch) {
        const parsed = traceEventSchema.safeParse(event);
        if (!parsed.success) continue;
        const { item, providerThreadId } = parsed.data.data;
        if (item.type === "delegation" && item.id === agent.id) found.agentType = item.presentation?.detail ?? null;
        if (item.type === "backgroundTask" && item.taskType === "local_agent" && item.parentToolCallId === agent.id) {
          found.agentId = item.familyId ?? null;
          found.sessionId = providerThreadId ?? null;
        }
      }
    } catch (cause) {
      bb.log.warn(`subagent lookup failed for ${threadId}: ${String(cause)}`);
    }
    identities.set(key, found);
    return found;
  }

  const modelNames = new Map<string, { at: number; names: Map<string, string> }>();
  /** A model's display name ("Opus 5.5") from its provider's catalog; null when it is not listed. */
  async function modelNameOf(providerId: string, model: string): Promise<string | null> {
    let entry = modelNames.get(providerId);
    if (entry === undefined || entry.at < Date.now() - MODEL_NAMES_TTL_MS) {
      const names = new Map<string, string>();
      try {
        for (const m of (await bb.sdk.providers.models({ providerId })).models) names.set(m.id, m.displayName);
      } catch (cause) {
        bb.log.warn(`model names failed for ${providerId}: ${String(cause)}`);
      }
      entry = { at: Date.now(), names };
      modelNames.set(providerId, entry);
    }
    return entry.names.get(model) ?? null;
  }
  async function traceFor(threadId: string, agent: Subagent): Promise<SubagentTrace> {
    const key = `${threadId}:${agent.id}`;
    const cached = traces.get(key);
    if (cached?.ended) return cached.trace;
    let seq = cached?.seq ?? String(agent.seq - 1);
    let trace = cached?.trace ?? EMPTY_TRACE;
    let ended = false;
    try {
      for (let page = 0; page < SCAN_PAGES && !ended; page++) {
        const batch = await bb.sdk.threads.events.list({
          threadId,
          types: ["item/started", "item/completed", "item/backgroundTask/completed"],
          order: "asc",
          limit: String(PAGE_SIZE),
          afterSeq: seq,
        });
        const events: TraceEvent[] = [];
        for (const event of batch) {
          const parsed = traceEventSchema.safeParse(event);
          if (!parsed.success) continue;
          const { item, providerThreadId } = parsed.data.data;
          events.push({ seq: parsed.data.seq, type: parsed.data.type, at: parsed.data.createdAt, sessionId: providerThreadId, item });
          // Its task's completion is the subagent's last event.
          if (parsed.data.type === "item/backgroundTask/completed" && item.parentToolCallId === agent.id) ended = true;
        }
        trace = foldSubagentTrace(trace, agent.id, events);
        if (batch.length > 0) seq = String(batch[batch.length - 1]!.seq);
        if (batch.length < PAGE_SIZE) break;
      }
    } catch (cause) {
      bb.log.warn(`subagent trace failed for ${threadId}: ${String(cause)}`);
      return cached?.trace ?? EMPTY_TRACE;
    }
    traces.delete(key);
    traces.set(key, { seq, trace, ended });
    if (traces.size > 50) traces.delete(traces.keys().next().value!);
    return trace;
  }

  /**
   * An image a subagent looked at `seenAt`: as it saw it, or else the file as it is now. Its path is
   * from the thread's history, and it is on the thread's machine.
   */
  async function imageOf(threadId: string, { sessionId, agentId }: SubagentTrace, path: string, seenAt: number) {
    const seen = sessionId && agentId ? await readSeenImage(sessionId, agentId, path, seenAt) : null;
    if (seen) return { src: seen, note: null };
    const [thread] = await bb.sdk.threads.list({ threadIds: [threadId], includeHidden: true, limit: 1 });
    try {
      const file = await bb.sdk.files.read({ path, hostId: thread?.environmentHostId ?? undefined });
      if (!IMAGE_TYPES.has(file.mimeType ?? "") || file.contentEncoding !== "base64") return { src: null, note: "unsupported" as const };
      if (file.sizeBytes > IMAGE_CAP_BYTES) return { src: null, note: "too-large" as const };
      // Agents write their screenshots over the last ones.
      const changed = (file.modifiedAtMs ?? 0) > seenAt + 1_000;
      return { src: `data:${file.mimeType};base64,${file.content}`, note: changed ? ("changed" as const) : null };
    } catch (cause) {
      if ((cause as { code?: unknown }).code === "ENOENT") return { src: null, note: "missing" as const };
      throw cause;
    }
  }

  const prStates = new Map<string, { at: number; pr: PullRequest }>();
  async function pullRequestsFor(urls: readonly string[]): Promise<Map<string, PullRequest>> {
    const now = Date.now();
    const stale = urls.filter((url) => (prStates.get(url)?.at ?? 0) < now - PR_STATE_TTL_MS);
    const token = stale.length > 0 ? await ghToken() : null;
    if (stale.length > 0 && token === null) bb.log.warn("gh is missing or logged out; PR states show as unknown");
    for (let i = 0; i < stale.length; i += 20) {
      const chunk = stale.slice(i, i + 20);
      let raws: (RawPullRequest | null)[] = [];
      if (token !== null) {
        try {
          raws = await fetchPullRequests(token, chunk);
        } catch (cause) {
          bb.log.warn(`PR lookup failed: ${String(cause)}`);
        }
      }
      chunk.forEach((url, j) => prStates.set(url, { at: now, pr: toPullRequest(url, raws[j] ?? null) }));
    }
    return new Map(urls.map((url) => [url, prStates.get(url)!.pr]));
  }

  type ListedThread = Awaited<ReturnType<typeof bb.sdk.threads.list>>[number];
  /** Every thread bb still has: archived and hidden ones, and agents, spend tokens too. */
  async function allThreads(): Promise<ListedThread[]> {
    const threads: ListedThread[] = [];
    for (;;) {
      const page = await bb.sdk.threads.list({ includeHidden: true, limit: 200, offset: threads.length });
      threads.push(...page);
      if (page.length < 200) return threads;
    }
  }
  /** A thread's `updatedAt` moves with every event, so an older one did nothing since. */
  const activeSince = (thread: ListedThread, since: number) => thread.updatedAt >= since || thread.status !== "idle";
  const nameOf = (thread: ListedThread) => thread.title ?? thread.titleFallback ?? "Untitled";

  /** A thread's events for the report since `since`, oldest first, back to the start of the run that was going then; and its provider sessions. */
  async function dayEvents(threadId: string, since: number): Promise<{ events: DayEvent[]; sessions: Set<string> }> {
    const events: DayEvent[] = [];
    const sessions = new Set<string>();
    let beforeSeq: string | undefined;
    // The request before a run names its model.
    let earlierRun = false;
    for (let enough = false; !enough; ) {
      const page = await bb.sdk.threads.events.list({
        threadId,
        types: [...DAY_EVENTS],
        order: "desc",
        limit: String(PAGE_SIZE),
        ...(beforeSeq === undefined ? {} : { beforeSeq }),
      });
      for (const row of page) {
        const parsed = dayEventSchema.safeParse(row);
        if (!parsed.success) continue;
        const { type, createdAt: at, scope, data } = parsed.data;
        if (data.providerThreadId) sessions.add(data.providerThreadId);
        const ask = data.interaction;
        events.push({
          type,
          at,
          turnId: scope.turnId ?? null,
          status: data.status,
          model: data.execution?.model ?? undefined,
          error: type === "provider/error" && !data.willRetry ? (data.detail ?? data.message)?.slice(0, LINE_CHARS) : data.error?.message.slice(0, LINE_CHARS),
          total: data.tokenUsage?.total,
          ask: ask && {
            id: ask.id,
            status: ask.status,
            text: (ask.payload.questions?.[0]?.prompt ?? ask.payload.title ?? (ask.payload.kind === "approval" ? "Asked for your approval" : "Asked you a question")).slice(0, LINE_CHARS),
          },
        });
        if (earlierRun && type === "client/turn/requested") {
          enough = true;
          break;
        }
        earlierRun ||= type === "turn/started" && at < since;
      }
      if (page.length < PAGE_SIZE) break;
      beforeSeq = String(page[page.length - 1]!.seq);
    }
    return { events: events.reverse(), sessions };
  }

  /** Project ids to names; a thread in a folder of many repos goes under its repo instead, as in the thread list. */
  async function placesOf(threads: readonly ListedThread[]): Promise<Map<string, string>> {
    const projects = new Map((await bb.sdk.projects.list({ includePersonal: true })).map((project) => [project.id, project.name]));
    const places = await Promise.all(
      threads.map(async (thread) => {
        const manyRepos = thread.environmentPath != null && thread.environmentBranchName === null;
        const repo = manyRepos ? await repoFor(repoKey(thread), thread.environmentPath) : null;
        return [thread.id, repo ?? projects.get(thread.projectId) ?? "Other"] as const;
      }),
    );
    return new Map(places);
  }

  /** The threads as the report takes them in, with what they did from `span` on, and the names of the models they used. */
  async function readThreads(span: Span): Promise<{ read: DayThread[]; names: Map<string, string> }> {
    // A thread that waits for an answer now is read even when it came after the day, for its question.
    const threads = (await allThreads()).filter((thread) => activeSince(thread, span.from) && (thread.createdAt < span.to || thread.hasPendingInteraction));
    const places = await placesOf(threads);
    const read = await Promise.all(
      threads.map(async (thread): Promise<DayThread> => {
        const { events, sessions } = await dayEvents(thread.id, span.from);
        return {
          id: thread.id,
          title: nameOf(thread),
          project: places.get(thread.id)!,
          createdAt: thread.createdAt,
          byAgent: thread.parentThreadId !== null || thread.originPluginId !== null,
          status: thread.status,
          statusChangedAt: thread.statusChangedAt,
          events,
          usage: thread.providerId === "claude-code" && sessions.size > 0 ? await sessionUsage(sessions, span.from) : null,
        };
      }),
    );
    const names = new Map<string, string>();
    const used = threads.flatMap((thread, i) => [...read[i]!.events.flatMap((e) => e.model ?? []), ...(read[i]!.usage ?? []).map((u) => u.model)].map((model) => [model, thread.providerId] as const));
    for (const [model, providerId] of new Map(used)) {
      const name = await modelNameOf(providerId, model);
      if (name) names.set(model, name);
    }
    return { read, names };
  }

  async function dayReport(day: Span) {
    const { read, names } = await readThreads(day);
    return reportOf(read, day, Date.now(), names);
  }

  /** One row per finished day, by its date. Nothing else of a report is stored, but OPENED. */
  const DAY = "day:";
  async function dropOldDays() {
    const oldest = dayOf(Date.now(), MONTH_DAYS).date;
    for (const key of await bb.storage.kv.list(DAY)) if (key.slice(DAY.length) < oldest) await bb.storage.kv.delete(key);
  }
  // Also when bb was closed on the day a record was due to go.
  void dropOldDays().catch((cause) => bb.log.warn(`old day records were not deleted: ${String(cause)}`));

  /** The days' records: the kept ones, and the others from one pass over the history, which keeps those that are over. */
  async function recordsOf(days: readonly Day[]): Promise<DayRecord[]> {
    const now = Date.now();
    const records = new Map<string, DayRecord>();
    for (const { date, to } of days) {
      const kept = to <= now ? dayRecordSchema.safeParse(await bb.storage.kv.get(DAY + date)) : null;
      if (kept?.success) records.set(date, kept.data);
    }
    const missing = days.filter(({ date }) => !records.has(date));
    if (missing.length > 0) {
      const span = { from: Math.min(...missing.map((day) => day.from)), to: Math.max(...missing.map((day) => day.to)) };
      const { read, names } = await readThreads(span);
      for (const day of missing) {
        const record = recordOf(day.date, reportOf(read, day, now, names));
        records.set(day.date, record);
        if (day.to <= now) await bb.storage.kv.set(DAY + day.date, record);
      }
      await dropOldDays();
    }
    return days.map(({ date }) => records.get(date)!);
  }
  // One at a time: a second window then finds what the first one kept.
  let lastRecords: Promise<unknown> = Promise.resolve();
  const recordsInTurn = (days: readonly Day[]) => {
    const next = lastRecords.then(() => recordsOf(days));
    lastRecords = next.catch(() => {});
    return next;
  };

  async function month({ days }: { days: Day[] }) {
    const records = await recordsInTurn(days);
    const ids = new Set(records.flatMap((record) => record.threads.map((thread) => thread.id)));
    return { days: records, titles: Object.fromEntries((await allThreads()).filter((thread) => ids.has(thread.id)).map((thread) => [thread.id, nameOf(thread)])) };
  }

  /** The PRs on the branches of worktree threads, by environment, as bb's own GitHub plugin has them; none while that is off. */
  async function branchPrs(environmentIds: string[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    if (environmentIds.length === 0) return found;
    try {
      const rows = await bb.sdk.plugins.callRpc({
        pluginId: "bb--github-pr-status",
        method: "pullRequests",
        input: { keys: environmentIds },
        outputSchema: githubPrStatus.pullRequests.output,
      });
      for (const [id, row] of Object.entries(rows)) if (row.outcome === "available") found.set(id, row.pullRequest.url);
    } catch (cause) {
      bb.log.warn(`branch PR lookup failed: ${String(cause)}`);
    }
    return found;
  }

  async function dayPrs(day: Span) {
    // A PR can be merged long after its thread went quiet, so every thread still in the list counts.
    const threads = (await allThreads()).filter((thread) => thread.archivedAt === null || activeSince(thread, day.from));
    const branchOf = (thread: ListedThread) => (thread.environmentIsWorktree && thread.environmentBranchName && thread.archivedAt === null ? thread.environmentId : null);
    const onBranch = await branchPrs([...new Set(threads.flatMap((thread) => branchOf(thread) ?? []))]);
    const madeBy = new Map<string, ListedThread>();
    for (const thread of threads.sort((a, b) => a.createdAt - b.createdAt)) {
      // To the end at once: a count of merged PRs cannot fill in bit by bit.
      const { urls } = await threadPrUrls(prsKey(thread, 0), Infinity);
      const branch = onBranch.get(branchOf(thread) ?? "");
      for (const url of branch ? [...urls, branch] : urls) if (parsePrUrl(url) && !madeBy.has(url)) madeBy.set(url, thread);
    }
    const states = await pullRequestsFor([...madeBy.keys()]);
    const lines = [...madeBy].map(([url, thread]) => ({ threadId: thread.id, title: nameOf(thread), pr: states.get(url)! }) satisfies ThreadPr);
    const that = (at: number | undefined) => at !== undefined && at >= day.from && at < day.to;
    const archived = new Set(threads.flatMap((thread) => (thread.archivedAt === null ? [] : thread.id)));
    return {
      opened: lines.filter(({ pr }) => that(pr.openedAt)),
      merged: lines.filter(({ pr }) => that(pr.mergedAt)),
      open: lines.filter(({ threadId, pr }) => (pr.state === "open" || pr.state === "draft") && !archived.has(threadId)),
      unread: lines.filter(({ pr }) => pr.state === "unknown").length,
    };
  }

  /** The start of the last day whose report was opened. */
  const OPENED = "reportOpened";
  async function reportWaiting(day: Day): Promise<boolean> {
    if (!(await settings.get()).dailyReport) {
      // The days kept before still go when they are due.
      await dropOldDays();
      return false;
    }
    // The list asks this every morning, so a day is kept before its threads or transcripts can be deleted.
    if (day.to <= Date.now()) void recordsInTurn([day]).catch((cause) => bb.log.warn(`${day.date} was not kept: ${String(cause)}`));
    if ((await bb.storage.kv.get<number>(OPENED)) === day.from) return false;
    for (const thread of await allThreads()) {
      if (!activeSince(thread, day.from) || thread.createdAt >= day.to) continue;
      const { events } = await dayEvents(thread.id, day.from);
      if (events.some((event) => event.type === "turn/started" && event.at >= day.from && event.at < day.to)) return true;
    }
    return false;
  }

  // One row per thread, so two snoozes at once cannot overwrite each other.
  const SNOOZE = "snooze:";
  bb.events.on("thread.deleted", ({ thread }) => bb.storage.kv.delete(SNOOZE + thread.id));

  bb.rpc.register(rpcContract, {
    snoozes: async () => {
      const result: Record<string, Snooze> = {};
      for (const key of await bb.storage.kv.list(SNOOZE)) {
        const snooze = await bb.storage.kv.get<Snooze>(key);
        if (snooze) result[key.slice(SNOOZE.length)] = snooze;
      }
      return result;
    },
    snooze: async ({ threadIds, until }) => {
      const at = Date.now();
      for (const id of threadIds) await bb.storage.kv.set(SNOOZE + id, { at, until } satisfies Snooze);
      bb.rpc.experimental_invalidate(["snoozes"]);
      return {};
    },
    wake: async ({ threadIds }) => {
      for (const id of threadIds) await bb.storage.kv.delete(SNOOZE + id);
      bb.rpc.experimental_invalidate(["snoozes"]);
      return {};
    },
    steps: async ({ keys }) => {
      const stepOf = async (key: string): Promise<string | null> => {
        const threadId = scanKeyOfPrsKey(key);
        try {
          const events = await bb.sdk.threads.events.list({ threadId, types: ["item/started"], order: "desc", limit: "5" });
          for (const event of events) {
            const parsed = traceEventSchema.safeParse(event);
            // A subagent's steps show on its own row.
            if (!parsed.success || parsed.data.data.item.parentToolCallId) continue;
            const step = currentStep(parsed.data.data.item);
            if (step) return step;
          }
        } catch (cause) {
          bb.log.warn(`step lookup failed for ${threadId}: ${String(cause)}`);
        }
        return null;
      };
      return Object.fromEntries(await Promise.all(keys.map(async (key) => [key, { step: await stepOf(key) }] as const)));
    },
    subagentDetail: async ({ threadId, subagentId }) => {
      const agent = (await subagentsFor(threadId)).find((a) => a.id === subagentId) ?? null;
      if (agent === null) return { agent: null, prompt: null, steps: [], report: null };
      const trace = withReport(await traceFor(threadId, agent), agent.state === "done" || agent.state === "failed");
      const finished = agent.state === "done" || agent.state === "failed";
      const { sessionId, agentId, steps, report } = trace;
      if (sessionId === null || agentId === null) return { agent, prompt: null, steps, report };
      const { prompt } = await headFor(sessionId, agentId, finished);
      return { agent, prompt, steps: await withNotes(steps, sessionId, agentId), report };
    },
    stepContent: async ({ threadId, subagentId, stepId }) => {
      const agent = (await subagentsFor(threadId)).find((a) => a.id === subagentId);
      const trace = agent ? await traceFor(threadId, agent) : EMPTY_TRACE;
      const step = trace.steps.find((s) => s.id === stepId);
      const nothing = { image: null, changes: [], input: [], output: null };
      if (!step || step.kind === "message" || step.kind === "read") return nothing;
      const [event] = await bb.sdk.threads.events.list({
        threadId,
        types: ["item/started", "item/completed"],
        order: "asc",
        limit: "1",
        afterSeq: String(step.seq - 1),
      });
      const item = traceEventSchema.safeParse(event).data?.data.item;
      if (item?.id !== stepId) return nothing;
      if (step.kind === "image") return { ...nothing, image: item.path ? await imageOf(threadId, trace, item.path, step.startedAt) : null };
      if (step.kind === "command" || step.kind === "tool") {
        const ran = resultEventSchema.safeParse(event).data?.data.item;
        return {
          ...nothing,
          input: Object.entries(ran?.arguments ?? {}).map(([name, value]) => ({ name, value: wholeOf(readable(value)) })),
          output: { ...outputTail(ran?.aggregatedOutput ?? readable(ran?.result)), exitCode: ran?.exitCode ?? null },
        };
      }
      return {
        ...nothing,
        changes: (item.changes ?? []).flatMap(({ path, diff }) => {
          if (!diff) return [];
          const cut = diff.length > PATCH_CAP;
          return [{ path, cut, ...asPatch(cut ? diff.slice(0, diff.lastIndexOf("\n", PATCH_CAP)) : diff) }];
        }),
      };
    },
    modelInfo: async ({ threadId, providerId, subagentId }) => {
      let model: string | null = null;
      let reasoningLevel: string | null = null;
      let agentType: string | null = null;
      if (subagentId === undefined) {
        const [latest] = await bb.sdk.threads.events.list({ threadId, types: ["client/turn/requested"], order: "desc", limit: "1" });
        const execution = turnRequestSchema.safeParse(latest).data?.data.execution;
        model = execution?.model ?? null;
        reasoningLevel = execution?.reasoningLevel ?? null;
      } else {
        const agent = (await subagentsFor(threadId)).find((a) => a.id === subagentId);
        if (agent !== undefined) {
          const identity = await identityOf(threadId, agent);
          agentType = identity.agentType;
          if (identity.sessionId !== null && identity.agentId !== null) {
            model = (await headFor(identity.sessionId, identity.agentId, agent.state === "done" || agent.state === "failed")).model;
          }
        }
      }
      return { model, modelName: model === null ? null : await modelNameOf(providerId, model), reasoningLevel, agentType };
    },
    subagents: async ({ keys }) => {
      const result: Record<string, { agents: Subagent[] }> = {};
      for (const key of keys) result[key] = { agents: await subagentsFor(threadIdOfRepoKey(key)) };
      return result;
    },
    threadPrs: async ({ keys }) => {
      const created = new Map<string, string[]>();
      for (const key of keys) {
        const { urls, linked } = await threadPrUrls(key);
        // Linked come first so the app, which lists newest first, puts PRs made here ahead.
        created.set(key, [...linked.filter((url) => !urls.includes(url)), ...urls]);
      }
      const states = await pullRequestsFor([...new Set([...created.values()].flat())]);
      return Object.fromEntries(
        keys.map((key) => [key, { prs: created.get(key)!.map((url) => states.get(url)!) }]),
      );
    },
    prDetails: async ({ keys }) => {
      // Keys come from the app: only real PR links reach GitHub.
      const urlOf = (key: string) => scanKeyOfPrsKey(key);
      const urls = [...new Set(keys.map(urlOf).filter((url) => parsePrUrl(url) !== null))];
      const states = await pullRequestsFor(urls);
      return Object.fromEntries(
        keys.flatMap((key) => {
          const pr = states.get(urlOf(key));
          return pr ? [[key, { pr }]] : [];
        }),
      );
    },
    dayReport,
    month,
    dayPrs,
    reportWaiting: async (day) => ({ waiting: await reportWaiting(day) }),
    reportOpened: async ({ from }) => {
      await bb.storage.kv.set(OPENED, from);
      bb.rpc.experimental_invalidate(["report"]);
      return {};
    },
    repos: async ({ keys }) => {
      const threadIds = [...new Set(keys.map(threadIdOfRepoKey))];
      const roots = new Map<string, string | null>();
      for (let i = 0; i < threadIds.length; i += 200) {
        const threads = await bb.sdk.threads.list({
          threadIds: threadIds.slice(i, i + 200),
          includeHidden: true,
          limit: 200,
        });
        for (const thread of threads) roots.set(thread.id, thread.environmentPath ?? null);
      }
      const result: Record<string, { repo: string | null }> = {};
      for (const key of keys) {
        result[key] = { repo: await repoFor(key, roots.get(threadIdOfRepoKey(key)) ?? null) };
      }
      return result;
    },
  });
}
