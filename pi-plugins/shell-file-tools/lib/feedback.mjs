import { createConnection } from 'node:net';
/** Optional feedback never changes the command's streams, results or exit code. */
export async function sendFeedback(event, env = process.env) {
  try {
    if (!env.PI_FILE_TOOLS_SOCKET || !env.PI_FILE_TOOLS_COMMAND_ID) return false;
    const payload = JSON.stringify({ ...event, command_id: env.PI_FILE_TOOLS_COMMAND_ID }) + '\n';
    const requested = Number(env.PI_FILE_TOOLS_FEEDBACK_TIMEOUT_MS ?? 250);
    const deadline = Number.isFinite(requested) && requested > 0 ? Math.min(requested, 10000) : 250;
    return await new Promise(resolve => {
      let socket, timer, finished = false, pending = '';
      const done = accepted => {
        if (finished) return;
        finished = true; clearTimeout(timer); socket?.destroy(); resolve(accepted);
      };
      timer = setTimeout(() => done(false), deadline);
      try {
        socket = createConnection(env.PI_FILE_TOOLS_SOCKET);
        socket.on('error', () => done(false));
        socket.on('close', () => done(false));
        socket.on('connect', () => socket.write(payload));
        socket.on('data', data => {
          pending += data.toString('utf8');
          if (pending.length > 4096) return done(false);
          const end = pending.indexOf('\n');
          if (end < 0) return;
          try {
            const ack = JSON.parse(pending.slice(0, end));
            done(ack.version === 1 && ack.event_id === event.event_id && ack.accepted === true);
          } catch { done(false); }
        });
      } catch { done(false); }
    });
  } catch { return false; }
}
