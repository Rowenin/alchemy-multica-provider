import * as Alchemy from "alchemy/Declared";
import type { Input } from "alchemy/Input";
import type { Output } from "alchemy/Output";
import type { Effect, Redacted } from "effect";
import type { Providers } from "./Providers.ts";
import type { Prompt } from "./prompt.ts";

type Leaf = string | number | boolean | bigint | symbol | null | undefined | Redacted.Redacted<any> | Uint8Array | Date |
  ((...args: any[]) => any) | Output<any>;

/** A value, or the unyielded declaration of a resource that has it, at any depth. */
export type Declared<T> = T extends string
  ? "~prose" extends keyof T ? T | Prompt | Output<string> : T
  : T extends Leaf
  ? T
  : T extends { readonly Type: string }
    ? T | Effect.Effect<T, never, Providers>
    : T extends ReadonlyArray<infer U>
      ? Declared<U>[] | Effect.Effect<T, never, Providers>
      : { [K in keyof T]: Declared<T[K]> } | Effect.Effect<T, never, Providers>;

/** Props where any value may be an unyielded resource declaration. */
export type DeclaredProps<P> = P extends object
  ? { [K in keyof P]: Input<P[K]> | Declared<P[K]> }
  : P extends undefined ? {} : never;

export const resolveDeclarations = <P>(props: DeclaredProps<P>) =>
  Alchemy.resolveDeclarations(props) as Effect.Effect<P>;

const declare = Alchemy.declarable<Providers>();

/** Lets a resource's props hold declarations of other resources, which are yielded when the resource is. */
export const declarable =
  <R extends { readonly Props: any }>() =>
  <C extends object>(resource: C) =>
    declare<R>()(resource) as unknown as C &
      ((id: string, props: DeclaredProps<R["Props"]>) => Effect.Effect<R, never, Providers>);
