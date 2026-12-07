// Runs under the bundled standalone Node 24 (DeepSeek Harness refuses
// Electron's embedded Node). Talks to the Electron main process over the
// fork IPC channel and drives one DeepSeekHarness instance.
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const send = (message) => process.send?.(message);

const appDir = process.env.DBDRAFT_AI_APP_DIR;
const requireFromApp = createRequire(path.join(appDir, 'package.json'));
const { DeepSeekHarness } = await import(
    pathToFileURL(requireFromApp.resolve('@deepseek-ai/dsh-sdk-client')).href
);

const MAX_RESULT_TEXT = 4000;

let harness = null;
const sessions = new Map();

const textOf = (content) =>
    Array.isArray(content)
        ? content
              .filter((block) => block?.type === 'text')
              .map((block) => block.text)
              .join('')
        : typeof content === 'string'
          ? content
          : '';

/** Keeps only what the chat panel renders; raw streams stay in the runtime. */
function compactEvent(event) {
    const data = event?.data ?? {};
    switch (event?.type) {
        case 'assistant/message':
            return {
                type: 'assistant',
                step: data.step,
                text: textOf(data.message?.content),
                reasoning: Array.isArray(data.message?.content)
                    ? data.message.content
                          .filter((block) => block?.type === 'reasoning')
                          .map((block) => block.text)
                          .join('')
                    : '',
                interrupted: !!data.interrupted,
            };
        case 'tool/call':
            return {
                type: 'tool-call',
                callId: data.callId,
                name: data.name,
                arguments: String(data.arguments ?? '').slice(0, 20000),
            };
        case 'tool/result':
            return {
                type: 'tool-result',
                callId: data.message?.toolCallId,
                isError: !!data.message?.isError,
                text: textOf(data.message?.content).slice(0, MAX_RESULT_TEXT),
                reason: data.error?.reason,
            };
        case 'turn/end':
            return { type: 'turn-end', reason: data.reason?.kind ?? null };
        case 'compaction/summary':
            return { type: 'compaction' };
        default:
            return null;
    }
}

async function init(options) {
    const started = Date.now();
    harness = new DeepSeekHarness({ ...options, env: process.env });
    await harness.start();
    send({ type: 'ready', ms: Date.now() - started });
}

async function sessionFor(sessionId) {
    if (sessionId && sessions.has(sessionId)) {
        return { session: sessions.get(sessionId), resumeFailed: false };
    }
    let session = null;
    if (sessionId) {
        try {
            session = await harness.resumeSession(sessionId);
        } catch {
            session = null;
        }
    }
    const resumeFailed = !!sessionId && !session;
    session ??= harness.session();
    sessions.set(session.id, session);
    return { session, resumeFailed };
}

async function run({ runId, sessionId, content }) {
    try {
        const { session, resumeFailed } = await sessionFor(sessionId);
        send({ type: 'session', runId, sessionId: session.id, resumeFailed });
        const result = await session.run(content, {
            onNotification: (notification) => {
                if (notification.method !== 'session.event') return;
                if (notification.params?.sessionId !== session.id) return;
                const compact = compactEvent(notification.params.event);
                if (compact) send({ type: 'event', runId, event: compact });
            },
        });
        send({
            type: 'done',
            runId,
            sessionId: session.id,
            finishReason: result.finishReason,
            finalResponse: result.finalResponse,
        });
    } catch (error) {
        send({
            type: 'run-error',
            runId,
            error: String(error?.message ?? error),
        });
    }
}

async function shutdown() {
    try {
        await harness?.close();
    } finally {
        process.exit(0);
    }
}

process.on('message', (message) => {
    switch (message?.type) {
        case 'init':
            init(message.options).catch((error) => {
                send({
                    type: 'init-error',
                    error: String(error?.message ?? error),
                });
            });
            break;
        case 'run':
            run(message);
            break;
        case 'close':
            shutdown();
            break;
        default:
            break;
    }
});

process.on('disconnect', shutdown);
send({ type: 'loaded' });
