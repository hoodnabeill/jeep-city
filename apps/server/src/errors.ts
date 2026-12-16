import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";

/** An error the user may see. `message` is plain Arabic; `code` is for the client's logic only. */
export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export const notFound = (what: string) => new AppError(404, "not_found", `${what} غير موجود.`);

/** Piasters as pounds for a message: 123450 → «1,234.5». */
export const ptText = (pt: number) => (pt / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });

export function errorHandler(err: FastifyError | Error, req: FastifyRequest, reply: FastifyReply) {
  if (err instanceof AppError) {
    return reply.status(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
  }
  if (err instanceof ZodError) {
    return reply.status(422).send({
      error: {
        code: "invalid_input",
        message: "بعض البيانات ناقصة أو غير صحيحة. راجع الحقول المعلَّمة.",
        details: err.issues.map((i) => ({ path: i.path.join("."), problem: i.message })),
      },
    });
  }
  // A write that points at a record the server does not have (a car for a customer the server refused, S6/C4): the
  // user's data, not a server fault, so the queue refuses it at once instead of retrying it behind everything else.
  const pg = pgError(err);
  if (pg?.code === "23503") {
    // The other way round: deleting a record that other records still point at.
    if (/still referenced/.test(pg.detail ?? "")) {
      return reply.status(409).send({ error: { code: "in_use", message: "مش هينفع يتمسح، فيه حاجات تانية مربوطة بيه." } });
    }
    return reply.status(422).send({ error: { code: "missing_link", message: "التغيير ده مربوط بحاجة مش موجودة على الخادم، فمتحفظش." } });
  }
  const fe = err as FastifyError;
  if (fe.statusCode === 429) {
    return reply.status(429).send({ error: { code: "too_many_attempts", message: "محاولات كثيرة. انتظر دقيقة ثم حاول مرة أخرى." } });
  }
  if (fe.statusCode && fe.statusCode < 500) {
    return reply.status(fe.statusCode).send({ error: { code: fe.code ?? "bad_request", message: "الطلب غير صحيح." } });
  }
  req.log.error(err);
  return reply.status(500).send({ error: { code: "server_error", message: "حدث خطأ في الخادم. لم يُحفظ أي تغيير. حاول مرة أخرى." } });
}

/** The PostgreSQL error code and detail, also when the driver wraps the error (drizzle puts it in `cause`). */
function pgError(err: unknown): { code: string; detail?: string } | undefined {
  for (let e = err as { code?: unknown; detail?: unknown; cause?: unknown } | undefined, i = 0; e && i < 4; e = e.cause as typeof e, i++) {
    if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) return { code: e.code, detail: typeof e.detail === "string" ? e.detail : undefined };
  }
  return undefined;
}
