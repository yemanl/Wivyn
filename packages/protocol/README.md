# App and Core protocol

The [wire envelope](src/wire/envelope.ts) defines limits and error codes. Each line of stdio holds one
JSON object. A call carries `id`, `module`, `method` and `input`. Replies return the same ID with `ok` and
either a value or a failure code. Calls can finish out of order. Events carry `module`, `event` and
`payload` independently. Closing stdin initiates shutdown.

## Change a contract

1. Find the [module](../../docs/reference/protocol.md). Define Zod schemas and use
   [defineContract](src/wire/contract.ts). Export new contracts through [modules/index.ts](src/modules/index.ts).
   Keep provider secrets out of outputs. This package has no database or runtime dependencies on Core.
2. Update Core handlers and native consumers together. Run `pnpm swift` and `pnpm docs:generate`
   from the root. Review generated changes, including optional fields and compatibility.
3. Exercise round trips and rejected inputs. [Swift generation tests](src/swift.test.ts) detect stale
   committed types. Run the [native checks](../../docs/guides/verification.md#native-boundary).

The [Swift generator](src/swift.ts) derives Codable types from the exported schemas.
Keep admission request IDs separate from transient call IDs. See [turn semantics](../../docs/architecture/conversations.md).
