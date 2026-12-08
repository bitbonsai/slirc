import { beforeAll, describe, expect, test } from "bun:test";

process.env.ERGO_HOST = "127.0.0.1";
process.env.ERGO_OPER_USER = "slirc-org";
process.env.ERGO_OPER_PASS = "oper-pass";
process.env.OPER_PERSISTENT = "0";

const grants = await import("../src/grants.ts");

async function commandsForOutcome(run: () => Promise<void>): Promise<{ lines: string[]; error: unknown }> {
  const commands: string[] = [];
  let clientNick = "";
  let sneakWho = 0;
  let resolveQuit = () => {};
  const quit = new Promise<void>((resolve) => { resolveQuit = resolve; });
  const server = Bun.listen<{ buffer: string }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) { socket.data = { buffer: "" }; },
      data(socket, data) {
        socket.data.buffer += data.toString();
        let end: number;
        while ((end = socket.data.buffer.indexOf("\r\n")) !== -1) {
          const line = socket.data.buffer.slice(0, end);
          socket.data.buffer = socket.data.buffer.slice(end + 2);
          if (line.startsWith("PING ")) { socket.write(`:test PONG test :${line.slice(5)}\r\n`); continue; }
          if (line === "CAP LS 302") socket.write(":test CAP * LS :sasl\r\n");
          else if (line === "CAP REQ :sasl") socket.write(":test CAP * ACK :sasl\r\n");
          else if (line === "AUTHENTICATE PLAIN") socket.write("AUTHENTICATE +\r\n");
          else if (line.startsWith("AUTHENTICATE ")) socket.write(":test 903 * :Authentication successful\r\n");
          else if (line.startsWith("NICK ")) clientNick = line.slice(5);
          else if (line === "CAP END") socket.write(`:test 001 ${clientNick} :Welcome\r\n`);
          else if (line.startsWith("OPER ")) {
            if (!line.startsWith("PING ")) commands.push(line);
            socket.write(":test 381 slirc-org :You are now an IRC operator\r\n");
          } else if (line === "PRIVMSG ChanServ :REGISTER #new") {
            commands.push(line);
            socket.write(":ChanServ!service@test NOTICE slirc-org :Channel #new successfully registered\r\n");
          } else if (line === "PRIVMSG ChanServ :TRANSFER #new alice") {
            commands.push(line);
            socket.write(":ChanServ!service@test NOTICE slirc-org :To confirm your channel transfer, type: /CS TRANSFER #new alice transfer-code\r\n");
          } else if (line === "PRIVMSG ChanServ :TRANSFER #new alice transfer-code") {
            commands.push(line);
            socket.write(":ChanServ!service@test NOTICE slirc-org :Successfully transferred channel #new to account alice\r\n");
          } else if (line === "NAMES #old") {
            commands.push(line);
            socket.write(`:test 353 ${clientNick} = #old :@${clientNick} @alice\r\n:test 366 ${clientNick} #old :End of NAMES list\r\n`);
          } else if (line === "PRIVMSG ChanServ :UNREGISTER #old") {
            commands.push(line);
            socket.write(":ChanServ!service@test NOTICE slirc-org :To confirm, run this command: /CS UNREGISTER #old unregister-code\r\n");
          } else if (line === "PRIVMSG ChanServ :UNREGISTER #old unregister-code") {
            commands.push(line);
            socket.write(":ChanServ!service@test NOTICE slirc-org :Channel #old is now unregistered\r\n");
          } else if (line === "NAMES #old-unregistered") {
            commands.push(line);
            socket.write(`:test 353 ${clientNick} = #old-unregistered :@${clientNick} alice\r\n:test 366 ${clientNick} #old-unregistered :End of NAMES list\r\n`);
          } else if (line === "PRIVMSG ChanServ :UNREGISTER #old-unregistered") {
            commands.push(line);
            socket.write(":ChanServ!service@test NOTICE slirc-org :That channel is not registered\r\n");
          } else if (/^WHO #\S+ %tna,152$/.test(line)) {
            commands.push(line);
            const channel = line.split(" ")[1];
            // [nick, account] inside each channel; "0" is a connection with no account.
            if (channel === "#sneak") sneakWho += 1;
            const inside: Record<string, [string, string][]> = {
              "#squat": [["squatter", "0"]],
              "#squat-account": [["mallory", "mallory"]],
              "#relay": [["slirc", "slirc"], [`slirc-org-${"a".repeat(6)}`, "slirc-org"]],
              "#sneak": sneakWho === 1 ? [] : [[clientNick, "slirc-org"], ["mallory", "0"]],
            };
            for (const [nick, account] of inside[channel] ?? []) socket.write(`:test 354 ${clientNick} 152 ${nick} ${account}\r\n`);
            socket.write(`:test 315 ${clientNick} ${channel} :End of WHO list\r\n`);
          } else if (/^PRIVMSG ChanServ :REGISTER #(relay|sneak|squat|squat-account)$/.test(line)) {
            commands.push(line);
            socket.write(`:ChanServ!service@test NOTICE slirc-org :Channel ${line.split(" ").at(-1)} successfully registered\r\n`);
          } else if (line === "PRIVMSG ChanServ :REGISTER #taken") {
            commands.push(line);
            socket.write(":ChanServ!service@test NOTICE slirc-org :Channel #taken is already registered\r\n");
          } else if (/^PRIVMSG ChanServ :TRANSFER #(relay|sneak) alice$/.test(line)) {
            commands.push(line);
            socket.write(`:ChanServ!service@test NOTICE slirc-org :To confirm your channel transfer, type: /CS TRANSFER ${line.split(" ").at(-2)} alice transfer-code\r\n`);
          } else if (/^PRIVMSG ChanServ :TRANSFER #(relay|sneak) alice transfer-code$/.test(line)) {
            commands.push(line);
            socket.write(`:ChanServ!service@test NOTICE slirc-org :Successfully transferred channel ${line.split(" ").at(-3)} to account alice\r\n`);
          } else if (line === "QUIT :bye") resolveQuit();
          // operClient's always-on housekeeping is asserted on its own below, not in every command list.
          else if (/^NS (SET|SASET \S+) ALWAYS-ON false$/.test(line)) housekeeping.push(line);
          else if (!line.startsWith("USER ")) commands.push(line);
        }
      },
    },
  });
  process.env.ERGO_PORT = String(server.port);
  let error: unknown = null;
  try {
    await run();
    await Promise.race([quit, Bun.sleep(100)]);
  } catch (thrown) {
    error = thrown;
  } finally {
    server.stop(true);
  }
  return { lines: commands.map((command) => command.replaceAll(clientNick, "<oper>")), error };
}

async function commandsFor(run: () => Promise<void>): Promise<string[]> {
  const { lines, error } = await commandsForOutcome(run);
  if (error) throw error;
  return lines;
}

const login = "OPER slirc-org oper-pass";
const housekeeping: string[] = [];

describe("oper channel grants", () => {
  // The service-account opt-out runs once per process; another file may have used it up.
  beforeAll(() => grants.resetServiceAccountsOptOutForTests());

  test("creates and transfers a channel, locked before the transfer", async () => {
    expect(await commandsFor(() => grants.createChannel("#new", "alice", "secret"))).toEqual([
      login,
      "WHO #new %tna,152",
      "SAJOIN <oper> #new",
      "SAMODE #new +o <oper>",
      "PRIVMSG ChanServ :REGISTER #new",
      "SAMODE #new +si-Rt",
      "SAMODE #new +I slirc",
      "WHO #new %tna,152",
      "PRIVMSG ChanServ :TRANSFER #new alice",
      "PRIVMSG ChanServ :TRANSFER #new alice transfer-code",
    ]);
  });

  // C1: anyone could JOIN a predictable #dm- name before the DM existed and stay through provisioning.
  for (const channel of ["#squat", "#squat-account"]) {
    test(`refuses to create over someone already inside (${channel})`, async () => {
      const { lines, error } = await commandsForOutcome(() => grants.createChannel(channel, "alice", "secret"));
      expect(String(error)).toContain("already has members");
      expect(lines).toEqual([login, `WHO ${channel} %tna,152`]);
    });
  }

  test("refuses to adopt a channel that is already registered", async () => {
    const { lines, error } = await commandsForOutcome(() => grants.createChannel("#taken", "alice", "secret"));
    expect(String(error)).toContain("already registered");
    expect(lines).toContain("PART #taken");
    expect(lines.some((line) => line.startsWith("SAMODE #taken +si") || line.startsWith("PRIVMSG ChanServ :TRANSFER"))).toBe(false);
  });

  test("the relay and the app's own oper connections do not count as occupants", async () => {
    const lines = await commandsFor(() => grants.createChannel("#relay", "alice", "secret"));
    expect(lines).toContain("PRIVMSG ChanServ :TRANSFER #relay alice transfer-code");
    expect(lines.some((line) => line.startsWith("KICK"))).toBe(false);
  });

  test("kicks anyone who slipped in before the lock, before the transfer", async () => {
    const lines = await commandsFor(() => grants.createChannel("#sneak", "alice", "secret"));
    expect(lines).toContain("KICK #sneak mallory :Private conversation");
    expect(lines).not.toContain("KICK #sneak <oper> :Private conversation");
    expect(lines.indexOf("SAMODE #sneak +si-Rt")).toBeLessThan(lines.indexOf("KICK #sneak mallory :Private conversation"));
    expect(lines.indexOf("KICK #sneak mallory :Private conversation")).toBeLessThan(lines.indexOf("PRIVMSG ChanServ :TRANSFER #sneak alice"));
  });

  test("seed scripts may still reconfigure their own existing rooms", async () => {
    const lines = await commandsFor(() => grants.createChannel("#new", "alice", "secret", { adopt: true }));
    expect(lines).not.toContain("WHO #new %tna,152");
    expect(lines).toContain("PRIVMSG ChanServ :TRANSFER #new alice transfer-code");
  });

  test("grants access", async () => {
    expect(await commandsFor(() => grants.grantChannelAccess("#private", "alice"))).toEqual([
      login,
      "SAMODE #private +I alice",
      "SAJOIN <oper> #private",
      "SAMODE #private +o <oper>",
      "INVITE alice #private",
    ]);
  });

  test("revokes access", async () => {
    expect(await commandsFor(() => grants.revokeChannelAccess("#private", "alice"))).toEqual([
      login,
      "SAMODE #private -I alice",
    ]);
  });

  test("kicks a member", async () => {
    expect(await commandsFor(() => grants.kickChannelMember("#private", "alice", "Removed"))).toEqual([
      login,
      "SAJOIN <oper> #private",
      "SAMODE #private +o <oper>",
      "KICK #private alice :Removed",
    ]);
  });

  test("sets a topic", async () => {
    expect(await commandsFor(() => grants.setChannelTopic("#private", "Hello"))).toEqual([
      login,
      "SAJOIN <oper> #private",
      "SAMODE #private -t",
      "TOPIC #private :Hello",
    ]);
  });

  test("unregisters and empties a channel", async () => {
    expect(await commandsFor(() => grants.unregisterChannel("#old"))).toEqual([
      login,
      "SAJOIN <oper> #old",
      "SAMODE #old +q <oper>",
      "NAMES #old",
      "SAMODE #old +msi",
      "PRIVMSG ChanServ :UNREGISTER #old",
      "PRIVMSG ChanServ :UNREGISTER #old unregister-code",
      "KICK #old alice :Channel deleted",
      "PART #old",
    ]);
  });

  test("empties a channel that was never registered", async () => {
    expect(await commandsFor(() => grants.unregisterChannel("#old-unregistered"))).toEqual([
      login,
      "SAJOIN <oper> #old-unregistered",
      "SAMODE #old-unregistered +q <oper>",
      "NAMES #old-unregistered",
      "SAMODE #old-unregistered +msi",
      "PRIVMSG ChanServ :UNREGISTER #old-unregistered",
      "KICK #old-unregistered alice :Channel deleted",
      "PART #old-unregistered",
    ]);
  });
  test("the oper account and service accounts are switched off always-on", () => {
    expect(housekeeping[0]).toBe("NS SET ALWAYS-ON false");
    expect(housekeeping).toContain("NS SASET slirc ALWAYS-ON false");
  });
});
