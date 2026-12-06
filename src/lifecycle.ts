import { Effect } from "effect";
import { MulticaError } from "./Client.ts";

type Result<T> = Effect.Effect<T, MulticaError>;
type Identified = {
  readonly id: string;
  readonly description?: string | null;
  readonly archivedAt?: string | null;
};

const missing = <T>(result: Result<T>) =>
  result.pipe(
    Effect.catchIf(
      (error) => error.status === 404,
      () => Effect.undefined,
    ),
  );

export const instanceMarker = (instanceId: string) => "[alchemy:instance=" + instanceId + "]";

interface Operations<P, T> {
  get(id: string): Result<T>;
  create(props: P): Result<T>;
  update(id: string, props: P): Result<T>;
  remove(id: string): Result<void>;
}

export function mapInputs<P, Wire, T>(
  operations: Operations<Wire, T>,
  encode: (props: P) => Wire,
): Operations<P, T> {
  return {
    ...operations,
    create: (props) => operations.create(encode(props)),
    update: (id, props) => operations.update(id, encode(props)),
  };
}

export function lifecycle<P extends { description?: string }, T extends Identified>(
  operations: Operations<P, T>,
  list: () => Result<readonly T[]>,
  owns?: (record: T, instanceId: string) => boolean,
  active: (record: T) => boolean = (record) => !record.archivedAt,
) {
  // Multica assigns the UUID. Alchemy persists its instance ID before create,
  // so a retry can recover the UUID if the original HTTP response was lost.
  const lookup = ({ id }: { id: string }) =>
    missing(operations.get(id)).pipe(
      Effect.map((record) => (record && active(record) ? record : undefined)),
    );
  const recover = (instanceId: string) =>
    list().pipe(
      Effect.flatMap((all) => {
        const owned = all.filter(
          (record) =>
            active(record) &&
            (record.description?.endsWith(instanceMarker(instanceId)) || owns?.(record, instanceId)),
        );
        return owned.length > 1
          ? Effect.fail(
              new MulticaError({
                message: "Multiple resources have the same Alchemy instance marker",
              }),
            )
          : Effect.succeed(owned[0]);
      }),
    );
  const observe = (output: T | undefined, instanceId: string) =>
    output
      ? lookup(output).pipe(
          Effect.flatMap((row) => (row ? Effect.succeed(row) : recover(instanceId))),
        )
      : recover(instanceId);
  return {
    stables: ["id"] as "id"[],
    list: () => list().pipe(Effect.map((records) => records.filter(active))),
    lookup,
    read: ({ output, instanceId }: { output?: T; instanceId: string }) =>
      observe(output, instanceId),
    reconcile: Effect.fn(function* ({
      news,
      output,
      instanceId,
    }: {
      news: P;
      output?: T;
      instanceId: string;
    }) {
      const current = yield* observe(output, instanceId);
      const desired = {
        ...news,
        description: [news.description, instanceMarker(instanceId)].filter(Boolean).join("\n"),
      };
      return current
        ? yield* operations.update(current.id, desired)
        : yield* operations.create(desired);
    }),
    delete: Effect.fn(function* ({ output }: { output: T }) {
      if (yield* lookup(output)) yield* missing(operations.remove(output.id));
    }),
  };
}
