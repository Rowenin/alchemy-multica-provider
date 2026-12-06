import * as Alchemy from "alchemy";
import { Effect } from "effect";
import * as Multica from "alchemy-multica-provider";

export default Alchemy.Stack(
  "MulticaExample",
  { providers: Multica.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const project = yield* Multica.Project("Roadmap", { title: "Roadmap" });
    return { projectId: project.id };
  }),
);
