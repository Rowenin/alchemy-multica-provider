import * as Multica from "@distilled.cloud/multica";
import { isDeepStrictEqual } from "node:util";
import { Unowned } from "alchemy/AdoptPolicy";
import { Effect, Schema as S } from "effect";
import { MulticaError, type MulticaClient } from "./Client.ts";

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

const legacyMarker = /\s*\[alchemy:instance=[^\]\s]+\]$/;

/**
 * Removes the `[alchemy:instance=…]` suffix that 0.1.0-beta.0 to beta.3 appended
 * to descriptions and labels. The provider no longer writes it.
 */
export const withoutMarker = <S extends string | null | undefined>(text: S): S =>
  (typeof text === "string" ? text.replace(legacyMarker, "") : text) as S;

const me = S.Struct({ id: S.String });
/** The token's user. */
export const currentUser = (client: MulticaClient) => client.sdkAs(me)(Multica.getMe({}), { read: true }).pipe(Effect.map((user) => user.id));

/**
 * Finds what an unfinished create of `instanceId` made, by natural key. Multica
 * records carry no hidden tags, so this only runs when that create was started
 * (by an earlier run, as the stage's records show, or by this one) and its
 * response never arrived. Candidates must be created by the token's user where
 * the record says who created it. More than one candidate fails rather than guess.
 */
export const recoverCreate = Effect.fn(function* <T extends { readonly id: string }>(options: {
  client: MulticaClient;
  instanceId: string;
  attempted: ReadonlySet<string>;
  candidates: Result<readonly T[]>;
  creator?: (record: T) => string | null | undefined;
  noun: string;
}) {
  const { client, instanceId } = options;
  const resumed = options.attempted.has(instanceId) || (client.stage ? yield* client.stage.interrupted(instanceId) : false);
  if (!resumed) return undefined;
  let rows = yield* options.candidates;
  const creator = (row: T) => options.creator?.(row) || undefined;
  if (rows.some((row) => creator(row) !== undefined)) {
    const user = yield* currentUser(client);
    rows = rows.filter((row) => creator(row) === undefined || creator(row) === user);
  }
  if (rows.length > 1)
    return yield* new MulticaError({
      message: `Multica: an earlier deploy started creating this ${options.noun} and lost the response, and ${rows.length} ${options.noun}s match it (${rows.map((row) => row.id).join(", ")}). Delete the ones Alchemy should not manage, then deploy again.`,
    });
  return rows[0];
});

/** True when two names are the same once trimmed. */
export const sameText = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "").trim() === (b ?? "").trim();

/** True when every field the caller set already has that value on the record. */
export const unchanged = (record: object, desired: object) =>
  Object.entries(desired).every(
    ([key, value]) =>
      value === undefined ||
      (key in record && isDeepStrictEqual(value, (record as Record<string, unknown>)[key])),
  );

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

export interface LifecycleOptions<T, Props> {
  client: MulticaClient;
  /** The Alchemy resource type, such as `Multica.Label`. */
  type: string;
  /** What the resource is called in messages. */
  noun: string;
  /**
   * True when a record has the natural key the props declare. It receives the
   * resource's props on read and the provider's input on reconcile, so it reads
   * only fields both share, such as `name`.
   */
  matches: (props: Props) => (record: T) => boolean;
  /** Who created the record, when Multica says. */
  creator?: (record: T) => string | null | undefined;
  /** A hidden ownership stamp the record carries, if Multica has a field for one. */
  owner?: (record: T) => string | undefined;
  active?: (record: T) => boolean;
  /**
   * Multica keeps the natural key unique. A live match on a fresh create is
   * reported as not ours, so the engine asks for `--adopt` instead of the create failing.
   */
  unique?: boolean;
  /** Instances started in this run, when the caller builds more than one lifecycle per provider. */
  attempted?: Set<string>;
}

/**
 * `K` is the natural key's shape, such as `{ name: string }`. Both the resource's
 * props (on read) and the provider's input `P` (on reconcile) carry it.
 */
export function lifecycle<P extends { description?: string }, T extends Identified, K extends object = P>(
  operations: Operations<P, T>,
  list: () => Result<readonly T[]>,
  options: LifecycleOptions<T, K>,
) {
  const { client, owner } = options;
  const active = options.active ?? ((record: T) => !record.archivedAt);
  const live = (record: T) => active(record) && !record.archivedAt;
  // Instances this provider started creating in this run.
  const attempted = options.attempted ?? new Set<string>();
  const lookup = ({ id }: { id: string }) =>
    missing(operations.get(id)).pipe(
      Effect.map((record) => (record && active(record) ? record : undefined)),
    );
  const recover = (props: K, instanceId: string) => recoverCreate({
    ...options, instanceId, attempted,
    candidates: list().pipe(Effect.map((rows) => rows.filter((row) => live(row) && options.matches(props)(row)))),
  });
  const read = Effect.fn(function* ({ output, olds, instanceId }: { output?: T; olds?: K; instanceId: string }) {
    if (output) return yield* lookup(output);
    if (owner) {
      const owned = (yield* list()).filter((record) => active(record) && owner(record) === instanceId);
      if (owned.length > 1)
        return yield* new MulticaError({ message: `Multica: ${owned.length} ${options.noun}s carry this resource's ownership stamp` });
      if (owned[0]) return owned[0];
    }
    if (olds === undefined) return undefined;
    const recovered = yield* recover(olds, instanceId);
    if (recovered || !options.unique) return recovered;
    const taken = (yield* list()).find((row) => live(row) && options.matches(olds)(row));
    return taken && Unowned(taken);
  });
  return {
    stables: ["id"] as "id"[],
    // alchemy unsafe nuke: only what this stage's records say Alchemy created.
    list: Effect.fn(function* () {
      const recorded = client.stage ? yield* client.stage.recorded(options.type) : [];
      const ids = new Set(recorded.map((attr) => attr.id));
      if (!ids.size) return [];
      return (yield* list()).filter((record) => active(record) && ids.has(record.id));
    }),
    lookup,
    read,
    reconcile: Effect.fn(function* ({
      news,
      output,
      instanceId,
    }: {
      news: P;
      output?: T;
      instanceId: string;
    }) {
      // Without an output, a create this run (or an interrupted earlier one) started may have succeeded.
      const current = output ? yield* lookup(output) : yield* recover(news as unknown as K, instanceId);
      if (!current) {
        attempted.add(instanceId);
        return yield* operations.create(news);
      }
      // Alchemy manages the whole description: leaving it out clears it. That also
      // drops the instance stamp earlier versions wrote.
      const desired = news.description === undefined && current.description ? { ...news, description: "" } : news;
      if (unchanged(current, desired)) return current;
      return yield* operations.update(current.id, desired);
    }),
    delete: Effect.fn(function* ({ output }: { output: T }) {
      if (yield* lookup(output)) yield* missing(operations.remove(output.id));
    }),
  };
}
