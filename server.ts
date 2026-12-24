// bb-plugin-threads-manager backend: tells the sidebar which repo a thread
// worked in when it runs from a folder of many repos (a checkout with no
// branch), and which PRs it opened with `gh pr create` or the user linked in
// a message, by reading the thread's history. PR states come from GitHub through the gh login.
import { execFile } from "node:child_process";
import { open, readdir, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { rpcContract, type PullRequest } from "./contract";
import {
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
  scanKeyOfPrsKey,
  threadIdOfRepoKey,
  toPullRequest,
  type ActivityItem,
  type CommandResult,
  type RawPullRequest,
  type Snooze,
  type Subagent,
  type SubagentEvent,
  type SubagentStep,
  type SubagentTrace,
  type TraceEvent,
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

/**
 * Claude Code's own record of a subagent, to read only:
 * <claude dir>/projects/<project>/<sessionId>/subagents/agent-<agentId>.jsonl.
 * shortcut: only this machine's Claude Code directory is searched, so a thread that ran on
 * another host has none; read it through that host if remote threads need it.
 */
async function openTranscript(sessionId: string, agentId: string): Promise<FileHandle | null> {
  if (!SAFE_ID.test(sessionId) || !SAFE_ID.test(agentId)) return null;
  const projects = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");
  for (const dir of await readdir(projects).catch(() => [])) {
    const file = await open(join(projects, dir, sessionId, "subagents", `agent-${agentId}.jsonl`), "r").catch(() => null);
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
  "number title url headRefName state isDraft mergeable additions deletions reviewDecision comments { totalCount } reviewThreads(first: 100) { totalCount nodes { isResolved } } commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 1) { checkRunCountsByState { state count } statusContextCountsByState { state count } } } } } }";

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

  /**
   * The PRs a thread created, then those the user linked in a message, oldest first in each;
   * linked come first so the app, which lists newest first, puts PRs made here ahead.
   */
  async function threadPrUrls(key: string): Promise<string[]> {
    const threadId = threadIdOfRepoKey(key);
    const scanKey = scanKeyOfPrsKey(key);
    // prs3: caches from before linked PRs were read start again from the first event.
    const cached = await bb.storage.kv.get<CachedPrs>(`prs3:${threadId}`);
    const listed = (prs: CachedPrs) => [...prs.linked.filter((url) => !prs.urls.includes(url)), ...prs.urls];
    if (cached?.key === scanKey) return listed(cached);
    let seq = cached?.seq ?? null;
    let reachedEnd = false;
    const results: CommandResult[] = [];
    const messages: string[] = [];
    try {
      for (let page = 0; page < SCAN_PAGES && !reachedEnd; page++) {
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
      return cached ? listed(cached) : [];
    }
    const urls = [...(cached?.urls ?? [])];
    for (const url of createdPrUrls(results)) if (!urls.includes(url)) urls.push(url);
    const linked = [...(cached?.linked ?? [])];
    for (const url of linkedPrUrls(messages)) if (!linked.includes(url)) linked.push(url);
    const next: CachedPrs = { key: reachedEnd ? scanKey : null, seq, urls, linked };
    await bb.storage.kv.set(`prs3:${threadId}`, next);
    return listed(next);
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
      for (const key of keys) created.set(key, await threadPrUrls(key));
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
