import { Data } from "effect";

export class MulticaError extends Data.TaggedError("MulticaError")<{
  message: string;
  status?: number;
  retryAfter?: string;
  body?: unknown;
}> {}
