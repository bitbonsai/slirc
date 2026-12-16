title: Footprint: Slirc next to Campfire
crumb: About / Footprint
description: Measured resource comparison between Campfire (Rails + Redis) and Slirc (Bun + Ergo IRC): RAM, CPU, processes, image size, and 250-client load numbers.
lead: Same job, self-hosted group chat on your own hardware, with a very different resource footprint.

[Campfire](https://once.com/campfire) is a good open-source, self-hosted alternative. We measured both stacks side by side to see what the same job costs in memory, CPU, processes, and disk on real hardware.

## Idle footprint

| Metric | Campfire | Slirc |
| --- | --- | --- |
| RAM, idle | 1.62 GB (76% of its 2 GB cap) | ~20 MB total (13.6 MB app + 6.6 MB Ergo) |
| CPU, idle | 2.03% | ~0.1% |
| Processes | 220 | 12 |
| Image size | ~917 MB (877 MB app + 40 MB Redis) | ~135 MB (97.8 MB app + 36.7 MB Ergo) |
| Extra services | Separate Redis container | None |

### Ratios

- **RAM:** ~81× lower
- **CPU:** ~20× lower
- **Processes:** ~18× fewer
- **Disk images:** ~6.8× smaller

Campfire sits near its 2 GiB cap before anyone connects; Slirc's stack uses roughly 1% of that, fitting comfortably on low-memory hosts.

## Synthetic load test

We ran 250 concurrent IRC clients against local Ergo: all registered and joined, then sent ~210 messages/s for 40 seconds (~52,000 outbound deliveries after fanout).

| Metric | 250 users (measured) | 500 users (modeled) |
| --- | --- | --- |
| Ergo RAM, idle | 17 MiB | 17 MiB |
| Ergo RAM, under load | 39 MiB | 60–80 MiB |
| Ergo CPU, sustained | 5–15% of one core | ~10–30% |
| Ergo CPU, burst spike | ~49% of one core | Under one core |
| Messages handled | 8.4k in / 52k out | ~2× |

This models continuous chatter across every client at once. Normal team chat leaves most WebSocket connections idle, so real-world capacity is higher.

## Server sizing

Using the same capacity ladder Campfire publishes (starting at 250 users / 2 GB / 1 CPU), Slirc's sizing starts from the measured load test above and adds headroom for the Bun relay, Ergo, Caddy, and OS:

| Concurrent users | RAM | CPU | Hetzner Cloud | Est. price |
| --- | --- | --- | --- | --- |
| 250 | 1 GB | 1 CPU | `cax11` | ~€7/mo |
| 1,000 | 2 GB | 2 CPU | `cax11` | ~€7/mo |
| 5,000 | 4 GB | 4 CPU | `cax21` | ~€13/mo |
| 10,000 | 8 GB | 8 CPU | `cax31` | ~€25/mo |

Memory stays flat; CPU and WebSocket fanout drive scaling. Local coding agents add no extra server footprint beyond a normal IRC client connection because they run on the owner's machine.

## Scope differences

Footprint numbers only make sense alongside what each tool leaves out:

- **Search:** Campfire and Slack index messages on the server; Slirc builds a local search index in each browser, so the server stores and searches no full-text index.
- **Voice and video:** Slack runs media relays; Slirc pastes a link to an outside call provider (such as MiroTalk P2P).
- **Federation and E2EE:** Matrix federates and encrypts end to end; Slirc runs single-instance IRC without federation or E2EE.

## Measurement method

Idle container numbers were measured on 2026-09-07 using `podman stats` (three samples, two seconds apart), `podman images`, and `podman system df`. Load numbers were measured on 2026-09-15 using a 250-client synthetic benchmark against the local Ergo stack.
