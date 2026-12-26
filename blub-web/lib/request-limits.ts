export class RequestProblem extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function limitedBody(request: Request, limit: number) {
  const tooLarge = () => new RequestProblem(413, "This upload is too large.");
  if (Number(request.headers.get("content-length")) > limit) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) throw new RequestProblem(400, "Missing request body.");
  const chunks: ArrayBuffer[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(new Uint8Array(value).buffer);
    }
  } finally { reader.releaseLock(); }
  return new Response(new Blob(chunks), {headers: {"Content-Type": request.headers.get("content-type") || ""}});
}

const hourlyLimits = { upload: 40, comment: 120, request: 30, search: 180, report: 20 } as const;
export async function checkHourlyLimit(db: D1Database, owner: string, kind: keyof typeof hourlyLimits) {
  const hour = Math.floor(Date.now() / 3_600_000);
  const result = await db.prepare(`
    INSERT INTO request_limits(owner, kind, window, used) VALUES(?,?,?,1)
    ON CONFLICT(owner,kind) DO UPDATE SET window=excluded.window,
      used=CASE WHEN request_limits.window=excluded.window THEN request_limits.used+1 ELSE 1 END
    WHERE request_limits.window<>excluded.window OR request_limits.used<?`)
    .bind(owner, kind, hour, hourlyLimits[kind]).run();
  if (!result.meta.changes) throw new RequestProblem(429, "Hourly limit reached. Try again later.");
}
