import { expect, test } from "bun:test";

test("only operators can create channels, and the app's oper class can", async () => {
  const config = Bun.YAML.parse(await Bun.file(new URL("../../ergo/ergo.example.yaml", import.meta.url)).text()) as any;
  expect(config.channels["operator-only-creation"]).toBe(true);
  const oper = config.opers["slirc-org"];
  expect(config["oper-classes"][oper.class].capabilities).toEqual(expect.arrayContaining(["chanreg", "sajoin", "samode"]));
});
