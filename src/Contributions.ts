import * as Contributions from "alchemy/Contributions";

export default Contributions.make({
  name: "multica",
  auth: Contributions.lazy(
    () => import("./AuthProvider.ts"),
    (module) => module.MulticaAuth,
  ),
});
